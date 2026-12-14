/* Saffron orb: a turning sphere of small tapered ink dashes.

   const orb = SaffronOrb.create(canvas, { ink: '#0A0A0A', glint: '#FF3B30', radius: 0.30 });
   orb.setState('idle' | 'thinking' | 'writing' | 'done' | 'blocked');
   orb.destroy();

   idle      slow turn
   (any state) drag the orb to turn it by hand; it carries on and slows after release
   (any state) orb.setLevel(0..1) makes it swell with a sound level, for a voice
   thinking  streams of dashes fly in from the edges and are absorbed; the turn quickens
   writing   a band of glint colour sweeps across the surface
   done      eases back to idle          blocked   the surface lifts once and settles

   The canvas fills its CSS box; the orb sits at the centre and `radius` is a
   fraction of the smaller side. WebGL2 (one instanced quad per dash) with a
   Canvas 2D fallback. No libraries. */
(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

  // Tuning. Everything visual is here.
  var DASHES = 2400;          // on the sphere
  var TURN_SECONDS = 56;      // one idle turn
  var FAR_ALPHA = 0.12;       // the side facing away
  var TILT_X = -0.36, TILT_Z = 0.2;            // axis lean, radians
  var LIGHT = norm3(0.62, -0.66, 0.42);        // dark side: lower right, toward the viewer
  var SWEEP_SECONDS = 1.6;    // writing: one pass of the glint band
  var STREAM_SECONDS = 2.8;   // thinking: edge to surface
  var PER_STREAM = 140;
  // Where streams start (fractions of the canvas) and how far their path bows.
  var STREAMS = [
    { x: -0.04, y: 0.36, bow: 0.20 }, { x: -0.04, y: 0.68, bow: -0.14 },
    { x: 1.04, y: 0.32, bow: -0.20 }, { x: 1.04, y: 0.64, bow: 0.14 },
    { x: 0.20, y: 1.06, bow: 0.16 }, { x: 0.80, y: 1.06, bow: -0.16 }
  ];
  // What each state eases toward. tint is only used with reduced motion.
  var TARGETS = {
    idle: { speed: 1, flow: 0, write: 0, tint: 0 },
    thinking: { speed: 3, flow: 1, write: 0, tint: 0.6 },
    writing: { speed: 1.6, flow: 0, write: 1, tint: 1 }
  };

  var VERT = [
    '#version 300 es',
    'layout(location = 0) in vec2 corner;   // the quad, -1..1',
    'layout(location = 1) in vec4 seg;      // centre xy, unit direction xy (device px)',
    'layout(location = 2) in vec4 look;     // half length, half width, alpha, glint',
    'uniform vec2 uView;',
    'out vec2 vLocal;',
    'out vec4 vLook;',
    'void main() {',
    '  vec2 halfBox = vec2(look.x, max(look.y, 0.5)) + 1.0;   // 1px apron for the soft edge',
    '  vLocal = corner * halfBox;',
    '  vec2 side = vec2(-seg.w, seg.z);',
    '  vec2 p = seg.xy + seg.zw * vLocal.x + side * vLocal.y;',
    '  gl_Position = vec4(p.x / uView.x * 2.0 - 1.0, 1.0 - p.y / uView.y * 2.0, 0.0, 1.0);',
    '  vLook = look;',
    '}'
  ].join('\n');

  var FRAG = [
    '#version 300 es',
    'precision mediump float;',
    'in vec2 vLocal;',
    'in vec4 vLook;',
    'uniform vec3 uInk;',
    'uniform vec3 uGlint;',
    'out vec4 frag;',
    'void main() {',
    '  float halfLen = max(vLook.x, 0.001);',
    '  float t = clamp(abs(vLocal.x) / halfLen, 0.0, 1.0);',
    '  // Lens shape: full width in the middle, a point at each tip.',
    '  float halfWidth = max(vLook.y, 0.5) * (1.0 - t * t);',
    '  float cover = clamp(halfWidth - abs(vLocal.y) + 0.5, 0.0, 1.0)',
    '              * clamp(halfLen - abs(vLocal.x) + 0.5, 0.0, 1.0);',
    '  // A stroke thinner than a pixel keeps its pixel and loses ink instead.',
    '  float a = cover * vLook.z * min(vLook.y * 2.0, 1.0);',
    '  frag = vec4(mix(uInk, uGlint, vLook.w) * a, a);',
    '}'
  ].join('\n');

  function norm3(x, y, z) { var l = Math.hypot(x, y, z); return [x / l, y / l, z / l]; }
  function smooth(a, b, x) { var t = (x - a) / (b - a); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }
  function seeded(seed) {   // xorshift32: the same orb on every load
    var s = seed | 0 || 1;
    return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
  }
  function rgb(hex) {   // '#RGB' or '#RRGGBB'
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
  }

  function create(canvas, opts) {
    opts = opts || {};
    var inkCss = opts.ink || '#0A0A0A', glintCss = opts.glint || '#FF3B30';
    var ink = rgb(inkCss), glint = rgb(glintCss);
    var radiusFrac = opts.radius || 0.30;
    var rand = seeded(20261121);
    var i, j;

    // ---- the sphere: position, travel direction, and per-dash character ----
    var pos = new Float32Array(DASHES * 3);
    var dir = new Float32Array(DASHES * 3);
    var kind = new Float32Array(DASHES * 4);   // length, width, alpha, lift
    for (i = 0; i < DASHES; i++) {
      var y = 1 - 2 * (i + 0.5) / DASHES, r = Math.sqrt(1 - y * y), phi = i * GOLDEN_ANGLE;
      // A little scatter so the spiral rows do not read as rows.
      var p = norm3(Math.cos(phi) * r + (rand() - 0.5) * 0.05, y + (rand() - 0.5) * 0.05,
                    Math.sin(phi) * r + (rand() - 0.5) * 0.05);
      // Travel direction under a turn about the y axis is (z, 0, -x); lean it a little.
      var tx = p[2], tz = -p[0], tl = Math.hypot(tx, tz);
      if (tl < 0.05) { tx = 1; tz = 0; tl = 1; }
      tx /= tl; tz /= tl;
      // The other surface direction, across the travel: p x t.
      var ux = p[1] * tz, uy = p[2] * tx - p[0] * tz, uz = -p[1] * tx;
      var lean = (rand() - 0.5) * 1.3;
      var d = norm3(tx + ux * lean, uy * lean, tz + uz * lean);
      j = i * 3;
      pos[j] = p[0]; pos[j + 1] = p[1]; pos[j + 2] = p[2];
      dir[j] = d[0]; dir[j + 1] = d[1]; dir[j + 2] = d[2];
      j = i * 4;
      kind[j] = 0.7 + rand() * 0.9;
      kind[j + 1] = 0.7 + rand() * 0.6;
      kind[j + 2] = 0.65 + rand() * 0.35;
      kind[j + 3] = 0.3 + rand() * 0.7;
    }

    // ---- stream dashes: phase, sideways offset, landing angle and depth, length, alpha ----
    var STREAM_DASHES = STREAMS.length * PER_STREAM;
    var flock = new Float32Array(STREAM_DASHES * 6);
    for (i = 0; i < STREAM_DASHES; i++) {
      j = i * 6;
      flock[j] = rand();
      flock[j + 1] = rand() + rand() - 1;          // bunched toward the middle of the band
      flock[j + 2] = (rand() - 0.5) * 1.1;
      flock[j + 3] = 0.45 + rand() * 0.5;
      flock[j + 4] = 0.7 + rand() * 0.7;
      flock[j + 5] = 0.5 + rand() * 0.5;
    }

    var sources = [];   // set by setSources: where streams start, in canvas CSS pixels

    // 8 floats per dash: centre x y, direction x y, half length, half width, alpha, glint.
    var data = new Float32Array((DASHES + STREAM_DASHES) * 8);

    // ---- renderer ----
    var gl = null, prog = null, vao = null, quad = null, inst = null, uView, uInk, uGlint;
    var lost = false, flat = null;

    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
      console.error('SaffronOrb shader:', gl.getShaderInfoLog(s));
      gl.deleteShader(s);
      return null;
    }
    function setupGL() {
      var vs = shader(gl.VERTEX_SHADER, VERT), fs = shader(gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return false;
      prog = gl.createProgram();
      gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      uView = gl.getUniformLocation(prog, 'uView');
      uInk = gl.getUniformLocation(prog, 'uInk');
      uGlint = gl.getUniformLocation(prog, 'uGlint');
      vao = gl.createVertexArray(); gl.bindVertexArray(vao);
      quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, inst);
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0);
      gl.vertexAttribDivisor(1, 1);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
      gl.vertexAttribDivisor(2, 1);
      gl.bindVertexArray(null);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // colours are premultiplied
      return true;
    }
    function onLost(e) { e.preventDefault(); lost = true; }
    function onRestored() { lost = !setupGL(); kick(); }

    if (!opts.flat) {   // opts.flat forces the 2D path, for checking the fallback
      gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false, depth: false,
        stencil: false, powerPreference: 'low-power'
      });
      if (gl) {
        lost = !setupGL();
        canvas.addEventListener('webglcontextlost', onLost);
        canvas.addEventListener('webglcontextrestored', onRestored);
      }
    }
    if (!gl) flat = canvas.getContext('2d');

    // ---- state ----
    var state = 'idle';
    var speed = 1, flow = 0, write = 0, tint = 0;   // eased toward TARGETS[state]
    var angle = 0, clock = 0, lift = 1;             // lift runs 0..1 once after 'blocked'
    var W = 1, H = 1, dpr = 1;
    var raf = 0, lastT = 0, dead = false;
    var costMs = 0, gapMs = 16, drawn = 0;
    // Turning by hand: `hand` is the rotation the person has dragged in, applied on
    // top of the orb's own turn. velX/velY (radians a second) carry it on after
    // release; `free` eases the orb's own turn off while it is held.
    var hand = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    var dragging = false, lastX = 0, lastY = 0, lastMove = 0, velX = 0, velY = 0, free = 1;
    var level = 0, heard = 0;   // sound level asked for by setLevel, and the eased one drawn
    var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    var still = motion.matches;

    var tiltA = Math.cos(TILT_X), tiltB = Math.sin(TILT_X), tiltC = Math.cos(TILT_Z), tiltD = Math.sin(TILT_Z);
    // Rz(TILT_Z) * Rx(TILT_X), row by row.
    var t00 = tiltC, t01 = -tiltD * tiltA, t02 = tiltD * tiltB;
    var t10 = tiltD, t11 = tiltC * tiltA, t12 = -tiltC * tiltB;
    var t20 = 0, t21 = tiltB, t22 = tiltA;

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      var h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      W = w; H = h;
      kick();
    }

    // Rotate the dragged-in turn by ax about the screen's vertical axis and ay
    // about its horizontal one, then square the matrix up so error never builds.
    function turnBy(ax, ay) {
      var ca = Math.cos(ax), sa = Math.sin(ax), cb = Math.cos(ay), sb = Math.sin(ay);
      // r = Rx(ay) * Ry(ax)
      var r00 = ca, r01 = 0, r02 = sa;
      var r10 = sb * sa, r11 = cb, r12 = -sb * ca;
      var r20 = -cb * sa, r21 = sb, r22 = cb * ca;
      var a = hand.slice();
      for (var col = 0; col < 3; col++) {
        hand[col] = r00 * a[col] + r01 * a[3 + col] + r02 * a[6 + col];
        hand[3 + col] = r10 * a[col] + r11 * a[3 + col] + r12 * a[6 + col];
        hand[6 + col] = r20 * a[col] + r21 * a[3 + col] + r22 * a[6 + col];
      }
      var x = norm3(hand[0], hand[1], hand[2]);
      var d = x[0] * hand[3] + x[1] * hand[4] + x[2] * hand[5];
      var y = norm3(hand[3] - d * x[0], hand[4] - d * x[1], hand[5] - d * x[2]);
      hand[0] = x[0]; hand[1] = x[1]; hand[2] = x[2];
      hand[3] = y[0]; hand[4] = y[1]; hand[5] = y[2];
      hand[6] = x[1] * y[2] - x[2] * y[1]; hand[7] = x[2] * y[0] - x[0] * y[2]; hand[8] = x[0] * y[1] - x[1] * y[0];
    }
    function overOrb(e) {
      var box = canvas.getBoundingClientRect();
      var r = radiusFrac * Math.min(box.width, box.height) * 1.12;
      return Math.hypot(e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2) <= r;
    }
    function onDown(e) {
      if (e.button || !overOrb(e)) return;
      dragging = true; velX = velY = 0;
      lastX = e.clientX; lastY = e.clientY; lastMove = performance.now();
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      kick();
    }
    function onMove(e) {
      if (!dragging) { canvas.style.cursor = overOrb(e) ? 'grab' : ''; return; }
      var r = radiusFrac * Math.min(canvas.clientWidth, canvas.clientHeight) || 1;
      var ax = (e.clientX - lastX) / r, ay = (e.clientY - lastY) / r;
      var now = performance.now(), dt = Math.max(0.004, (now - lastMove) / 1000);
      turnBy(ax, ay);
      // Smoothed, so one jittery last move does not decide the throw.
      velX += (ax / dt - velX) * 0.4; velY += (ay / dt - velY) * 0.4;
      lastX = e.clientX; lastY = e.clientY; lastMove = now;
      kick();
    }
    function onUp(e) {
      if (!dragging) return;
      dragging = false;
      if (performance.now() - lastMove > 120) velX = velY = 0;   // held still, then let go
      canvas.style.cursor = overOrb(e) ? 'grab' : '';
      kick();
    }

    function step(dt) {
      var to = TARGETS[state];
      var k = 1 - Math.exp(-dt / 0.45);
      speed += (to.speed - speed) * k;
      flow += ((still ? 0 : to.flow) - flow) * (1 - Math.exp(-dt / 0.35));
      write += ((still ? 0 : to.write) - write) * k;
      tint += ((still ? to.tint : 0) - tint) * k;
      if (lift < 1) lift = Math.min(1, lift + dt / 0.9);
      free += ((dragging ? 0 : 1) - free) * (1 - Math.exp(-dt / 0.5));
      // Quick to rise with a voice, slower to fall, so it reads as breathing with the words.
      heard += (level - heard) * (1 - Math.exp(-dt / (level > heard ? 0.03 : 0.11)));
      if (!dragging && (velX || velY)) {
        turnBy(velX * dt, velY * dt);
        var keep = Math.exp(-dt / 0.7);
        velX *= keep; velY *= keep;
        if (Math.abs(velX) + Math.abs(velY) < 0.02) velX = velY = 0;
      }
      if (!still) { angle += dt * TAU / TURN_SECONDS * speed * free; clock += dt; }
    }
    function settled() {
      var to = TARGETS[state];
      return lift >= 1 && Math.abs(tint - (still ? to.tint : 0)) < 0.003 && flow < 0.003 && write < 0.003 &&
        !dragging && !velX && !velY && level < 0.003 && heard < 0.003;
    }

    // Writes every visible dash into `data`; returns how many.
    function fill() {
      var n = 0, o, q, a, g;
      var R = radiusFrac * Math.min(W, H) * (1 + 0.13 * heard), cx = W / 2, cy = H / 2;
      var c = Math.cos(angle), s = Math.sin(angle);
      // tilt * turn about y ...
      var n00 = t00 * c - t02 * s, n01 = t01, n02 = t00 * s + t02 * c;
      var n10 = t10 * c - t12 * s, n11 = t11, n12 = t10 * s + t12 * c;
      var n20 = t20 * c - t22 * s, n21 = t21, n22 = t20 * s + t22 * c;
      // ... then whatever the person has dragged in.
      var m00 = hand[0] * n00 + hand[1] * n10 + hand[2] * n20, m01 = hand[0] * n01 + hand[1] * n11 + hand[2] * n21, m02 = hand[0] * n02 + hand[1] * n12 + hand[2] * n22;
      var m10 = hand[3] * n00 + hand[4] * n10 + hand[5] * n20, m11 = hand[3] * n01 + hand[4] * n11 + hand[5] * n21, m12 = hand[3] * n02 + hand[4] * n12 + hand[5] * n22;
      var m20 = hand[6] * n00 + hand[7] * n10 + hand[8] * n20, m21 = hand[6] * n01 + hand[7] * n11 + hand[8] * n21, m22 = hand[6] * n02 + hand[7] * n12 + hand[8] * n22;
      var bump = lift < 1 ? Math.sin(Math.PI * lift) * (1 - 0.4 * lift) : 0;
      if (heard * 1.6 > bump) bump = heard * 1.6;   // a voice lifts the dashes off the surface too
      var band = -1.3 + 2.6 * ((clock / SWEEP_SECONDS) % 1);

      for (i = 0; i < DASHES; i++) {
        o = i * 3; q = i * 4;
        var x = pos[o], y = pos[o + 1], z = pos[o + 2];
        var vx = m00 * x + m01 * y + m02 * z, vy = m10 * x + m11 * y + m12 * z, vz = m20 * x + m21 * y + m22 * z;
        x = dir[o]; y = dir[o + 1]; z = dir[o + 2];
        var dx = m00 * x + m01 * y + m02 * z, dy = -(m10 * x + m11 * y + m12 * z);
        var seen = Math.hypot(dx, dy);          // how much of the dash faces the viewer
        if (seen > 1e-4) { dx /= seen; dy /= seen; } else { dx = 1; dy = 0; }
        var scale = (1 + 0.1 * vz) * (1 + 0.09 * kind[q + 3] * bump);
        var front = smooth(-0.15, 0.35, vz);
        var shade = 0.5 + 0.5 * (vx * LIGHT[0] + vy * LIGHT[1] + vz * LIGHT[2]);
        a = (FAR_ALPHA + (1 - FAR_ALPHA) * front * (0.26 + 0.74 * shade * Math.sqrt(shade))) * kind[q + 2];
        g = tint;
        if (write > 0.01) {
          var off = vx * 0.83 - vy * 0.55 - band;
          var lit = write * Math.exp(-off * off * 26) * front;
          if (lit > g) g = lit;
          if (lit * 0.95 > a) a = lit * 0.95;
        }
        o = n * 8;
        data[o] = cx + R * vx * scale;
        data[o + 1] = cy - R * vy * scale;
        data[o + 2] = dx; data[o + 3] = dy;
        data[o + 4] = R * 0.019 * kind[q] * Math.max(seen, 0.3) * scale;
        data[o + 5] = dpr * 1.1 * kind[q + 1] * (0.7 + 0.3 * front);
        data[o + 6] = a; data[o + 7] = g;
        n++;
      }

      if (flow > 0.01) {
        // Pinned streams start at points the page gives (its source logos) and
        // leave in a narrow band; otherwise they come in wide from the edges.
        var pinned = sources.length > 0, list = pinned ? sources : STREAMS;
        var startWide = pinned ? 0.16 : 1;
        for (var k = 0; k < list.length; k++) {
          var S = list[k], fx = pinned ? S.x * dpr : S.x * W, fy = pinned ? S.y * dpr : S.y * H;
          var home = Math.atan2(fy - cy, fx - cx);   // the side of the orb this stream lands on
          for (j = 0; j < PER_STREAM; j++) {
            q = (k * PER_STREAM + j) * 6;
            var u = (clock / STREAM_SECONDS + flock[q]) % 1;
            // Streams come in bursts; a dash keeps the strength it left the edge with.
            var left = clock - u * STREAM_SECONDS;
            var burst = smooth(0.25, 0.7, 0.5 + 0.5 * Math.sin(left * 1.1 + k * 2.1));
            var e = u * (0.45 + 0.55 * u), w1 = 1 - e;   // gathers pace on the way in
            // Fades by distance travelled, so it dissolves as it crosses into the orb.
            a = flow * burst * smooth(0, 0.1, u) * (1 - smooth(0.86, 1, e)) * 0.8 * flock[q + 5];
            if (a < 0.01) continue;
            var ang = home + flock[q + 2], reach = R * flock[q + 3];
            var ex = cx + Math.cos(ang) * reach, ey = cy + Math.sin(ang) * reach;
            var lx = ex - fx, ly = ey - fy, span = Math.hypot(lx, ly) || 1;
            var nx = -ly / span, ny = lx / span;
            var wide = flock[q + 1] * R * 0.5 * (1 + 0.25 * Math.sin(clock * 1.7 + flock[q] * 40));
            var ax = fx + nx * wide * startWide, ay = fy + ny * wide * startWide;
            var bend = S.bow * span + wide * 0.7;
            var bx = (fx + ex) / 2 + nx * bend, by = (fy + ey) / 2 + ny * bend;
            var hx = 2 * w1 * (bx - ax) + 2 * e * (ex - bx), hy = 2 * w1 * (by - ay) + 2 * e * (ey - by);
            var hl = Math.hypot(hx, hy) || 1;
            o = n * 8;
            data[o] = w1 * w1 * ax + 2 * w1 * e * bx + e * e * ex;
            data[o + 1] = w1 * w1 * ay + 2 * w1 * e * by + e * e * ey;
            data[o + 2] = hx / hl; data[o + 3] = hy / hl;
            data[o + 4] = R * 0.022 * flock[q + 4];
            data[o + 5] = dpr * 1.1;
            data[o + 6] = a; data[o + 7] = 0;
            n++;
          }
        }
      }
      return n;
    }

    function draw(n) {
      if (gl) {
        if (lost) return;
        gl.viewport(0, 0, W, H);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(prog);
        gl.uniform2f(uView, W, H);
        gl.uniform3f(uInk, ink[0], ink[1], ink[2]);
        gl.uniform3f(uGlint, glint[0], glint[1], glint[2]);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, inst);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 8);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
        gl.bindVertexArray(null);
        return;
      }
      if (!flat) return;
      // 2D fallback: one path per alpha step and colour. No taper, same motion.
      flat.setTransform(1, 0, 0, 1, 0, 0);
      flat.clearRect(0, 0, W, H);
      flat.lineCap = 'round';
      for (var red = 0; red < 2; red++) {
        flat.strokeStyle = red ? glintCss : inkCss;
        for (var b = 0; b < 6; b++) {
          var lo = b / 6, hi = (b + 1) / 6, count = 0, width = 0;
          flat.beginPath();
          for (var m = 0; m < n; m++) {
            var o = m * 8, a = data[o + 6];
            if (a <= lo || a > hi || (data[o + 7] > 0.5 ? 1 : 0) !== red) continue;
            var hl = data[o + 4];
            flat.moveTo(data[o] - data[o + 2] * hl, data[o + 1] - data[o + 3] * hl);
            flat.lineTo(data[o] + data[o + 2] * hl, data[o + 1] + data[o + 3] * hl);
            width += data[o + 5]; count++;
          }
          if (count) { flat.globalAlpha = (lo + hi) / 2; flat.lineWidth = Math.max(1, 2 * width / count); flat.stroke(); }
        }
      }
      flat.globalAlpha = 1;
    }

    function frame(now) {
      raf = 0;
      if (dead || document.hidden) return;
      // Every display frame, in every state. A cap of 30 while a question ran
      // looked like lag (user, 21 Nov 2026); motion is time-based, so any rate is right.
      var since = lastT ? now - lastT : 16;
      lastT = now;
      var t0 = performance.now();
      step(Math.min(0.1, since / 1000));
      drawn = fill();
      draw(drawn);
      costMs += (performance.now() - t0 - costMs) * 0.1;
      gapMs += (Math.min(since, 250) - gapMs) * 0.1;
      // With reduced motion nothing moves, so stop once the colour has settled.
      if (!still || !settled()) raf = requestAnimationFrame(frame);
    }
    function kick() { if (!raf && !dead && !document.hidden) raf = requestAnimationFrame(frame); }

    function onVisible() { if (!document.hidden) { lastT = 0; kick(); } }
    function onMotion(e) { still = e.matches; kick(); }
    document.addEventListener('visibilitychange', onVisible);
    motion.addEventListener('change', onMotion);
    canvas.style.touchAction = 'none';   // a drag on the orb turns it, not the page
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    var watcher = new ResizeObserver(resize);
    watcher.observe(canvas);
    resize();

    return {
      setState: function (next) {
        if (next === 'blocked') { lift = 0; next = 'idle'; }
        if (next === 'done') next = 'idle';      // the easing is the settle
        if (!TARGETS[next]) return;
        state = next;
        kick();
      },
      // Sound level 0..1, for a voice: the orb swells and its dashes lift with it.
      setLevel: function (v) { level = v < 0 ? 0 : v > 1 ? 1 : v; kick(); },
      // Start the thinking streams at these points (canvas CSS pixels) instead of
      // the edges: the page passes where its source logos sit. Up to six.
      setSources: function (points) {
        sources = (points || []).slice(0, STREAMS.length).map(function (pt, i) {
          return { x: pt.x, y: pt.y, bow: i % 2 ? -0.16 : 0.16 };
        });
      },
      // For checking only: renderer in use, dashes drawn, CPU ms per frame, frames per second.
      stats: function () {
        return { renderer: gl ? 'webgl2' : flat ? '2d' : 'none', dashes: drawn,
                 ms: +costMs.toFixed(2), fps: +(1000 / gapMs).toFixed(1), state: state };
      },
      destroy: function () {
        dead = true;
        if (raf) cancelAnimationFrame(raf);
        watcher.disconnect();
        document.removeEventListener('visibilitychange', onVisible);
        motion.removeEventListener('change', onMotion);
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('pointercancel', onUp);
        canvas.removeEventListener('webglcontextlost', onLost);
        canvas.removeEventListener('webglcontextrestored', onRestored);
        if (gl && !lost) {
          gl.deleteBuffer(quad); gl.deleteBuffer(inst);
          gl.deleteVertexArray(vao); gl.deleteProgram(prog);
        }
      }
    };
  }

  window.SaffronOrb = { create: create };
})();
