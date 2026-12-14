import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
globalThis.window = globalThis;
createRequire(import.meta.url)('./static/meet.js');
window.SaffronPack = { notes: [] };

test('a mail id filed under "order" shows the mail; a real order and a miss stay as they are', () => {
  const mails = new Map([['m1', { subject: 'BOM b15', from: 'Buyer <b@x.com>', date: '12 Dec 2026', thread: 't1' }]]);
  const board = { orders: [{ id: 'o1', name: 'Style 1', stage: 'Sampling' }] };
  const { sources } = window.SaffronMeet._.finish('Yes [1][2][3]\nSOURCES\n[1] order | m1\n[2] order | o1\n[3] order | nope', { mails, board, email: 'me@x.com' });
  assert.deepEqual(sources.map(s => s.kind), ['Gmail', 'Orders', 'Order not found']);
  assert.match(sources[0].url, /#all\/t1$/);
});
