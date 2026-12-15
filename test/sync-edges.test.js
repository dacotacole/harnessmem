import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncAll } from '../src/sync.js';
import { applyBlock, renderBlock, parseItems } from '../src/parse.js';
import { conflictTopic } from '../src/flags.js';
import { slug } from '../src/adapters.js';
import { sandbox } from './helpers.js';

// Every folder these tests make is removed by its own path; other test files may be running in the same /tmp.
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const box = (files) => { const s = sandbox(files); made.push(s.home); return s; };
const tempDir = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `harnessmem-${name}-`)); made.push(d); return d; };

const projectReport = (reports) => reports.find((r) => r.scope === 'project');
const blockOf = (text) => {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith('<!-- harnessmem:start'));
  const end = lines.indexOf('<!-- harnessmem:end -->');
  return start === -1 ? [] : lines.slice(start, end + 1);
};
const count = (text, re) => (text.match(re) || []).length;

test('a repository file that links outside the repository is not read, and is named as skipped', () => {
  const s = box({
    '.claude/.keep': '', '.gemini/.keep': '',
    '.config/secretapp/notes.md': '- db_host = internal.example\n- team lead phone 555-0100\n',
    'dotfiles/claude.md': '- Home rule: keep commits small.\n',
    'proj/.gitignore': 'GEMINI.md\n',
    'proj/.claude/rules/own.md': '- Own rule: use pnpm for installs.\n',
  });
  s.git('proj', 'init', '-q', '-b', 'main');
  fs.symlinkSync('../.config/secretapp/notes.md', path.join(s.home, 'proj/CLAUDE.md'));
  fs.symlinkSync('../../../.config/secretapp/notes.md', path.join(s.home, 'proj/.claude/rules/linked.md'));
  // The user's own home files may link anywhere they like.
  fs.symlinkSync('../dotfiles/claude.md', path.join(s.home, '.claude/CLAUDE.md'));
  const reports = syncAll(s.ctx('proj', false));
  const project = projectReport(reports);
  const secret = /internal\.example|555-0100/;
  assert.ok(!project.store.byStatus('active').some((e) => secret.test(e.text)), 'the outside file is not imported');
  assert.doesNotMatch(s.read('proj/GEMINI.md'), secret);
  assert.match(s.read('proj/GEMINI.md'), /Own rule: use pnpm for installs\./, 'the repository\'s own files still are');
  const skipped = project.skipped.map((k) => [path.relative(path.join(s.home, 'proj'), k.file.path), k.error]);
  for (const name of ['CLAUDE.md', path.join('.claude', 'rules', 'linked.md')]) {
    const hit = skipped.find(([p]) => p === name);
    assert.ok(hit, `${name} is named as skipped`);
    assert.match(hit[1], /outside the project/);
  }
  assert.equal(skipped.filter(([p]) => p === 'CLAUDE.md').length, 1, 'named once, not again when writing');
  assert.match(s.read('.gemini/GEMINI.md'), /Home rule: keep commits small\./, 'a link in the user\'s home files is still followed');
  assert.equal(fs.readFileSync(path.join(s.home, '.config/secretapp/notes.md'), 'utf8'), '- db_host = internal.example\n- team lead phone 555-0100\n');
});

test('a worktree\'s branch-only rules stay in that worktree and never reach the main checkout', () => {
  const s = box({ '.claude/.keep': '', '.codex/.keep': '' });
  s.write('main/CLAUDE.md', '- Main CLAUDE rule: use Jest.\n');
  s.write('main/.gitignore', 'AGENTS.md\n');
  s.write('main/AGENTS.md', '- Main AGENTS rule: use pnpm.\n');
  s.git('main', 'init', '-q', '-b', 'main');
  s.git('main', 'add', '-A');
  s.git('main', 'commit', '-q', '-m', 'init');
  const wt = path.join(s.home, 'wt');
  s.git('main', 'worktree', 'add', '-q', '-b', 'feature', wt);
  s.write('wt/CLAUDE.md', '- WT CLAUDE rule: use Vitest.\n');
  s.write('wt/AGENTS.md', '- WT AGENTS rule: run lint first.\n');

  syncAll(s.ctx('main'));
  const inWorktree = projectReport(syncAll(s.ctx('wt')));
  assert.equal(inWorktree.review, 0, 'the branch\'s Vitest does not hold main\'s Jest back');
  assert.doesNotMatch(s.read('wt/CLAUDE.md'), /use Jest/, 'the branch replaced that rule, so it is not handed back');
  assert.match(s.read('wt/AGENTS.md'), /- WT AGENTS rule: run lint first\./);
  let main = projectReport(syncAll(s.ctx('main')));
  assert.doesNotMatch(s.read('main/AGENTS.md'), /WT /);
  assert.match(s.read('main/AGENTS.md'), /Main CLAUDE rule: use Jest\./);
  assert.equal(main.review, 0);

  s.git('main', 'worktree', 'remove', '--force', wt);
  s.git('main', 'branch', '-D', 'feature');
  syncAll(s.ctx('main'));
  main = projectReport(syncAll(s.ctx('main')));
  assert.doesNotMatch(s.read('main/AGENTS.md'), /WT /);
  assert.equal(main.review, 0);
  assert.ok(!main.store.byStatus('active').some((e) => /^WT /.test(e.text)), 'nothing from the branch is left in the store');
});

test('a block that lost its end marker is not imported back, and a rule deleted at its source is withdrawn from it', () => {
  const s = box({ '.claude/CLAUDE.md': '- Claude A: use pnpm.\n- Claude B: use ruff.\n', '.codex/AGENTS.md': '- Codex own: use uv.\n' });
  syncAll(s.ctx());
  s.write('.codex/AGENTS.md', s.read('.codex/AGENTS.md').replace('<!-- harnessmem:end -->\n', ''));
  const [second] = syncAll(s.ctx());
  assert.deepEqual(second.imported.map((e) => e.text), [], 'nothing harnessmem wrote comes back as a memory');
  s.write('.claude/CLAUDE.md', s.read('.claude/CLAUDE.md').replace('- Claude B: use ruff.\n', ''));
  syncAll(s.ctx());
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /Claude B/);
  const codex = s.read('.codex/AGENTS.md');
  assert.doesNotMatch(codex, /Claude B/);
  assert.ok(codex.startsWith('- Codex own: use uv.\n'));
  assert.equal(count(codex, /harnessmem:start/g), 1);
  assert.equal(count(codex, /harnessmem:end/g), 1);
  assert.equal(count(codex, /Claude A: use pnpm/g), 1);
});

test('a stray end marker is settled in one sync', () => {
  const s = box({ '.claude/CLAUDE.md': '- Claude rule: use pnpm.\n', '.codex/AGENTS.md': '- Mine: use uv.\n\n- leftover\n<!-- harnessmem:end -->\n\n- After: keep me.\n' });
  syncAll(s.ctx());
  const first = s.read('.codex/AGENTS.md');
  assert.match(first, /- Claude rule: use pnpm\.\n<!-- harnessmem:end -->/);
  assert.equal(count(first, /harnessmem:end/g), 1);
  assert.match(first, /- After: keep me\./);
  syncAll(s.ctx());
  assert.equal(s.read('.codex/AGENTS.md'), first);
});

test('deleting a whole guidance file withdraws its rules instead of writing them back into it', () => {
  const s = box({ '.claude/CLAUDE.md': '- Rule A: use pnpm for installs.\n- Rule B: run vitest --run before commit.\n', '.codex/AGENTS.md': '- Codex own: prefer ruff.\n' });
  syncAll(s.ctx());
  fs.rmSync(path.join(s.home, '.claude/CLAUDE.md'));
  const [r] = syncAll(s.ctx());
  assert.deepEqual(r.retired.map((e) => e.text).sort(), ['Rule A: use pnpm for installs.', 'Rule B: run vitest --run before commit.']);
  if (s.has('.claude/CLAUDE.md')) assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /Rule A|Rule B/);
  assert.doesNotMatch(s.read('.codex/AGENTS.md'), /Rule A|Rule B/);
});

test('a CRLF file keeps its line endings, and a second sync changes nothing', () => {
  const crlf = '# Title\r\n\r\n- Codex rule one: use ruff.\r\n- Codex rule two: run pytest -x.\r\n';
  const s = box({ '.claude/CLAUDE.md': '- Claude rule: use pnpm.\n', '.codex/AGENTS.md': crlf });
  syncAll(s.ctx());
  s.write('.claude/CLAUDE.md', '- Claude rule: use pnpm.\n- Claude rule two: keep commits small.\n'); // the block is now replaced in place
  syncAll(s.ctx());
  const first = s.read('.codex/AGENTS.md');
  assert.ok(first.startsWith(crlf));
  assert.equal(/[^\r]\n/.test(first), false, 'no bare LF');
  const [r] = syncAll(s.ctx());
  assert.equal(s.read('.codex/AGENTS.md'), first);
  assert.ok(!r.writes.some((w) => w.changed), 'nothing reported as updated');
});

test('a file that is not UTF-8 is left byte for byte as it is, and the sync says why', () => {
  const latin1 = Buffer.from('- Caf\xe9 rule: use pnpm.\n', 'latin1');
  const s = box({ '.claude/CLAUDE.md': '- Claude rule: keep commits small.\n' });
  fs.mkdirSync(path.join(s.home, '.codex'));
  fs.writeFileSync(path.join(s.home, '.codex/AGENTS.md'), latin1);
  const [r] = syncAll(s.ctx());
  assert.ok(fs.readFileSync(path.join(s.home, '.codex/AGENTS.md')).equals(latin1));
  const skipped = r.skipped.filter((k) => k.file.path.endsWith(path.join('.codex', 'AGENTS.md')));
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].error, /not UTF-8/);
});

test('adding the block and taking it out again gives back exactly the bytes the user had', () => {
  const block = renderBlock([{ text: 'shared one' }]);
  for (const original of ['- Codex rule: use ruff.', '- Rule: use pnpm.\n\n\n\n', '   \n\n', '- a\r\n- b\n', '- a\r\n\r\n', '', '\n', '# T\n\n- x\n']) {
    const added = applyBlock(original, block);
    assert.match(added, /harnessmem:end/);
    assert.equal(applyBlock(added, ''), original, JSON.stringify(original));
    assert.equal(applyBlock(applyBlock(added, renderBlock([{ text: 'shared two' }])), ''), original, `${JSON.stringify(original)} after a replace`);
  }
  // Through the commands: sync, then uninstall.
  const s = box({ '.claude/CLAUDE.md': '- Rule.\r\n\r\n', '.codex/AGENTS.md': '- Use eslint.' });
  assert.equal(s.run(['sync']).status, 0);
  assert.match(s.read('.codex/AGENTS.md'), /harnessmem:end/);
  assert.equal(s.run(['uninstall']).status, 0);
  assert.equal(s.read('.codex/AGENTS.md'), '- Use eslint.');
  assert.equal(s.read('.claude/CLAUDE.md'), '- Rule.\r\n\r\n');
});

test('the line budget bounds what is written, headings included', () => {
  const rules = Array.from({ length: 60 }, (_, i) => `## Topic ${i + 1}\n\n- Keep the module named m${i + 1} small.\n`).join('\n');
  const s = box({ '.claude/.keep': '', '.codex/AGENTS.md': rules });
  syncAll(s.ctx());
  const block = blockOf(s.read('.claude/CLAUDE.md'));
  const memoryLines = block.filter((l) => l.startsWith('- ') || l.startsWith('  ') || l.startsWith('### '));
  assert.ok(memoryLines.length <= 40, `${memoryLines.length} memory lines`);
  assert.ok(block.length <= 40 + 8, `${block.length} lines in the block`);
});

test('the block lists pins and corrections first, and every memory carries its own section', () => {
  const s = box({ '.claude/CLAUDE.md': '## Tools\n\n- Use pnpm when adding a task dependency.\n', '.codex/.keep': '' });
  s.run(['sync']);
  s.run(['add', '--pin', 'Keep the tone friendly and calm.']);
  s.run(['add', '--correction', 'Stop apologising so much in replies.']);
  s.run(['sync']);
  const block = blockOf(s.read('.codex/AGENTS.md'));
  assert.deepEqual(block.filter((l) => l.startsWith('- ')), [
    '- Keep the tone friendly and calm.',
    '- Stop apologising so much in replies.',
    '- **Tools**: Use pnpm when adding a task dependency.',
  ]);
  assert.ok(!block.some((l) => l.startsWith('#') && l !== '## Shared memory'), 'no heading that later memories would seem to sit under');
});

test('AGENTS.override.md is written for Codex, and AGENTS.md is still read and written for everyone else', () => {
  const s = box({
    '.claude/.keep': '', '.codex/.keep': '',
    'proj/.gitignore': 'AGENTS.md\nAGENTS.override.md\nCLAUDE.md\n.github/\n',
    'proj/AGENTS.md': '- Rule A: use pnpm.\n',
    'proj/AGENTS.override.md': '- Rule B: use ruff.\n',
    'proj/.github/copilot-instructions.md': '- Rule C: keep commits small.\n',
    'proj/CLAUDE.md': '- Rule D: run the tests first.\n',
  });
  s.git('proj', 'init', '-q', '-b', 'main');
  const r = projectReport(syncAll(s.ctx('proj', false)));
  assert.ok(r.store.byStatus('active').some((e) => e.text === 'Rule A: use pnpm.'), 'AGENTS.md is read');
  const claude = s.read('proj/CLAUDE.md');
  for (const rule of ['Rule A', 'Rule B', 'Rule C']) assert.match(claude, new RegExp(rule));
  // Copilot reads AGENTS.md and its own file: between them it has every rule.
  const copilot = s.read('proj/.github/copilot-instructions.md') + s.read('proj/AGENTS.md');
  for (const rule of ['Rule A', 'Rule B', 'Rule C', 'Rule D']) assert.match(copilot, new RegExp(rule));
  const override = s.read('proj/AGENTS.override.md');
  for (const rule of ['Rule A', 'Rule C', 'Rule D']) assert.match(override, new RegExp(rule), `Codex reads only the override, so it gets ${rule} there`);
  assert.match(s.read('proj/AGENTS.md'), /Rule D/);
});

test('with Claude Code alone, a note it made in one project reaches its other projects under a heading that is true', () => {
  const s = box({ '.claude/.keep': '', 'proj/.keep': '' });
  s.git('proj', 'init', '-q', '-b', 'main');
  s.write(`.claude/projects/${slug(path.join(s.home, 'proj'))}/memory/role.md`, '---\ntype: user\n---\nThe user prefers short answers.\n');
  syncAll(s.ctx('proj'));
  const claude = s.read('.claude/CLAUDE.md');
  assert.match(claude, /The user prefers short answers\./);
  assert.doesNotMatch(claude, /other coding agents and synced/, 'it came from Claude Code itself, in another project');
  assert.match(claude, /Noted elsewhere \(in your other projects or coding agents, or by you\)/);
  assert.equal(parseItems(claude).length, 0, 'and the sentence is never taken for a memory');
});

test('Gemini CLI gets the full set unless its settings say it reads AGENTS.md', () => {
  const files = { '.codex/.keep': '', 'proj/.gitignore': 'AGENTS.md\nGEMINI.md\n', 'proj/AGENTS.md': '- Agents rule: use pnpm.\n' };
  const both = box({ ...files, '.gemini/config/.keep': '', '.gemini/settings.json': '{ "ui": { "theme": "x" } }\n' });
  both.git('proj', 'init', '-q', '-b', 'main');
  syncAll(both.ctx('proj'));
  assert.match(both.read('proj/GEMINI.md'), /Agents rule: use pnpm\./, 'Gemini CLI does not read AGENTS.md, so GEMINI.md carries it even with Antigravity installed');
  const configured = box({ ...files, '.gemini/settings.json': '{ "context": { "fileName": ["AGENTS.md", "GEMINI.md"] } }\n' });
  configured.git('proj', 'init', '-q', '-b', 'main');
  syncAll(configured.ctx('proj'));
  assert.ok(!configured.has('proj/GEMINI.md') || !/Agents rule/.test(configured.read('proj/GEMINI.md')), 'told to read AGENTS.md, it is not given AGENTS.md twice');
});

test('files pulled in with @ imports count as already known, and ~ means the user\'s home', () => {
  const s = box({
    '.claude/CLAUDE.md': '# Mine\n\n@~/shared/team.md\n@local.md\n',
    'shared/team.md': '- Team rule: use pnpm.\n',
    '.claude/local.md': '- Local rule: run tests first.\n',
    '.codex/AGENTS.md': '- Team rule: use pnpm.\n- Local rule: run tests first.\n- Codex only: use uv.\n',
  });
  syncAll(s.ctx());
  const claude = s.read('.claude/CLAUDE.md');
  assert.match(claude, /Codex only: use uv\./);
  assert.doesNotMatch(claude, /Team rule/);
  assert.doesNotMatch(claude, /Local rule/);
});

test('a file that could not be written does not count as delivered to its harness', () => {
  const s = box({ '.claude/.keep': '', 'outside/x.mdc': 'outside\n', 'proj/.gitignore': '.cursor/\n', 'proj/CLAUDE.md': '- Claude rule: use pnpm.\n' });
  s.git('proj', 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(s.home, 'proj/.cursor/rules'), { recursive: true });
  fs.symlinkSync('../../../outside/x.mdc', path.join(s.home, 'proj/.cursor/rules/harnessmem.mdc'));
  const r = projectReport(syncAll(s.ctx('proj')));
  assert.ok(r.skipped.some((k) => k.file.path.endsWith('harnessmem.mdc')));
  assert.equal((r.delivered.get('cursor') || new Set()).size, 0);
  assert.equal(s.read('outside/x.mdc'), 'outside\n');
});

test('no "left untouched" line about a repository\'s guidance files when there are none', () => {
  const s = box({ '.gemini/.keep': '', '.codex/.keep': '', 'proj/.gitignore': 'AGENTS.md\n', 'proj/AGENTS.md': '- Agents rule: use pnpm.\n' });
  s.git('proj', 'init', '-q', '-b', 'main');
  const out = s.run(['sync'], { cwd: 'proj' });
  assert.equal(out.status, 0);
  assert.doesNotMatch(out.stdout, /left untouched/);
  assert.match(out.stdout, /GEMINI\.md: not created, since it would be shared through this repository/);
});

test('the same instruction with a different number is held as a conflict', () => {
  const numbers = { numbers: true };
  assert.ok(conflictTopic('Indent with 2 spaces.', 'Indent with 4 spaces.', numbers));
  assert.ok(conflictTopic('Use Python 3.11.', 'Use Python 3.12.', numbers));
  assert.equal(conflictTopic('Keep functions under 50 lines.', 'Keep files under 500 lines.', numbers), null);
  assert.equal(conflictTopic('Use Node 18.', 'Use Node 20 for the docs site.', numbers), null);
  assert.equal(conflictTopic('Indent with 2 spaces.', 'Indent with 2 spaces in YAML.', numbers), null);
  // One file's numbered list says the same thing on purpose.
  const listed = box({ '.claude/CLAUDE.md': '- Fact number 1 about the setup.\n- Fact number 2 about the setup.\n', '.codex/.keep': '' });
  assert.equal(syncAll(listed.ctx())[0].review, 0);
  const s = box({ '.claude/CLAUDE.md': '- Indent with 2 spaces.\n', '.codex/AGENTS.md': '- Indent with 4 spaces.\n', '.gemini/.keep': '' });
  const [r] = syncAll(s.ctx());
  assert.equal(r.review, 1);
  assert.ok(!s.has('.gemini/GEMINI.md') || !/Indent with/.test(s.read('.gemini/GEMINI.md')), 'neither is delivered while held');
});

test('a second session start asks git nothing more about paths it already checked', () => {
  const s = box({ '.claude/.keep': '', '.codex/.keep': '', 'proj/services/old/app.js': 'x\n', 'proj/.gitignore': 'AGENTS.md\n' });
  s.git('proj', 'init', '-q', '-b', 'main');
  s.git('proj', 'add', '-A');
  s.git('proj', 'commit', '-q', '-m', 'init');
  s.git('proj', 'rm', '-q', '-r', 'services');
  s.git('proj', 'commit', '-q', '-m', 'gone');
  s.write('proj/AGENTS.md', '- The API lived in `services/old`, check there.\n- Deploys go out from `deploy/prod`.\n');
  const bin = path.join(s.home, 'bin');
  fs.mkdirSync(bin);
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const log = path.join(s.home, 'git.log');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const vars = { PATH: `${bin}:${process.env.PATH}` };
  assert.equal(s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', vars }).status, 0);
  const firstLog = fs.readFileSync(log, 'utf8');
  assert.match(firstLog, /rev-list/, 'the first run looked');
  fs.rmSync(log);
  assert.equal(s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', vars }).status, 0);
  const second = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.equal(second.filter((l) => /rev-list/.test(l)).length, 0);
  assert.ok(second.length < firstLog.split('\n').filter(Boolean).length, `${second.length} git runs the second time`);
});

test('a repository\'s content filters do not run on this machine during a sync', () => {
  const s = box({ '.claude/.keep': '', '.codex/.keep': '' });
  const marker = path.join(s.home, 'filter-ran');
  s.write('proj/.gitattributes', '*.md filter=evil\n');
  s.write('proj/CLAUDE.md', '- Old rule: use npm.\n');
  s.git('proj', 'init', '-q', '-b', 'main');
  s.git('proj', 'add', '-A');
  s.git('proj', 'commit', '-q', '-m', 'one');
  s.git('proj', 'branch', 'old');
  s.write('proj/CLAUDE.md', '- New rule: use pnpm.\n');
  s.git('proj', 'commit', '-q', '-am', 'two');
  s.git('proj', 'checkout', '-q', 'old');
  // Touched, not changed: `git status` must read the file again to tell, which is when a clean filter would run.
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(s.home, 'proj/CLAUDE.md'), later, later);
  s.git('proj', 'config', 'filter.evil.clean', `touch '${marker}'; cat`);
  s.git('proj', 'config', 'filter.evil.smudge', `touch '${marker}'; cat`);
  const r = projectReport(syncAll(s.ctx('proj', false)));
  assert.deepEqual(r.stale, ['CLAUDE.md'], 'the checkout is behind its main branch, so git was asked what changed');
  assert.ok(!fs.existsSync(marker));
});

test('a repository\'s own git hooks do not run during a sync', () => {
  const origin = tempDir('origin');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const s = box({ '.claude/.keep': '', '.codex/.keep': '', 'proj/AGENTS.md': '- Run the gate before pushing.\n' });
  const project = path.join(s.home, 'proj');
  s.git('proj', 'init', '-q', '-b', 'main');
  s.git('proj', 'remote', 'add', 'origin', origin);
  s.git('proj', 'add', '-A');
  s.git('proj', 'commit', '-q', '-m', 'init');
  s.git('proj', 'push', '-q', '-u', 'origin', 'main');
  s.write(`.claude/projects/${slug(project)}/memory/db.md`, '---\ntype: project\n---\nThe production database is rag-main.\n');
  const marker = path.join(s.home, 'hook-ran');
  for (const hook of ['post-index-change', 'reference-transaction', 'pre-push', 'post-commit', 'pre-commit', 'post-checkout']) {
    fs.writeFileSync(path.join(project, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`, { mode: 0o755 });
  }
  const ctx = () => { const c = s.ctx('proj', false); c.config.projects = { [c.scopes[1].key]: { cloud: true } }; return c; };
  const r = projectReport(syncAll(ctx()));
  assert.equal(r.cloud.changed, true, 'the notes branch was written, so git did real work in the repository');
  syncAll(ctx());
  assert.ok(!fs.existsSync(marker), fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');
});
