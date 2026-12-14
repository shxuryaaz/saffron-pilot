// Saffron web interface: topics in the sidebar, the orb on the stage, answers
// on the right. You sign in with a code Saffron sends you in Slack; after that
// the page does what the Slack bot does: questions with files, follow-ups,
// rating, teaching (`learn: ...`), and for management "view as" and the Monday
// review. Talks to webui.py. No libraries.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const KEY = 'saffron.topics.v2';
  const MAX_FILES = 5, MAX_FILE_BYTES = 20e6;   // the server's limits (webui.py, attachments.py)
  const SEARCHING = 'Searching mail, Drive, Slack and Zoho';
  // The public demo copy (demo_site.py builds it): the same page with nothing
  // behind it. No server, no people, no real questions: only the scripted ones.
  const ONLY_DEMO = document.documentElement.hasAttribute('data-demo-only');
  // The meeting copy (demo_site.py --meet): no server either, but real. You
  // paste a meeting's transcript, connect Gmail, and the questions go to
  // OpenAI under your own key (meet.js). Nothing scripted, no sign-in.
  const MEET = document.documentElement.hasAttribute('data-meet');
  const meet = window.SaffronMeet, pack = window.SaffronPack;
  // A pack may switch on the orders board and dropped files.
  const ORDERS = MEET && pack && pack.orders, orders = window.SaffronOrders, dropped = window.SaffronFiles;
  const MEETING_KEY = 'saffron.meet.transcript';

  // me: who is signed in. people: for "view as", management only. files:
  // waiting to go with the next question.
  const state = { me: null, people: [], topics: [], current: null, busy: false, files: [], meeting: '', board: null, bv: { mode: '' } };

  // Scripted questions for showing Saffron to someone. The companies are made
  // up and three of the sources (Salesforce, HubSpot, WhatsApp) are ones
  // Saffron does not read yet, so they never touch the server. Nothing on the
  // page marks them as a demo (the user's call, 21 Nov 2026): say so out loud
  // when showing it.
  const DEMO = {
    think: 10000,   // ms the orb searches before each scripted answer starts
    bass: 9,        // dB added below about 200 Hz when a clip plays; tune on voice/pick.html
    // The meeting brief the second scripted question opens. Made-up, like the rest.
    brief: {
      title: 'Meeting brief',
      about: 'Halden Freight',
      size: '45 seats \u00b7 INR 32,40,000 a year',
      when: 'Thursday 26 November, 11:00 am',
      who: 'Their head of operations and finance controller \u00b7 our business development lead and you',
      parts: [
        ['Where it stands', ['Quiet since 6 November, the day after the quote rose from INR 5,500 to INR 6,000 a seat a month.', 'Still marked Negotiation. Close date 30 November.', 'The site visit proposed for 12 November was never confirmed.']],
        ['What they want', ['A private cabin for the operations team.', 'A price their finance controller will sign off.']],
        ['What you can offer', ['INR 5,750 a seat with a 12-month lock-in. No further approval needed.', 'It keeps the cabin and halves the increase, to INR 1,35,000 a year.']],
        ['Open with', ['\u201cWe heard you on the price. Here is what we can do today.\u201d']],
        ['Watch for', ['A push to decide after 30 November. Ask for a date before you leave the room.']],
      ],
      from: 'Prepared by Saffron from Salesforce, Gmail, the pricing sheet and WhatsApp',
    },
    steps: [{
      q: 'Which deals close this month, and where does each one stand?',
      wait: 'Searching Salesforce, HubSpot, mail and Slack',
      voice: '/static/voice/demo-1.wav',   // words in demo_voice.py
      answer: `Three deals are due to close this month, worth INR 1.38 crore a year together.

- *Quorvane Labs* (120 seats, INR 66,00,000 a year) is at contract. Their counsel sent the agreement back on 18 Nov with two changes to the notice clause [1][3].
- *Asterlane Health* (60 seats, INR 39,60,000 a year) is waiting on a revised quote. They asked for a 9-month lock-in instead of 12 [2][4].
- *Halden Freight* (45 seats, INR 32,40,000 a year) has gone quiet. Their last reply was on 6 Nov and the site visit was never confirmed [1][5][6].

Halden Freight is the one at risk: no reply in 15 days against a close date of 30 Nov [1].`,
      sources: [
        { label: 'Open opportunities closing in November', kind: 'Salesforce' },
        { label: 'Asterlane Health: quote request and call notes', kind: 'HubSpot' },
        { label: 'Re: Quorvane Labs agreement, notice clause', kind: 'Gmail' },
        { label: 'Pricing sheet, 60-seat band', kind: 'Excel' },
        { label: '#business-development: Halden Freight follow-up', kind: 'Slack' },
        { label: 'Halden Freight site visit group', kind: 'WhatsApp' },
      ],
    }, {
      q: "I have a meeting with them. Show me the brief.",
      hear: /\bbrief|\bmeeting/i,          // said any way round, it is this one
      wait: 'Putting the brief together',
      think: 6000,
      voice: '/static/voice/demo-2.wav',
      show: 'brief',                        // the document opens on the page
      answer: `Here is your brief for the Halden Freight meeting.

- *Thursday 26 Nov, 11:00 am*, with their head of operations and their finance controller [1].
- They went quiet after the quote rose to INR 6,000 a seat [2][3].
- One offer is ready to make: *INR 5,750* a seat with a 12-month lock-in [3].

Say *approve it* when you are happy with it.`,
      sources: [
        { label: 'Halden Freight: opportunity and contacts', kind: 'Salesforce' },
        { label: 'Re: Halden Freight revised quote', kind: 'Gmail' },
        { label: 'Pricing sheet, approval bands', kind: 'Excel' },
        { label: 'Halden Freight site visit group', kind: 'WhatsApp' },
      ],
    }, {
      q: 'Approve it.',
      hear: /\bapprov|\blooks good|\bgo ahead/i,
      wait: 'Approving',
      think: 1200,
      voice: '/static/voice/demo-3.wav',
      show: 'approved',                     // the document is stamped, then put away
      answer: `Approved. Good luck with the meeting.

Let me know if you want me to prepare for Ralph and Company as well.`,
      sources: [],
    }],
  };
  const orb = window.SaffronOrb
    ? window.SaffronOrb.create($('orb'), { ink: '#0A0A0A', glint: '#FF3B30', radius: 0.3 })
    : { setState() {}, setSources() {}, setLevel() {} };  // the page still works if the orb script failed

  // ---- text to safe HTML -------------------------------------------------
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const LINK = /(<https?:\/\/[^|>\s]+\|[^\n]*>)/;
  // One line of Slack-style text: <url|label> links, *bold*, [1] citations.
  const inline = s => s.split(LINK).map(part => {
    const m = part.match(/^<(https?:\/\/[^|>\s]+)\|([^\n]*)>$/);
    if (m) return `<a href="${esc(m[1])}" target="_blank" rel="noopener">${esc(m[2])}</a>`;
    return esc(part)
      .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
      .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_, ns) =>
        ns.split(',').map(n => `<span class="cite" data-n="${n.trim()}">${n.trim()}</span>`).join(''));
  }).join('');
  // Paragraphs, bullet lists, and warning blocks (the bridge starts those with a warning sign).
  const blocks = text => text.split(/\n{2,}/).map(block => {
    if (/^⚠/.test(block)) {
      return `<div class="note">${block.replace(/^⚠️?\s*/, '').split('\n').map(inline).join('<br>')}</div>`;
    }
    let html = '', list = [], para = [];
    const endList = () => { if (list.length) html += `<ul>${list.map(l => `<li>${inline(l)}</li>`).join('')}</ul>`; list = []; };
    const endPara = () => { if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; };
    for (const line of block.split('\n')) {
      const m = line.match(/^\s*(?:[-•]|\d+\.)\s+(.*)$/);
      if (m) { endPara(); list.push(m[1]); } else { endList(); para.push(line); }
    }
    endList(); endPara();
    return html;
  }).join('');
  const kindOf = s => s.kind ? s.kind
    : s.url ? 'File'
    : /^email: /.test(s.label) ? 'Mail'
    : /^#/.test(s.label) ? 'Slack'
    : /^WhatsApp: /.test(s.label) ? 'WhatsApp'
    : /^earlier answer: /.test(s.label) ? 'Earlier answer'
    : /^attached: /.test(s.label) ? 'This topic'
    : 'Record';
  const sourceRow = s => {
    const label = esc(s.label.replace(/^(email|WhatsApp|earlier answer|attached): /, ''));
    const body = s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${label}</a>`
      : s.order ? `<a href="#" data-order="${esc(s.order)}">${label}</a>` : `<span>${label}</span>`;
    return `<li>${body}<span class="kind">${esc(kindOf(s))}</span></li>`;
  };

  // ---- history ------------------------------------------------------------
  // The sidebar's topics, kept in this browser per person. Off by default: a
  // reload clears the sidebar unless the person switches it on. (The server
  // keeps its own record of your questions either way, as it does for Slack.)
  const key = () => KEY + ':' + (state.me ? state.me.id : '');
  const store = {
    get on() { try { return localStorage.getItem(key()) !== null; } catch (e) { return false; } },
    load() { try { return JSON.parse(localStorage.getItem(key())) || []; } catch (e) { return []; } },
    save() {
      if (!$('keep').checked) return;
      const done = state.topics.map(t => ({ ...t, items: t.items.filter(i => !i.pending) })).filter(t => t.items.length);
      try { localStorage.setItem(key(), JSON.stringify(done)); } catch (e) { /* storage full or blocked */ }
    },
    drop() { try { localStorage.removeItem(key()); } catch (e) { /* nothing to drop */ } },
  };

  // ---- drawing ------------------------------------------------------------
  const topic = () => state.topics.find(t => t.id === state.current) || null;
  const person = id => state.people.find(p => p.id === id) || { name: 'someone', sees: '', blocked: false };
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
  // Who a manager is asking as, or '' for themselves (everyone else, always).
  const viewAs = () => (state.me && state.me.admin && $('who').value) || '';
  const CLIP = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 7.5 8 12.6a3 3 0 0 1-4.3-4.3l5.4-5.4a2 2 0 0 1 2.9 2.9L6.7 11a1 1 0 0 1-1.5-1.4L9.8 5"/></svg>';
  const THUMB = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 7 8 2.5c1 0 1.7.8 1.5 1.8L9.2 6h3a1.3 1.3 0 0 1 1.3 1.6l-1 4.4a1.3 1.3 0 0 1-1.3 1H5.5zM5.5 7H3v6h2.5"/></svg>';

  function drawSide() {
    $('topics').innerHTML = state.topics.map(t => `
      <button class="topic${t.id === state.current ? ' on' : ''}" data-id="${esc(t.id)}" type="button">
        <b>${esc(t.items[0].q)}</b>
        <span>${t.items.length === 1 ? '1 question' : t.items.length + ' questions'}${t.as ? ' · as ' + esc(person(t.as).name) : ''}</span>
      </button>`).join('');
    $('clear').hidden = !state.topics.length;
    const me = state.me, admin = !!(me && me.admin);
    $('me').innerHTML = me ? `<b>${esc(me.name)}</b><span>${esc(cap(me.sees))}</span>` : '';
    $('viewas').hidden = $('review').hidden = !admin;
    const p = person(viewAs());
    $('sees').textContent = viewAs() ? cap(p.sees) + ' \u00b7 not recorded' : '';
    $('sees').classList.toggle('blocked', !!viewAs() && p.blocked);
    $('fine').textContent = (ORDERS && meet.settings().served ? 'Mail, files and questions go to the model through this link. '
        : ORDERS ? 'Your key stays in this browser. Mail, files and questions go to OpenAI under your key. '
        : MEET ? 'Your key and the meeting stay in this browser. Questions go to OpenAI under your key. '
        : 'Runs on this Mac only. Your questions are recorded as yours, the same as in Slack. ')
      + ($('keep').checked ? 'This list is kept in this browser until you clear it.' : 'This list clears on a reload.');
  }

  function drawItem(i, n) {
    // Every question after a topic's first is read with the earlier ones.
    const meta = [n ? 'Follow-up' : '', i.as ? `as ${esc(person(i.as).name)}` : '', i.pending ? '' : `${Number(i.secs) || 0}s`]
      .filter(Boolean).join(' \u00b7 ');
    const files = (i.files || []).length ? `<ul class="files">${i.files.map(f => `<li>${CLIP}<span>${esc(f)}</span></li>`).join('')}</ul>` : '';
    // The bot opens some messages with a sign (lock, note, brain); the page has its own styling for those.
    const plain = (i.answer || '').replace(/^(?:\u{1F512}|\u{1F4DD}|\u{1F9E0})\s*/u, '');
    let body;
    if (i.pending) {
      body = i.live ? `<div class="answer streaming">${blocks(i.live)}</div>` : `<p class="wait">${i.wait || SEARCHING}…</p>`;
    } else if (i.taught && !i.blocked) {
      body = `<div class="taught"><div>${blocks(plain)}</div></div>`;
    } else if (i.blocked || (!i.sources.length && !i.demo)) {
      body = `<div class="denied">${blocks(plain)}</div>`;
    } else {
      body = `<div class="answer">${blocks(i.answer)}</div>` + (i.sources.length ? `<ol class="sources">${i.sources.map(sourceRow).join('')}</ol>` : '');
      // A recorded answer can be rated once, as with the two buttons in Slack.
      if (i.thanks) body += `<p class="thanks">${esc(i.thanks)}</p>`;
      else if (i.rate) body += `<div class="rate" data-ts="${esc(i.rate)}"><button type="button" data-v="up">${THUMB}Good answer</button><button type="button" data-v="down">Wrong or missing</button></div>`;
    }
    return `<article class="qa"><h2>${esc(i.q)}</h2>${files}<p class="meta">${meta}</p>${body}</article>`;
  }

  function drawFiles() {
    $('files').innerHTML = state.files.map((f, n) =>
      `<li>${CLIP}<span>${esc(f.name)}</span><button type="button" data-n="${n}" aria-label="Remove ${esc(f.name)}">\u00d7</button></li>`).join('');
  }
  // Read the chosen files into memory; they go with the next question.
  function addFiles(list) {
    for (const file of list) {
      if (state.files.length >= MAX_FILES) { say(`At most ${MAX_FILES} files a question.`); break; }
      if (file.size > MAX_FILE_BYTES) { say(`${file.name} is over 20 MB.`); continue; }
      const reader = new FileReader();
      reader.onload = () => {
        state.files.push({ name: file.name, type: file.type, data: String(reader.result).split(',')[1] || '' });
        drawFiles();
      };
      reader.readAsDataURL(file);
    }
    $('q').focus();
  }
  // A short note in the status line that clears itself.
  function say(text) {
    setPhase('idle', text);
    setTimeout(() => { if (!state.busy && $('status').textContent === text) rest(); }, 5000);
  }

  function drawThread({ keepScroll = false, still = false } = {}) {
    const t = topic(), el = $('thread');
    document.body.classList.toggle('open', !!t);
    document.body.classList.toggle('asked', !!t);
    $('q').placeholder = t ? 'Ask a follow-up, or start a new topic' : 'Ask a question';
    if (!t) { el.innerHTML = ''; return; }
    const last = el.lastElementChild;
    if (keepScroll && !still && last && el.children.length === t.items.length) {
      // Only the newest answer changes while it streams: redraw that one, so
      // the earlier ones do not replay their entrance.
      last.outerHTML = drawItem(t.items[t.items.length - 1], t.items.length - 1);
      el.lastElementChild.style.animation = 'none';
    } else {
      const at = el.scrollTop;
      el.innerHTML = t.items.map(drawItem).join('');
      // A change inside an answer (a rating): nothing arrives, nothing moves.
      if (still) { [...el.children].forEach(c => { c.style.animation = 'none'; }); el.scrollTop = at; return; }
    }
    el.scrollTop = el.scrollHeight;
  }

  function setPhase(phase, text) {
    document.body.classList.toggle('thinking', phase === 'thinking');
    $('live').hidden = phase === 'idle' || phase === 'listening';
    $('status').textContent = text || '';
    $('status').classList.toggle('on', !!text);
  }

  // Source labels sit round the orb while it searches.
  function placeFeeds() {
    const c = $('orb'), w = c.clientWidth, h = c.clientHeight;
    const r = 0.3 * Math.min(w, h);
    // Five logos each side of the orb on a shallow arc: [angle in degrees,
    // distance in orb radii], left side top to bottom, then right side.
    const spots = [[220, 2.05], [200, 2.3], [180, 2.45], [160, 2.3], [140, 2.05],
                   [-40, 2.05], [-20, 2.3], [0, 2.45], [20, 2.3], [40, 2.05]];
    const points = [];
    // Too narrow a stage and the logos would sit on top of the orb: leave
    // them out, and the streams come in from the edges instead.
    $('feeds').hidden = w < 640;
    if ($('feeds').hidden) { orb.setSources([]); return; }
    [...$('feeds').children].forEach((li, n) => {
      const a = spots[n][0] * Math.PI / 180;
      const dist = Math.min(spots[n][1] * r, (w / 2 - 70) / Math.abs(Math.cos(a)));
      const x = w / 2 + Math.cos(a) * dist, y = h / 2 + Math.sin(a) * dist;
      li.style.left = x + 'px';
      li.style.top = (c.offsetTop + y) + 'px';
      li.style.transitionDelay = (n % 5) * 0.08 + 's';
      // The orb's streams start where the lit logos sit, so each one flows
      // out of its logo: the connected ones, or the demo's set while it runs.
      if (li.hasAttribute(document.body.classList.contains('demo') ? 'data-demo' : 'data-on')) points.push({ x, y });
    });
    orb.setSources(points);
  }

  // ---- asking -------------------------------------------------------------
  async function ask(question) {
    question = question.trim();
    if (MEET) return askMeet(question);
    const files = state.files;
    if ((!question && !files.length) || state.busy) return;
    // A scripted demo question runs its scripted answer, typed or spoken:
    // there are no buttons for them (the user's call, 21 Nov 2026).
    const scripted = files.length ? -1 : matchDemo(question);
    if (scripted >= 0) { $('q').value = ''; grow(); return runDemo(scripted); }
    if (ONLY_DEMO) {
      // Nothing is behind the public copy, so anything else gets a plain note.
      $('q').value = ''; grow();
      let d = topic();
      if (!d) { d = { id: crypto.randomUUID(), as: '', items: [], demo: true }; state.topics.unshift(d); state.current = d.id; }
      d.items.push({ q: question, as: '', pending: false, blocked: true, sources: [], secs: 0,
        answer: 'This demo only answers its sample questions.' });
      orb.setState('blocked');
      drawSide(); drawThread();
      return;
    }
    const as = viewAs();
    let t = topic();
    // A topic is one person's: asking as someone else starts a new one.
    if (!t || (t.as || '') !== as) {
      t = { id: crypto.randomUUID(), as, items: [] };
      state.topics.unshift(t);
      state.current = t.id;
    }
    const item = { q: question || files.map(f => f.name).join(', '), as, pending: true, live: '', files: files.map(f => f.name) };
    t.items.push(item);
    state.busy = true;
    state.files = []; drawFiles();
    $('go').disabled = true;
    $('q').value = ''; grow();
    drawSide(); drawThread();
    orb.setState('thinking');

    const t0 = Date.now();
    let stage = 'thinking', done = false;
    const LABEL = { writing: 'Writing', queued: 'Waiting for another question to finish', learning: 'Saving the note' };
    const tick = () => setPhase(stage === 'writing' ? 'writing' : 'thinking', `${LABEL[stage] || SEARCHING} · ${Math.round((Date.now() - t0) / 1000)}s`);
    const where = `id=${t.id}${as ? '&as=' + encodeURIComponent(as) : ''}`;
    tick();
    const clock = setInterval(tick, 1000);
    const poll = setInterval(async () => {
      try {
        const live = await (await fetch('/poll?' + where)).json();
        if (done) return;  // a slow poll must not overwrite the final answer
        if (live.stage !== 'writing' && live.stage !== stage) { stage = live.stage; tick(); }
        if (live.stage === 'writing' && live.text && live.text !== item.live) {
          if (stage !== 'writing') { stage = 'writing'; orb.setState('writing'); tick(); }
          item.live = live.text;
          if (state.current === t.id) drawThread({ keepScroll: true });
        }
      } catch (e) { /* the final request reports real failures */ }
    }, 400);

    try {
      const r = await fetch('/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: t.id, question, as, files }),
      });
      if (!r.ok) throw Object.assign(new Error((await r.text()).slice(0, 200) || r.statusText), { status: r.status });
      Object.assign(item, await r.json(), { pending: false, live: '' });
    } catch (e) {
      // The server's own words when it refused; otherwise it did not answer at all.
      const said = e.status === 401 ? 'You have been signed out. Sign in again and ask once more.'
        : e.status ? e.message : 'Could not reach Saffron. The bot may be restarting; try again in a minute.';
      Object.assign(item, { pending: false, live: '', blocked: true, sources: [], secs: Math.round((Date.now() - t0) / 1000), answer: said });
      if (e.status === 401) { state.me = null; showDoor(); }
    }
    done = true;
    clearInterval(clock); clearInterval(poll);
    state.busy = false;
    $('go').disabled = false;
    orb.setState(item.blocked || !(item.sources.length || item.taught) ? 'blocked' : 'done');
    rest();
    store.save();
    drawSide();
    if (state.current === t.id) drawThread({ keepScroll: true });
    $('q').focus();
  }

  // One of the two buttons under an answer.
  async function rate(ts, value) {
    const t = topic(), item = t && t.items.find(i => i.rate === ts);
    if (!item || item.thanks) return;
    try {
      const r = await fetch('/rate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: t.id, ts, value }),
      });
      item.thanks = r.ok ? (await r.json()).text : 'The rating was not saved. Try again in a minute.';
      if (!r.ok) setTimeout(() => { item.thanks = ''; if (state.current === t.id) drawThread({ keepScroll: true, still: true }); }, 4000);
    } catch (e) { return say('Could not reach Saffron. The rating was not saved.'); }
    store.save();
    if (state.current === t.id) drawThread({ keepScroll: true, still: true });
  }

  // How loud the sound reaching `ear` is right now, 0..1. `gain` suits the
  // source: a microphone is quiet, a played clip is not.
  const loudness = (ear, wave, gain) => {
    ear.getFloatTimeDomainData(wave);
    let sum = 0;
    for (let n = 0; n < wave.length; n++) sum += wave[n] * wave[n];
    return Math.min(1, Math.max(0, (Math.sqrt(sum / wave.length) - 0.012) * gain));
  };

  // Play a voice clip with the orb moving to it. Settles when the clip ends,
  // or straight away if it cannot play.
  let speaker = null;
  function speak(url) {
    return new Promise(done => {
      const clip = new Audio(url);
      let frame = 0;
      const end = () => { cancelAnimationFrame(frame); orb.setLevel(0); done(); };
      clip.addEventListener('ended', end);
      clip.addEventListener('error', end);
      try {
        speaker = speaker || new AudioContext();
        speaker.resume();
        const ear = speaker.createAnalyser(), wave = new Float32Array(1024);
        ear.fftSize = 1024;
        // More weight in the low end, then a little headroom so it does not clip.
        const bass = speaker.createBiquadFilter(), trim = speaker.createGain();
        bass.type = 'lowshelf'; bass.frequency.value = 200; bass.gain.value = DEMO.bass;
        trim.gain.value = 0.8;
        speaker.createMediaElementSource(clip).connect(bass).connect(trim).connect(ear);
        ear.connect(speaker.destination);
        const hear = () => { orb.setLevel(loudness(ear, wave, 4.5)); frame = requestAnimationFrame(hear); };
        frame = requestAnimationFrame(hear);
      } catch (e) { /* it still plays, the orb just does not move to it */ }
      clip.play().catch(end);
    });
  }

  // The meeting brief: a sheet of paper that rises over the orb, its lines
  // arriving one after another; a stamp when it is approved; then put away.
  function openSheet(b = DEMO.brief) {
    const el = $('sheet');
    let n = 0;
    // --n is each line's place in the queue; the stylesheet turns it into a delay.
    const line = html => html.replace(/^<(\w+)/, (m, tag) => `<${tag} style="--n:${n++}"`);
    el.innerHTML = [
      line(`<p class="kicker">${esc(b.title)}</p>`),
      line(`<h2>${esc(b.about)}</h2>`),
      b.size && line(`<p class="size">${esc(b.size)}</p>`),
      b.lead && line(`<p class="lead">${esc(b.lead)}</p>`),
      b.when && line(`<p class="facts"><b>${esc(b.when)}</b><br>${esc(b.who || '')}</p>`),
      // Today's list comes as people with rows (orders.today); every other sheet as headed lists.
      ...(b.people ? [...b.people.map(p => [p.who, p.items]), ...(b.chase.length ? [['Chase the buyer for', b.chase]] : [])]
          .map(([head, rows]) => line(`<section class="who"><h3>${esc(head)}<span>${rows.length}</span></h3>${rows.map(r =>
            `<button type="button" class="todo" data-order="${esc(r.id)}"><span><b>${esc(r.what.charAt(0).toUpperCase() + r.what.slice(1))}</b><small>${esc(r.order)}</small></span><em${r.old ? ' class="old"' : ''}>${esc(r.tag)}</em></button>`).join('')}</section>`))
        : b.parts.map(([head, items]) => line(`<section><h3>${esc(head)}</h3><ul>${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul></section>`))),
      line(`<p class="from">${esc(b.from)}</p>`),
      b.copy && line('<button type="button" class="copy">Copy the list</button>'),
      '<button type="button" class="shut" aria-label="Close">\u00d7</button>',
    ].filter(Boolean).join('');
    el.dataset.text = b.copy ? [`${b.title}: ${b.about}`, ...b.parts.map(([head, items]) => `\n${head}\n${items.map(i => '- ' + i).join('\n')}`), `\n${b.from}`].join('\n') : '';
    el.hidden = false;
    el.classList.remove('out');
    el.scrollTop = 0;
    document.body.classList.add('reading');
  }
  function stampSheet() {
    if ($('sheet').hidden) openSheet();
    $('sheet').insertAdjacentHTML('beforeend', '<div class="stamp">Approved</div>');
  }
  function closeSheet() {
    const el = $('sheet');
    if (el.hidden) return;
    el.classList.add('out');
    document.body.classList.remove('reading');
    setTimeout(() => { el.hidden = true; }, 600);
  }

  // The Monday review, for management: the week's questions and ratings on
  // the same sheet of paper. The same numbers go to Slack on Monday morning.
  async function openReview() {
    if (state.busy) return;
    let r;
    try {
      const got = await fetch('/review');
      if (!got.ok) throw new Error();
      r = await got.json();
    } catch (e) { return say('The review could not be loaded. Try again in a minute.'); }
    const rated = r.up + r.down, s = n => n === 1 ? '' : 's';
    openSheet({
      title: 'Monday review', about: `Week of ${r.week_of}`,
      size: `${r.asked} question${s(r.asked)} asked`,
      when: `${rated} of ${r.asked} rated`,
      who: `${r.refused} could not be answered from the library`,
      parts: [
        ['Ratings', [`Good answer: ${r.up}`, `Wrong or missing: ${r.down}`, `Not rated: ${r.unrated}`]],
        ...(r.median_s == null ? [] : [['Speed', [`Half of the answers came within ${r.median_s} seconds.`, `The slowest tenth took ${r.p90_s} seconds or more.`]]]),
        ['Rated wrong this week', r.wrong.length ? r.wrong : ['None.']],
      ],
      from: `${r.confirmed} of ${r.target} answers confirmed good so far. Saffron reuses those.`,
    });
  }

  // ---- the meeting copy ---------------------------------------------------
  // A question in the meeting copy: the same stages on the page, with meet.js
  // doing the asking. The answer streams in; a source row is a quote from the
  // meeting, a mail, or a page about the company.
  async function askMeet(question) {
    if (!question || state.busy) return;
    if (!meet.settings().key) return openSetup(needKey());
    let t = topic();
    if (!t) { t = { id: crypto.randomUUID(), as: '', items: [] }; state.topics.unshift(t); state.current = t.id; }
    const history = t.items.filter(i => !i.blocked).flatMap(i => [{ role: 'user', content: i.q }, { role: 'assistant', content: i.answer }]);
    const item = { q: question, as: '', pending: true, live: '' };
    t.items.push(item);
    state.busy = true;
    $('go').disabled = true;
    $('q').value = ''; grow();
    // Asked first, while the key press still counts as a click: Google only
    // opens its window to renew the mail pass from one.
    const mail = meet.fresh();
    const t0 = Date.now(), secs = () => Math.round((Date.now() - t0) / 1000);
    let stage = 'thinking', label = '';
    const tick = () => setPhase(stage, `${label} \u00b7 ${secs()}s`);
    const clock = setInterval(tick, 1000);
    label = item.wait = 'Starting';
    drawSide(); drawThread();
    orb.setState('thinking'); tick();
    try {
      await mail;
      lightFeeds();
      const reads = ORDERS ? [state.board && 'the orders', dropped.list.length && 'your files', state.meeting && 'the meeting', meet.gmail.on && 'your mail']
                           : [state.meeting && 'the meeting', meet.gmail.on && 'your mail', pack.company];
      label = item.wait = ['Reading', reads.filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1') || pack.company].join(' ');
      drawThread({ keepScroll: true }); tick();
      const got = await meet.answer({
        question, history, transcript: state.meeting, showSheet: openSheet,
        board: ORDERS ? state.board : null, files: ORDERS ? dropped.list.slice() : [],
        onStage(doing) { stage = 'thinking'; label = doing; orb.setState('thinking'); tick(); },
        onText(text) {
          if (stage !== 'writing') { stage = 'writing'; label = 'Writing'; orb.setState('writing'); tick(); }
          item.live = text;
          if (state.current === t.id) drawThread({ keepScroll: true });
        },
      });
      Object.assign(item, got, { pending: false, live: '', secs: secs() });
    } catch (e) {
      Object.assign(item, { pending: false, live: '', blocked: true, sources: [], secs: secs(), answer: e.message });
    }
    clearInterval(clock);
    state.busy = false;
    $('go').disabled = false;
    orb.setState(item.blocked || !item.sources.length ? 'blocked' : 'done');
    lightFeeds();
    rest();
    store.save();
    drawSide();
    if (state.current === t.id) drawThread({ keepScroll: true });
    $('q').focus();
  }

  // The pasted meeting: a chip above the question box, as an attached file has.
  const WAVE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6.5v3M5.2 4v8M8 2.5v11M10.8 5v6M13.5 6.8v2.4"/></svg>';
  function setMeeting(text, quiet) {
    state.meeting = text.trim();
    try { state.meeting ? localStorage.setItem(MEETING_KEY, state.meeting) : localStorage.removeItem(MEETING_KEY); } catch (e) { /* too long to keep: lasts this visit */ }
    const words = state.meeting ? state.meeting.split(/\s+/).length.toLocaleString('en-IN') : 0;
    drawChips();
    lightFeeds();
    if (!quiet) say(state.meeting ? `Meeting added \u00b7 ${words} words` : 'Meeting removed');
  }
  function drawChips() {
    const words = state.meeting ? state.meeting.split(/\s+/).length.toLocaleString('en-IN') : 0;
    $('files').innerHTML = (state.meeting ? `<li>${WAVE}<span>Meeting transcript \u00b7 ${words} words</span><button type="button" data-meeting aria-label="Remove the meeting">\u00d7</button></li>` : '')
      + (ORDERS ? dropped.list.map(f => `<li>${CLIP}<span>${esc(f.name)} \u00b7 ${esc(f.note)}</span><button type="button" data-n="${f.n}" aria-label="Remove ${esc(f.name)}">\u00d7</button></li>`).join('') : '');
  }
  // Files dropped on the meeting copy: a sheet is read here, a PDF is handed to OpenAI.
  async function takeFiles(list) {
    for (const file of list) {
      setPhase('thinking', `Reading ${file.name}`);
      try { const f = await dropped.add(file); drawChips(); lightFeeds(); say(`${f.name} added \u00b7 ${f.note}`); }
      catch (e) { say(e.message); }
    }
    $('q').focus();
  }
  // Which logos are live in the meeting copy: the company's pages always, the
  // recorder once a meeting is pasted, Gmail while it is connected.
  function lightFeeds() {
    if (!MEET) return;
    const on = { company: true, meeting: !!state.meeting, gmail: meet.gmail.on, sheet: ORDERS && dropped.list.some(f => f.kind === 'sheet') };
    [...$('feeds').children].forEach(li => {
      const lit = on[li.dataset.feed];
      li.toggleAttribute('data-on', !!lit);
      li.title = lit ? '' : li.dataset.feed === 'meeting' ? 'Paste a meeting to light this' : li.dataset.feed === 'gmail' ? 'Connect in Settings' : li.dataset.feed === 'sheet' ? 'Drop a sheet on the page to light this' : 'Not connected yet';
    });
    placeFeeds();
  }
  // Settings: the key, the model, Gmail. All of it stays in this browser.
  function drawSetup() {
    const g = meet.gmail;
    $('set-gmail').lastChild.textContent = !g.ready ? 'Gmail is not set up for this link yet' : g.on ? `Gmail connected \u00b7 ${g.email}` : g.email ? `Reconnect Gmail \u00b7 ${g.email}` : 'Connect Gmail';
    $('set-gmail').disabled = !g.ready;
    $('set-gmail-off').hidden = !g.email;
  }
  const needKey = () => meet.settings().served ? 'Enter this link’s access code to start.' : 'Paste your OpenAI key to start.';
  function openSetup(why) {
    if (state.busy) return;
    const s = meet.settings();
    $('set-key').value = s.key; $('set-model').value = s.model;
    // A link with its own server asks for its access code here, not an OpenAI key, and picks the model itself.
    $('setup').querySelector('label[for=set-key]').textContent = s.served ? 'Access code' : 'OpenAI key';
    $('set-key').placeholder = s.served ? '' : 'sk-...';
    for (const el of [$('set-model'), $('setup').querySelector('label[for=set-model]')]) el.hidden = s.served;
    $('setup-say').textContent = why || 'Kept in this browser only.';
    $('setup-err').textContent = '';
    drawSetup();
    document.body.classList.add('locked');
    $('setup').hidden = false;
    (!s.key ? $('set-key') : s.served ? $('set-gmail') : $('set-model')).focus();
  }
  function closeSetup() {
    if ($('setup').hidden) return;
    meet.save({ key: $('set-key').value, model: $('set-model').value || meet.MODEL });
    $('setup').hidden = true;
    document.body.classList.remove('locked');
    lightFeeds();
    $('q').focus();
  }
  // ---- the orders board ----------------------------------------------------
  // Orders read from one buyer's mail (orders.js), drawn over the orb. Every
  // date on it is a mail's own date, and every line opens that mail.
  const STAGE_AT = { 'Enquiry': 1, 'Tech pack': 2, 'Costing': 3, 'Sampling': 4, 'Sample with buyer': 5, 'Approved': 6, 'Fabric and trims': 7, 'Production': 8, 'Shipped': 9, 'Closed': 9, 'Unclear': 0 };
  const dm = ms => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const nDays = n => n === 1 ? '1 day' : `${n} days`;
  const side = who => who === 'us' ? 'us' : 'the buyer';
  const track = o => `<span class="far" aria-hidden="true">${Array.from({ length: 9 }, (_, i) => `<i${i < STAGE_AT[o.stage] ? ' class="on"' : ''}></i>`).join('')}</span>`;
  const mailLink = (o, id, text, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${esc(orders.link(state.board, o, id))}" target="_blank" rel="noopener" title="${esc((o.mails[id] || {}).subject || 'Open the mail')}">${text}</a>`;
  const waitLine = o => !o.waiting ? '<span class="wait-on none">Not waiting on anyone</span>'
    : `<span class="wait-on ${o.waiting.on}${o.waiting.on === 'us' && o.waiting.days >= 3 ? ' hot' : ''}">Waiting on ${side(o.waiting.on)} · ${o.waiting.days ? nDays(o.waiting.days) : 'since today'}</span>`;

  function cardOf(o, n) {
    const missed = o.promised.filter(p => p.open && p.late), late = o.promised.filter(p => !p.open && p.late);
    const next = o.promised.find(p => p.open && !p.late);
    const foot = [missed.length && `<b class="red">${missed.length === 1 ? `${esc(missed[0].what)}: ${nDays(missed[0].late)} overdue` : `${missed.length} promises overdue`}</b>`,
      !missed.length && next && `Next: ${esc(next.what)}, ${dm(next.due)}`,
      late.length && `${late.length === 1 ? `${esc(late[0].what)} came ${nDays(late[0].late)} late` : `${late.length} promises kept late`}`].filter(Boolean).slice(0, 2).join(' · ');
    return `<button type="button" class="card" data-order="${esc(o.id)}" style="--n:${n}">
      <span class="c-top"><span class="pill">${esc(o.stage)}</span>${track(o)}</span>
      <b class="c-name">${esc(o.name)}</b>
      <span class="c-item">${esc(o.item || o.now)}</span>
      ${waitLine(o)}
      <span class="c-what">${esc(o.waiting ? o.waiting.what : o.now)}</span>
      ${foot ? `<span class="c-foot">${foot}</span>` : ''}
    </button>`;
  }
  // The board's three lanes: who each order is waiting on. Ours first.
  const LANES = [['us', 'Waiting on us'], ['them', 'Waiting on the buyer'], ['', 'Moving']];
  function lanesHtml(os) {
    let n = 0;
    return LANES.map(([on, title]) => {
      const list = os.filter(o => (o.waiting ? o.waiting.on : '') === on);
      return `<div class="lane ${on || 'free'}"><h3><i></i>${title}<span>${list.length}</span></h3><div class="cards">${list.map(o => cardOf(o, n++)).join('') || '<p class="dim">None</p>'}</div></div>`;
    }).join('');
  }
  const figure = (n, label, cls = '') => `<div class="fig${cls}"><b>${n}</b><span>${label}</span></div>`;
  function boardHtml(b, reading) {
    const os = b.orders, us = os.filter(o => o.waiting && o.waiting.on === 'us'), them = os.filter(o => o.waiting && o.waiting.on === 'them');
    const missed = os.reduce((n, o) => n + o.promised.filter(p => p.open && p.late).length, 0);
    const longest = us.reduce((n, o) => Math.max(n, o.waiting.days), 0);
    return `<header class="b-head">
        <div><p class="kicker">Orders from the mail</p><h2>${esc(b.who)}</h2>
          <p class="b-sub">${reading ? esc(state.bv.step || 'Reading') + '…' : `${b.threads} threads from the last ${orders.WINDOW.read} days · ${esc(b.email)} · read ${dm(b.read)}, ${new Date(b.read).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}</p></div>
        <div class="b-acts">${reading ? '' : '<button type="button" class="new" data-act="today">Today’s list</button><button type="button" class="ghost" data-act="pick">Another buyer</button><button type="button" class="ghost" data-act="again">Read again</button>'}
          <button type="button" class="shut" data-act="close" aria-label="Close">×</button></div>
      </header>
      <div class="figs">${figure(os.length, os.length === 1 ? 'order' : 'orders')}${figure(us.length, 'waiting on us', us.length ? ' red' : '')}${figure(them.length, 'waiting on the buyer')}${figure(longest, longest === 1 ? 'day, our longest wait' : 'days, our longest wait')}${figure(missed, missed === 1 ? 'promise overdue' : 'promises overdue', missed ? ' red' : '')}</div>
      <div class="lanes">${lanesHtml(os)}</div>
      ${b.missed && !reading ? `<p class="b-note">${b.missed} order${b.missed === 1 ? '' : 's'} could not be read. Read again to retry.</p>` : ''}
      <p class="b-note">Every date here is the date of a mail. Open any line to see the mail it came from.</p>`;
  }
  function orderHtml(o) {
    const w = o.waiting;
    const proms = o.promised.map(p => `<tr>
        <td><b>${esc(p.what)}</b>${mailLink(o, p.mail, `“${esc(p.words)}”`, 'said')}<span class="by">${p.by === 'us' ? 'We said it' : 'The buyer said it'}, ${dm(p.made)}</span></td>
        <td>${dm(p.due)}</td>
        <td>${p.open ? '<span class="dim">Not yet</span>' : mailLink(o, p.doneMail, dm(p.done))}</td>
        <td class="${p.late ? 'red' : 'dim'}">${p.late ? `${nDays(p.late)} ${p.open ? 'overdue' : 'late'}` : p.open ? 'Not due yet' : 'On time'}</td></tr>`).join('');
    const rows = [];
    o.steps.forEach((s, i) => {
      if (i) {
        const gap = Math.round((new Date(s.when).setHours(0, 0, 0, 0) - new Date(o.steps[i - 1].when).setHours(0, 0, 0, 0)) / 86400000);
        const slow = o.slow && !o.slow.open && o.slow.to === i;
        if (gap >= 1) rows.push(`<li class="gap${slow ? ' slow' : ''}"><span>${nDays(gap)}${slow ? ` · the slowest step · held by ${side(o.slow.held)}` : ''}</span></li>`);
      }
      rows.push(`<li class="step ${s.by}"><time>${dm(s.when)}</time><i></i><div>${mailLink(o, s.mail, esc(s.what))}<span>${esc(s.who)} · ${s.by === 'us' ? 'us' : 'buyer'}</span></div></li>`);
    });
    if (w) {
      const slow = o.slow && o.slow.open;
      if (w.days >= 1) rows.push(`<li class="gap open${slow ? ' slow' : ''}"><span>${nDays(w.days)} and counting${slow ? ' · the slowest step' : ''}</span></li>`);
      rows.push(`<li class="step now ${w.on}"><time>Today</time><i></i><div><b>Waiting on ${side(w.on)}</b><span>${esc([w.who, w.what].filter(Boolean).join(': '))}</span></div></li>`);
    }
    return `<header class="b-head">
        <div><button type="button" class="back" data-act="back"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3.5 5 8l4.5 4.5"/></svg>All orders</button></div>
        <div class="b-acts"><button type="button" class="shut" data-act="close" aria-label="Close">×</button></div>
      </header>
      <div class="o-head"><span class="c-top"><span class="pill">${esc(o.stage)}</span>${track(o)}</span>
        <h2>${esc(o.name)}</h2>${o.item ? `<p class="c-item">${esc(o.item)}</p>` : ''}<p class="o-now">${esc(o.now)}</p></div>
      <div class="o-body"><div>
      ${w ? `<div class="o-wait ${w.on}${w.on === 'us' && w.days >= 3 ? ' hot' : ''}"><b>${w.days ? nDays(w.days) : 'Today'}</b><div><strong>Waiting on ${side(w.on)}${w.who ? ' · ' + esc(w.who) : ''}</strong><span>${esc(w.what)}</span></div>${mailLink(o, w.mail, 'Open the mail', 'go')}</div>` : ''}
      ${proms ? `<section><h3>Promised, and what happened</h3><table class="prom"><thead><tr><th>Promised</th><th>For</th><th>Happened</th><th></th></tr></thead><tbody>${proms}</tbody></table></section>` : '<section><h3>Promised, and what happened</h3><p class="dim">No dated promise in this mail.</p></section>'}
      ${o.owes.length ? `<section><h3>Still to do at our end</h3><ul class="owes">${o.owes.map(x => `<li>${mailLink(o, x.mail, esc(x.what))}<span>${esc(x.who || 'Not clear who')} · asked ${x.days ? nDays(x.days) + ' ago' : 'today'}</span></li>`).join('')}</ul></section>` : ''}
      </div><section><h3>What happened, from the mail</h3><ol class="steps">${rows.join('')}</ol></section></div>
      <p class="b-note">${o.count} mails read. Every date is the date of the mail it opens.</p>`;
  }
  function drawBoard() {
    const el = $('board'), v = state.bv, g = meet.gmail;
    const head = (title, sub) => `<header class="b-head"><div><p class="kicker">Orders from the mail</p><h2>${title}</h2><p class="b-sub">${sub}</p></div>
      <div class="b-acts"><button type="button" class="shut" data-act="close" aria-label="Close">×</button></div></header>`;
    if (v.mode === 'connect') {
      el.innerHTML = head('Connect Gmail', 'Read only. Saffron reads one buyer’s mail and lays out the orders.')
        + `<div class="b-mid"><button type="button" class="new" data-act="connect"${g.ready ? '' : ' disabled'}><img src="/static/logos/gmail.svg" alt="">${g.ready ? (g.email ? `Reconnect ${esc(g.email)}` : 'Connect Gmail') : 'Gmail is not set up for this link yet'}</button>
           <p class="b-err" role="alert">${esc(v.error || '')}</p></div>`;
    } else if (v.mode === 'pick') {
      el.innerHTML = head('Pick a buyer', v.buyers ? `The firms ${esc(g.email)} writes with most, ${meet.stores() ? 'in the newest 2,000 mails' : `last ${orders.WINDOW.look} days`}.` : esc(v.step || 'Looking at who you write with') + '…')
        + `<p class="b-err" role="alert">${esc(v.error || '')}</p>`
        + (v.buyers ? `<form class="b-type"><input id="b-who" autocomplete="off" spellcheck="false" placeholder="Type a buyer’s name or mail address" aria-label="A buyer’s name or mail address"><button type="submit" class="ghost">Read</button></form>
           <div class="buyers">${v.buyers.map((b, n) => `<button type="button" data-buyer="${esc(b.key)}" style="--n:${n}"><b>${esc(b.key)}</b><span>${esc(b.names.join(', ') || 'no names')}</span><em>${b.threads} thread${b.threads === 1 ? '' : 's'}</em><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5 11 8l-4.5 4.5"/></svg></button>`).join('')}</div>`
          : '<div class="buyers wait" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>');
    } else if (v.mode === 'reading') {
      el.innerHTML = v.part ? boardHtml(v.part, true) : head(esc(v.who), esc(v.step || 'Reading') + '…') + '<div class="lanes ghosts" aria-hidden="true"><i></i><i></i><i></i></div>';
    } else if (v.mode === 'order') {
      el.innerHTML = orderHtml(state.board.orders.find(o => o.id === v.order) || state.board.orders[0]);
    } else el.innerHTML = boardHtml(state.board, false);
  }
  // Moving between the board's screens: the old one fades into the new, and an
  // order's card grows into its page and back (the browser's own view transition).
  let opening = false;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const showBoard = (mode, more = {}) => {
    const el = $('board'), was = state.bv, same = was.mode === mode, stay = same && mode !== 'order', at = el.scrollTop;
    state.bv = { ...more, mode };
    const settled = () => [...el.querySelectorAll('.card')].forEach(c => { c.style.animation = 'none'; });   // cards already there do not arrive twice
    const paint = () => { drawBoard(); el.scrollTop = stay ? at : 0; if (stay) settled(); };
    if (opening || same || !document.startViewTransition || calm.matches) return paint();
    const id = mode === 'order' ? more.order : was.mode === 'order' && mode === 'board' ? was.order : '';
    const card = () => (id && el.querySelector(`.card[data-order="${CSS.escape(id)}"]`)) || null;
    const name = (c, v) => { if (c) c.style.viewTransitionName = v; };
    name(card(), 'order');
    const move = document.startViewTransition(() => { paint(); if (was.mode === 'order') settled(); name(card(), 'order'); });
    const done = () => name(card(), '');
    move.finished.then(done, done);
  };
  function openBoard(order) {
    if (!ORDERS || state.busy) return;
    closeSheet();
    $('board').hidden = false;
    document.body.classList.add('boarding');
    opening = true;                                   // the board itself rises in; no second move on top
    try {
      if (state.board) return showBoard(order && state.board.orders.some(o => o.id === order) ? 'order' : 'board', { order });
      if (!meet.gmail.on) return pack.gmail ? withMail(pickBuyer) : showBoard('connect');   // a link that holds the mail key needs no Google window
      pickBuyer();
    } finally { opening = false; }
  }
  function closeBoard() {
    if ($('board').hidden || state.bv.mode === 'reading') return;
    $('board').hidden = true;
    document.body.classList.remove('boarding');
    if (!matchMedia('(max-width: 700px)').matches) $('q').focus();
  }
  // Each of these starts from a click, so Google may open its window to renew the pass.
  async function withMail(then) {
    if (!meet.settings().key) { closeBoard(); return openSetup(needKey()); }
    try { if (!(await meet.fresh()) && !meet.gmail.on) await meet.connect(); }
    catch (e) { return showBoard('connect', { error: e.message }); }
    lightFeeds();
    then();
  }
  async function pickBuyer() {
    showBoard('pick', { step: 'Looking at who you write with' });
    document.body.classList.add('working');
    try {
      const buyers = await orders.buyers(step => { if (state.bv.mode === 'pick' && !state.bv.buyers) { state.bv.step = step; drawBoard(); } });
      showBoard('pick', { buyers });
    } catch (e) { showBoard(meet.gmail.on ? 'pick' : 'connect', { buyers: [], error: e.message }); }
    document.body.classList.remove('working');
  }
  const norm = s => String(s || '').replace(/\s/g, '').toUpperCase();
  const orderOf = (board, style) => board && board.orders.find(o => norm(o.name).includes(norm(style)));
  async function readBuyer(who, { fresh = false, open = '' } = {}) {
    document.body.classList.add('working');
    if (state.bv.mode !== 'reading') showBoard('reading', { who, step: fresh ? 'Finding the mail' : 'Opening the orders', buyers: state.bv.buyers });
    if (!fresh) {   // sorted before: open it at once, at no cost
      const was = await orders.saved(who);
      if (was) {
        document.body.classList.remove('working');
        state.board = was; orders.keep(was, false); drawTries();
        const o = open && orderOf(was, open);
        return o ? showBoard('order', { order: o.id }) : showBoard('board');
      }
    }
    state.bv.step = 'Finding the mail'; drawBoard();
    orb.setState('thinking');
    try {
      const board = await orders.read(who, {
        onStep(step) { state.bv.step = step; if (state.bv.part) { const p = $('board').querySelector('.b-sub'); if (p) p.textContent = step + '…'; } else drawBoard(); },
        onOrder(part) { const first = !state.bv.part; state.bv.part = part; const at = $('board').scrollTop; drawBoard(); $('board').scrollTop = at;
                        if (!first) [...$('board').querySelectorAll('.card')].forEach(c => { if (c.dataset.order !== part.orders[part.orders.length - 1].id) c.style.animation = 'none'; }); },
      });
      state.board = board;
      orb.setState('done');
      const o = open && orderOf(board, open);
      o ? showBoard('order', { order: o.id }) : showBoard('board');
      drawTries();
    } catch (e) {
      orb.setState('blocked');
      showBoard('pick', { buyers: state.bv.buyers || null, error: e.message });
      if (!state.bv.buyers) pickBuyer().then(() => { state.bv.error = e.message; drawBoard(); });
    }
    document.body.classList.remove('working');
    rest();
  }
  const todaySheet = () => state.board && openSheet({ ...orders.today(state.board), copy: true });
  // From a notification: open that style's order. A saved board opens at once; otherwise its buyer is read first.
  async function openStyle(style) {
    closeSheet();
    let o = orderOf(state.board, style);
    if (!o) {
      const found = await orders.findStyle(style);
      if (found.board) { state.board = found.board; orders.keep(found.board, false); drawTries(); o = orderOf(found.board, style); }
      else if (found.buyer) { $('board').hidden = false; document.body.classList.add('boarding'); return withMail(() => readBuyer(found.buyer, { open: style })); }
    }
    if (!o) return ask(`What is the latest on ${style}?`);
    $('board').hidden = false; document.body.classList.add('boarding');
    showBoard('order', { order: o.id });
  }
  window.SaffronApp = { openStyle, openSheet, ask: q => ask(q) };
  // Under the ask box in the orders copy: the two things to press, not example questions.
  function drawTries() {
    $('tries').innerHTML = `<button type="button" data-act="board">${state.board ? `Orders · ${esc(state.board.who)}` : 'Orders from the mail'}</button>`
      + (state.board ? '<button type="button" data-act="today">Today’s list</button>' : '');
  }

  function startMeet() {
    document.title = `Saffron \u00b7 ${pack.company}`;
    $('company').textContent = 'Saffron';
    $('hello').querySelector('p').textContent = `Saffron answers from this meeting, your mail and what it knows about ${pack.company}, and shows where each answer came from.`;
    for (const id of ORDERS ? ['mic'] : ['clip', 'mic']) $(id).style.display = 'none';
    if (ORDERS) {
      $('hello').querySelector('p').textContent = 'Saffron lays out your orders from the mail, and answers from the mail, your sheets and tech packs. Every answer shows where it came from.';
      $('file').accept = '.pdf,.xlsx,.xlsm,.xls,.csv,.tsv';
      $('clip').setAttribute('aria-label', 'Add a sheet or a PDF');
      $('board-open').hidden = false;
      state.board = orders.kept();
      drawTries();
      if (!state.board) orders.latest().then(b => { if (b && !state.board) { state.board = b; orders.keep(b, false); drawTries(); } });
    }
    $('out').parentNode.style.display = 'none';
    $('settings').hidden = false;
    // Three of the ten logos are this copy's own; the rest stay as they are, unlit.
    const feeds = [...$('feeds').children];
    feeds.forEach(li => { li.removeAttribute('data-on'); li.removeAttribute('data-demo'); });
    feeds[1].dataset.feed = 'gmail';
    feeds[2].dataset.feed = 'meeting';
    feeds[2].innerHTML = '<img src="/static/logos/granola.png" alt="">Granola';
    if (ORDERS) feeds[8].dataset.feed = 'sheet';
    feeds[7].dataset.feed = 'company';
    feeds[7].innerHTML = (pack.logo ? `<img src="${esc(pack.logo)}" alt="">` : '') + esc(pack.company);
    let kept = '';
    try { kept = localStorage.getItem(MEETING_KEY) || ''; } catch (e) { /* nothing kept */ }
    setMeeting(kept, true);
    // Connected before: have Google's library ready, so the first question can renew the pass.
    if (meet.gmail.email && meet.gmail.ready) meet.library().catch(() => {});
    if (!meet.settings().key) openSetup(needKey());
  }

  // The scripted demo: same stages as a real question, on a timer. Run again
  // in the same topic and it asks the next scripted question as a follow-up;
  // after the last one it starts over in a new topic.
  const demoNext = t => (t && t.demo && t.items.filter(i => i.demo).length < DEMO.steps.length) ? t : null;
  async function runDemo(k) {
    if (state.busy) return;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    let t = topic();
    // No step named: the next one for the open topic, or the first.
    if (k === undefined) k = demoNext(t) ? t.items.filter(i => i.demo).length : 0;
    // The first scripted question opens a topic; the others follow up in the
    // open one when it is a demo topic.
    if (!(t && t.demo && k > 0)) {
      t = { id: crypto.randomUUID(), as: '', items: [], demo: true };
      state.topics.unshift(t);
      state.current = t.id;
    }
    const step = DEMO.steps[k];
    const item = { q: step.q, as: '', pending: true, live: '', demo: true, wait: step.wait };
    t.items.push(item);
    state.busy = true;
    $('go').disabled = true;
    document.body.classList.add('demo');
    placeFeeds();
    drawSide(); drawThread();
    orb.setState('thinking');

    const t0 = Date.now(), secs = () => Math.round((Date.now() - t0) / 1000);
    let stage = 'thinking';
    const label = () => stage === 'thinking' ? step.wait : stage === 'writing' ? 'Writing' : 'Speaking';
    const tick = () => setPhase(stage, `${label()} \u00b7 ${secs()}s`);
    tick();
    const clock = setInterval(tick, 1000);
    await sleep(step.think || DEMO.think);
    stage = 'writing'; orb.setState('writing'); tick();
    if (step.show === 'brief') openSheet();
    if (step.show === 'approved') stampSheet();
    const spoken = step.voice ? speak(step.voice) : Promise.resolve();
    const words = step.answer.split(/(?<=\s)/);
    for (let n = 2; n <= words.length + 1; n += 2) {
      item.live = words.slice(0, n).join('');
      if (state.current === t.id) drawThread({ keepScroll: true });
      await sleep(70);
    }
    // The written answer is complete; the voice may still be going.
    Object.assign(item, { pending: false, live: '', answer: step.answer, sources: step.sources, blocked: false, secs: secs() });
    if (state.current === t.id) drawThread({ keepScroll: true });
    stage = 'speaking'; tick();
    await spoken;
    if (step.show === 'approved') { await sleep(900); closeSheet(); }
    clearInterval(clock);
    state.busy = false;
    $('go').disabled = false;
    document.body.classList.remove('demo');
    placeFeeds();
    orb.setState('done');
    rest();
    store.save();
    drawSide();
    if (state.current === t.id) drawThread({ keepScroll: true });
  }

  // Which scripted question, if any, the spoken words are: enough of its
  // words have to be there, so a slip or a misheard name still matches.
  const wordsOf = text => text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  function matchDemo(said) {
    const heard = new Set(wordsOf(said));
    const byPhrase = DEMO.steps.findIndex(step => step.hear && step.hear.test(said));
    if (byPhrase >= 0) return byPhrase;
    let best = -1, bestScore = 0.6;
    DEMO.steps.forEach((step, k) => {
      const want = wordsOf(step.q);
      const score = want.filter(w => heard.has(w)).length / want.length;
      if (score > bestScore) { best = k; bestScore = score; }
    });
    return best;
  }

  // Asking by voice, always listening. Press the mic once and it stays on,
  // through reloads, until it is pressed again. The sound of the room is
  // measured here to move the orb and to notice when someone starts speaking;
  // only then is it sent on (through webui.py `listen`, to Deepgram) so the
  // words can appear in the box as they are said. When the speaker stops, what
  // they said is asked: a scripted demo question runs its scripted answer,
  // anything else of three words or more goes to Saffron like a typed question.
  // While Saffron is answering or speaking the mic is ignored, so it does not
  // hear itself; then it listens again. If the words cannot be had (no
  // internet, no key), a pause after speech runs the next scripted question.
  const MIC_KEY = 'saffron.mic';
  let voice = null;
  const rest = () => voice ? setPhase('listening', 'Listening…') : setPhase('idle', '');

  async function micOn() {
    if (voice) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      const why = { NotFoundError: 'No microphone is connected to this Mac.',
                    NotReadableError: 'Another app is holding the microphone.',
                    NotAllowedError: 'Chrome is blocking the microphone for this page. Click the icon left of the address, allow the microphone, and reload.' };
      setPhase('idle', why[e.name] || `The microphone did not start (${e.name}).`);
      setTimeout(() => { if (!voice && !state.busy) setPhase('idle', ''); }, 6000);
      return;
    }
    const ctx = new AudioContext();
    ctx.resume();   // starts paused until the page has been clicked once
    const wake = () => ctx.state === 'suspended' && ctx.resume();
    document.addEventListener('pointerdown', wake);
    // A script node hands over the raw sound in small pieces. It only runs
    // while connected to the output, so it goes there through a silent gain.
    const tap = ctx.createScriptProcessor(4096, 1, 1), hush = ctx.createGain();
    hush.gain.value = 0;
    ctx.createMediaStreamSource(stream).connect(tap);
    tap.connect(hush).connect(ctx.destination);
    const every = ctx.sampleRate / 16000;      // the service is sent 16 kHz
    const lead = [];                           // the last 0.7 s, so the first word is whole
    let line = null, opened = false, live = false, waiting = [];
    let said = '', shown = '', loudFor = 0, spoken = 0, quiet = 0, since = 0, deafUntil = 0;
    let over = false;   // the service thinks the sentence has ended

    const begin = () => {
      said = shown = ''; spoken = quiet = since = 0; opened = live = over = false;
      if (ONLY_DEMO) { line = { readyState: 3, send() {}, close() {} }; return; }   // nothing to send to
      waiting = lead.slice();
      line = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/listen`);
      line.binaryType = 'arraybuffer';
      line.onopen = () => { opened = live = true; waiting.forEach(c => line.send(c)); waiting = []; };
      line.onmessage = m => {
        const d = JSON.parse(m.data);
        if (d.type === 'Results') {
          const part = d.channel.alternatives[0].transcript;
          if (d.is_final && part) said = (said + ' ' + part).trim();
          shown = d.is_final ? said : (said + ' ' + part).trim();
          if (!state.busy) { $('q').value = shown; grow(); }
          // A pause after "Okay," also looks like an ending to the service,
          // so its word is only a hint: more words take it back, and the mic
          // has to have gone quiet as well (see below) before anything is asked.
          if (part) over = false;
          if (d.speech_final && said) over = true;
        } else if (d.type === 'UtteranceEnd' && said) {
          over = true;
        }
      };
      line.onerror = line.onclose = () => { live = false; };
    };
    // The speaker has stopped (or it is being switched off): ask what was said.
    const end = (act = true) => {
      if (!line) return;
      if (line.readyState === 1) line.send(JSON.stringify({ type: 'CloseStream' }));
      if (line.readyState <= 1) line.close();
      line = null; loudFor = 0;
      orb.setLevel(0);
      // Whatever is in the box is what was heard, settled or not.
      const text = (shown || said).trim();
      $('q').value = ''; grow();
      if (!act || state.busy) return;
      if (ONLY_DEMO) { if (spoken > 350) runDemo(); return; }
      if (text) {
        const k = matchDemo(text);
        if (k >= 0) runDemo(k);
        else if (wordsOf(text).length >= 3) ask(text);   // not a cough or a stray word
      } else if (!opened && spoken > 350) {
        runDemo();                             // no words to be had: next scripted question
      }
    };

    tap.onaudioprocess = e => {
      const sound = e.inputBuffer.getChannelData(0), ms = sound.length / ctx.sampleRate * 1000;
      const now = performance.now();
      // Answering or speaking: deaf, and for a moment after, so it does not hear itself.
      if (state.busy) { deafUntil = now + 700; if (line) end(false); loudFor = 0; return; }
      if (now < deafUntil) return;
      let sum = 0;
      for (let n = 0; n < sound.length; n++) sum += sound[n] * sound[n];
      const loud = Math.min(1, Math.max(0, (Math.sqrt(sum / sound.length) - 0.012) * 9));
      orb.setLevel(loud);
      const piece = new Int16Array(Math.floor(sound.length / every));
      for (let n = 0; n < piece.length; n++) piece[n] = Math.max(-1, Math.min(1, sound[Math.floor(n * every)])) * 32767;
      if (!line) {
        lead.push(piece.buffer);
        if (lead.length > 8) lead.shift();
        loudFor = loud > 0.1 ? loudFor + ms : 0;
        if (loudFor > 150) begin();            // someone has started speaking
        return;
      }
      if (!ONLY_DEMO) line.readyState === 1 ? line.send(piece.buffer) : waiting.push(piece.buffer);
      since += ms;
      if (loud > 0.08) { spoken += ms; quiet = 0; } else quiet += ms;
      if (ONLY_DEMO) {
        // No words service here: the next scripted question appears in the
        // box at speaking pace, a word for every quarter second of voice.
        const t = topic(), next = DEMO.steps[demoNext(t) ? t.items.filter(i => i.demo).length : 0].q.split(' ');
        $('q').value = next.slice(0, Math.ceil(spoken / 250)).join(' '); grow();
      }
      // Asked when the service says the sentence is over and the mic has
      // been quiet for a moment; failing that after a long quiet, or 30 s.
      if ((over && quiet > 600) || quiet > (live ? 2500 : 1300) || since > 30000) end();
    };

    voice = { off() {
      end(false);
      tap.disconnect(); tap.onaudioprocess = null;
      document.removeEventListener('pointerdown', wake);
      stream.getTracks().forEach(t => t.stop());
      ctx.close();
      orb.setLevel(0);
      voice = null;
    } };
    $('mic').classList.add('on');
    $('mic').setAttribute('aria-pressed', 'true');
    try { localStorage.setItem(MIC_KEY, '1'); } catch (e) { /* stays on for this visit only */ }
    if (!state.busy) rest();
  }

  function micOff() {
    if (voice) voice.off();
    $('mic').classList.remove('on');
    $('mic').setAttribute('aria-pressed', 'false');
    try { localStorage.removeItem(MIC_KEY); } catch (e) { /* nothing stored */ }
    if (!state.busy) rest();
  }

  const phone = () => matchMedia('(max-width: 700px)').matches;   // no keyboard popping up on a phone
  function newTopic() {
    closeSheet();
    if (!$('board').hidden) { $('board').hidden = true; document.body.classList.remove('boarding'); }
    if (state.busy) return;
    state.current = null;
    drawSide(); drawThread();
    if (!phone()) $('q').focus();
  }

  const grow = () => { const q = $('q'); q.style.height = 'auto'; q.style.height = q.scrollHeight + 'px'; };

  // ---- wiring -------------------------------------------------------------
  $('ask').addEventListener('submit', e => { e.preventDefault(); ask($('q').value); });
  $('q').addEventListener('input', grow);
  $('q').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask($('q').value); }
  });
  $('tries').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && !b.dataset.act) ask(b.textContent);      // an example question; the orders copy's two buttons open things instead
  });
  $('mic').addEventListener('click', () => voice ? micOff() : micOn());
  $('new').addEventListener('click', newTopic);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('sheet').hidden) return closeSheet();   // the sheet lies over the board: it goes first
    if (MEET) { closeSetup(); if (ORDERS) closeBoard(); }
  });
  if (MEET) {
    // A long paste anywhere on the page is the meeting; a short one is a question.
    document.addEventListener('paste', e => {
      const text = (e.clipboardData || window.clipboardData).getData('text');
      if (e.target.closest('#setup') || text.trim().length < 400) return;
      e.preventDefault();
      setMeeting(text);
    });
    $('settings').addEventListener('click', () => openSetup());
    $('setup').addEventListener('submit', e => { e.preventDefault(); closeSetup(); });
    $('set-gmail').addEventListener('click', async () => {
      $('setup-err').textContent = '';
      try { await meet.connect(); } catch (err) { $('setup-err').textContent = err.message; }
      drawSetup(); lightFeeds();
    });
    $('set-gmail-off').addEventListener('click', () => { meet.disconnect(); drawSetup(); lightFeeds(); });
  }
  if (ORDERS) {
    $('board-open').addEventListener('click', () => openBoard());
    $('tries').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b) b.dataset.act === 'today' ? todaySheet() : openBoard();
    });
    $('board').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.order) return showBoard('order', { order: b.dataset.order });
      if (b.dataset.buyer) { showBoard('reading', { who: b.dataset.buyer, step: 'Opening the orders', buyers: state.bv.buyers }); return withMail(() => readBuyer(b.dataset.buyer)); }
      const act = b.dataset.act;
      if (act === 'close') closeBoard();
      else if (act === 'back') showBoard('board');
      else if (act === 'today') todaySheet();
      else if (act === 'connect' || act === 'pick') { showBoard('pick', { step: 'Looking at who you write with' }); withMail(pickBuyer); }
      else if (act === 'again') withMail(() => readBuyer(state.board.who, { fresh: true }));
    });
    $('board').addEventListener('submit', e => {
      e.preventDefault();
      const who = ($('b-who') || {}).value || '';
      if (who.trim()) withMail(() => readBuyer(who.trim()));
    });
  }
  $('sheet').addEventListener('click', e => {
    if (e.target.closest('.shut')) return closeSheet();
    const row = e.target.closest('.todo');      // a line of today's list opens its order on the board
    if (row) { closeSheet(); if ($('board').hidden) openBoard(); return showBoard('order', { order: row.dataset.order }); }
    const c = e.target.closest('.copy');
    if (c) navigator.clipboard.writeText($('sheet').dataset.text).then(() => { c.textContent = 'Copied'; }, () => { c.textContent = 'Could not copy'; });
  });
  $('review').addEventListener('click', openReview);
  $('who').addEventListener('change', newTopic);
  $('topics').addEventListener('click', e => {
    const b = e.target.closest('.topic');
    if (!b || state.busy) return;
    state.current = b.dataset.id;
    $('who').value = topic().as || '';
    drawSide(); drawThread();
  });
  // Files: the paperclip, or dropped anywhere on the stage.
  $('clip').addEventListener('click', () => $('file').click());
  $('file').addEventListener('change', () => { ORDERS ? takeFiles([...$('file').files]) : addFiles($('file').files); $('file').value = ''; });
  $('files').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && MEET) {
      if (b.hasAttribute('data-meeting') || !ORDERS) return setMeeting('');
      dropped.remove(Number(b.dataset.n)); drawChips(); lightFeeds();
      return;
    }
    if (b) { state.files.splice(Number(b.dataset.n), 1); drawFiles(); }
  });
  const carriesFiles = e => !ONLY_DEMO && (ORDERS || (!MEET && state.me)) && [...(e.dataTransfer?.types || [])].includes('Files');
  $('stage').addEventListener('dragover', e => { if (carriesFiles(e)) { e.preventDefault(); $('stage').classList.add('drop'); } });
  $('stage').addEventListener('dragleave', e => { if (!$('stage').contains(e.relatedTarget)) $('stage').classList.remove('drop'); });
  $('stage').addEventListener('drop', e => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    $('stage').classList.remove('drop');
    ORDERS ? takeFiles([...e.dataTransfer.files]) : addFiles(e.dataTransfer.files);
  });
  $('thread').addEventListener('click', e => {
    const o = e.target.closest('a[data-order]');
    if (o) { e.preventDefault(); return openBoard(o.dataset.order); }
    const b = e.target.closest('.rate button');
    if (b) rate(b.parentNode.dataset.ts, b.dataset.v);
  });
  $('out').addEventListener('click', async () => {
    if (state.busy) return;
    await fetch('/signout', { method: 'POST' }).catch(() => {});
    if (voice) voice.off();   // the mic stays remembered for the next sign-in
    $('mic').classList.remove('on');
    state.me = null;
    showDoor();
  });
  $('keep').addEventListener('change', () => { $('keep').checked ? store.save() : store.drop(); drawSide(); });
  $('clear').addEventListener('click', () => {
    if (state.busy) return;
    state.topics = []; state.current = null;
    store.drop(); if ($('keep').checked) store.save();
    drawSide(); drawThread();
  });
  // Hovering a citation points at its source, and the other way round.
  $('thread').addEventListener('mouseover', e => {
    const qa = e.target.closest('.qa'); if (!qa) return;
    qa.querySelectorAll('.hit').forEach(x => x.classList.remove('hit'));
    const cite = e.target.closest('.cite'), row = e.target.closest('.sources li');
    if (cite) qa.querySelector(`.sources li:nth-child(${cite.dataset.n})`)?.classList.add('hit');
    if (row) {
      const n = [...row.parentNode.children].indexOf(row) + 1;
      qa.querySelectorAll(`.cite[data-n="${n}"]`).forEach(x => x.classList.add('hit'));
    }
  });
  new ResizeObserver(placeFeeds).observe($('orb'));

  // ---- signing in ---------------------------------------------------------
  // No passwords: you pick your name, Saffron sends a six-digit code to you in
  // Slack, you type it here. The server remembers the browser for 30 days.
  const door = { user: '' };
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  function doorStep() {
    const code = !!door.user;
    $('door-who').parentNode.hidden = code;
    $('door-code').hidden = $('door-back').hidden = !code;
    $('door-say').textContent = code ? 'Saffron sent you a code in Slack. Type it here.'
      : 'Pick your name. Saffron will send you a code in Slack.';
    $('door-go').textContent = code ? 'Sign in' : 'Send me a code';
    $('door-err').textContent = '';
    (code ? $('door-code') : $('door-who')).focus();
  }
  async function showDoor() {
    state.topics = []; state.current = null; state.people = []; state.files = [];
    closeSheet(); drawFiles(); drawSide(); drawThread();
    document.body.classList.add('locked');
    $('door').hidden = false;
    door.user = ''; $('door-code').value = '';
    doorStep();
    try {
      const names = await (await fetch('/people')).json();
      $('door-who').innerHTML = '<option value="">Your name</option>' + names.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    } catch (e) { $('door-err').textContent = 'Could not reach Saffron. Reload in a minute.'; }
  }
  $('door').addEventListener('submit', async e => {
    e.preventDefault();
    const go = $('door-go');
    if (go.disabled) return;
    go.disabled = true;
    try {
      if (!door.user) {
        const user = $('door-who').value;
        if (!user) { $('door-err').textContent = 'Pick your name first.'; return; }
        const r = await post('/signin', { user });
        if (!r.ok && r.status !== 429) { $('door-err').textContent = await r.text(); return; }
        door.user = user;   // 429: a code is already on its way, go and type it
        doorStep();
      } else {
        const r = await post('/signin/code', { user: door.user, code: $('door-code').value });
        if (!r.ok) { $('door-err').textContent = await r.text(); $('door-code').select(); return; }
        await start();
      }
    } catch (err) {
      $('door-err').textContent = 'Could not reach Saffron. Try again in a minute.';
    } finally { go.disabled = false; }
  });
  $('door-back').addEventListener('click', () => { door.user = ''; doorStep(); });

  // ---- start --------------------------------------------------------------
  async function start() {
    if (MEET) startMeet();
    else if (!ONLY_DEMO) {
      let who;
      try { who = await (await fetch('/me')).json(); }
      catch (e) { return setPhase('idle', 'Could not reach Saffron. Reload in a minute.'); }
      $('company').textContent = who.company;
      state.me = who.me;
      if (!who.me) return showDoor();
      state.people = who.me.admin ? await (await fetch('/people')).json() : [];
      const others = state.people.filter(p => p.id !== who.me.id);
      const group = (label, items) => items.length
        ? `<optgroup label="${label}">${items.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</optgroup>` : '';
      $('who').innerHTML = '<option value="">Myself</option>' + group('Can ask', others.filter(p => !p.blocked)) + group('Blocked today', others.filter(p => p.blocked));
    }
    document.body.classList.remove('locked');
    $('door').hidden = true;
    $('keep').checked = store.on;
    state.topics = store.load();
    state.current = null;
    drawSide(); drawThread(); placeFeeds();
    $('q').focus();
    try { if (!MEET && localStorage.getItem(MIC_KEY)) micOn(); } catch (e) { /* storage blocked: press the mic */ }
  }
  drawSide(); drawThread(); placeFeeds();
  start();
})();
