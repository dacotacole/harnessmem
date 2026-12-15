#!/usr/bin/env node
// Builds docs/demo.svg: an animated terminal recording of harnessmem catching two agents that disagree
// and settling it in one keypress. The text in it is not written by hand. It is what the real command
// printed in a throwaway home folder, run in a pseudo-terminal with the keypresses sent when each
// prompt appeared; only the timing is redone so the animation reads well.
//
//   node scripts/make-demo.mjs            writes docs/demo.svg
//
// Needs `script` (util-linux on Linux, built in on macOS) to give the commands a terminal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(root, 'bin', 'harnessmem.js');
const OUT = path.join(root, 'docs', 'demo.svg');

// A throwaway home: Claude Code says pnpm, Codex says npm.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-demo-')));
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), text); };
put('.claude/CLAUDE.md', '- Use pnpm for installs.\n- Write the failing test before the fix.\n');
put('.codex/AGENTS.md', '- Use npm for installs.\n');
put('.harnessmem/local/asked.json', JSON.stringify({ hooks_offer: new Date().toISOString() })); // the one-time hooks offer is not the story
const project = path.join(home, 'api');
fs.mkdirSync(project);
spawnSync('git', ['init', '-q', project]);
const env = { ...process.env, HARNESSMEM_HOME_DIR: home, TERM: 'xterm-256color' };
delete env.NO_COLOR;

/** Run a command in a terminal; answer each prompt as it appears. Returns everything it printed. */
function session(args, answers = []) {
  return new Promise((resolve, reject) => {
    const inner = `node ${JSON.stringify(BIN)} ${args}`;
    const argv = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', inner] : ['-qec', inner, '/dev/null'];
    const child = spawn('script', argv, { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let seen = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`timed out: ${args}; it had printed ${JSON.stringify(out.slice(-400))}`)); }, 30000);
    child.stdout.on('data', (d) => {
      out += d;
      const next = answers[0];
      // Readline redraws the prompt with cursor movements; look at the text only.
      if (next && next.when.test(out.slice(seen).replace(/\x1b\[[\d;]*[A-Za-z]/g, ''))) {
        seen = out.length;
        answers.shift();
        setTimeout(() => child.stdin.write(next.send), 80);
      }
    });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

// ---- turn what a terminal printed into lines of styled pieces ----
function lines(raw) {
  const text = raw.replace(/\r/g, '').replace(/\x1b\[\d*[GJKH]/g, '');
  return text.split('\n').map((line) => {
    const spans = [];
    let style = { bold: false, dim: false, color: '' };
    let at = 0;
    for (const m of line.matchAll(/\x1b\[([\d;]*)m/g)) {
      if (m.index > at) spans.push({ text: line.slice(at, m.index), ...style });
      for (const code of (m[1] || '0').split(';').map(Number)) {
        if (code === 0) style = { bold: false, dim: false, color: '' };
        else if (code === 1) style = { ...style, bold: true };
        else if (code === 2) style = { ...style, dim: true };
        else if ({ 32: 'g', 33: 'y', 36: 'c', 31: 'r' }[code]) style = { ...style, color: { 32: 'g', 33: 'y', 36: 'c', 31: 'r' }[code] };
      }
      at = m.index + m[0].length;
    }
    if (at < line.length) spans.push({ text: line.slice(at), ...style });
    return spans;
  });
}

const COLS = 100;
/** Break a line that is wider than the picture at a double space, keeping what it says. */
function wrap(spans) {
  const plain = spans.map((s) => s.text).join('');
  if (plain.length <= COLS) return [spans];
  const out = [];
  let cur = [];
  let width = 0;
  for (const s of spans) {
    for (const part of s.text.split(/(?<=\S {2})(?=\S)/)) {
      if (width + part.length > COLS && cur.length) { out.push(cur); cur = [{ text: '      ', bold: false, dim: false, color: '' }]; width = 6; }
      cur.push({ ...s, text: part });
      width += part.length;
    }
  }
  out.push(cur);
  return out;
}

const trim = (ls) => { while (ls.length && !ls[ls.length - 1].map((s) => s.text).join('').trim()) ls.pop(); while (ls.length && !ls[0].map((s) => s.text).join('').trim()) ls.shift(); return ls; };

const first = trim(lines(await session('')).flatMap(wrap));
const asked = await session('review', [
  { when: /> $/, send: '1\n' }, // pnpm, the rule the README's story says you taught
  { when: /\[y\/N\] $/, send: 'y\n' },
]);
// The keypress is typed into the prompt by the terminal itself; take what it printed.
const second = trim(lines(asked).flatMap(wrap));
fs.rmSync(home, { recursive: true, force: true });

// ---- lay it out as an animation ----
const W = 860;
const LH = 19;
const PAD = 24;
const TOP = 54;
const typed = (cmd) => [{ text: '$ ', bold: false, dim: false, color: 'c' }, ...[...cmd].map((ch) => ({ text: ch, bold: false, dim: false, color: '', typed: true }))];
const segments = [
  { cmd: 'harnessmem', body: first },
  { cmd: 'harnessmem review', body: second },
];
const HOLD = 3.2;
let t = 0.6;
const items = []; // { at, until, y, spans }
const rows = Math.max(...segments.map((s) => s.body.length + 2));
const H = TOP + rows * LH + PAD;
const segTimes = [];
for (const seg of segments) {
  const start = t;
  let y = TOP + LH;
  const cmdAt = t;
  items.push({ at: cmdAt, y, spans: typed(seg.cmd), type: true, seg: segTimes.length });
  t += seg.cmd.length * 0.06 + 0.5;
  y += LH;
  seg.body.forEach((spans, i) => {
    const plain = spans.map((s) => s.text).join('');
    // The question waits for a moment before the answer is typed, as a person would read it.
    items.push({ at: t, y, spans, seg: segTimes.length });
    y += LH;
    t += plain.trim() ? 0.16 : 0.05;
    if (/> $|> \S?$/.test(plain)) t += 1.6;
  });
  t += HOLD;
  segTimes.push({ start, end: t });
}
const TOTAL = t + 0.4;
const pct = (s) => Math.min(100, (s / TOTAL) * 100).toFixed(3);
const COLORS = { g: '#3fb950', y: '#d29922', c: '#58a6ff', r: '#f85149', '': '#e6edf3' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let css = '';
let body = '';
let n = 0;
const keyframes = (id, from, until, prop) => `.${id}{animation:${id} ${TOTAL}s steps(1,end) infinite}@keyframes ${id}{0%,${pct(from)}%{${prop}:0}${pct(from + 0.001)}%,${pct(until)}%{${prop}:1}${pct(until + 0.001)}%,100%{${prop}:0}}`;
// One <text> per line, its pieces flowing one after another: the browser's own font decides how wide each is,
// so nothing overlaps or collapses whatever monospace font the reader has.
for (const it of items) {
  const end = segTimes[it.seg].end;
  const style = (s) => `fill="${COLORS[s.color]}"${s.bold ? ' font-weight="700"' : ''}`;
  if (it.type) {
    // A typed command appears one character at a time.
    let k = 0;
    const pieces = it.spans.map((sp) => {
      if (!sp.typed) return `<tspan ${style(sp)}>${esc(sp.text)}</tspan>`;
      const id = `k${n++}`;
      css += keyframes(id, it.at + 0.1 + (k++) * 0.06, end, 'fill-opacity');
      return `<tspan class="${id}" ${style(sp)}>${esc(sp.text)}</tspan>`;
    }).join('');
    const id = `k${n++}`;
    css += keyframes(id, it.at, end, 'opacity');
    body += `<text class="${id}" x="${PAD}" y="${it.y}" xml:space="preserve">${pieces}</text>`;
  } else {
    const id = `k${n++}`;
    css += keyframes(id, it.at, end, 'opacity');
    const pieces = it.spans.map((sp) => `<tspan ${style(sp)}${sp.dim ? ' fill-opacity=".62"' : ''}>${esc(sp.text)}</tspan>`).join('');
    body += `<text class="${id}" x="${PAD}" y="${it.y}" xml:space="preserve">${pieces}</text>`;
  }
}

const transcript = segments.map((s) => `$ ${s.cmd}\n${s.body.map((l) => l.map((x) => x.text).join('')).join('\n')}`).join('\n\n');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" role="img" aria-labelledby="t d">
<title id="t">harnessmem catching a conflict between two coding agents and resolving it</title>
<desc id="d">${esc(transcript)}</desc>
<style>text{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;white-space:pre}${css}</style>
<rect width="${W}" height="${H}" rx="10" fill="#0d1117"/>
<rect width="${W}" height="34" rx="10" fill="#161b22"/><rect y="24" width="${W}" height="10" fill="#161b22"/>
<circle cx="22" cy="17" r="6" fill="#ff5f56"/><circle cx="42" cy="17" r="6" fill="#ffbd2e"/><circle cx="62" cy="17" r="6" fill="#27c93f"/>
${body}
</svg>
`;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, svg);
console.log(`wrote ${path.relative(process.cwd(), OUT)} (${(svg.length / 1024).toFixed(1)} KB, ${TOTAL.toFixed(1)}s loop)`);
