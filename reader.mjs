// Reads each connected mailbox into Postgres: newest mail first, back to MAIL_LIMIT per mailbox,
// then only what is new. A mail that reached both people is stored once (keyed by its Message-ID).
// Every step saves where it got to, so a restart carries on instead of starting over.
import postgres from 'postgres';

const LIMIT = Number(process.env.MAIL_LIMIT || 10000);
const BODY_CAP = 20000;
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/';
const keys = () => JSON.parse(process.env.GOOGLE_KEYS || '[]');   // [{ email, refresh_token }]
export const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 3, onnotice: () => {} }) : null;

const SCHEMA = `
create table if not exists mails (
  message_id text primary key,
  mailbox text not null, gmail_id text not null, thread_id text not null,
  sent_at timestamptz, from_addr text, to_addr text, cc_addr text, subject text,
  body text, files jsonb not null default '[]', labels text[],
  read_at timestamptz not null default now());
create index if not exists mails_sent on mails (sent_at desc);
create table if not exists mail_boxes (
  mailbox text not null, gmail_id text not null, thread_id text not null,
  message_id text not null references mails on delete cascade,
  primary key (mailbox, gmail_id));
create table if not exists boxes (
  mailbox text primary key, oldest bigint, newest bigint, backfilled int not null default 0,
  done boolean not null default false, error text, updated_at timestamptz not null default now());
create table if not exists sheets (
  sheet_id text primary key, name text not null, modified text, tabs jsonb not null default '{}', rows int not null default 0,
  error text, synced_at timestamptz not null default now());
create table if not exists sheet_rows (
  sheet_id text not null, tab text not null, row int not null, style text, cells jsonb not null, text text not null,
  primary key (sheet_id, tab, row));
create index if not exists sheet_rows_style on sheet_rows (style);
create table if not exists push_subs (
  endpoint text primary key, sub jsonb not null, created_at timestamptz not null default now());
create table if not exists boards (
  mailbox text not null, who text not null, board jsonb not null, read_at timestamptz not null default now(),
  primary key (mailbox, who));`;

// ---- a Gmail message as stored: pure, so it is checked in reader.test.mjs ----
const text = data => Buffer.from(data, 'base64url').toString('utf8');
export function bodyOf(payload) {
  const parts = [], walk = p => { parts.push(p); (p.parts || []).forEach(walk); };
  walk(payload);
  const pick = type => parts.find(p => p.mimeType === type && p.body && p.body.data);
  const plain = pick('text/plain'), page = pick('text/html');
  const raw = plain ? text(plain.body.data)
    : page ? text(page.body.data).replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'") : '';
  return raw.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, BODY_CAP);
}
export function parseMessage(m, mailbox) {
  const head = name => ((m.payload.headers || []).find(h => h.name.toLowerCase() === name) || {}).value || '';
  const files = [], walk = p => { if (p.filename) files.push({ name: p.filename, type: p.mimeType, size: p.body?.size || 0, id: p.body?.attachmentId || '' }); (p.parts || []).forEach(walk); };
  walk(m.payload);
  return {
    message_id: head('message-id').trim() || `gmail:${mailbox}:${m.id}`,
    mailbox, gmail_id: m.id, thread_id: m.threadId,
    sent_at: new Date(Number(m.internalDate)),
    from_addr: head('from'), to_addr: head('to'), cc_addr: head('cc'), subject: head('subject'),
    body: bodyOf(m.payload) || m.snippet || '', files, labels: m.labelIds || [],
  };
}

// ---- Google ----
const tokens = new Map();   // email -> { token, until }
export async function accessToken(email) {
  const t = tokens.get(email);
  if (t && Date.now() < t.until) return t.token;
  const key = keys().find(k => k.email === email);
  if (!key) throw new Error(`No Google key for ${email}`);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: key.refresh_token, grant_type: 'refresh_token' }) });
  const d = await r.json();
  if (!d.access_token) throw new Error(`Google refused the key for ${email}: ${d.error || r.status}`);   // invalid_grant = they changed password or removed access
  tokens.set(email, { token: d.access_token, until: Date.now() + (d.expires_in - 120) * 1000 });
  return d.access_token;
}
export async function gmail(email, path, tries = 0) {
  const r = await fetch(GMAIL + path, { headers: { authorization: 'Bearer ' + await accessToken(email) } });
  if (r.status === 401 && tries < 1) { tokens.delete(email); return gmail(email, path, tries + 1); }
  if ((r.status === 429 || r.status === 403 || r.status >= 500) && tries < 6) {   // Gmail's per-second limit: wait it out
    await new Promise(go => setTimeout(go, 500 * 2 ** tries));
    return gmail(email, path, tries + 1);
  }
  if (!r.ok) throw new Error(`Gmail ${r.status} on ${path.split('?')[0]}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// ---- sheets ----
// The named Google Sheets (SHEETS, comma separated; SANYA FABRIC by default) copied into sheet_rows, every row with its
// tab and row number so an answer can point at it. Copies and drafts are skipped. A sheet is read again only when Drive
// says it changed. Cells left blank under a style (its second fabric, say) take the style, PO and dates from the row above.
const SHEETS = () => (process.env.SHEETS || 'SANYA FABRIC').split(',').map(s => s.trim()).filter(Boolean);
const SKIP_TAB = /^(copy of|draft)/i;
const CARRY = /^(file no\.?|style no|po issue date|po no|del date)$/i;
async function google(email, url) {
  const r = await fetch(url, { headers: { authorization: 'Bearer ' + await accessToken(email) } });
  if (!r.ok) throw new Error(`Google ${r.status} on ${url.split('?')[0].split('/').slice(-2).join('/')}`);
  return r.json();
}
export function rowsOf(values) {
  const head = (values[0] || []).map(h => String(h || '').trim());
  const out = [], last = {};
  for (let i = 1; i < values.length; i++) {
    const r = values[i] || [];
    if (!r.some(c => String(c || '').trim())) continue;
    const cells = {};
    head.forEach((h, j) => {
      if (!h) return;
      let v = String(r[j] ?? '').trim();
      if (CARRY.test(h)) { if (v) last[h] = v; else v = last[h] || ''; }
      if (v) cells[h] = v;
    });
    const style = cells['STYLE NO'] || cells['Style No'] || '';
    out.push({ row: i + 1, style: style.replace(/\s/g, '').toUpperCase(), cells, text: Object.entries(cells).map(([k, v]) => `${k}: ${v}`).join('; ') });
  }
  return out;
}
// A row is matched by what it is (tab, style, PO, colour, fabric), not its row number, so a row inserted above it
// does not read as every row below it changing. Returns [{ style, tab, row, what: [[column, was, now]] , added }].
const KEY_COLS = ['STYLE NO', 'PO NO', 'ORDER COLOR', 'Fabric Name', 'Fabric Colour'];
const keyOf = r => [r.tab, ...KEY_COLS.map(c => (r.cells[c] || '').toUpperCase())].join('|');
// Rows that look the same (1 in 10 in the real sheet) are told apart by their order: the 1st with the 1st, and so on.
const keyed = rows => { const n = new Map(); return [...rows].sort((a, b) => a.tab.localeCompare(b.tab) || a.row - b.row)
  .map(r => { const k = keyOf(r), i = (n.get(k) || 0) + 1; n.set(k, i); return [`${k}#${i}`, r]; }); };
export function changesOf(before, after) {
  const was = new Map(keyed(before));
  const out = [];
  for (const [k, r] of keyed(after)) {
    const o = was.get(k);
    if (!o) { if (r.style) out.push({ style: r.style, tab: r.tab, row: r.row, added: true, what: [] }); continue; }
    const what = Object.keys({ ...o.cells, ...r.cells }).filter(c => (o.cells[c] || '') !== (r.cells[c] || '')).map(c => [c, o.cells[c] || '', r.cells[c] || '']);
    if (what.length) out.push({ style: r.style, tab: r.tab, row: r.row, added: false, what });
  }
  return out;
}

// A sheet changed: one notification naming the style and what moved (a status first, then quantities).
const WEIGHT = c => /status/i.test(c) ? 0 : /in house|pending/i.test(c) ? 1 : 2;
export function sheetNote(name, changes) {
  const edits = changes.filter(c => !c.added), first = edits[0] || changes[0];
  const what = [...(first.what || [])].sort((a, b) => WEIGHT(a[0]) - WEIGHT(b[0]))[0];
  const more = changes.length > 1 ? ` · ${changes.length - 1} more row${changes.length > 2 ? 's' : ''}` : '';
  return { title: `${name} updated · ${first.style || first.tab}`,
    body: (first.added ? `New row in ${first.tab}, row ${first.row}` : `${what[0]}: ${what[1] || 'blank'} → ${what[2] || 'blank'} (${first.tab}, row ${first.row})`) + more,
    url: first.style ? `/#ask=${encodeURIComponent(`What is the fabric status of ${first.style}?`)}` : '/', tag: `sheet-${first.style || first.tab}` };
}
export async function syncSheets(onChange = () => {}) {
  for (const name of SHEETS()) {
    for (const { email } of keys()) {
      const q = encodeURIComponent(`name = '${name.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`);
      const [f] = (await google(email, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&supportsAllDrives=true&includeItemsFromAllDrives=true`)).files || [];
      if (!f) continue;   // not shared with this person: try the next
      const [was] = await sql`select modified from sheets where sheet_id = ${f.id}`;
      if (was && was.modified === f.modifiedTime) break;
      const before = was ? await sql`select tab, row, cells from sheet_rows where sheet_id = ${f.id}` : [];
      const meta = await google(email, `https://sheets.googleapis.com/v4/spreadsheets/${f.id}?fields=sheets(properties(title,sheetId))`);
      const tabs = meta.sheets.map(s => s.properties).filter(p => !SKIP_TAB.test(p.title.trim()));
      const ranges = tabs.map(p => 'ranges=' + encodeURIComponent(`'${p.title}'`)).join('&');
      const got = await google(email, `https://sheets.googleapis.com/v4/spreadsheets/${f.id}/values:batchGet?${ranges}&valueRenderOption=FORMATTED_VALUE`);
      const all = got.valueRanges.flatMap((v, i) => rowsOf(v.values || []).map(r => ({ sheet_id: f.id, tab: tabs[i].title.trim(), ...r })));
      await sql.begin(async tx => {
        await tx`delete from sheet_rows where sheet_id = ${f.id}`;
        for (let i = 0; i < all.length; i += 500) await tx`insert into sheet_rows ${tx(all.slice(i, i + 500).map(r => ({ ...r, cells: tx.json(r.cells) })))}`;
        await tx`insert into sheets (sheet_id, name, modified, tabs, rows, error, synced_at)
          values (${f.id}, ${f.name}, ${f.modifiedTime}, ${tx.json(Object.fromEntries(tabs.map(p => [p.title.trim(), p.sheetId])))}, ${all.length}, null, now())
          on conflict (sheet_id) do update set name = excluded.name, modified = excluded.modified, tabs = excluded.tabs, rows = excluded.rows, error = null, synced_at = now()`;
      });
      console.log(`sheet ${f.name}: ${all.length} rows from ${tabs.length} tabs`);
      if (was) {
        const changes = changesOf(before, all);
        if (changes.length) {
          console.log(`sheet ${f.name}: ${changes.length} rows changed, e.g. ${changes.slice(0, 3).map(c => `${c.tab} row ${c.row} (${c.added ? 'new' : c.what.map(w => w[0]).join(', ')})`).join('; ')}`);
          await onChange(f.name, changes);
        }
      }
      break;
    }
  }
}

// ---- reading ----
async function store(email, ids) {
  const fresh = await sql`select gmail_id from mail_boxes where mailbox = ${email} and gmail_id in ${sql(ids)}`;
  const seen = new Set(fresh.map(r => r.gmail_id));
  const todo = ids.filter(id => !seen.has(id));
  for (let i = 0; i < todo.length; i += 5) {   // five at a time keeps under Gmail's per-second limit
    const got = await Promise.all(todo.slice(i, i + 5).map(id => gmail(email, `messages/${id}?format=full`)));
    for (const m of got) {
      const row = parseMessage(m, email);
      await sql.begin(async tx => {
        await tx`insert into mails ${tx({ ...row, files: tx.json(row.files) })} on conflict (message_id) do nothing`;
        await tx`insert into mail_boxes ${tx({ mailbox: email, gmail_id: row.gmail_id, thread_id: row.thread_id, message_id: row.message_id })} on conflict do nothing`;
      });
    }
  }
}
async function page(email, q, token) {
  const d = await gmail(email, `messages?maxResults=100&q=${encodeURIComponent(q)}${token ? '&pageToken=' + token : ''}`);
  return { ids: (d.messages || []).map(m => m.id), next: d.nextPageToken };
}
const dateOf = async (email, id) => Number((await gmail(email, `messages/${id}?format=minimal`)).internalDate);

// New mail since the newest one stored.
async function catchUp(email, box) {
  if (!box.newest) return;
  let token, newest = box.newest;
  do {
    const p = await page(email, `-in:chats after:${Math.floor(box.newest / 1000)}`, token);
    if (p.ids.length) { await store(email, p.ids); newest = Math.max(newest, await dateOf(email, p.ids[0])); }
    token = p.next;
  } while (token);
  if (newest !== box.newest) await sql`update boxes set newest = ${newest}, updated_at = now() where mailbox = ${email}`;
}
// One page further back in time. Uses before:<oldest> rather than Gmail's page token, so it survives restarts.
async function backfill(email, box) {
  if (box.done) return false;
  const q = '-in:chats' + (box.oldest ? ` before:${Math.floor(box.oldest / 1000)}` : '');
  const { ids } = await page(email, q);
  const take = ids.slice(0, Math.max(0, LIMIT - box.backfilled));
  if (!take.length) { await sql`update boxes set done = true, updated_at = now() where mailbox = ${email}`; return false; }
  await store(email, take);
  const oldest = await dateOf(email, take[take.length - 1]);
  const newest = box.newest || await dateOf(email, take[0]);
  const backfilled = box.backfilled + take.length;
  await sql`update boxes set oldest = ${oldest}, newest = ${newest}, backfilled = ${backfilled}, done = ${backfilled >= LIMIT}, error = null, updated_at = now() where mailbox = ${email}`;
  console.log(`${email}: ${backfilled} read, back to ${new Date(oldest).toISOString().slice(0, 10)}`);
  return true;
}

// When the reader last went round its loop; /health reports trouble if it stops.
export const beat = { on: false, at: 0 };

export const setup = () => sql.unsafe(SCHEMA);

// Watching: the sheet is checked every 20 seconds until this time (a demo in front of the client), else every 15 minutes.
export const watch = { until: Date.now() + Number(process.env.SHEET_WATCH_MIN || 30) * 60e3 };
async function sheetLoop(onSheetChange) {
  for (;;) {
    await syncSheets(onSheetChange).catch(e => console.error('sheets', e.message));
    // 20 s steps either way, so a watch asked for mid-wait starts at once
    for (let t = 0; t === 0 || (t < 15 * 60e3 && Date.now() >= watch.until); t += 20e3) await new Promise(go => setTimeout(go, 20e3));
  }
}

export async function run(onSheetChange) {
  if (!sql) return console.log('No DATABASE_URL: reader off');
  await setup();
  for (const { email } of keys()) await sql`insert into boxes (mailbox) values (${email}) on conflict do nothing`;
  await sql`update boxes set done = false where done and backfilled < ${LIMIT}`;   // the limit was raised: carry on (an empty page marks it done again)
  sheetLoop(onSheetChange);
  let last = 0;
  beat.on = true;
  for (;;) {
    beat.at = Date.now();
    let busy = false;
    for (const { email } of keys()) {
      try {
        const [box] = await sql`select * from boxes where mailbox = ${email}`;
        if (Date.now() - last > 120e3) await catchUp(email, box);
        busy = (await backfill(email, (await sql`select * from boxes where mailbox = ${email}`)[0])) || busy;
        await sql`update boxes set error = null where mailbox = ${email} and error is not null`;
      } catch (e) {
        console.error(email, e.message);
        await sql`update boxes set error = ${e.message.slice(0, 500)}, updated_at = now() where mailbox = ${email}`.catch(() => {});
      }
    }
    if (Date.now() - last > 120e3) last = Date.now();

    await new Promise(go => setTimeout(go, busy ? 1000 : 120e3));   // fast while reading history, every two minutes after
  }
}
