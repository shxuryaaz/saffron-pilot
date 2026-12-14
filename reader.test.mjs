import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage } from './reader.mjs';

const b64 = s => Buffer.from(s).toString('base64url');
test('a mail is stored with its own Message-ID, plain text first, attachments listed', () => {
  const m = { id: 'g1', threadId: 't1', internalDate: '1765700000000', labelIds: ['INBOX'], snippet: 'snip', payload: {
    headers: [{ name: 'Message-ID', value: ' <abc@x> ' }, { name: 'From', value: 'Buyer <b@x.com>' }, { name: 'Subject', value: 'Style 1234 lab dip' }],
    mimeType: 'multipart/mixed', parts: [
      { mimeType: 'multipart/alternative', parts: [
        { mimeType: 'text/plain', body: { data: b64('Lab dip  approved.\r\n\r\n\r\nThanks') } },
        { mimeType: 'text/html', body: { data: b64('<p>ignored</p>') } }] },
      { mimeType: 'application/pdf', filename: 'tech pack.pdf', body: { size: 900, attachmentId: 'a1' } }] } };
  const r = parseMessage(m, 'me@x.com');
  assert.equal(r.message_id, '<abc@x>');
  assert.equal(r.body, 'Lab dip approved.\nThanks');
  assert.deepEqual(r.files, [{ name: 'tech pack.pdf', type: 'application/pdf', size: 900, id: 'a1' }]);
  assert.equal(r.sent_at.getTime(), 1765700000000);
});
test('html-only mail loses its tags; no Message-ID falls back to the mailbox and Gmail id', () => {
  const m = { id: 'g2', threadId: 't2', internalDate: '0', payload: { headers: [], mimeType: 'text/html',
    body: { data: b64('<style>x{}</style><div>Fabric &amp; trims</div><br>in house') } } };
  const r = parseMessage(m, 'me@x.com');
  assert.equal(r.body, 'Fabric & trims\nin house');
  assert.equal(r.message_id, 'gmail:me@x.com:g2');
});

import { rowsOf } from './reader.mjs';
test('sheet rows keep their row number, skip blank rows, and take the style from above when left blank', () => {
  const rows = rowsOf([
    ['File No.', 'STYLE NO', 'Del Date', 'Fabric Name', 'Fabric Status'],
    ['F-1', 'OB 123456', '1-Oct', 'Terry', 'PENDING'],
    ['', '', '', 'Rib', 'COMPLETE'],
    [],
    ['F-2', 'OB999999', '5-Oct', 'Jersey', ''],
  ]);
  assert.deepEqual(rows.map(r => [r.row, r.style, r.cells['Del Date'], r.cells['Fabric Name']]),
    [[2, 'OB123456', '1-Oct', 'Terry'], [3, 'OB123456', '1-Oct', 'Rib'], [5, 'OB999999', '5-Oct', 'Jersey']]);
  assert.equal(rows[2].cells['Fabric Status'], undefined);
  assert.match(rows[1].text, /STYLE NO: OB 123456; Del Date: 1-Oct; Fabric Name: Rib; Fabric Status: COMPLETE/);
});
