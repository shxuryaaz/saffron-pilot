// Saffron pilot: the page, a pass-guarded way to OpenAI and to the connected Gmail, and the mail reader.
// Nothing about the client lives in this repo: names, keys and the access code come from the environment.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual, createHash } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import * as webpush from 'web-push';
import { run, gmail, sql } from './reader.mjs';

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
// The test shows what a real alert will look like: the newest buyer mail in this mailbox that names a style.
async function testAlert() {
  const [m] = sql ? await sql`select m.from_addr, m.subject, m.body from mails m join mail_boxes b using (message_id)
    where b.mailbox = ${mailbox()} and m.from_addr not ilike ${'%' + (mailbox() || '@').split('@')[1] + '%'}
      and (m.subject ~* 'OB ?[0-9]{6,}' or m.body ~* 'OB ?[0-9]{6,}') order by m.sent_at desc limit 1`.catch(() => []) : [];
  if (!m) return { title: 'New order received', body: 'A buyer sent a new tech pack. Tap to see it in Saffron.', url: '/' };
  const style = ((m.subject.match(STYLE) || m.body.match(STYLE))[0]).replace(/\s/g, '').toUpperCase();
  const who = m.from_addr.replace(/\s*<.*>/, '').replace(/"/g, '').trim() || m.from_addr;
  return { title: `New mail on ${style}`, body: `${who}: ${m.subject.replace(/^((re|fwd?|fw):\s*)+/i, '')}`.slice(0, 160),
           url: `/#ask=${encodeURIComponent(`What is the latest on ${style}?`)}`, tag: 'saffron-test' };
}
async function push(req, res) {
  if (!passOk(req)) return say(res, 401, 'Wrong access code.');
  if (!process.env.VAPID_PUBLIC_KEY) return say(res, 503, 'Notifications are not set up on this link yet.');
  let sub;
  try { sub = JSON.parse(await bodyOf(req)); } catch { return say(res, 400, 'Could not open what was sent.'); }
  let host = '';
  try { const u = new URL(sub.endpoint); host = u.protocol === 'https:' ? u.hostname : ''; } catch { /* not a URL */ }
  if (!PUSH_HOSTS.test(host) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return say(res, 400, 'That is not a phone push address.');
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

async function file(res, path) {
  const safe = normalize(path);
  if (safe !== 'index.html' && !safe.startsWith('static/')) return say(res, 404, 'Not found.');
  try { send(res, 200, await readFile(join(ROOT, safe)), TYPES[extname(safe)] || 'application/octet-stream'); }
  catch { say(res, 404, 'Not found.'); }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/health') return send(res, 200, 'ok', 'text/plain');
    if (url.pathname === '/manifest.webmanifest') return send(res, 200, manifest(), 'application/manifest+json');
    if (url.pathname === '/sw.js') return send(res, 200, await readFile(join(ROOT, 'sw.js')), 'text/javascript');
    if (url.pathname === '/api/push/key') return send(res, 200, process.env.VAPID_PUBLIC_KEY || '', 'text/plain');
    if (url.pathname === '/api/push/test' && req.method === 'POST') return await push(req, res);
    const ic = /^\/icon-(32|180|192|512)\.png$/.exec(url.pathname);
    if (ic) return await icon(res, ic[1]);
    if (url.pathname === '/static/pack.js') return send(res, 200, pack(), 'text/javascript');
    if (url.pathname === '/api/ai') return await ai(req, res, url);
    if (url.pathname.startsWith('/api/gmail/')) return await mail(req, res, url);
    if (url.pathname === '/') return await file(res, 'index.html');
    if (url.pathname.startsWith('/static/')) return await file(res, url.pathname.slice(1));
    say(res, 404, 'Not found.');
  } catch (e) { console.error(e); if (!res.headersSent) say(res, 500, 'Something broke.'); else res.end(); }
}).listen(process.env.PORT || 3000, () => console.log('listening on', process.env.PORT || 3000));

// Render's free plan sleeps after 15 quiet minutes, which would stop the reader. Visiting ourselves keeps it up.
if (process.env.RENDER_EXTERNAL_URL) setInterval(() => fetch(process.env.RENDER_EXTERNAL_URL + '/health').catch(() => {}), 10 * 60e3);
run().catch(e => console.error('reader stopped', e));
