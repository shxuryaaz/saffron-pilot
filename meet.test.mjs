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

test('a cited fabric row shows only if it was read this turn, and links to the sheet', () => {
  const fabric = new Map([['Main Sheet|14', { sheet: 'FABRIC', tab: 'Main Sheet', row: 14, url: 'https://docs.google.com/x', cells: { 'STYLE NO': 'OB1', 'Fabric Status': 'PENDING', 'Pending Quantity': '-20' } }]]);
  const { sources } = window.SaffronMeet._.finish('Short [1][2]\nSOURCES\n[1] fabric | Main Sheet | 14\n[2] fabric | Main Sheet | 99', { mails: new Map(), fabric });
  assert.equal(sources[0].kind, 'FABRIC · Main Sheet');
  assert.match(sources[0].label, /Row 14: OB1 · PENDING · pending -20/);
  assert.equal(sources[1].kind, 'Row not found');
});
