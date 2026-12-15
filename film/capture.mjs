#!/usr/bin/env node
// Runs harnessmem for real and writes what it printed, and what it wrote, for the film to replay.
//
//   node film/capture.mjs <out-dir> [--bin /path/to/bin/harnessmem.js]     writes <out-dir>/transcript.json
//
// The run, in a throwaway home folder this script creates and removes itself (under $TMPDIR):
//   - Claude Code says "- Use pnpm for installs." (~/.claude/CLAUDE.md), Codex says "- Use npm for installs."
//     (~/.codex/AGENTS.md), and the folders that make Gemini CLI, GitHub Copilot and the Grok Build terminal count
//     as installed are there, empty, so the settled rule has five places to land.
//   - `harnessmem` (the first sync), at a terminal; the hooks question it asks at the end is answered `n`.
//   - every agent's file, as the first sync left it.
//   - `harnessmem review`, answering `1` (keep pnpm, the rule the story says you taught) and then `y` (delete the
//     losing line from Codex's file).
//   - every agent's file, as the review left it.
// Each command's output keeps its colours, as lines of styled pieces: { text, bold, dim, color }, color '' | g | y | c | r.
// The film shows contiguous runs of these lines and crops; it never rewrites one.
// Needs `script` (util-linux on Linux, built in on macOS) to give the commands a terminal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const outDir = path.resolve(argv.find((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--'))) || '.');
const BIN = path.resolve(opt('bin', path.join(here, '..', 'bin', 'harnessmem.js')));
const version = JSON.parse(fs.readFileSync(path.join(path.dirname(BIN), '..', 'package.json'), 'utf8')).version;

// ---- the throwaway home ----
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-film-')));
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), text); };
put('.claude/CLAUDE.md', '- Use pnpm for installs.\n');
put('.codex/AGENTS.md', '- Use npm for installs.\n');
for (const d of ['.gemini', '.copilot', '.grok']) fs.mkdirSync(path.join(home, d));
const project = path.join(home, 'api');
fs.mkdirSync(project);
spawnSync('git', ['init', '-q', project]);

// The tool must see this home and nothing else, and must not think an agent is running it (that changes what it says).
const env = { PATH: process.env.PATH, HOME: home, HARNESSMEM_HOME_DIR: home, TERM: 'xterm-256color', LANG: 'C.UTF-8' };

/** Run a command in a terminal; answer each prompt as it appears. Returns everything it printed. */
function session(args, answers = []) {
  return new Promise((resolve, reject) => {
    const inner = `stty cols 120 rows 40 2>/dev/null; node ${JSON.stringify(BIN)} ${args}`;
    const a = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', inner] : ['-qec', inner, '/dev/null'];
    const child = spawn('script', a, { cwd: project, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let seen = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`timed out: harnessmem ${args}; it had printed ${JSON.stringify(out.slice(-400))}`)); }, 30000);
    child.stdout.on('data', (d) => {
      out += d;
      const next = answers[0];
      // Readline redraws the prompt with cursor movements; look at the text only.
      if (next && next.when.test(out.slice(seen).replace(/\x1b\[[\d;?]*[A-Za-z]/g, ''))) {
        seen = out.length;
        answers.shift();
        setTimeout(() => child.stdin.write(next.send), 80);
      }
    });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); if (answers.length) reject(new Error(`harnessmem ${args}: never asked ${answers[0].when}`)); else resolve(out); });
  });
}

// ---- what a terminal printed, as lines of styled pieces ----
const COLORS = { 31: 'r', 32: 'g', 33: 'y', 36: 'c' };
function lines(raw) {
  const text = raw.replace(/\r/g, '').replace(/\x1b\[\?[\d;]*[A-Za-z]/g, '').replace(/\x1b\[\d*[GJKH]/g, '');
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
        else if (code === 22) style = { ...style, bold: false, dim: false };
        else if (code === 39) style = { ...style, color: '' };
        else if (COLORS[code]) style = { ...style, color: COLORS[code] };
      }
      at = m.index + m[0].length;
    }
    if (at < line.length) spans.push({ text: line.slice(at), ...style });
    return spans.filter((s) => s.text.length);
  });
}
const plain = (l) => l.map((s) => s.text).join('');
const trim = (ls) => { while (ls.length && !plain(ls[ls.length - 1]).trim()) ls.pop(); while (ls.length && !plain(ls[0]).trim()) ls.shift(); return ls; };

const AGENTS = [
  { id: 'claude', name: 'Claude Code', file: '.claude/CLAUDE.md' },
  { id: 'codex', name: 'Codex', file: '.codex/AGENTS.md' },
  { id: 'gemini', name: 'Gemini CLI / Antigravity', file: '.gemini/GEMINI.md' },
  { id: 'copilot', name: 'GitHub Copilot', file: '.copilot/copilot-instructions.md' },
  { id: 'grok', name: 'Grok Build terminal', file: '.grok/rules/harnessmem.md' },
];
// The names are the tool's own, as it prints them after each file it writes ("… (1 shared, Grok Build terminal)");
// the capture checks that below, so the film never labels a file with a name the tool does not use.
const files = () => Object.fromEntries(AGENTS.map((a) => {
  const p = path.join(home, a.file);
  return [a.id, { name: a.name, path: `~/${a.file}`, text: fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null }];
}));

try {
  const sync = trim(lines(await session('', [{ when: /\[Y\/n\]\s*$/, send: 'n\n' }])));
  const afterSync = files();
  const review = trim(lines(await session('review', [
    { when: /> $/, send: '1\n' },
    { when: /\[y\/N\] $/, send: 'y\n' },
  ])));
  const afterReview = files();
  for (const ag of AGENTS) {
    const said = review.map(plain).find((l) => l.includes(`~/${ag.file} (`));
    const m = said && said.match(/\(([^)]*)\)\s*$/);
    const named = m && m[1].split(', ').slice(1).join(', ');
    if (named && named !== ag.name) throw new Error(`the tool calls ~/${ag.file} "${named}", not "${ag.name}"`);
  }
  const transcript = {
    tool: { version },
    captured: new Date().toISOString().slice(0, 10),
    setup: { '~/.claude/CLAUDE.md': '- Use pnpm for installs.', '~/.codex/AGENTS.md': '- Use npm for installs.', folders: ['~/.gemini', '~/.copilot', '~/.grok'], cwd: '~/api' },
    runs: [
      { cmd: 'harnessmem', answers: ['n'], lines: sync },
      { cmd: 'harnessmem review', answers: ['1', 'y'], lines: review },
    ],
    files: { afterSync, afterReview },
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'transcript.json'), `${JSON.stringify(transcript, null, 1)}\n`);
  console.log(`harnessmem ${version}: wrote ${path.join(outDir, 'transcript.json')} (${sync.length} + ${review.length} lines)`);
  for (const r of transcript.runs) { console.log(`\n$ ${r.cmd}`); for (const l of r.lines) console.log(plain(l)); }
  for (const v of Object.values(afterSync)) console.log(`\n--- ${v.path} after the first sync ---\n${v.text ?? '(no file)'}`);
  for (const v of Object.values(afterReview)) console.log(`\n--- ${v.path} after review ---\n${v.text ?? '(no file)'}`);
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
