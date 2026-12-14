// Saffron pilot: the page, a pass-guarded way to OpenAI and to the connected Gmail, and the mail reader.
// Nothing about the client lives in this repo: names, keys and the access code come from the environment.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual, createHash } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import * as webpush from 'web-push';
import { run, gmail, sql, beat, watch, sheetNote } from './reader.mjs';

const ROOT = new URL('.', import.meta.url).pathname;
// Answers and the orders board: GPT-6.2 Sol through OpenRouter (the 5 Dec plan). A question carrying a dropped PDF
// goes straight to OpenAI instead, since the PDF was uploaded there and OpenRouter cannot point at it.
const MODEL = process.env.ANSWER_MODEL || 'openai/gpt-6.2-sol';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const mailbox = () => process.env.MAILBOX || (JSON.parse(process.env.GOOGLE_KEYS || '[]')[0] || {}).email;

const pack = () => `window.SaffronPack = ${JSON.stringify({
  company: process.env.COMPANY || 'Saffron', logo: '', kind: '', googleClientId: '', orders: true,
  ai: '/api/ai', gmail: '/api/gmail',
  meeting: `You are working for ${process.env.COMPANY || 'the company'}, answering the people who run its orders.`,
  synq: 'Saffron reads the company mail and sheets and answers with the source shown, so every answer can be checked.',
  notes: [],
})};`;

// The app's name and icons. Icons are Render secret files (base64 text), so the client's logo is not in this repo.
const manifest = () => JSON.stringify({
  name: `Saffron · ${process.env.COMPANY || 'Saffron'}`, short_name: 'Saffron', start_url: '/', scope: '/', display: 'standalone',
  background_color: '#ffffff', theme_color: '#ffffff',
  icons: [192, 512].map(n => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png', purpose: 'any' })),
});
// Phone notifications (Web Push). The phone hands us its subscription; we send to it and keep nothing.
if (process.env.VAPID_PUBLIC_KEY) webpush.setVapidDetails(process.env.RENDER_EXTERNAL_URL || 'https://saffron-pilot.onrender.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
// Only the phone makers' push services, so a caller cannot make us post somewhere else.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const STYLE = /OB ?\d{6,}/i;
// The test shows what a real alert will look like. It prefers an order already sorted (so the tap opens it at once),
// else the newest buyer mail in this mailbox that names a style.
async function testAlert() {
  const [b] = sql ? await sql`select board from boards where mailbox = ${mailbox()} order by read_at desc limit 1`.catch(() => []) : [];
  const orders = (b && b.board.orders) || [];
  const o = orders.find(x => x.waiting && x.waiting.on === 'us') || orders[0];
  if (o) return { title: o.waiting && o.waiting.on === 'us' ? `Waiting on us · ${o.name}` : `Update on ${o.name}`,
                  body: o.now || `${b.board.who}: ${o.stage}`, url: `/#order=${encodeURIComponent(o.name)}`, tag: 'saffron-test' };
  const [m] = sql ? await sql`select m.from_addr, m.subject, m.body from mails m join mail_boxes b using (message_id)
    where b.mailbox = ${mailbox()} and m.from_addr not ilike ${'%' + (mailbox() || '@').split('@')[1] + '%'}
      and (m.subject ~* 'OB ?[0-9]{6,}' or m.body ~* 'OB ?[0-9]{6,}') order by m.sent_at desc limit 1`.catch(() => []) : [];
  if (!m) return { title: 'New order received', body: 'A buyer sent a new tech pack. Tap to see it in Saffron.', url: '/' };
  const style = ((m.subject.match(STYLE) || m.body.match(STYLE))[0]).replace(/\s/g, '').toUpperCase();
  const who = m.from_addr.replace(/\s*<.*>/, '').replace(/"/g, '').trim() || m.from_addr;
  return { title: `New mail on ${style}`, body: `${who}: ${m.subject.replace(/^((re|fwd?|fw):\s*)+/i, '')}`.slice(0, 160),
           url: `/#order=${encodeURIComponent(style)}`, tag: 'saffron-test' };
}
// Every phone that turned notifications on.
async function sendAll(note) {
  if (!sql || !process.env.VAPID_PUBLIC_KEY) return;
  for (const { endpoint, sub } of await sql`select endpoint, sub from push_subs`) {
    await webpush.sendNotification(sub, JSON.stringify(note)).catch(async e => {
      if (e.statusCode === 404 || e.statusCode === 410) await sql`delete from push_subs where endpoint = ${endpoint}`;
      else console.error('push', e.statusCode, e.body);
    });
  }
}
const onSheetChange = async (name, changes) => { console.log(`sheet ${name}: ${changes.length} rows changed`); await sendAll(sheetNote(name, changes)); };

async function push(req, res) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!process.env.VAPID_PUBLIC_KEY) return say(res, 503, 'Notifications are not set up on this link yet.');
  let sub;
  try { sub = JSON.parse(await bodyOf(req)); } catch { return say(res, 400, 'Could not open what was sent.'); }
  let host = '';
  try { const u = new URL(sub.endpoint); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* not a URL */ }
  if (!PUSH_HOSTS.test(host) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return say(res, 400, 'That is not a phone push address.');
  // Kept so this phone also gets real alerts (a sheet change); a push service that says "gone" removes it.
  if (sql) await sql`insert into push_subs (endpoint, sub) values (${sub.endpoint}, ${sql.json({ endpoint: sub.endpoint, keys: sub.keys })})
    on conflict (endpoint) do update set sub = excluded.sub`.catch(e => console.error('push save', e.message));
  const note = await testAlert();
  // Five seconds, so there is time to lock the phone and watch it arrive.
  setTimeout(() => webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, JSON.stringify(note)).catch(e => console.error('push', e.statusCode, e.body)), 5000);
  send(res, 202, { ok: true });
}
const icon = async (res, n) => {
  try { send(res, 200, Buffer.from((await readFile(`/etc/secrets/icon-${n}.png.b64`, 'utf8')).trim(), 'base64'), 'image/png'); }
  catch { say(res, 404, 'Not found.'); }
};

const sha = s => createHash('sha256').update(String(s)).digest();
const passOk = req => !!process.env.SAFFRON_PASS && timingSafeEqual(sha(req.headers['x-saffron-pass'] || ''), sha(process.env.SAFFRON_PASS));
const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const say = (res, status, message) => send(res, status, { error: { message } });
const bodyOf = req => new Promise((done, fail) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => done(Buffer.concat(c))); req.on('error', fail); });

// The page's three calls to OpenAI, with only the fields it uses (same rules as the demo's api/ai.mjs).
const FIELDS = ['instructions', 'input', 'reasoning', 'text', 'tools', 'include'];
const ROUTES = [['POST', /^responses$/], ['POST', /^files$/], ['DELETE', /^files\/file-[A-Za-z0-9_-]+$/]];
// ponytail: one in-memory counter per process. Enough to stop a runaway loop; a shared store if the link spreads.
let seen = [];
async function ai(req, res, url) {
  const to = url.searchParams.get('to') || '';
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!ROUTES.some(([m, p]) => m === req.method && p.test(to))) return say(res, 404, 'Not something this link does.');
  if (!process.env.OPENAI_API_KEY && !process.env.OPENROUTER_API_KEY) return say(res, 503, 'This link is not set up to ask a model yet.');
  seen = seen.filter(t => Date.now() - t < 3600e3);
  if (seen.length >= 400) return say(res, 429, 'This link has asked a lot in the last hour. Try again in a while.');
  seen.push(Date.now());
  let base = 'https://api.openai.com/v1/', key = process.env.OPENAI_API_KEY, model = MODEL.replace(/^openai\//, '');
  let body, type = '';
  if (to === 'responses') {
    let ask;
    try { ask = JSON.parse(await bodyOf(req)); } catch { return say(res, 400, 'Could not open what was sent.'); }
    const kept = Object.fromEntries(FIELDS.filter(f => f in ask).map(f => [f, ask[f]]));
    if (kept.tools && !(Array.isArray(kept.tools) && kept.tools.every(t => t && t.type === 'function'))) return say(res, 400, 'Not something this link does.');
    if (process.env.OPENROUTER_API_KEY && !JSON.stringify(kept.input || '').includes('"input_file"')) {
      base = 'https://openrouter.ai/api/v1/'; key = process.env.OPENROUTER_API_KEY; model = MODEL;
    }
    body = JSON.stringify({ ...kept, model, stream: true, store: false, max_output_tokens: 8000 });
  } else if (req.method === 'POST') {
    body = await bodyOf(req);
    type = req.headers['content-type'] || '';
  }
  let r;
  const headers = { authorization: `Bearer ${key}`, 'content-type': to === 'responses' ? 'application/json' : type };
  if (req.method === 'DELETE') delete headers['content-type'];
  try { r = await fetch(base + to, { method: req.method, headers, body }); } catch { return say(res, 502, 'Could not reach the model.'); }
  if (!r.ok) console.error('model', base, to, r.status);
  res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
  for await (const chunk of r.body) res.write(chunk);
  res.end();
}

// Read-only Gmail for the page, with the stored key: only listing and opening mail and threads.
const GMAIL_PATHS = /^(profile|messages|threads)(\/[A-Za-z0-9]+)?$/;
async function mail(req, res, url) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  const path = url.pathname.slice('/api/gmail/'.length);
  if (req.method !== 'GET' || !GMAIL_PATHS.test(path)) return say(res, 404, 'Not something this link does.');
  try { send(res, 200, await gmail(mailbox(), path + url.search)); }
  catch (e) { console.error('gmail', e.message); say(res, 502, 'Gmail did not answer. Try again in a minute.'); }
}

// ---- Orders from the stored mail ----
// The buyer list is worked out from the newest 2,000 stored mails; a buyer's threads come from the store too.
const BUYER_MAILS = 2000;
const json = async req => JSON.parse((await bodyOf(req)).toString() || 'null');
const likeOf = s => '%' + s.replace(/[%_\\]/g, '\\$&') + '%';
async function stored(req, res, url) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!sql) return say(res, 503, 'No mail is stored on this link.');
  const box = mailbox(), what = url.pathname.slice('/api/mail/'.length);
  if (what === 'heads') {
    const rows = await sql`select b.thread_id, (extract(epoch from m.sent_at) * 1000)::bigint ms, m.from_addr, m.to_addr, m.cc_addr
      from mail_boxes b join mails m using (message_id) where b.mailbox = ${box} order by m.sent_at desc limit ${BUYER_MAILS}`;
    return send(res, 200, rows.map(r => ({ thread: r.thread_id, when: Number(r.ms), from: r.from_addr, to: r.to_addr || '', cc: r.cc_addr || '' })));
  }
  if (what === 'threads') {
    const who = (url.searchParams.get('who') || '').trim().toLowerCase();
    if (!who || who.length > 200) return say(res, 400, 'Say whose mail.');
    const like = likeOf(who), words = !/^\S+\.\S+$/.test(who);   // a domain or address, or words to find in the subject
    const rows = await sql`with t as (
        select b.thread_id, max(m.sent_at) last from mail_boxes b join mails m using (message_id)
        where b.mailbox = ${box} and m.sent_at > now() - interval '90 days'
          and (m.from_addr ilike ${like} or m.to_addr ilike ${like} or m.cc_addr ilike ${like} or (${words} and m.subject ilike ${like}))
        group by 1 order by 2 desc limit 60)
      select b.gmail_id, b.thread_id, m.from_addr, m.to_addr, m.cc_addr, m.subject, (extract(epoch from m.sent_at) * 1000)::bigint ms, m.files, left(m.body, 6000) body
      from t join mail_boxes b on b.thread_id = t.thread_id and b.mailbox = ${box} join mails m using (message_id)
      order by t.last desc, m.sent_at`;
    const threads = new Map();
    for (const r of rows) {
      if (!threads.has(r.thread_id)) threads.set(r.thread_id, { id: r.thread_id, mails: [] });
      threads.get(r.thread_id).mails.push({ id: r.gmail_id, thread: r.thread_id, from: r.from_addr || '', to: r.to_addr || '', cc: r.cc_addr || '',
        subject: r.subject || '(no subject)', when: Number(r.ms), files: (r.files || []).map(f => f.name).filter(Boolean), text: r.body || '' });
    }
    return send(res, 200, [...threads.values()]);
  }
  if (what === 'search') {
    // Questions: every stored mail, both inboxes, newest first. Understands the Gmail words a model tends to write
    // (from:, to:, subject:, newer_than:7d, "a phrase"); every other word must appear somewhere in the mail.
    let q = (url.searchParams.get('q') || '').slice(0, 300);
    const conds = [], params = [];
    const p = v => { params.push(v); return '$' + params.length; };
    q = q.replace(/newer_than:(\d+)([dmy])/gi, (_, n, u) => { conds.push(`m.sent_at > now() - ${p(`${n} ${{ d: 'days', m: 'months', y: 'years' }[u.toLowerCase()]}`)}::interval`); return ' '; });
    q = q.replace(/older_than:(\d+)([dmy])/gi, (_, n, u) => { conds.push(`m.sent_at < now() - ${p(`${n} ${{ d: 'days', m: 'months', y: 'years' }[u.toLowerCase()]}`)}::interval`); return ' '; });
    q = q.replace(/\b(from|to|cc|subject):("[^"]+"|\S+)/gi, (_, k, v) => {
      const col = { from: 'm.from_addr', to: 'm.to_addr', cc: 'm.cc_addr', subject: 'm.subject' }[k.toLowerCase()];
      conds.push(`${col} ilike ${p(likeOf(v.replace(/"/g, '')))}`); return ' ';
    });
    const terms = [...q.matchAll(/"([^"]+)"|(\S+)/g)].map(x => (x[1] || x[2]).replace(/[(){}]/g, '').trim())
      .filter(t => t.length > 1 && !/^(and|or|the|of|in|on|for|is|-in:\w+|in:\w+|label:\w+|has:\w+|is:\w+)$/i.test(t)).slice(0, 8);
    const hit = t => { const v = p(likeOf(t)); return `(m.subject ilike ${v} or m.from_addr ilike ${v} or m.to_addr ilike ${v} or m.cc_addr ilike ${v} or m.body ilike ${v})`; };
    const pick = (where, order) => sql.unsafe(`select m.from_addr, m.to_addr, m.cc_addr, m.subject, m.files, left(m.body, 2500) body,
        (extract(epoch from m.sent_at) * 1000)::bigint ms, b.gmail_id, b.thread_id, b.mailbox
      from mails m join lateral (select gmail_id, thread_id, mailbox from mail_boxes x where x.message_id = m.message_id
        order by (x.mailbox = ${p(box)}) desc limit 1) b on true
      where ${where || 'true'} order by ${order} limit 15`, params);
    const base = conds.join(' and ');
    let rows = await pick([base, ...terms.map(hit)].filter(Boolean).join(' and '), 'm.sent_at desc');
    if (rows.length < 3 && terms.length > 1) {   // too strict: any of the words, the mails with most of them first
      const score = terms.map(t => `(case when ${hit(t)} then 1 else 0 end)`).join(' + ');
      rows = await pick([base, `(${terms.map(hit).join(' or ')})`].filter(Boolean).join(' and '), `${score} desc, m.sent_at desc`);
    }
    return send(res, 200, rows.map(r => ({ id: r.gmail_id, thread: r.thread_id, box: r.mailbox, from: r.from_addr || '', to: r.to_addr || '', cc: r.cc_addr || '',
      subject: r.subject || '(no subject)', when: Number(r.ms), files: (r.files || []).map(f => f.name).filter(Boolean), text: r.body || '' })));
  }
  if (what === 'status') {
    const rows = await sql`select x.mailbox, x.backfilled, x.oldest, x.done, x.updated_at, x.error is not null failing,
        (select count(*)::int from mail_boxes b where b.mailbox = x.mailbox) stored from boxes x order by x.mailbox`;
    const sheets = await sql`select name, rows, synced_at from sheets order by name`.catch(() => []);
    return send(res, 200, [...rows.map(r => ({ name: r.mailbox.split('@')[0], stored: r.stored, oldest: Number(r.oldest) || 0, done: r.done,
      checked: r.updated_at, failing: r.failing, you: r.mailbox === box })), ...sheets.map(s => ({ sheet: true, name: s.name, rows: s.rows, checked: s.synced_at }))]);
  }
  say(res, 404, 'Not found.');
}

// The fabric sheet for questions: rows for a style (OB2817174, spaces ignored) or holding all the given words.
async function sheet(req, res, url) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!sql) return say(res, 503, 'Nothing is stored on this link.');
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
  if (!q) return say(res, 400, 'Say what to look for.');
  const styleish = /^[A-Za-z]{0,4}\s?\d{4,}[A-Za-z0-9]*$/.test(q);
  const words = q.split(/\s+/).filter(w => w.length > 1).slice(0, 6);
  const rows = styleish
    ? await sql`select r.tab, r.row, r.cells, s.sheet_id, s.name, s.tabs from sheet_rows r join sheets s using (sheet_id)
        where r.style like ${likeOf(q.replace(/\s/g, '').toUpperCase())} order by (r.tab = 'Main Sheet') desc, r.tab, r.row limit 30`
    : words.length ? await sql.unsafe(`select r.tab, r.row, r.cells, s.sheet_id, s.name, s.tabs from sheet_rows r join sheets s using (sheet_id)
        where ${words.map((_, i) => `r.text ilike $${i + 1}`).join(' and ')} order by (r.tab = 'Main Sheet') desc, r.tab, r.row limit 30`, words.map(likeOf)) : [];
  send(res, 200, rows.map(r => ({ sheet: r.name, tab: r.tab, row: r.row, cells: r.cells,
    url: `https://docs.google.com/spreadsheets/d/${r.sheet_id}/edit#gid=${(r.tabs || {})[r.tab] ?? 0}&range=A${r.row}` })));
}

// Sorted boards are kept per mailbox and buyer, so opening one again costs nothing.
async function boards(req, res, url) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!sql) return say(res, 503, 'Nothing is stored on this link.');
  const box = mailbox(), who = (url.searchParams.get('who') || '').trim().toLowerCase(), style = (url.searchParams.get('style') || '').trim();
  if (req.method === 'PUT') {
    if (Number(req.headers['content-length'] || 0) > 4e6) return say(res, 413, 'Too big.');
    let board;
    try { board = await json(req); } catch { return say(res, 400, 'Could not open what was sent.'); }
    if (!who || !board || !Array.isArray(board.orders)) return say(res, 400, 'Not a board.');
    await sql`insert into boards (mailbox, who, board) values (${box}, ${who}, ${sql.json(board)})
      on conflict (mailbox, who) do update set board = excluded.board, read_at = now()`;
    return send(res, 200, { ok: true });
  }
  if (style) {
    // The board that has this style, or else the buyer to read for it (from the newest mail that names it).
    const s = style.replace(/\s/g, ''), spaced = s.replace(/^([A-Za-z]+)(\d)/, '$1 $2');
    const [b] = await sql`select board from boards where mailbox = ${box} and (board::text ilike ${likeOf(s)} or board::text ilike ${likeOf(spaced)})
      order by read_at desc limit 1`;
    if (b) return send(res, 200, { board: b.board });
    const own = (box || '@').split('@')[1];
    const [m] = await sql`select m.from_addr, m.to_addr, m.cc_addr from mails m join mail_boxes b using (message_id)
      where b.mailbox = ${box} and (m.subject ilike ${likeOf(s)} or m.body ilike ${likeOf(s)} or m.subject ilike ${likeOf(spaced)} or m.body ilike ${likeOf(spaced)})
      order by m.sent_at desc limit 1`;
    const addr = m && [m.from_addr, m.to_addr, m.cc_addr].join(',').match(/[^\s<>",]+@[^\s<>",]+/g)?.find(a => !a.toLowerCase().endsWith('@' + own) && !/no-?reply|notif|mailer-daemon/i.test(a));
    const buyer = addr ? (/^(gmail|googlemail|yahoo|outlook|hotmail|icloud|rediffmail)\./i.test(addr.split('@')[1]) ? addr.toLowerCase() : addr.split('@')[1].toLowerCase()) : '';
    return send(res, 200, { buyer });
  }
  const [b] = who ? await sql`select board from boards where mailbox = ${box} and who = ${who}`
                  : await sql`select board from boards where mailbox = ${box} order by read_at desc limit 1`;
  send(res, 200, { board: b ? b.board : null });
}

async function file(res, path) {
  const safe = normalize(path);
  if (safe !== 'index.html' && !safe.startsWith('static/')) return say(res, 404, 'Not found.');
  try { send(res, 200, await readFile(join(ROOT, safe)), TYPES[extname(safe)] || 'application/octet-stream'); }
  catch { say(res, 404, 'Not found.'); }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    // For UptimeRobot and Render: 200 while the page and the mail reader are alive, 503 if the reader has stalled.
    if (url.pathname === '/health') return beat.on && Date.now() - beat.at > 10 * 60e3 ? send(res, 503, 'mail reader stalled', 'text/plain') : send(res, 200, 'ok', 'text/plain');
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, manifest(), 'application/manifest+json');
    if (url.pathname === '/sw.js') return send(res, 200, await readFile(join(ROOT, 'sw.js')), 'text/javascript');
    if (url.pathname === '/api/push/key') return send(res, 200, process.env.VAPID_PUBLIC_KEY || '', 'text/plain');
    if (url.pathname === '/api/push/test' && req.method === 'POST') return await push(req, res);
    const ic = /^\/icon-(32|180|192|512)\.png$/.exec(url.pathname);
    if (ic) return await icon(res, ic[1]);
    if (url.pathname === '/static/pack.js') return send(res, 200, pack(), 'text/javascript');
    if (url.pathname === '/api/ai') return await ai(req, res, url);
    if (url.pathname.startsWith('/api/gmail/')) return await mail(req, res, url);
    if (url.pathname.startsWith('/api/mail/')) return await stored(req, res, url);
    if (url.pathname === '/api/boards') return await boards(req, res, url);
    if (url.pathname === '/api/sheet') return await sheet(req, res, url);
    // Watch the sheets closely (every 20 s) for the next 30 minutes: a live demo.
    if (url.pathname === '/api/sheet/watch' && req.method === 'POST') {
      if (!passOk(req)) return say(res, 401, 'Wrong access code.');
      watch.until = Date.now() + 30 * 60e3;
      return send(res, 200, { until: new Date(watch.until).toISOString() });
    }
    if (url.pathname === '/') return await file(res, 'index.html');
    if (url.pathname.startsWith('/static/')) return await file(res, url.pathname.slice(1));
    say(res, 404, 'Not found.');
  } catch (e) { console.error(e); if (!res.headersSent) say(res, 500, 'Something broke.'); else res.end(); }
}).listen(process.env.PORT || 3000, () => console.log('listening on', process.env.PORT || 3000));

// Render's free plan sleeps after 15 quiet minutes, which would stop the reader. Visiting ourselves keeps it up.
if (process.env.RENDER_EXTERNAL_URL) setInterval(() => fetch(process.env.RENDER_EXTERNAL_URL + '/health').catch(() => {}), 10 * 60e3);
run(onSheetChange).catch(e => console.error('reader stopped', e));
