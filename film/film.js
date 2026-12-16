// The launch film. Every element is a function of time: seek(t) draws the frame at t seconds, so the render
// is exact and repeatable, and every scene follows the narration's real sentence timings (window.__DATA__).
'use strict';
const D = window.__DATA__;
const TOTAL = D.timing.total;
const T = Object.fromEntries(D.timing.sentences.map((s) => [s.id, s]));
const W = 1920, H = 1080;

// ---------- small toolkit ----------
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = {
  out: (t) => 1 - Math.pow(1 - t, 3),
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  back: (t) => { const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  expo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -9 * t)),
};
const prog = (t, a, b, e = ease.out) => e(clamp((t - a) / Math.max(1e-6, b - a)));
const pulse = (t, a, len) => { const x = (t - a) / len; return x < 0 || x > 1 ? 0 : Math.sin(Math.PI * x); };
const el = (cls, parent, html = '') => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; (parent || document.body).appendChild(d); return d; };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(lerp(v, b[i], t)));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const typed = (str, t, t0, cps = 28) => str.slice(0, clamp(Math.floor((t - t0) * cps), 0, str.length));
const lastSet = new WeakMap();
const setHTML = (node, html) => { if (lastSet.get(node) !== html) { node.innerHTML = html; lastSet.set(node, html); } };
const style = (node, props) => { for (const k in props) node.style[k] = props[k]; };
/** Where, between 0 and 1, a phrase falls in a sentence's speech (letters, with a beat after each full stop). */
function at(id, phrase) {
  const cap = T[id].caption;
  const weight = (s) => s.length + 3 * (s.match(/[.,?]/g) || []).length;
  const i = cap.indexOf(phrase);
  return weight(cap.slice(0, Math.max(0, i))) / weight(cap);
}
/** When a phrase begins: its first word's start where timing.json has word times, else an estimate from its letters. */
function when(id, phrase) {
  const s = T[id], i = s.caption.indexOf(phrase);
  if (s.words && s.words.length === s.caption.split(/\s+/).length && i >= 0) return s.words[s.caption.slice(0, i).split(/\s+/).filter(Boolean).length].start;
  return lerp(s.start, s.end, at(id, phrase));
}
/** Lines that appear one by one: { at, html, type?: text typed from `at` } */
function renderLines(body, lines, t) {
  const out = [];
  for (const l of lines) {
    if (t < l.at) continue;
    out.push(l.type ? l.html.replace('{}', esc(typed(l.type, t, l.at, l.cps || 30)) + (t - l.at < l.type.length / (l.cps || 30) + 0.1 ? '<span class="cursor"></span>' : '')) : l.html);
  }
  setHTML(body, out.join('\n'));
}

// ---------- ambient light ----------
const MOOD = [
  [0, ['#d97757', '#3b5bdb', '#1a2a6c']],
  [T.tuesday.start, ['#4b6fff', '#18a999', '#1a2a6c']],
  [T.silos.start, ['#5b4bdb', '#a23bc9', '#1a2a6c']],
  [T.title.start, ['#4a7dff', '#8a5cff', '#12c2b0']],
  [T.conflict.start + 3.4, ['#f2a73b', '#e8643c', '#7a3d12']],
  [T.conflict.end + 0.3, ['#4a7dff', '#8a5cff', '#12c2b0']],
  [T.settle.start + 0.9, ['#2ecc71', '#12c2b0', '#1b7a4a']],
  [T.fanout.start + 1.5, ['#4a7dff', '#8a5cff', '#12c2b0']],
  [T.known.start, ['#2ecc71', '#4a7dff', '#8a5cff']],
  [T.accounts.start, ['#8a5cff', '#12c2b0', '#4a7dff']],
  [T.close.start - 0.4, ['#4a7dff', '#8a5cff', '#12c2b0']],
];
function mood(t) {
  let i = 0;
  while (i < MOOD.length - 1 && t > MOOD[i + 1][0]) i++;
  const [t0, c0] = MOOD[i];
  const [t1, c1] = MOOD[Math.min(i + 1, MOOD.length - 1)];
  const k = t1 > t0 ? ease.inOut(clamp((t - t0) / (t1 - t0))) : 0;
  return c0.map((c, j) => mix(hex(c), hex(c1[j]), k));
}
const amb = document.getElementById('amb');
const blobs = [[0.18, 0.22, 0], [0.82, 0.28, 1], [0.3, 0.92, 2], [0.78, 0.88, 0], [0.5, 0.5, 1]].map(([x, y, c], i) => ({ x, y, c, node: el('blob', amb), i }));
const dust = document.getElementById('dust');
const motes = Array.from({ length: 44 }, (_, i) => {
  const r = (n) => { const s = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return s - Math.floor(s); };
  return { node: el('mote', dust), x: r(1), y: r(2), s: 0.4 + r(3) * 1.2, sp: 6 + r(4) * 16, ph: r(5) * 6.28, a: 0.15 + r(6) * 0.4 };
});
let flash = 0; // extra light set by the scenes
function ambient(t) {
  const cols = mood(t);
  const glow = 0.5 + 0.35 * flash;
  for (const b of blobs) {
    const [r, g, bl] = cols[b.c];
    const wob = (k) => Math.sin(t * 0.21 * (1 + b.i * 0.17) + b.i * 1.9 + k);
    style(b.node, {
      left: `${b.x * W + wob(0) * 160}px`, top: `${b.y * H + wob(2) * 110}px`,
      background: `radial-gradient(circle, rgba(${r},${g},${bl},${glow}) 0%, rgba(${r},${g},${bl},${glow * 0.35}) 30%, rgba(${r},${g},${bl},0) 64%)`,
      opacity: b.i === 4 ? 0.55 : 0.8,
    });
  }
  for (const m of motes) {
    const y = ((m.y - (t * m.sp) / H) % 1 + 1) % 1;
    style(m.node, { transform: `translate(${m.x * W + Math.sin(t * 0.4 + m.ph) * 26}px, ${y * H}px) scale(${m.s})`, opacity: m.a * (0.5 + 0.5 * Math.sin(t * 0.9 + m.ph)) });
  }
}
// ---------- windows in the style of each app (stylized, not screenshots) ----------
function win(parent, { cls, x, y, w, h, title }) {
  const node = el(`win ${cls}`, parent, `<div class="bar"><i></i><i></i><i></i><b>${title}</b></div><div class="body"></div><div class="sheen"></div><div class="ring"></div>`);
  style(node, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  return { node, body: node.querySelector('.body'), sheen: node.querySelector('.sheen'), ring: node.querySelector('.ring'), w, h };
}
const enter = (node, k, { dy = 50, from = 0.95 } = {}) => style(node, { opacity: clamp(k * 1.4), transform: `translateY(${(1 - k) * dy}px) scale(${lerp(from, 1, k)})`, filter: k < 1 ? `blur(${(1 - k) * 10}px)` : 'none' });
const sweep = (w, t, period = 5, phase = 0) => { const k = (((t + phase) % period) / period); style(w.sheen, { transform: `translateX(${lerp(-110, 110, k)}%)`, opacity: 0.9 }); };
const glowRing = (w, color, k) => style(w.ring, { boxShadow: k > 0.01 ? `0 0 0 2px rgba(${color},${0.7 * k}), 0 0 ${60 * k}px ${8 * k}px rgba(${color},${0.55 * k})` : 'none' });

const stage = document.getElementById('stage');
const scenes = [];
function scene(a, b, build, update) {
  const node = el('scene', stage);
  style(node, { transformOrigin: '0 0' });
  const s = { a, b, node, ctx: build(node) || {}, update };
  scenes.push(s);
  return s;
}
/** Camera: focus point and zoom, as a transform on the scene. */
const cam = (node, fx, fy, z) => style(node, { transform: `translate(${W / 2}px, ${H / 2}px) scale(${z}) translate(${-fx}px, ${-fy}px)` });
const camPath = (t, keys) => { // keys: [[t, fx, fy, z], ...] eased between
  let i = 0; while (i < keys.length - 1 && t > keys[i + 1][0]) i++;
  const A = keys[i], B = keys[Math.min(i + 1, keys.length - 1)];
  const k = B[0] > A[0] ? ease.inOut(clamp((t - A[0]) / (B[0] - A[0]))) : 0;
  return [lerp(A[1], B[1], k), lerp(A[2], B[2], k), lerp(A[3], B[3], k)];
};

// ================= scene 1: Monday, Tuesday =================
scene(0, T.silos.start + 0.15, (root) => {
  const claude = win(root, { cls: 't-claude', x: 120, y: 270, w: 800, h: 560, title: 'claude — ~/api' });
  const codex = win(root, { cls: 't-codex', x: 1000, y: 270, w: 800, h: 560, title: 'codex — ~/api' });
  const mon = el('chip', root, 'Monday'); style(mon, { left: '120px', top: '196px' });
  const tue = el('chip', root, 'Tuesday'); style(tue, { left: '1000px', top: '196px' });
  return { claude, codex, mon, tue };
}, (t, { claude, codex, mon, tue }, node) => {
  const m0 = T.monday.start;
  enter(claude.node, prog(t, 0.1, 1.2, ease.back)); enter(codex.node, prog(t, T.tuesday.start - 0.6, T.tuesday.start + 0.6, ease.back));
  style(mon, { opacity: prog(t, 0.5, 1.1) }); style(tue, { opacity: prog(t, T.tuesday.start - 0.3, T.tuesday.start + 0.3) });
  renderLines(claude.body, [
    { at: 0.6, html: '<div class="box" style="border-color:#d97757">✻ <b>Welcome to Claude Code!</b><br><span class="dim">/help for help · cwd: ~/api</span></div>\n' },
    { at: m0 + 0.5, html: '&gt; {}', type: 'use pnpm, not npm, in this repo', cps: 24 },
    { at: m0 + 2.2, html: '\n<span class="orange">●</span> Got it. I\'ll use pnpm for installs from now on.' },
    { at: m0 + 2.9, html: '  <span class="dim">✻ Saved to memory</span>' },
  ], t);
  const t0 = T.tuesday.start;
  renderLines(codex.body, [
    { at: t0 - 0.4, html: '<div class="box" style="border-color:#475166">&gt;_ <b>OpenAI Codex</b><br><span class="dim">directory: ~/api</span></div>\n' },
    { at: t0 + 0.4, html: '<span class="cyan">›</span> {}', type: 'add zod and install it', cps: 24 },
    { at: t0 + 1.9, html: '\n• Ran <span class="red" style="text-decoration: underline wavy #ff6b6b">npm install zod</span>' },
  ], t);
  const wrong = pulse(t, t0 + 2.0, 1.2);
  glowRing(codex, '255,107,107', t > t0 + 1.9 ? 0.5 + 0.5 * wrong : 0);
  glowRing(claude, '217,119,87', 0.5 * prog(t, m0 + 2.9, m0 + 3.4) * (1 - prog(t, t0, t0 + 0.8)));
  sweep(claude, t, 6); sweep(codex, t, 6, 2);
  const [fx, fy, z] = camPath(t, [[0, 520, 540, 1.2], [T.tuesday.start - 0.5, 520, 540, 1.25], [T.tuesday.start + 0.3, 1400, 540, 1.25], [T.tuesday.end, 1400, 540, 1.3], [T.silos.start + 0.1, 960, 540, 1.0]]);
  cam(node, fx, fy, z);
  flash = 0.2 + 0.3 * prog(t, t0 + 1.9, t0 + 2.4);
});

// ================= scene 2: five memories, no overlap =================
scene(T.silos.start - 0.3, T.title.start + 0.4, (root) => {
  const spec = [
    ['CLAUDE.md', '- Use pnpm for installs.', '217,119,87', 480, 290],
    ['AGENTS.md', '- Use npm for installs.', '108,182,255', 1440, 290],
    ['GEMINI.md', '- Run the linter first.', '140,160,255', 330, 600],
    ['.cursor/rules', '- Prefer small commits.', '230,230,235', 1590, 600],
    ['Claude auto-memory', 'Staging DB is rag-staging.', '217,119,87', 960, 790],
  ];
  const cards = spec.map(([name, line, rgb, cx, cy]) => {
    const c = el('card', root, `<h4>${name}</h4>${line}`);
    style(c, { left: `${cx - 190}px`, top: `${cy - 55}px`, borderColor: `rgba(${rgb},.45)` });
    return { node: c, cx, cy, rgb };
  });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', W); svg.setAttribute('height', H); svg.style.cssText = 'position:absolute;left:0;top:0';
  root.insertBefore(svg, root.firstChild);
  const stubs = cards.map((c) => { const l = document.createElementNS(svg.namespaceURI, 'line'); l.setAttribute('stroke', `rgba(${c.rgb},.5)`); l.setAttribute('stroke-width', '2'); l.setAttribute('stroke-dasharray', '6 10'); svg.appendChild(l); return l; });
  return { cards, stubs };
}, (t, { cards, stubs }, node) => {
  const out = prog(t, T.title.start - 0.5, T.title.start + 0.25, ease.inOut);
  cards.forEach((c, i) => {
    const k = prog(t, T.silos.start + i * 0.45, T.silos.start + i * 0.45 + 0.9, ease.back);
    const dx = (c.cx - 960) * 0.35, dy = (c.cy - 540) * 0.35;
    const fl = Math.sin(t * 0.9 + i * 1.3) * 7;
    style(c.node, {
      opacity: clamp(k * 1.5) * (1 - out),
      transform: `translate(${(1 - k) * dx - out * (c.cx - 960)}px, ${(1 - k) * dy + fl - out * (c.cy - 540)}px) scale(${lerp(0.9, 1, k) * (1 - 0.7 * out)})`,
      filter: k < 1 ? `blur(${(1 - k) * 8}px)` : 'none',
    });
    // a stub heads for the middle and stops short: nothing connects
    const x0 = c.cx, y0 = c.cy, f = 0.38 * k;
    stubs[i].setAttribute('x1', x0); stubs[i].setAttribute('y1', y0);
    stubs[i].setAttribute('x2', lerp(x0, 960, f)); stubs[i].setAttribute('y2', lerp(y0, 540, f));
    stubs[i].setAttribute('stroke-dashoffset', -t * 12); stubs[i].style.opacity = (1 - out) * 0.9;
  });
  cam(node, 960, 540, lerp(1.06, 1.0, prog(t, T.silos.start, T.title.start)));
  flash = 0.15;
});

// ================= scene 3: the real terminal =================
const SPAN = { g: 'green', y: 'amber', c: 'cyan', r: 'red' };
const lineHTML = (spans) => spans.map((s) => `<span class="${[SPAN[s.color] || '', s.bold ? 'bold' : '', s.dim ? 'dim' : ''].join(' ')}">${esc(s.text)}</span>`).join('');
const plain = (spans) => spans.map((s) => s.text).join('');
/** A line too long for the window wraps between its [key] choices, with the second part indented, as a terminal that
 *  wrapped it neatly would show it. Only how it wraps is styled: the characters are the ones printed. */
const fitHTML = (spans) => {
  const text = plain(spans);
  if (text.length <= 100 || spans.length !== 1 || !/\[\w\] /.test(text)) return lineHTML(spans);
  const parts = text.split(/(?<=\S)(  )(?=\[)/).map((p) => (p === '  ' ? p : `<span style="white-space:pre">${esc(p)}</span>`)).join('');
  return `<span style="display:inline-block;width:100%;padding-left:6ch;text-indent:-6ch">${parts}</span>`;
};
// What harnessmem printed (capture.mjs). The first sync is shown up to its line about review; what it prints after that
// (what a first sync changed, and the question about hooks) is cropped. The review is shown whole.
const RUN = D.transcript.runs;
const FIRST = RUN[0].lines.slice(0, RUN[0].lines.findIndex((l) => /needs your review/.test(plain(l))) + 1);
const SECOND = RUN[1].lines;
const ASK = SECOND.findIndex((s) => /^\s*> /.test(plain(s)));
const ANSWER = plain(SECOND[ASK]).replace(/^\s*>\s*/, ''); // the key really pressed: 1, keep pnpm
scene(T.title.start - 0.5, T.fanout.start - 0.55, (root) => {
  const mark = el('wordmark grad', root, 'harnessmem'); style(mark, { top: '400px', transformOrigin: '50% 50%' });
  const term = win(root, { cls: 't-codex', x: 240, y: 130, w: 1440, h: 640, title: 'zsh — ~/api' });
  style(term.node, { background: '#0b0e14' });
  style(term.body, { fontSize: '21px', lineHeight: '30px', padding: '22px 30px' });
  const key = el('key', root, esc(ANSWER)); style(key, { left: '1470px', top: '800px' });
  const badge = el('pill', root, '<span class="green">✓</span>&nbsp; Settled'); style(badge, { left: '1330px', top: '812px', fontSize: '28px', borderColor: 'rgba(76,211,123,.5)' });
  return { mark, term, key, badge };
}, (t, { mark, term, key, badge }, node) => {
  const first = FIRST, second = SECOND;
  // the wordmark, then it makes room
  const intro = prog(t, T.title.start - 0.1, T.title.start + 0.9);
  const away = prog(t, T.conflict.start - 0.1, T.conflict.start + 0.8, ease.inOut);
  style(mark, { opacity: clamp(intro * 1.4) * (1 - 0.0 * away), filter: `blur(${(1 - intro) * 16}px)`, transform: `translate(${-away * 640}px, ${-away * 410}px) scale(${lerp(0.85, 1, intro) * lerp(1, 0.3, away)})` });
  const rise = prog(t, T.conflict.start - 0.1, T.conflict.start + 0.9, ease.back);
  enter(term.node, rise, { dy: 90, from: 0.93 });
  // phase 1: harnessmem
  const c0 = T.conflict.start + 0.3;
  const p2 = T.conflict.end + 0.35; // phase 2 begins
  const outLines = first.map((spans, i) => ({ at: c0 + 1.2 + i * 0.26, html: lineHTML(spans) }));
  let lines;
  if (t < p2) {
    const hot = t > T.conflict.start + 3.0;
    lines = [{ at: c0, html: '<span class="cyan">$</span> {}', type: 'harnessmem', cps: 14 }, ...outLines.map((l, i) => (hot && /conflict held/.test(plain(first[i])) ? { ...l, html: `<span style="background:rgba(242,180,65,.20);box-shadow:0 0 0 6px rgba(242,180,65,.20);border-radius:4px">${l.html}</span>` } : l))];
  } else {
    const idx = ASK;
    const K = T.settle.start + 0.12; // the keypress
    // the question is printed in full, and waits at its prompt, a moment before the key comes down
    const q0 = Math.min(p2 + 1.35, K - 0.85);
    const q = second.slice(0, idx).map((s, i) => ({ at: q0 + i * 0.07, html: fitHTML(s) }));
    const ans = { at: q0 + idx * 0.07 + 0.1, html: t >= K ? `   > ${t >= K ? `<span class="bold">${esc(ANSWER)}</span>` : ''}` : '   > <span class="cursor"></span>' };
    const rest = second.slice(idx + 1).map((s, i) => ({ at: K + 0.45 + i * 0.17, html: lineHTML(s) }));
    lines = [{ at: p2, html: '<span class="cyan">$</span> {}', type: 'harnessmem review', cps: 22 }, ...q, ans, ...rest];
  }
  renderLines(term.body, lines, t);
  // the keypress
  const K = T.settle.start + 0.12;
  const kin = prog(t, K - 0.9, K - 0.2, ease.back), kdown = pulse(t, K, 0.28), kout = prog(t, K + 0.9, K + 1.4);
  style(key, { opacity: kin * (1 - kout), transform: `translateY(${(1 - kin) * 70 + kdown * 10}px) scale(${1 - kdown * 0.04})`, boxShadow: `0 ${10 - kdown * 8}px 0 #151827, 0 26px 50px rgba(0,0,0,.5)` });
  const settled = prog(t, T.settle.start + 1.15, T.settle.start + 1.7, ease.back);
  style(badge, { opacity: clamp(settled * 1.5), transform: `scale(${lerp(0.8, 1, settled)})` });
  sweep(term, t, 7);
  glowRing(term, t < T.conflict.end + 0.3 ? '242,180,65' : '76,211,123', t > T.conflict.start + 3.0 && t < T.conflict.end + 0.3 ? 0.45 + 0.25 * Math.sin(t * 5) : settled * 0.7);
  const z = camPath(t, [[T.title.start, 960, 540, 1.0], [T.conflict.start + 0.9, 960, 540, 1.0], [T.conflict.start + 3.2, 840, 400, 1.14], [T.conflict.end + 0.3, 960, 540, 1.04], [T.settle.start, 1000, 480, 1.08], [T.settle.end + 1, 960, 470, 1.04]]);
  cam(node, z[0], z[1], z[2]);
  flash = (t > T.conflict.start + 3.0 && t < T.conflict.end + 0.3) ? 0.9 : 0.25 + 0.6 * settled;
});

// ================= scene 4: one rule, every harness =================
const HARNESS = [
  { id: 'claude', name: 'Claude Code', cls: 't-claude', rgb: '217,119,87', cx: 390, cy: 300, rot: 14,
    file: '~/.claude/CLAUDE.md', rule: '✓ Use pnpm for installs.', pre: '&gt; ', run: '<span class="orange">●</span> Running <b>pnpm install</b>' },
  { id: 'codex', name: 'Codex', cls: 't-codex', rgb: '108,182,255', cx: 960, cy: 270, rot: 0,
    file: '~/.codex/AGENTS.md', rule: '+ Use pnpm for installs.', pre: '<span class="cyan">›</span> ', run: '• Ran <b>pnpm install</b>' },
  { id: 'grok', name: 'Grok Build', cls: 't-grok', rgb: '235,235,240', cx: 1530, cy: 300, rot: -14,
    file: '.cursor/rules/harnessmem.mdc', rule: '+ Use pnpm for installs.', pre: '', run: 'Ran <b>pnpm install</b>' },
  { id: 'anti', name: 'Antigravity', cls: 't-anti', rgb: '138,160,255', cx: 670, cy: 690, rot: 8,
    file: '~/.gemini/GEMINI.md', rule: '+ Use pnpm for installs.', pre: '', run: 'Ran <b>pnpm install</b>' },
  { id: 't3', name: 'T3 Code', cls: 't-t3', rgb: '94,231,200', cx: 1250, cy: 690, rot: -8,
    file: 'threads: Claude Code · Codex', rule: 'Each thread reads its agent\'s own files.', pre: '', run: 'Ran <b>pnpm install</b>' },
];
const cues = [when('fanout', 'Claude Code.'), when('fanout', 'Codex.'), when('fanout', 'Grok Build.'), when('fanout', 'Antigravity.'), when('fanout', 'Even T3')];
scene(T.fanout.start - 0.2, T.known.end + 0.4, (root) => {
  const persp = el('', root); style(persp, { position: 'absolute', inset: 0 }); // no tilt: a tilted window is resampled (3D) or glyph-snapped (skew); flat text stays vector-sharp at 4K
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', W); svg.setAttribute('height', H); svg.style.cssText = 'position:absolute;left:0;top:0';
  persp.appendChild(svg);
  const wins = HARNESS.map((h) => {
    const w = win(persp, { cls: h.cls, x: h.cx - 255, y: h.cy - 150, w: 510, h: 300, title: h.name });
    style(w.body, { fontSize: '19px', lineHeight: '1.55', padding: '20px 24px' });
    const l = document.createElementNS(svg.namespaceURI, 'line');
    l.setAttribute('x1', 960); l.setAttribute('y1', 540); l.setAttribute('x2', h.cx); l.setAttribute('y2', h.cy);
    l.setAttribute('stroke', `rgb(${h.rgb})`); l.setAttribute('stroke-width', 4); l.setAttribute('stroke-linecap', 'round'); svg.appendChild(l);
    return { ...w, h, line: l };
  });
  const hub = el('', persp); style(hub, { position: 'absolute', left: '900px', top: '480px', width: '120px', height: '120px', borderRadius: '50%', background: 'radial-gradient(circle, rgba(255,255,255,.95), rgba(138,180,255,.4) 45%, rgba(138,180,255,0) 70%)' });
  return { wins, hub, svg };
}, (t, { wins, hub }, node) => {
  const t0 = T.fanout.start;
  const known0 = T.known.start;
  const heroIn = prog(t, t0 - 0.2, t0 + 0.9);
  style(hub, { opacity: heroIn * (1 - prog(t, known0, known0 + 0.6) * 0.6), transform: `scale(${1 + 0.15 * Math.sin(t * 3)})` });
  wins.forEach((w, i) => {
    const h = w.h;
    const k = prog(t, t0 - 0.1 + i * 0.12, t0 + 0.9 + i * 0.12, ease.back);
    const lit = pulse(t, cues[i], 1.9) * (t < known0 ? 1 : 0);
    const got = t >= cues[i];
    style(w.node, {
      opacity: clamp(k * 1.5) * (got || t >= known0 ? 1 : 0.6),
      transform: `translate(${Math.sin(t * 0.35 + i) * Math.abs(h.rot) * 0.5}px, ${(1 - k) * 80 + Math.sin(t * 0.8 + i) * 6}px) scale(${(1 - Math.abs(h.rot) * 0.0035) * lerp(0.9, 1, k) * (1 + 0.07 * lit)})`,
      filter: k < 1 ? `blur(${(1 - k) * 10}px)` : 'none',
    });
    glowRing(w, h.rgb, lit * 0.9);
    sweep(w, t, 6, i * 1.3);
    // the beam from the middle to the window that was just named
    const bk = prog(t, cues[i] - 0.15, cues[i] + 0.6, ease.inOut);
    const len = Math.hypot(h.cx - 960, h.cy - 540);
    w.line.setAttribute('stroke-dasharray', `${len * 0.28} ${len * 2}`);
    w.line.setAttribute('stroke-dashoffset', -(bk * len * 1.28) + len * 0.28);
    w.line.style.opacity = t < cues[i] - 0.15 || t > cues[i] + 0.9 ? 0 : 1;
    // what each window shows: the rule landing in its own file, then a fresh session that already knows
    const ses = known0 + 0.2 + i * 0.28;
    if (t < known0) {
      renderLines(w.body, [
        { at: 0, html: `<span class="dim">${h.file}</span>\n` },
        { at: cues[i] + 0.2, html: `<span class="green">${h.rule}</span>` },
      ], t);
    } else {
      renderLines(w.body, [
        { at: 0, html: '<span class="dim">new session</span>\n' },
        { at: ses, html: `${h.pre}{}`, type: 'install the dependencies', cps: 30 },
        { at: ses + 1.0, html: `\n${h.run}` },
        { at: ses + 1.5, html: ' <span class="green">✓</span>' },
      ], t);
    }
  });
  const z = camPath(t, [[t0 - 0.3, 960, 560, 1.12], [T.fanout.end, 960, 540, 0.98], [known0 + 1.5, 960, 540, 1.04], [T.known.end + 0.4, 960, 540, 1.0]]);
  cam(node, z[0], z[1], z[2]);
  flash = 0.3 + 0.5 * Math.max(...cues.map((c) => pulse(t, c, 1.5)));
});

// ================= scene 5: a work account asks first =================
scene(T.accounts.start - 0.3, T.plain.start + 0.1, (root) => {
  const w = win(root, { cls: 't-claude', x: 350, y: 150, w: 1220, h: 740, title: 'claude — ~/ledger' });
  const personal = el('card', root, '<h4>Personal</h4><span class="green">●</span> 12 preferences<br><span class="dim">pnpm · small commits · tests first</span>');
  const work = el('card', root, '<h4>Work</h4><svg width="22" height="22" viewBox="0 0 24 24" style="vertical-align:-4px;margin-right:8px" fill="none" stroke="#8ab4ff" stroke-width="2"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>Starts empty<br><span class="dim">learns only from itself</span>');
  style(personal, { left: '300px', top: '420px', width: '470px' }); style(work, { left: '1150px', top: '420px', width: '470px', borderColor: 'rgba(138,180,255,.5)' });
  const bar = el('', root); style(bar, { position: 'absolute', left: '959px', top: '330px', width: '2px', height: '320px', background: 'linear-gradient(transparent, rgba(255,255,255,.5), transparent)' });
  return { w, personal, work, bar };
}, (t, { w, personal, work, bar }, node) => {
  const a0 = T.accounts.start;
  const sel = prog(t, a0 + 3.0, a0 + 3.25); // the choice is made
  const split = prog(t, a0 + 3.7, a0 + 4.5, ease.inOut);
  enter(w.node, prog(t, a0 - 0.2, a0 + 0.8, ease.back));
  style(w.node, { opacity: clamp(prog(t, a0 - 0.2, a0 + 0.6) * 1.4) * (1 - split), transform: `translateY(${(1 - prog(t, a0 - 0.2, a0 + 0.8, ease.back)) * 50}px) scale(${lerp(1, 0.86, split)})` });
  const opt = (i, label, note, on) => `<div style="padding:9px 16px;border-radius:9px;margin:5px 0;${on ? 'background:rgba(217,119,87,.18);outline:1.5px solid #d97757' : ''}"><span class="orange">${on ? '❯' : '&nbsp;'}</span> <b>${i}. ${label}</b>${note ? `<br><span class="dim" style="font-size:18px;margin-left:30px">${note}</span>` : ''}</div>`;
  const hover = t < a0 + 2.1 ? 2 : 1;
  const on = (n) => (sel > 0.5 ? n === 1 : hover === n);
  renderLines(w.body, [
    { at: a0 - 0.1, html: '<div class="box" style="border-color:#d97757">✻ <b>Welcome to Claude Code!</b><br><span class="dim">/help for help · cwd: ~/ledger</span></div>\n' },
    { at: a0 + 0.5, html: `<div style="border:1.5px solid #5a5450;border-radius:12px;padding:18px 22px;margin-top:8px;font-family:var(--ui);font-size:23px;line-height:1.35"><div style="font-weight:600;margin-bottom:8px">How should this account be treated?</div>${opt(1, 'Keep it separate', 'Right for a work account: starts empty, learns only from itself', on(1))}${opt(2, 'Same person, same preferences', 'Share everything with it', on(2))}${opt(3, 'Bring over only some', 'Choose in a terminal', on(3))}${opt(4, 'Not now', '', on(4))}</div>` },
    { at: a0 + 3.3, html: '\n<span class="green">✓</span> Kept separate as <b>work</b>' },
  ], t);
  glowRing(w, '217,119,87', 0.5 * prog(t, a0 + 0.5, a0 + 1.0) * (1 - split));
  const k = prog(t, a0 + 4.0, a0 + 5.0, ease.back), k2 = prog(t, a0 + 4.25, a0 + 5.25, ease.back);
  style(personal, { opacity: clamp(k * 1.5), transform: `translateX(${(1 - k) * -80}px) scale(${lerp(0.92, 1, k)})` });
  style(work, { opacity: clamp(k2 * 1.5), transform: `translateX(${(1 - k2) * 80}px) scale(${lerp(0.92, 1, k2)})` });
  style(bar, { opacity: prog(t, a0 + 4.5, a0 + 5.2), transform: `scaleY(${prog(t, a0 + 4.5, a0 + 5.4)})` });
  sweep(w, t, 6);
  const z = camPath(t, [[a0 - 0.3, 960, 540, 1.1], [a0 + 3.0, 960, 560, 1.18], [a0 + 4.5, 960, 540, 1.0], [T.plain.start, 960, 540, 1.04]]);
  cam(node, z[0], z[1], z[2]);
  flash = 0.3 + 0.3 * split;
});

// ================= scene 6: close =================
scene(T.plain.start - 0.2, TOTAL + 1, (root) => {
  const mark = el('wordmark grad', root, 'harnessmem'); style(mark, { top: '270px' });
  const tag = el('', root, 'One memory, every coding agent.'); style(tag, { position: 'absolute', left: 0, right: 0, top: '450px', textAlign: 'center', font: '500 48px var(--ui)', color: 'rgba(255,255,255,.85)', letterSpacing: '-.01em' });
  const cmd = el('pill', root, ''); style(cmd, { left: '690px', top: '600px', width: '540px', textAlign: 'center', font: '500 34px var(--mono)', background: 'rgba(8,10,16,.8)' });
  const pills = ['No server', 'No account', 'No dependencies', 'Just Markdown'].map((s) => el('pill', root, s));
  return { mark, tag, cmd, pills };
}, (t, { mark, tag, cmd, pills }, node) => {
  const p0 = T.plain.start;
  pills.forEach((p, i) => {
    const cue = i === 3 ? when('plain', 'Just Markdown') : when('plain', ['No server.', 'No account.', 'No dependencies.'][i]);
    const k = prog(t, cue - 0.1, cue + 0.6, ease.back);
    const row = 4; const widths = [200, 230, 310, 270]; const gap = 28;
    const total = widths.reduce((a, b) => a + b, 0) + gap * 3; let x = (W - total) / 2; for (let j = 0; j < i; j++) x += widths[j] + gap;
    style(p, { left: `${x}px`, top: `${lerp(470, 760, prog(t, T.close.start - 0.5, T.close.start + 0.9, ease.inOut))}px`, width: `${widths[i]}px`, textAlign: 'center', opacity: clamp(k * 1.4) * (t > T.close.start - 0.2 ? 0.55 : 1), transform: `translateY(${(1 - k) * 30}px) scale(${lerp(0.9, 1, k)})`, borderColor: `rgba(138,180,255,${0.25 + 0.4 * pulse(t, cue, 1.0)})` });
  });
  const mk = prog(t, T.close.start - 0.3, T.close.start + 1.0);
  style(mark, { opacity: mk, filter: `blur(${(1 - mk) * 14}px)`, transform: `scale(${lerp(0.9, 1, mk)})` });
  style(tag, { opacity: prog(t, T.close.start + 0.9, T.close.start + 1.6), transform: `translateY(${(1 - prog(t, T.close.start + 0.9, T.close.start + 1.6)) * 16}px)` });
  const c0 = T.close.start + 1.4;
  setHTML(cmd, `<span class="cyan">$</span> ${esc(typed('npx harnessmem-cli', t, c0, 16))}${t < c0 + 1.2 ? '<span class="cursor"></span>' : ''}`);
  style(cmd, { opacity: prog(t, c0 - 0.2, c0 + 0.2) });
  cam(node, 960, 540, lerp(1.02, 1.0, prog(t, p0, TOTAL)));
  flash = 0.7;
});

// ================= captions, fades, and the one entry point =================
const cap = document.getElementById('cap');
const fade = document.getElementById('fade');
let capIdx = -1;
window.seek = (t) => {
  // A frame must depend on t alone, never on the frame drawn before it: the render draws stretches of the film
  // in parallel, so the frame before is often from somewhere else entirely. The scenes set this frame's extra
  // light first, and only then is the ambient light drawn with it.
  flash = 0;
  // Draw every frame from scratch. Chromium keeps what it drew for the frame before and reuses it where it can, and a
  // reused edge can be rounded one level differently from a fresh one; taking the page out of layout and back drops
  // all of that, so a frame looks the same whichever frame was drawn before it.
  document.body.style.display = 'none'; void document.body.offsetHeight; document.body.style.display = '';
  for (const s of scenes) {
    const v = t >= s.a - 0.5 && t <= s.b + 0.5;
    const op = clamp((t - s.a + 0.35) / 0.5) * clamp((s.b + 0.35 - t) / 0.5);
    s.node.style.display = v ? 'block' : 'none';
    if (v) { s.update(t, s.ctx, s.node); s.node.style.opacity = op; }
  }
  ambient(t);
  const cur = D.timing.sentences.findIndex((x) => t >= x.start - 0.05 && t <= x.end + 0.3);
  if (cur !== capIdx) { capIdx = cur; cap.textContent = cur >= 0 ? D.timing.sentences[cur].caption : ''; }
  if (cur >= 0) { const x = D.timing.sentences[cur]; cap.style.opacity = clamp((t - x.start + 0.05) / 0.3) * clamp((x.end + 0.3 - t) / 0.3); cap.style.transform = `translateY(${(1 - clamp((t - x.start + 0.05) / 0.4)) * 12}px)`; } else cap.style.opacity = 0;
  fade.style.opacity = Math.max(1 - clamp(t / 0.7), clamp((t - (TOTAL - 1.3)) / 1.2));
  return true;
};
window.__ready = true;
