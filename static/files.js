// Saffron, the meeting copy: files dropped on the page. A sheet (Excel, CSV)
// is read here in the browser and goes to the model as rows, each with its row
// number, so an answer can point at a row and the page can check the row is
// there. A PDF is handed to OpenAI once and pointed at after: the model reads
// each page's words and pictures, and an answer names the page.
//
// Files last for this visit. A PDF handed to OpenAI is removed from there when
// its chip is closed, and by itself after a day.
//
// Check: node api/scripts/slack_bridge/files_check.mjs
(root => {
  'use strict';
  const meet = () => root.SaffronMeet;
  const LIMIT = { files: 6, bytes: 32 * 1024 * 1024, rows: 3000, chars: 240000, cell: 90 };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const list = [];
  let count = 0;

  // The Excel reader is a big file: fetched only when a sheet is dropped.
  const reader = () => new Promise((done, fail) => {
    if (root.XLSX) return done(root.XLSX);
    const s = document.createElement('script');
    s.src = '/static/xlsx.full.min.js';
    s.onload = () => done(root.XLSX); s.onerror = () => fail(new Error('The sheet reader did not load. Check the internet and drop the file again.'));
    document.head.appendChild(s);
  });

  // One cell as a person reads it. A date is written out as "5 Nov 2026" from
  // the day Excel stores, so 5/11 and 11/5 cannot be mixed up.
  function cellText(X, c) {
    if (!c || c.v == null) return '';
    if (c.t === 'n' && c.z && X.SSF.is_date(c.z)) {
      const d = X.SSF.parse_date_code(c.v);
      if (d && d.y > 1900) return `${d.d} ${MON[d.m - 1]} ${d.y}` + (d.H || d.M ? ` ${String(d.H).padStart(2, '0')}:${String(d.M).padStart(2, '0')}` : '');
    }
    return String(c.w != null ? c.w : c.v).replace(/\s+/g, ' ').trim().slice(0, LIMIT.cell);
  }
  // A workbook as sheets of rows: [{ name, rows: Map(row number -> cells), text, cut }]
  function sheetsOf(X, data, room = LIMIT.chars) {
    const book = X.read(data, { type: 'array', cellNF: true, cellText: true });
    const out = [];
    let rowsLeft = LIMIT.rows;
    for (const name of book.SheetNames) {
      const ws = book.Sheets[name];
      if (!ws || !ws['!ref']) continue;
      const range = X.utils.decode_range(ws['!ref']), rows = new Map(), lines = [];
      let cut = false;
      for (let r = range.s.r; r <= range.e.r; r++) {
        const cells = [];
        for (let c = range.s.c; c <= range.e.c; c++) cells.push(cellText(X, ws[X.utils.encode_cell({ r, c })]));
        while (cells.length && !cells[cells.length - 1]) cells.pop();
        if (!cells.some(Boolean)) continue;
        const line = `r${r + 1}\t${cells.join('\t')}`;
        if (rowsLeft <= 0 || room < line.length) { cut = true; break; }
        rowsLeft--; room -= line.length;
        rows.set(r + 1, cells); lines.push(line);
      }
      if (rows.size) out.push({ name, rows, text: lines.join('\n'), cut });
    }
    return out;
  }

  const isPdf = f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
  const isSheet = f => /\.(xlsx|xlsm|xlsb|xls|csv|tsv|ods)$/i.test(f.name);
  const mb = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;

  // Take one dropped file. Returns its entry; throws with a line a person can read.
  async function add(file) {
    if (list.length >= LIMIT.files) throw new Error(`At most ${LIMIT.files} files at a time. Close one first.`);
    if (file.size > LIMIT.bytes) throw new Error(`${file.name} is over 32 MB.`);
    if (isSheet(file)) {
      const X = await reader();
      let sheets;
      try { sheets = sheetsOf(X, new Uint8Array(await file.arrayBuffer()), LIMIT.chars - list.reduce((n, f) => n + (f.chars || 0), 0)); }
      catch (e) { throw new Error(`${file.name} could not be read as a sheet.`); }
      if (!sheets.length) throw new Error(`${file.name} has no rows in it.`);
      const rows = sheets.reduce((n, s) => n + s.rows.size, 0);
      const entry = { n: ++count, kind: 'sheet', name: file.name, sheets, chars: sheets.reduce((n, s) => n + s.text.length, 0),
                      note: `${rows.toLocaleString('en-IN')} row${rows === 1 ? '' : 's'}${sheets.length > 1 ? ` in ${sheets.length} sheets` : ''}${sheets.some(s => s.cut) ? ', first part only' : ''}` };
      list.push(entry);
      return entry;
    }
    if (isPdf(file)) {
      const key = meet().settings().key;
      if (!key) throw new Error(meet().settings().served ? 'Enter this link’s access code in Settings first.' : 'Paste your OpenAI key in Settings first.');
      if (meet().settings().served && file.size > 4e6) throw new Error(`${file.name} is over 4 MB, too big for this link. Drop a smaller PDF, or the Excel sheet.`);
      const form = new FormData();
      form.append('purpose', 'user_data');
      form.append('expires_after[anchor]', 'created_at');
      form.append('expires_after[seconds]', '86400');
      form.append('file', file, file.name);
      let res;
      try { res = await meet().openai('files', { method: 'POST', body: form }, key); }
      catch (e) { throw new Error('Could not reach OpenAI to hand over the PDF. Check the internet.'); }
      if (!res.ok) {
        let said = '';
        try { said = (await res.json()).error.message; } catch (e) { /* no words came with it */ }
        throw new Error(res.status === 401 ? 'OpenAI refused the key. Open Settings and paste it again.' : `OpenAI did not take ${file.name} (${res.status}). ${said}`.trim());
      }
      const entry = { n: ++count, kind: 'pdf', name: file.name, id: (await res.json()).id, url: URL.createObjectURL(file), note: mb(file.size) };
      list.push(entry);
      return entry;
    }
    throw new Error(`${file.name}: drop an Excel or CSV sheet, or a PDF.`);
  }
  function remove(n) {
    const i = list.findIndex(f => f.n === n);
    if (i < 0) return;
    const [f] = list.splice(i, 1);
    if (f.kind !== 'pdf') return;
    URL.revokeObjectURL(f.url);
    meet().openai(`files/${f.id}`, { method: 'DELETE' }).catch(() => { /* it leaves by itself in a day */ });
  }

  root.SaffronFiles = { LIMIT, list, add, remove, isPdf, isSheet, _: { sheetsOf, cellText } };
})(typeof window !== 'undefined' ? window : globalThis);
