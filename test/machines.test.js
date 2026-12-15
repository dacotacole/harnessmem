// Syncing the store between machines through a git remote: two or more fake homes and a bare
// repository on disk stand in for the user's computers and their private memory repository.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, acceptAll } from './helpers.js';
import { syncAll } from '../src/sync.js';
import { updateConfig } from '../src/config.js';
import { idOf } from '../src/parse.js';
import * as git from '../src/git.js';

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function bare() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-remote-'));
  made.push(dir);
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', dir]);
  return dir;
}
function machine(files = {}) {
  const s = sandbox(files);
  made.push(s.home);
  return s;
}
const tree = (remote) => spawnSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
const origin = (name) => `[remote "origin"]\n\turl = git@github.com:acme/${name}.git\n`;
const ids = (s, dir) => { try { return fs.readdirSync(path.join(s.home, '.harnessmem', dir)).filter((n) => /^[0-9a-f]{8}\.md$/.test(n)).sort(); } catch { return []; } };
const entry = (s, rel) => s.read(`.harnessmem/${rel}`);

/** Two machines sharing one store remote, both with checkouts of the api and web repositories. */
function pair(a = {}, b = {}) {
  const remote = bare();
  const code = { 'code/api/.git/config': origin('api'), 'code/web/.git/config': origin('web') };
  const A = machine({ '.claude/.keep': '', ...code, ...a });
  const B = machine({ '.claude/.keep': '', ...code, ...b });
  assert.equal(A.run(['remote', remote]).status, 0);
  assert.equal(B.run(['remote', remote]).status, 0);
  acceptAll(B.ctx());
  acceptAll(A.ctx());
  for (const s of [A, B, A]) assert.equal(s.run(['sync']).status, 0);
  return { remote, A, B };
}

test('switching a project\'s sync off deletes none of its notes, on this machine or any other', () => {
  const { remote, A, B } = pair();
  const key = 'github-com-acme-api';
  A.run(['project', 'sync', 'on'], { cwd: 'code/api' });
  A.run(['add', '--project', 'The api uses Postgres 16.'], { cwd: 'code/api' });
  B.run(['sync'], { cwd: 'code/api' });
  B.run(['add', '--project', 'The api queue runs on Redis streams.'], { cwd: 'code/api' });
  A.run(['sync'], { cwd: 'code/api' });
  assert.equal(ids(A, `projects/${key}`).length, 2);
  assert.deepEqual(ids(B, `projects/${key}`), ids(A, `projects/${key}`));
  const before = ids(B, `projects/${key}`);

  // Another machine keeps adding while the switch-off travels.
  B.run(['add', '--project', 'The api is deployed with blue-green.', '--offline'], { cwd: 'code/api' });
  assert.match(A.run(['project', 'sync', 'off'], { cwd: 'code/api' }).stdout, /stay on this machine/);
  for (const s of [B, A, B, A]) assert.equal(s.run(['sync'], { cwd: 'code/api' }).status, 0);

  assert.deepEqual(ids(A, `projects/${key}`), before, 'nothing deleted on the machine that switched it off');
  assert.equal(ids(B, `projects/${key}`).length, 3, 'nothing deleted on the other machine, including what it wrote itself');
  assert.match(B.run(['list'], { cwd: 'code/api' }).stdout, /Postgres 16[\s\S]*Redis streams[\s\S]*blue-green/);
  assert.ok(!tree(remote).some((f) => f.startsWith('projects/')), 'and the notes no longer travel');
});

test('switching a space\'s sync off deletes none of its memories on any machine', () => {
  const { remote, A, B } = pair();
  const note = (s, text) => s.write(`.harnessmem/spaces/work/${idOf(text)}.md`, `---\nid: ${idOf(text)}\nstatus: active\ncreated: 2026-01-01T00:00:00.000Z\nsource: you\n---\n${text}\n`);
  updateConfig(A.ctx().root, (cfg) => { cfg.spaces = { work: { sync: true } }; });
  note(A, 'Work deploys need a change ticket.');
  A.run(['sync']); B.run(['sync']);
  note(B, 'Work standup is at nine.');
  B.run(['sync']); A.run(['sync']);
  assert.equal(ids(A, 'spaces/work').length, 2);
  updateConfig(A.ctx().root, (cfg) => { cfg.spaces = { work: { sync: false } }; });
  for (const s of [A, B, A, B]) s.run(['sync']);
  assert.equal(ids(A, 'spaces/work').length, 2);
  assert.equal(ids(B, 'spaces/work').length, 2);
  assert.ok(!tree(remote).some((f) => f.startsWith('spaces/')));
});

test('a repository that already holds other files is refused as the memory remote, before anything is sent or taken', () => {
  const site = bare();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-site-'));
  made.push(work);
  const sh = (...args) => spawnSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  sh('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'README.md'), '# My site\n');
  fs.writeFileSync(path.join(work, 'index.html'), '<h1>hi</h1>\n');
  fs.mkdirSync(path.join(work, 'user'));
  fs.writeFileSync(path.join(work, 'user', 'notes.md'), 'site notes\n');
  sh('add', '-A'); sh('commit', '-q', '-m', 'site'); sh('push', '-q', site, 'main');
  const before = tree(site);

  const A = machine({ '.claude/CLAUDE.md': '- Deploys go out on Tuesdays.\n' });
  A.run(['sync']);
  const out = A.run(['remote', site]);
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /already holds files that are not a harnessmem store \(README\.md, index\.html, user\/notes\.md\)/);
  assert.match(out.stderr, /empty private repository/);
  assert.deepEqual(tree(site), before, 'nothing was pushed');
  assert.ok(!A.has('.harnessmem/README.md') && !A.has('.harnessmem/user/notes.md'), 'nothing was pulled');
  assert.match(A.run(['remote']).stdout, /No remote set/);

  // The same address set by other means is still refused at the next sync.
  git.setRemote(A.ctx().root, site);
  const notes = syncAll(A.ctx()).notes;
  assert.match(notes.join('\n'), /already holds files that are not a harnessmem store/);
  assert.deepEqual(tree(site), before);
  assert.ok(!A.has('.harnessmem/index.html'));

  // A store this version made is recognised, and so is a new repository with only a README.
  const { remote, B } = pair();
  const C = machine({ '.claude/.keep': '' });
  assert.equal(C.run(['remote', remote]).status, 0, 'a second machine joins an existing store');
  assert.ok(B.has('.harnessmem/.gitignore') && tree(remote).includes('.gitignore'));
  const readme = bare();
  const w2 = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-site-'));
  made.push(w2);
  spawnSync('git', ['-C', w2, 'init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(w2, 'README.md'), '# agent-memory\n');
  spawnSync('git', ['-C', w2, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-a', '--allow-empty', '-m', 'init']);
  spawnSync('git', ['-C', w2, 'add', 'README.md']);
  spawnSync('git', ['-C', w2, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'readme']);
  spawnSync('git', ['-C', w2, 'push', '-q', readme, 'main']);
  const D = machine({ '.claude/CLAUDE.md': '- Deploys go out on Tuesdays.\n' });
  const ok = D.run(['remote', readme]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(tree(readme).some((f) => f.startsWith('user/')));
});

/** A pair of conflicting memories, written on A and held for review on both machines. */
function conflicted() {
  const p = pair({ '.claude/CLAUDE.md': '- Use tabs for indentation.\n- Indent with spaces.\n' });
  const x = idOf('Use tabs for indentation.');
  const y = idOf('Indent with spaces.');
  assert.match(entry(p.B, `user/${x}.md`), /status: flagged/);
  return { ...p, x, y };
}

test('a forget made after another machine kept the memory wins, and the sync says so', () => {
  const { A, B, x, y } = conflicted();
  assert.equal(B.run(['keep', x, '--offline']).status, 0);
  assert.equal(A.run(['forget', x, '--offline']).status, 0); // the newer decision
  B.run(['sync']);
  const out = A.run(['sync']).stdout;
  assert.match(out, /^Two machines decided differently about 2 memories; the newer decision was kept: .*\.$/m);
  assert.match(out, new RegExp(`kept: .*${x} forgotten \\(this machine\\)`));
  assert.match(out, new RegExp(`kept: .*${y} active \\(this machine\\)`));
  B.run(['sync']);
  for (const s of [A, B]) {
    assert.match(entry(s, `user/${x}.md`), /status: forgotten/);
    assert.match(entry(s, `user/${y}.md`), /status: active/);
  }
});

test('a keep made after another machine forgot the memory wins, and the sync says so', () => {
  const { A, B, x, y } = conflicted();
  assert.equal(A.run(['forget', x, '--offline']).status, 0);
  assert.equal(B.run(['keep', x, '--offline']).status, 0); // the newer decision
  B.run(['sync']);
  const out = A.run(['sync']).stdout;
  assert.match(out, new RegExp(`the newer decision was kept: .*${x} active \\(another machine\\)`));
  assert.match(out, new RegExp(`the newer decision was kept: .*${y} forgotten \\(another machine\\)`));
  for (const s of [A, B]) {
    assert.match(entry(s, `user/${x}.md`), /status: active/);
    assert.match(entry(s, `user/${y}.md`), /status: forgotten/);
  }
  assert.match(A.read('.claude/CLAUDE.md'), /Use tabs for indentation/);
});

test('a forget is not undone by another machine\'s routine change to the same memory', () => {
  const { A, B, x } = conflicted();
  A.run(['forget', x, '--offline']);
  // B touches the same file without deciding anything: the review clock only.
  const file = path.join(B.home, '.harnessmem', 'user', `${x}.md`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^status: flagged$/m, 'status: flagged\nsnoozed: 2099-01-01T00:00:00.000Z'));
  B.run(['sync']);
  A.run(['sync']);
  B.run(['sync']);
  for (const s of [A, B]) assert.match(entry(s, `user/${x}.md`), /status: forgotten/);
});

test('a pin and an on-demand made on two machines: the newer one wins, in either direction', () => {
  const { A, B } = pair({ '.claude/CLAUDE.md': '- Always run the linter before committing.\n' });
  const id = idOf('Always run the linter before committing.');
  // Newer here, older on the remote.
  B.run(['pin', id, '--offline']);
  A.run(['on-demand', id, '--offline']);
  B.run(['sync']);
  assert.match(A.run(['sync']).stdout, new RegExp(`${id} on demand \\(this machine\\)`));
  B.run(['sync']);
  for (const s of [A, B]) {
    assert.match(entry(s, `user/${id}.md`), /on_demand: true/);
    assert.doesNotMatch(entry(s, `user/${id}.md`), /pinned: true/);
  }
  // Newer on the remote, older here.
  A.run(['load', id, '--offline']);
  B.run(['pin', id, '--offline']);
  B.run(['sync']);
  assert.match(A.run(['sync']).stdout, new RegExp(`${id} pinned \\(another machine\\)`));
  assert.match(entry(A, `user/${id}.md`), /pinned: true/);
  assert.doesNotMatch(entry(A, `user/${id}.md`), /on_demand: true/);
});

test('settings changed on two machines at once both survive', () => {
  const { A, B } = pair();
  assert.equal(A.run(['project', 'sync', 'on', '--offline'], { cwd: 'code/api' }).status, 0);
  assert.equal(B.run(['project', 'sync', 'on', '--offline'], { cwd: 'code/web' }).status, 0);
  B.run(['sync']); A.run(['sync']); B.run(['sync']);
  for (const s of [A, B]) {
    const cfg = JSON.parse(s.read('.harnessmem/config.json'));
    assert.equal(cfg.projects['github-com-acme-api'].sync, true);
    assert.equal(cfg.projects['github-com-acme-web'].sync, true);
  }
  assert.match(A.run(['project'], { cwd: 'code/api' }).stdout, /sync to your other machines/);
});

test('a memory forgotten on another machine but still written in a file here is pointed out, with the command that removes it', () => {
  const { A, B } = pair({}, { '.claude/CLAUDE.md': '- Prefer tabs for indentation in Go code.\n' });
  const id = idOf('Prefer tabs for indentation in Go code.');
  assert.match(entry(A, `user/${id}.md`), /status: active/);
  A.run(['forget', id]);
  B.run(['sync']);
  assert.match(B.read('.claude/CLAUDE.md'), /^- Prefer tabs/);
  const status = B.run(['status']).stdout;
  assert.match(status, new RegExp(`Needs attention[\\s\\S]*${id} was forgotten on another machine, but it is still written in ~/\\.claude/CLAUDE\\.md here, so Claude Code still reads it: harnessmem forget ${id} --clean`));
  fs.mkdirSync(path.join(B.home, 'code', 'api', '.git'), { recursive: true });
  const start = B.run(['hook', 'start', '--format', 'claude'], { cwd: 'code/api', input: JSON.stringify({ cwd: path.join(B.home, 'code', 'api') }) });
  assert.match(start.stdout, new RegExp(`forgotten on another machine[^\\n]*~/\\.claude/CLAUDE\\.md[^\\n]*forget ${id} --clean`));
  assert.doesNotMatch(A.run(['status']).stdout, /was forgotten on another machine/, 'the machine that forgot it is not told again');
  assert.equal(B.run(['forget', id, '--clean']).status, 0);
  assert.doesNotMatch(B.read('.claude/CLAUDE.md'), /Prefer tabs/);
  assert.doesNotMatch(B.run(['status']).stdout, /was forgotten on another machine/);
});

test('remote errors show the whole line that gives the reason', () => {
  const s = machine({ '.claude/CLAUDE.md': '- A fact.\n' });
  const missing = path.join(s.home, 'does-not-exist.git');
  const set = s.run(['remote', missing]).stdout;
  assert.match(set, /does not appear to be a git repository/);
  const sync = s.run(['sync']).stdout;
  assert.match(sync, new RegExp(`Could not reach the memory remote \\(fatal: '${missing.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}' does not appear to be a git repository\\)`));

  // A remote that turns the push away: the rejection is what is shown, not the "To <address>" line.
  const remote = bare();
  spawnSync('git', ['--git-dir', remote, 'config', 'receive.maxInputSize', '1']);
  assert.equal(s.run(['remote', remote]).status, 0);
  const pushed = s.run(['sync']).stdout;
  assert.match(pushed, /Could not push to the memory remote \([^)]*rejected[^)]*\)/);
  assert.doesNotMatch(pushed, /\(To /);

  // A push that meets a lock left by another sync is retried once, then explained without git's wording.
  const locked = bare();
  const t = machine({ '.claude/CLAUDE.md': '- A fact.\n' });
  assert.equal(t.run(['remote', locked]).status, 0);
  fs.writeFileSync(path.join(locked, 'refs', 'heads', 'main.lock'), '');
  t.run(['add', 'Another fact for the lock.', '--offline']);
  const busy = t.run(['sync']).stdout;
  assert.match(busy, /Could not push to the memory remote: another sync was updating it at the same moment; it will be retried on the next sync\./);
  assert.doesNotMatch(busy, /cannot lock ref|Unable to create/);
});

test('without git installed, setting a remote says so', () => {
  const s = machine({ '.claude/.keep': '' });
  const out = s.run(['remote', 'git@github.com:you/agent-memory.git'], { vars: { PATH: path.join(s.home, 'no-bin') } });
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /git was not found on this machine/);
});
