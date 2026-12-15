import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandbox, BIN } from './helpers.js';
import { slug } from '../src/adapters.js';
import { installT3 } from '../src/t3.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const OWN = Array.from({ length: 40 }, (_, i) => `- Codex own rule ${i + 1}: keep the user text intact please.`).join('\n') + '\n';
const own = (text) => text.replace(/<!-- harnessmem:start[\s\S]*?harnessmem:end -->/g, '').split('\n').filter((l) => l.startsWith('- Codex own rule')).length;
const anywhere = (text) => text.split('\n').filter((l) => l.startsWith('- Codex own rule')).length;
const blocks = (text) => (text.match(/harnessmem:start/g) || []).length;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Run the command line without blocking the test, so another can run meanwhile. Resolves with { status, stdout, at }. */
function runAsync(s, args, { cwd = '', input = '', vars = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: path.join(s.home, cwd), env: { ...s.env, ...vars } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr, at: Date.now() }));
    child.stdin.end(input);
  });
}

/** Wait until a file exists (a sync has taken its lock). */
async function until(file, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (fs.existsSync(file)) return;
  throw new Error(`${file} never appeared`);
}

function cleanup(s) { fs.rmSync(s.home, { recursive: true, force: true }); }

test('two syncs at once take turns, and the user\'s own lines and a single block survive', async () => {
  const s = sandbox({ '.codex/AGENTS.md': OWN, '.claude/CLAUDE.md': '- Claude rule: use pnpm.\n' });
  try {
    s.run(['sync']);
    s.write('.claude/CLAUDE.md', '- Claude rule: use pnpm everywhere.\n');
    const lock = path.join(s.home, '.harnessmem', 'local', 'sync.lock');
    // The first sync stops between reading the files and writing them, holding the lock.
    const first = runAsync(s, ['sync'], { vars: { HARNESSMEM_TEST_PAUSE: 'before-write:800' } });
    await until(lock);
    const second = runAsync(s, ['sync']);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    assert.ok(b.at >= a.at, 'the second sync finished only after the first');
    const codex = s.read('.codex/AGENTS.md');
    assert.equal(own(codex), 40);
    assert.equal(blocks(codex), 1);
    assert.match(codex, /use pnpm everywhere/);
    assert.equal(fs.existsSync(lock), false, 'the lock is let go');
  } finally { cleanup(s); }
});

test('a line the user saves while a sync is running is kept, with the block brought up to date', async () => {
  const s = sandbox({ '.codex/AGENTS.md': OWN, '.claude/CLAUDE.md': '- Claude rule: use pnpm.\n' });
  try {
    s.run(['sync']);
    s.write('.claude/CLAUDE.md', '- Claude rule: use pnpm everywhere.\n');
    const running = runAsync(s, ['sync'], { vars: { HARNESSMEM_TEST_PAUSE: 'before-write:600' } });
    await until(path.join(s.home, '.harnessmem', 'local', 'sync.lock'));
    await wait(200);
    fs.appendFileSync(path.join(s.home, '.codex/AGENTS.md'), '- Saved during the sync.\n');
    assert.equal((await running).status, 0);
    const codex = s.read('.codex/AGENTS.md');
    assert.match(codex, /Saved during the sync/);
    assert.match(codex, /use pnpm everywhere/);
    assert.equal(own(codex), 40);
    assert.equal(blocks(codex), 1);
  } finally { cleanup(s); }
});

test('a harness file caught empty while another program saves it keeps its rules in every harness', async () => {
  const s = sandbox({ '.codex/AGENTS.md': OWN, '.claude/CLAUDE.md': '- Claude rule: use pnpm.\n' });
  try {
    s.run(['sync']);
    assert.equal(anywhere(s.read('.claude/CLAUDE.md')), 40);
    const file = path.join(s.home, '.codex/AGENTS.md');
    const saved = fs.readFileSync(file, 'utf8');
    // Another program truncates the file, harnessmem runs, then the program writes the text back.
    fs.writeFileSync(file, '');
    const running = runAsync(s, ['sync'], { vars: { HARNESSMEM_TEST_PAUSE: 'empty-recheck:600' } });
    await wait(300);
    fs.writeFileSync(file, saved);
    const r = await running;
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout, /withdrawn/);
    assert.equal(anywhere(s.read('.claude/CLAUDE.md')), 40, 'the rules were not withdrawn from Claude Code');
    assert.equal(own(s.read('.codex/AGENTS.md')), 40);
    // Emptied on purpose (still empty a moment later), it is withdrawn as before, in one sync.
    fs.writeFileSync(file, '');
    assert.match(s.run(['sync']).stdout, /40 withdrawn/);
  } finally { cleanup(s); }
});

test('a session start does not wait for a running sync: it briefs from what is there and exits 0', async () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  try {
    s.write(`.claude/projects/${slug(path.join(s.home, 'proj'))}/memory/db.md`, '---\ntype: project\n---\nThe production database is pg-main-2.\n');
    s.run(['sync'], { cwd: 'proj' });
    const running = runAsync(s, ['sync'], { cwd: 'proj', vars: { HARNESSMEM_TEST_PAUSE: 'locked:1500' } });
    await until(path.join(s.home, '.harnessmem', 'local', 'sync.lock'));
    const t = Date.now();
    const hook = await runAsync(s, ['hook', 'start', '--format', 'codex'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }) });
    const ms = Date.now() - t;
    assert.equal(hook.status, 0);
    assert.ok(ms < 1500, `the hook took ${ms} ms`);
    assert.match(hook.stdout, /pg-main-2/);
    const log = s.read('.harnessmem/local/hooks.log').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(log.at(-1).busy, true);
    assert.equal((await running).status, 0);
  } finally { cleanup(s); }
});

test('a sync that cannot get its turn says so plainly and changes nothing', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm.\n', '.codex/.keep': '' });
  try {
    const lock = path.join(s.home, '.harnessmem', 'local', 'sync.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() }));
    const other = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { syncAll, context } from ${JSON.stringify(path.join(SRC, 'sync.js'))};
      try { syncAll(context({ cwd: ${JSON.stringify(s.home)}, env: { HARNESSMEM_HOME_DIR: ${JSON.stringify(s.home)} } }), { wait: 100 }); console.log('ran'); }
      catch (err) { console.log(err.code + ': ' + err.message); }`], { encoding: 'utf8' });
    assert.match(other.stdout, new RegExp(`SYNC_BUSY: another harnessmem sync \\(process ${process.pid}\\) is still running on this store, so nothing was changed`));
    assert.equal(s.has('.codex/AGENTS.md'), false);
  } finally { cleanup(s); }
});

test('sessions starting together each leave their line in the hook log', async () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  try {
    const lines = Array.from({ length: 101 }, (_, i) => JSON.stringify({ at: new Date().toISOString(), event: 'start', format: 'claude', n: i }));
    s.write('.harnessmem/local/hooks.log', lines.join('\n') + '\n');
    const input = JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' });
    const runs = await Promise.all(Array.from({ length: 12 }, (_, i) => runAsync(s, ['hook', 'start', '--format', i % 2 ? 'codex' : 'claude'], { cwd: 'proj', input })));
    assert.ok(runs.every((r) => r.status === 0));
    assert.equal(s.read('.harnessmem/local/hooks.log').trim().split('\n').length, 113);
  } finally { cleanup(s); }
});

test('a write is all or nothing: a file that cannot be written whole is left as it was and named once, as skipped', { skip: process.platform === 'win32' }, () => {
  const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of the user's own notes, written by hand and long enough to fill the line here.`).join('\n\n') + '\n';
  const s = sandbox({ '.claude/CLAUDE.md': text, '.codex/AGENTS.md': '- Codex rule: use uv.\n' });
  try {
    assert.ok(text.length > 2048);
    // A limit on file size stands in for a full disk: the new CLAUDE.md cannot be written whole.
    const r = spawnSync('sh', ['-c', `ulimit -f 2; exec "${process.execPath}" "${BIN}" sync --offline`], { encoding: 'utf8', env: s.env, cwd: s.home });
    assert.equal(s.read('.claude/CLAUDE.md'), text, 'the original is whole');
    assert.equal((r.stdout.match(/CLAUDE\.md/g) || []).length, 1, r.stdout);
    assert.match(r.stdout, /skipped ~\/\.claude\/CLAUDE\.md: it would be larger than this system allows/);
    assert.doesNotMatch(r.stdout, /updated ~\/\.claude\/CLAUDE\.md/);
    assert.deepEqual(fs.readdirSync(path.join(s.home, '.claude')).filter((n) => n.endsWith('.tmp')), []);
    // And the next sync imports nothing it should not.
    assert.doesNotMatch(s.run(['sync', '--offline']).stdout, /new from/);
  } finally { cleanup(s); }
});

test('a repository\'s guidance file that links outside the repository is not written to', () => {
  const s = sandbox({ '.codex/.keep': '', 'proj/.git/HEAD': '', 'outside/notes.md': '- Outside note.\n', 'proj/CLAUDE.md': '- Project rule: use Jest.\n' });
  try {
    fs.symlinkSync('../outside/notes.md', path.join(s.home, 'proj', 'AGENTS.md'));
    const out = s.run(['sync', '--project'], { cwd: 'proj' });
    s.run(['project', 'on'], { cwd: 'proj' });
    const r = s.run(['sync', '--project'], { cwd: 'proj' });
    assert.equal(s.read('outside/notes.md'), '- Outside note.\n', out.stdout + r.stdout);
    assert.match(r.stdout, /skipped AGENTS\.md: it is a link to .*outside the project/);
    assert.equal(fs.lstatSync(path.join(s.home, 'proj', 'AGENTS.md')).isSymbolicLink(), true);
  } finally { cleanup(s); }
});

test('adding harnessmem to T3 Code keeps a symlinked settings file a link', () => {
  const s = sandbox({ 'dotfiles/t3.json': '{"theme":"dark"}\n' });
  try {
    fs.mkdirSync(path.join(s.home, '.t3', 'userdata'), { recursive: true });
    const file = path.join(s.home, '.t3', 'userdata', 'settings.json');
    fs.symlinkSync(path.join(s.home, 'dotfiles', 't3.json'), file);
    installT3(s.home, {}, { node: '/usr/bin/node', bin: '/opt/harnessmem/bin/harnessmem.js' });
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
    assert.match(s.read('dotfiles/t3.json'), /harnessmem/);
  } finally { cleanup(s); }
});

