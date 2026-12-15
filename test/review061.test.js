// Regression tests for the second adversarial review of 0.6.0 (the "seamless to use" lens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, BIN } from './helpers.js';
import { syncAll } from '../src/sync.js';
import { waiting, walkReview, reviewPrompt } from '../src/review.js';
import { hookStatus, refreshHooks, command } from '../src/hooks.js';
import * as git from '../src/git.js';

const conflict = () => sandbox({
  '.claude/CLAUDE.md': '- Use tabs for indentation.\n',
  '.codex/AGENTS.md': '- Indent with spaces.\n',
});

test('"later" is honoured: no nag after a sync, none in status, and the walk skips it', async () => {
  const s = conflict();
  assert.match(s.run(['sync']).stdout, /needs? your review/);
  const [item] = waiting(s.ctx());
  assert.equal(item.entries.length, 2);
  assert.equal(s.run(['later', item.entries[0].id]).status, 0);
  const again = s.run(['sync']);
  assert.doesNotMatch(again.stdout, /needs? your review/);
  assert.doesNotMatch(s.run(['status']).stdout, /decisions? (is|are) waiting on you/);
  const asked = [];
  const settled = await walkReview(s.ctx(), { ask: async (q) => { asked.push(q); return 'q'; }, print: () => {} });
  assert.equal(settled, 0);
  assert.deepEqual(asked, [], 'what was put off is not put to the user again');
  // It is still listed for someone who looks, marked as put off, and it is still held back.
  assert.match(s.run(['review', '--list'], { person: true }).stdout, /left for later/);
  const blocks = (s.read('.claude/CLAUDE.md') + s.read('.codex/AGENTS.md')).match(/<!-- harnessmem:start[\s\S]*?<!-- harnessmem:end -->/g) || [];
  assert.ok(blocks.length > 0);
  for (const b of blocks) assert.doesNotMatch(b, /Use tabs for indentation|Indent with spaces/, 'held back, so the wording is not in the managed block');
});

test('hooks written by an older version, or pointing at a Node that is gone, are flagged and refreshed', () => {
  const s = sandbox({ '.claude/.keep': '' });
  const entry = (command) => ({ hooks: [{ type: 'command', command }] });
  const write = (node) => s.write('.claude/settings.json', JSON.stringify({ hooks: {
    SessionStart: [entry(`"${node}" "${BIN}" hook start --format claude`)],
    SessionEnd: [entry(`"${node}" "${BIN}" hook end`)],
  } }));
  write('/opt/homebrew/Cellar/node/23.1.0/bin/node'); // an upgrade removed this
  let [h] = hookStatus(s.home);
  assert.equal(h.installed, true);
  assert.equal(h.broken, '/opt/homebrew/Cellar/node/23.1.0/bin/node');
  const out = s.run(['status']).stdout;
  assert.match(out, /Claude Code's hook points at \/opt\/homebrew\/Cellar\/node\/23\.1\.0\/bin\/node, which is gone/);
  // The old shape with a Node that still exists works today, but is flagged as out of date.
  write(process.execPath);
  [h] = hookStatus(s.home);
  assert.equal(h.broken, null);
  assert.equal(h.outdated, true);
  assert.match(s.run(['status']).stdout, /hook was set up by an older harnessmem/);
  // Refreshing rewrites only harnessmem's own entries, and only where one is installed.
  const fixed = refreshHooks(s.home, [], command());
  assert.deepEqual(fixed, ['Claude Code']);
  [h] = hookStatus(s.home);
  assert.equal(h.outdated, false);
  assert.equal(h.broken, null);
  const none = sandbox({ '.claude/.keep': '' });
  assert.deepEqual(refreshHooks(none.home), [], 'a hook that was never installed is not installed by a refresh');
});

test('a store remote that cannot be reached shows at the end of a session and in status, not just at the start', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A fact.\n', '.codex/.keep': '' });
  const gone = path.join(s.home, 'no-such-remote.git');
  git.setRemote(s.ctx().root, gone);
  const end = s.run(['hook', 'end-run'], { input: '' });
  assert.equal(end.status, 0);
  const log = fs.readFileSync(path.join(s.home, '.harnessmem', 'local', 'hooks.log'), 'utf8');
  assert.match(log, /"event":"end-run"[^\n]*"remote":"[^"]*Could not (reach|push)/);
  // A later start that happens to succeed cannot hide it: what is saved here but not on the remote is counted.
  assert.ok(git.unpushed(s.ctx().root) >= 1);
  assert.match(s.run(['status']).stdout, /saved syncs? (has|have) not reached the memory remote/);
  assert.match(s.run(['hooks', 'status']).stdout, /end-run[^\n]*synced, but: /);
});

test('a memory changed on one machine and removed on another is kept, not left for manual git', () => {
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-remote-'));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const a = sandbox({});
  const b = sandbox({});
  const rootA = path.join(a.home, '.harnessmem');
  const rootB = path.join(b.home, '.harnessmem');
  const file = (root) => path.join(root, 'user', 'aabbccdd.md');
  fs.mkdirSync(path.join(rootA, 'user'), { recursive: true });
  fs.writeFileSync(file(rootA), 'status: active\n\nUse pnpm.\n');
  git.setRemote(rootA, remote);
  assert.deepEqual(git.push(rootA), []);
  git.setRemote(rootB, remote);
  assert.deepEqual(git.pull(rootB), []);
  assert.ok(fs.existsSync(file(rootB)));
  // One machine removes the file; the other changes it.
  fs.rmSync(file(rootA));
  assert.deepEqual(git.push(rootA), []);
  fs.writeFileSync(file(rootB), 'status: active\npinned: true\n\nUse pnpm.\n');
  assert.deepEqual(git.pull(rootB), [], 'no divergence to resolve by hand');
  assert.match(fs.readFileSync(file(rootB), 'utf8'), /pinned: true/);
  assert.deepEqual(git.push(rootB), []);
  const status = spawnSync('git', ['-C', rootB, 'status', '--porcelain'], { encoding: 'utf8' }).stdout;
  assert.equal(status.trim(), '');
});

test('uninstall also cleans a project\'s linked worktrees, and says which projects it could not look in', () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'app/CLAUDE.md': '- Repo rule for Claude.\n', 'app/AGENTS.md': '- Repo rule for everyone.\n' });
  s.git('app', 'init', '-q');
  assert.equal(s.run(['project', 'on'], { cwd: 'app' }).status, 0);
  assert.equal(s.run(['sync'], { cwd: 'app' }).status, 0);
  assert.match(s.read('app/CLAUDE.md'), /harnessmem:start/);
  s.git('app', 'add', '-A');
  s.git('app', 'commit', '-q', '-m', 'guidance');
  assert.equal(s.git('app', 'worktree', 'add', '-q', '../wt').status, 0);
  assert.match(s.read('wt/CLAUDE.md'), /harnessmem:start/, 'the block was committed, so the worktree has it too');
  // A project store folder from before harnessmem recorded where each project lives.
  fs.mkdirSync(path.join(s.home, '.harnessmem', 'projects', 'github-com-old-thing'), { recursive: true });
  const out = s.run(['uninstall']);
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(s.read('app/CLAUDE.md'), /harnessmem:start/);
  assert.doesNotMatch(s.read('wt/CLAUDE.md'), /harnessmem:start/);
  assert.match(out.stdout, /Not checked: 1 project \(github-com-old-thing\)/);
  assert.match(out.stdout, /inside each one/);
});

test('the once-ever hook offer is not forgotten when old questions are pruned', () => {
  const s = conflict();
  syncAll(s.ctx());
  const ctx = s.ctx();
  const file = path.join(ctx.root, 'local', 'asked.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ hooks_offer: new Date(Date.now() - 40 * 86400000).toISOString() }));
  assert.ok(reviewPrompt(ctx, 'harnessmem', new Date(), 'claude', { oncePerDay: true }));
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).hooks_offer, 'still recorded as asked');
});
