// What the Grok Build terminal remembers by itself, what Antigravity was taught with /learn, and what the Grok Build
// app is told at session start. Grok's files follow its source and files written by Grok Build 1.0.122.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sandbox } from './helpers.js';
import { syncAll } from '../src/sync.js';
import { Store, KEPT } from '../src/store.js';
import { blake3 } from '../src/blake3.js';
import { repoName, grokFolder } from '../src/grok.js';
import { antigravityScope, slug } from '../src/adapters.js';
import { agentsMemory } from '../src/agents.js';
import { readHookLog } from '../src/hooks.js';
import { idOf, parseItems } from '../src/parse.js';

const GLOBAL = '.grok/memory/MEMORY.md';
const TOPICS = '.grok/memory-v2';
// What Grok writes into a new MEMORY.md (xai-grok-memory, storage.rs).
const NEW_GLOBAL = '# Global Memory\n\n> This file is automatically managed by Grok\'s memory system.\n> You can also edit it manually — changes will be indexed on next session.\n\n## Preferences\n\n<!-- Add any cross-project preferences here -->\n';
const newProject = (dir) => `# Project Memory — ${dir}\n\n> Auto-populated by dream consolidation. Edit freely.\n`;
const ORIGIN = (url) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;

function project(files = {}) {
  const s = sandbox({ '.claude/CLAUDE.md': '- Keep answers short.\n', '.codex/.keep': '', '.grok/.keep': '', 'app/.git/HEAD': '', 'app/.git/config': ORIGIN('git@github.example:Acme/App.git'), ...files });
  s.sync = (cwd = 'app') => syncAll(s.ctx(cwd, false));
  s.user = () => new Store(path.join(s.home, '.harnessmem', 'user')).byStatus('active').map((e) => e.text);
  s.notes = (key = 'github-example-acme-app') => new Store(path.join(s.home, '.harnessmem', 'projects', key)).byStatus('active');
  return s;
}

test('BLAKE3 and the folder name agree with Grok\'s own', () => {
  assert.equal(blake3(''), 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262');
  assert.equal(blake3('x'.repeat(1025)), null);
  // Of one block, more than one, and the most that fits.
  for (const [text, hash] of [['a'.repeat(64), '472c51290d607f100d2036fdcedd7590bba245e9adeb21364a063b7bb4ca81c7'], ['a'.repeat(65), 'f345679d9055e53939e92c04ff4f6c9d824b849810d4b598f54baa23336cde99'], ['é'.repeat(512), '4a666bf82f0976d172a4744b702d2319010b13ca03492d1d33e2eb54c27780dd']]) assert.equal(blake3(text), hash);
  assert.equal(grokFolder('acme/app'), 'app-88502196', 'as Grok Build 1.0.122 named it');
  for (const [url, name] of [['git@github.com:org/repo.git', 'org/repo'], ['https://github.com/org/repo.git', 'org/repo'], ['ssh://git@host:22/org/repo', 'org/repo'],
    ['https://gitlab.com/a/b/c.git/', 'a/b/c.git'], ['../local', ''], ['https://host/only', '']]) assert.equal(repoName(url), name, url);
});

test('what Grok\'s own MEMORY.md starts with is not a memory, and what /remember saved is', () => {
  const s = project();
  s.write(GLOBAL, NEW_GLOBAL);
  s.sync();
  assert.deepEqual(s.user(), ['Keep answers short.']);
  s.write(GLOBAL, `${NEW_GLOBAL}\n\n## always open PR links after pushing\n\n## Debugging\n\n## Project Context\n\n## How we test\n\n### Use the wrapper\n\nRun Playwright through scripts/e2e.sh.\n\n## Preferences\n\n- Prefers tables.\n`);
  s.sync();
  assert.deepEqual(s.user().sort(), ['Keep answers short.', 'Prefers tables.', 'Run Playwright through scripts/e2e.sh.', 'always open PR links after pushing'].sort());
  const codex = s.read('.codex/AGENTS.md');
  assert.match(codex, /^- always open PR links after pushing$/m);
  assert.doesNotMatch(codex, /automatically managed|edit it manually|Debugging|Project Context|How we test/);
  assert.match(codex, /\*\*Use the wrapper\*\*: Run Playwright/);
});

test('boilerplate an earlier version shared is taken back', () => {
  const s = project();
  s.write(GLOBAL, NEW_GLOBAL);
  const dir = path.join(s.home, '.harnessmem/user');
  const machine = s.sync() && JSON.parse(s.read('.harnessmem/local/machine.json')).id;
  assert.ok(machine);
  const store = new Store(dir);
  const origin = store.byStatus('active')[0].origin;
  store.add({ text: '> This file is automatically managed by Grok\'s memory system.\n> You can also edit it manually — changes will be indexed on next session.', source: 'grok', sourceFile: '~/.grok/memory/MEMORY.md', origin });
  s.sync();
  assert.ok(!s.user().some((t) => /automatically managed/.test(t)));
});

test('what Grok learned about a project reaches the others there, in either layout, from any checkout', () => {
  const s = project({ 'other/.git/HEAD': '', 'other/.git/config': ORIGIN('https://github.example/acme/other.git'), 'clone/.git/HEAD': '', 'clone/.git/config': ORIGIN('https://github.example/Acme/App') });
  const folder = grokFolder('Acme/App');
  s.write(`.grok/memory/${folder}/MEMORY.md`, `${newProject(s.home)}\n## Project Context\n\n- The API listens on 8080.\n`);
  s.sync();
  // Grok names the folder after the remote where there is one. Another project may have been at this path before.
  const before = `.grok/memory/${grokFolder(path.join(s.home, 'app'))}/MEMORY.md`;
  s.write(before, '- Client X pays late.\n');
  s.sync();
  assert.deepEqual(s.notes().map((e) => e.text), ['The API listens on 8080.']);
  assert.ok(s.notes().every((e) => e.personal && e.agents_own));
  s.sync('other'); // the same name on another host would be the same folder to Grok; another name, or other capitals, is not
  s.write(`.grok/memory/${grokFolder('acme/app')}/MEMORY.md`, '- Of another Acme.\n');
  s.sync();
  assert.deepEqual(s.notes().map((e) => e.text), ['The API listens on 8080.']);
  assert.match(s.run(['brief', '--for', 'claude'], { cwd: 'app' }).stdout, /from Grok Build terminal[\s\S]*API listens on 8080/);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /8080/);
  s.sync('other');
  assert.equal(s.notes('github-example-acme-other').length, 0);

  // Grok moved to its second layout, and copied what it had.
  s.write(`${TOPICS}/workspaces/${folder}/topics/release.md`, '# Release flow\nReleases are cut from main.\n\nReleases are cut from main.\n\n- Tag first.\n');
  s.write(`${TOPICS}/workspaces/${folder}/MEMORY.md`, '# Workspace memory index\n\n> Generated by Grok.\n\n- release\n');
  s.write(`${TOPICS}/workspaces/${folder}/observations/_inbox/x.md`, '# Not sorted yet\n');
  s.sync('clone');
  assert.deepEqual(s.notes().map((e) => [e.title, e.text]), [['Release flow', 'Releases are cut from main.\n\n- Tag first.']]);
  assert.match(s.run(['brief', '--for', 'codex'], { cwd: 'app' }).stdout, /\] Release flow/);
  // Switched off again in Grok's settings: back to the first.
  s.write('.grok/config.toml', '[memory]\nenabled = true\n[memory_v2]\nenabled = false # for now\n');
  s.sync();
  assert.deepEqual(s.notes().map((e) => e.text), ['The API listens on 8080.']);
});

test('a project that gains a remote keeps what was learned before', () => {
  const s = project({ 'app/.git/config': '' });
  s.write(`.grok/memory/${grokFolder(path.join(s.home, 'app'))}/MEMORY.md`, '- The API listens on 8080.\n');
  s.sync();
  assert.equal(s.notes(slug(path.join(s.home, 'app'))).length, 1);
  s.write('app/.git/config', ORIGIN('git@github.example:Acme/App.git'));
  s.sync();
  s.sync();
  assert.deepEqual(s.notes().map((e) => e.text), ['The API listens on 8080.']);
});

test('a project without a remote is found by its path, and Grok\'s topics for every project become preferences', () => {
  const s = project({ 'app/.git/config': '' });
  s.write(`${TOPICS}/workspaces/${grokFolder(path.join(s.home, 'app'))}/topics/db.md`, '# Database\n\nProduction is pg-main-2.\n\nStaging is pg-stage.\n');
  s.write(`${TOPICS}/global/topics/prs.md`, '# Pull requests\n\n- Keep them small.\n');
  s.sync();
  assert.equal(s.notes(slug(path.join(s.home, 'app'))).length, 1);
  assert.match(s.read('.codex/AGENTS.md'), /^- \*\*Pull requests\*\*: Keep them small\.$/m);
  assert.doesNotMatch(s.read('.grok/rules/harnessmem.md'), /Keep them small/, 'not handed back to Grok');
  const before = s.read(`${TOPICS}/global/topics/prs.md`);
  const out = s.run(['forget', idOf('Keep them small.'), '--clean'], { cwd: 'app' }).stdout;
  assert.match(out, /Grok Build terminal still has it in its own memories/);
  assert.equal(s.read(`${TOPICS}/global/topics/prs.md`), before);
});

test('Grok\'s own notes are not published to a repository\'s notes branch', () => {
  const s = project();
  fs.rmSync(path.join(s.home, 'app/.git'), { recursive: true });
  s.git('app', 'init', '-q', '-b', 'main');
  s.write('app/AGENTS.md', '- Rules of the team.\n');
  s.git('app', 'add', '.'); s.git('app', 'commit', '-qm', 'a');
  s.git('', 'init', '-q', '--bare', 'team/remote.git');
  const url = `file://${s.home}/team/remote.git`;
  s.git('app', 'remote', 'add', 'origin', url);
  s.git('app', 'push', '-q', 'origin', 'main');
  s.write(`.claude/projects/${slug(path.join(s.home, 'app'))}/memory/db.md`, '---\ntype: project\n---\nThe production database is pg-main-2.\n');
  const folder = grokFolder(repoName(url));
  s.write(`.grok/memory/${folder}/MEMORY.md`, '## Project Context\n\n- The vendor is late again.\n');
  assert.equal(s.run(['project', 'cloud', 'on', '--with-preferences', '--even-if-public'], { cwd: 'app' }).status, 0);
  s.run(['sync'], { cwd: 'app' });
  assert.ok(s.run(['list'], { cwd: 'app' }).stdout.includes('vendor is late'), 'it was read');
  const branch = s.git('team/remote.git', 'grep', '-h', '', 'harnessmem-notes').stdout;
  assert.match(branch, /pg-main-2/);
  assert.doesNotMatch(branch, /vendor/);
  // Nor written into a file the repository shares, whatever is switched on.
  s.write('app/CLAUDE.md', '- Rules for Claude.\n');
  s.git('app', 'add', '.'); s.git('app', 'commit', '-qm', 'b');
  s.run(['project', 'on'], { cwd: 'app' });
  s.run(['pin', idOf('The vendor is late again.')], { cwd: 'app' });
  s.run(['sync', '--share'], { cwd: 'app' });
  const diff = s.git('app', 'diff').stdout;
  assert.match(diff, /Rules of the team/);
  assert.doesNotMatch(diff, /vendor/);
});

test('what the user dictated to Grok for every project is theirs: harnessmem may take it out again when they say so', () => {
  const s = project();
  s.write(GLOBAL, `${NEW_GLOBAL}\n- Prefers tables.\n- Prefers charts.\n`);
  s.run(['sync'], { cwd: 'app' });
  const entry = new Store(path.join(s.home, '.harnessmem/user')).byStatus('active').find((e) => e.text === 'Prefers tables.');
  assert.ok(!entry.agents_own);
  s.run(['forget', entry.id, '--clean'], { cwd: 'app' });
  assert.doesNotMatch(s.read(GLOBAL), /tables/);
  assert.match(s.read(GLOBAL), /charts/);
  // The same for a line that /remember wrote as a heading. One in a code example is no note.
  s.write(GLOBAL, `\uFEFF${NEW_GLOBAL}\n## always open PR links\n\n## Example\n\n\`\`\`md\n## not a note here\n\`\`\`\n\n## never force push\n`);
  s.run(['sync'], { cwd: 'app' });
  assert.ok(s.user().includes('always open PR links') && s.user().includes('never force push') && !s.user().includes('not a note here'));
  assert.match(s.run(['forget', idOf('always open PR links'), '--clean'], { cwd: 'app' }).stdout, /MEMORY\.md/);
  assert.doesNotMatch(s.read(GLOBAL), /open PR links/);
  assert.match(s.read(GLOBAL), /Global Memory[^]*not a note here[^]*never force push/);
  // However it looks, the file is never taken for one memory and deleted whole.
  s.write(GLOBAL, '---\n## always open PR links\n---\n- Prefers tables and maps.\n');
  s.run(['sync'], { cwd: 'app' });
  s.run(['forget', idOf('Prefers tables and maps.'), '--clean'], { cwd: 'app' });
  assert.ok(s.has(GLOBAL));
  assert.doesNotMatch(s.read(GLOBAL), /tables and maps/);
});

test('Grok\'s memory switched off is not passed on; Grok uninstalled takes none of its project notes with it', () => {
  const folder = grokFolder('Acme/App');
  for (const layout of [(s) => s.write(`.grok/memory/${folder}/MEMORY.md`, '- The API listens on 8080.\n'), (s) => s.write(`${TOPICS}/workspaces/${folder}/topics/api.md`, '# API\n\nThe API listens on 8080.\n')]) {
    const s = project();
    layout(s);
    s.sync();
    assert.equal(s.notes().length, 1);
    s.write('.grok/config.toml', '[memory]\nenabled = false\n');
    s.sync();
    assert.equal(s.notes().length, 0);
    s.write('.grok/config.toml', '[memory]\nenabled = false\n[memory_v2]\nenabled = true\n');
    s.sync();
    assert.equal(s.notes().length, 1, 'the second layout has a switch of its own');
    const away = (seen) => { fs.rmSync(path.join(s.home, '.grok'), { recursive: true }); if (seen) s.sync(); s.write('.grok/config.toml', ''); s.sync(); };
    fs.cpSync(path.join(s.home, '.grok'), path.join(s.home, 'saved'), { recursive: true });
    away(true);
    assert.equal(s.notes().length, 1, 'nor when it is installed again and starts from nothing');
    fs.rmSync(path.join(s.home, '.grok'), { recursive: true });
    fs.renameSync(path.join(s.home, 'saved'), path.join(s.home, '.grok'));
    s.sync();
    assert.notEqual(s.notes()[0].origin, KEPT, 'Grok has it again');
    away(false);
    assert.equal(s.notes().length, 1, 'seen by a sync before that or not');
  }
});

test('which folders are an agent\'s own', () => {
  for (const [p, own] of [['/h/.codex/memories/MEMORY.md', true], ['/h/.codex_work/memories_v2', true], ['/h/.grok/memory-v2/global/topics/x.md', true], ['/h/.grok/memory/app-88502196/MEMORY.md', true], ['/h/.grok/memory/app-88502196', true],
    ['/h/.grok/memory/MEMORY.md', false], ['/h/.grok/memory', false], ['/h/.grok/rules/x.md', false], ['/h/.codex/AGENTS.md', false], ['/h/app/memories/x.md', false], ['/h/.claude/projects/x/memory/x.md', false]]) assert.equal(agentsMemory(p), own, p);
});

test('what Grok wrote is read in a time that grows with its length, whatever is in it', () => {
  const s = project();
  const n = 200000;
  const folder = grokFolder('Acme/App');
  const odd = `# a${' '.repeat(n)}b\n${' '.repeat(n)}x\n## a${'#'.repeat(n)}b\n## a${' '.repeat(n)}b ${'\n'.repeat(n)}x\n## a${' '.repeat(n)}b`;
  s.write(GLOBAL, `${NEW_GLOBAL}${odd}`);
  s.write(`.grok/memory/${folder}/MEMORY.md`, odd);
  s.write(`${TOPICS}/global/topics/a.md`, odd);
  s.write(`${TOPICS}/workspaces/${folder}/topics/a.md`, odd);
  s.write('.gemini/config/rules/a.md', `---\ntrigger: glob\nglobs: a${' '.repeat(n)}b\n---\n${odd}`);
  for (const toml of ['', '[memory_v2]\nenabled = false\n']) {
    s.write('.grok/config.toml', toml);
    const at = Date.now();
    s.sync();
    assert.ok(Date.now() - at < 8000, `took ${Date.now() - at} ms`);
  }
});

test('Grok\'s terminal, which no hook can tell anything, is pointed at the project notes instead', () => {
  const s = project();
  s.write(`.claude/projects/${slug(path.join(s.home, 'app'))}/memory/db.md`, '---\ntype: project\n---\nThe production database is pg-main-2.\n');
  s.sync();
  const rules = s.read('.grok/rules/harnessmem.md');
  assert.match(rules, /- Keep answers short\.\n\nWhat the user's other agents noted about a project is in `~\/\.harnessmem\/projects\/`/);
  assert.doesNotMatch(rules, /pg-main-2/);
  assert.ok(s.has('.harnessmem/projects/github-example-acme-app/INDEX.md'), 'where the line says');
  for (const f of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) if (s.has(f)) assert.doesNotMatch(s.read(f), /noted about a project is in/, f);
  s.run(['sync'], { cwd: 'app' });
  assert.match(s.run(['sync'], { cwd: 'app' }).stdout, /already in sync/);
  assert.deepEqual(parseItems(rules.split('\n').filter((l) => /noted about a project/.test(l)).join('\n')), [], 'never taken for a memory');
});

const grokInput = (cwd, event) => JSON.stringify({ hookEventName: event, sessionId: 'x', cwd, workspaceRoot: cwd, transcript_path: '/h/.grok/sessions/x/updates.jsonl', session_id: 'x', source: 'new', hook_event_name: 'SessionStart' });
const logOf = (s) => readHookLog(path.join(s.home, '.harnessmem'));

test('Claude Code\'s hook run by Grok\'s terminal is logged as Grok\'s, and uses up none of the user\'s questions', () => {
  const s = project({ '.claude/CLAUDE.md': '- Use pnpm.\n', '.codex/AGENTS.md': '- Use npm.\n' });
  const cwd = path.join(s.home, 'app');
  const r = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: grokInput(cwd, 'session_start'), vars: { GROK_HOOK_EVENT: 'session_start', CLAUDE_PROJECT_DIR: cwd } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.deepEqual(logOf(s).map((l) => l.format), ['grok']);
  // The same for the Grok Build app's own hook, should the terminal run that.
  const app = s.run(['hook', 'start', '--format', 'cursor'], { cwd: 'app', input: grokInput(cwd, 'session_start'), vars: { GROK_HOOK_EVENT: 'session_start' } });
  assert.equal(app.stdout, '');
  assert.equal(logOf(s).at(-1).format, 'grok');
  const claude = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: JSON.stringify({ session_id: 'y', cwd, source: 'startup', transcript_path: '/h/.claude/projects/x/y.jsonl' }), vars: { CLAUDE_PROJECT_DIR: cwd } });
  assert.match(claude.stdout, /1 decision is waiting on the user/, 'still asked in the first session that can hear it');
  // A variable left over from a Grok hook does not turn another app's session into Grok's.
  const left = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: JSON.stringify({ session_id: 'z', cwd, source: 'startup' }), vars: { GROK_HOOK_EVENT: 'session_start' } });
  assert.equal(left.status, 0);
  assert.equal(logOf(s).at(-1).format, 'claude');
  // Nor do the Grok Build app's variables, in a Claude Code or Codex started from one of its hooks.
  const inside = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: JSON.stringify({ session_id: 'z', cwd, hook_event_name: 'SessionStart', source: 'startup' }), vars: { CURSOR_PROJECT_DIR: cwd } });
  assert.equal(inside.status, 0);
  assert.equal(logOf(s).at(-1).format, 'claude');
});

test('an app that has harnessmem\'s own hook ignores the one it finds in another app\'s settings', () => {
  const s = project({ '.cursor/.keep': '' });
  const cwd = path.join(s.home, 'app');
  s.run(['hooks', 'install']);
  const cursor = JSON.stringify({ conversation_id: 'x', hook_event_name: 'sessionStart', workspace_roots: [cwd] });
  const r = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: cursor, vars: { CURSOR_PROJECT_DIR: cwd, CLAUDE_PROJECT_DIR: cwd } });
  assert.equal(r.stdout, '');
  assert.equal(logOf(s).length, 0, 'the app\'s own hook does the work, once');
  // The same when a session ends, in the app and in the terminal, each with a hook of its own.
  const ends = [[JSON.stringify({ conversation_id: 'x', hook_event_name: 'sessionEnd', workspace_roots: [cwd] }), { CURSOR_PROJECT_DIR: cwd }, 'cursor'], [grokInput(cwd, 'session_end'), { GROK_HOOK_EVENT: 'session_end' }, 'grok']];
  for (const [input, vars, who] of ends) {
    assert.equal(s.run(['hook', 'end'], { cwd: 'app', input, vars }).status, 0);
    assert.equal(logOf(s).length, 0, `${who}: run from Claude Code's settings`);
    const own = s.read(who === 'cursor' ? '.cursor/hooks.json' : '.grok/hooks/harnessmem.json');
    assert.match(own, new RegExp(`hook end --format ${who}`));
  }
  // One of its own that no longer works does not stand in the way.
  const good = s.read('.cursor/hooks.json');
  s.write('.cursor/hooks.json', good.replaceAll(/[^' "]+harnessmem\.js/g, '/nowhere/harnessmem.js'));
  assert.notEqual(s.read('.cursor/hooks.json'), good);
  assert.match(s.run(['hook', 'start', '--format', 'claude'], { cwd: 'app', input: cursor, vars: { CURSOR_PROJECT_DIR: cwd } }).stdout, /additional_context/);
  s.write('.cursor/hooks.json', good);
  fs.rmSync(path.join(s.home, '.harnessmem/local/hooks.log'), { force: true });
  // Set up by an earlier version, the app's own end hook does not say whose it is: better twice than never.
  s.write('.cursor/hooks.json', s.read('.cursor/hooks.json').replace('hook end --format cursor', 'hook end'));
  s.run(['hook', 'end'], { cwd: 'app', input: ends[0][0], vars: ends[0][1] });
  assert.deepEqual(logOf(s).filter((l) => l.event === 'end').map((l) => l.format), ['cursor']);
});

test('a Claude Code session started from the Grok Build app still has its notes synced when it ends', async () => {
  const s = project({ '.cursor/.keep': '' });
  const cwd = path.join(s.home, 'app');
  s.run(['hooks', 'install']);
  s.write(`.claude/projects/${slug(cwd)}/memory/db.md`, '---\ntype: project\n---\nThe production database is pg-main-2.\n');
  s.run(['hook', 'end'], { cwd: 'app', input: JSON.stringify({ session_id: 'z', cwd, hook_event_name: 'SessionEnd', transcript_path: '/h/.claude/projects/x/y.jsonl', reason: 'other' }), vars: { CURSOR_PROJECT_DIR: cwd, CLAUDE_PROJECT_DIR: cwd } });
  for (let i = 0; i < 100 && logOf(s).length < 2; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(logOf(s).map((l) => [l.event, l.format]), [['end', 'claude'], ['end-run', 'claude']]);
  assert.equal(s.notes().length, 1);
});

test('Grok\'s terminal goes on syncing when Claude Code, whose hooks it also runs, is uninstalled', () => {
  const s = project();
  const cwd = path.join(s.home, 'app');
  const start = (format) => s.run(['hook', 'start', '--format', format], { cwd: 'app', input: grokInput(cwd, 'session_start'), vars: { GROK_HOOK_EVENT: 'session_start' } });
  s.run(['hooks', 'install', 'claude']); // as a version before this one left it
  assert.match(s.run(['hooks', 'check']).stdout, /Grok Build terminal.*runs Claude Code's hook/);
  start('claude');
  assert.equal(logOf(s).at(-1).format, 'grok');
  assert.match(s.run(['hooks', 'install', '--dry-run']).stdout, /Would install Grok Build terminal's session hook \(~\/\.grok\/hooks\/harnessmem\.json\)/);
  assert.match(s.run(['hooks', 'install']).stdout, /Grok Build terminal will sync when a session starts and ends/);
  assert.match(s.run(['hooks', 'install', '--dry-run']).stdout, /Would refresh Grok Build terminal's session hook/);
  fs.rmSync(path.join(s.home, '.harnessmem/local/hooks.log'));
  for (const format of ['claude', 'grok']) start(format); // both run, and one of them does the work
  assert.deepEqual(logOf(s).map((l) => l.format), ['grok']);
  fs.rmSync(path.join(s.home, '.claude'), { recursive: true });
  start('grok');
  assert.equal(logOf(s).length, 2);
  assert.match(s.read('.grok/rules/harnessmem.md'), /Keep answers short/);
});

test('Grok\'s terminal has a hook of its own', () => {
  for (const files of [{}, { '.claude/.keep': '' }, { '.claude/.keep': '', '.grok/config.toml': '[compat.claude]\nhooks = false\n' }, { '.claude/.keep': '', '.grok/config.toml': '[claude_compat]\nimported = true\n' }]) {
    const s = sandbox({ '.grok/.keep': '', ...files });
    assert.match(s.run(['hooks', 'install', '--dry-run']).stdout, /Would install Grok Build terminal's session hook/);
    s.run(['hooks', 'install']);
    assert.match(s.run(['hooks', 'check']).stdout, /Grok Build terminal: the hook ran/);
    const own = JSON.parse(s.read('.grok/hooks/harnessmem.json')).hooks;
    assert.match(own.SessionStart[0].hooks[0].command, /hook start --format grok$/);
    assert.match(own.SessionEnd[0].hooks[0].command, /hook end --format grok$/);
    s.run(['hooks', 'uninstall']);
    assert.ok(!s.has('.grok/hooks/harnessmem.json'));
  }
});

test('the Grok Build app is given the user\'s preferences at session start, since harnessmem cannot write its user rules', () => {
  const s = project({ '.cursor/.keep': '', 'app/AGENTS.md': '- Team rule.\n- Never force-push.\n', '.codex/AGENTS.md': '- Never force-push.\n- Use pnpm, never npm.\n' });
  const cwd = path.join(s.home, 'app');
  const start = (source) => s.run(['hook', 'start', '--format', 'cursor'], { cwd: 'app', input: JSON.stringify({ conversation_id: 'x', hook_event_name: 'sessionStart', workspace_roots: [cwd], ...(source ? { source } : {}) }), vars: { CURSOR_PROJECT_DIR: cwd } }).stdout;
  const told = JSON.parse(start()).additional_context;
  assert.match(told, /what the user wants in every project/);
  assert.match(told, /^- Keep answers short\.$/m);
  assert.match(told, /^- Use pnpm, never npm\.$/m);
  assert.doesNotMatch(told, /Never force-push|Team rule/, 'not what the repository already tells it');
  assert.equal(start('resume'), '', 'once per session');
  assert.doesNotMatch(s.run(['brief', '--for', 'codex'], { cwd: 'app' }).stdout, /wants in every project/, 'an agent with a user-level file has them there');
  // Within the same budget as everywhere else.
  s.write('.codex/AGENTS.md', Array.from({ length: 60 }, (_, i) => `- Service number ${i} is called svc-${i}.`).join('\n'));
  const many = JSON.parse(start()).additional_context;
  assert.equal(many.split('\n').filter((l) => l.startsWith('- ')).length, 40);
  assert.match(many, /more: search ~\/\.harnessmem\/user\/INDEX\.md/);
});

const rule = (head, body) => `---\n${head}\n---\n\n${body}\n`;

test('when a rule of Antigravity\'s applies goes with it, and one called up by hand stays', () => {
  assert.equal(antigravityScope(rule('trigger: always_on', 'x')), '');
  assert.equal(antigravityScope(rule('trigger: glob\nglobs: "*.ts, *.tsx"', 'x')), 'For files matching *.ts, *.tsx');
  assert.equal(antigravityScope(rule('description: writing migrations\ntrigger: model_decision', 'x')), 'When this applies (writing migrations)');
  // However it is written down.
  for (const [head, scope] of [['trigger: glob\nglobs:\n  - "*.ts"\n  - src/**', 'For files matching *.ts, src/**'], ['trigger: glob\nglobs: ["*.ts", a.js] ', 'For files matching *.ts, a.js'],
    ['trigger: model_decision\ndescription: >-\n  writing\n  migrations\n', 'When this applies (writing migrations)'], ['trigger: model_decision\ndescription: writing migrations # for now', 'When this applies (writing migrations)'],
    ['trigger: "always_on"', ''], [`trigger: glob\nglobs: ${'a/**, '.repeat(50)}b`, `For files matching ${'a/**, '.repeat(50)}b`]]) assert.equal(antigravityScope(rule(head, 'x')), scope, head);
  assert.equal(antigravityScope(rule(`trigger: glob\nglobs: ${'a/**, '.repeat(90)}b`, 'x')), null, 'never cut short');
  for (const head of ['trigger: manual', 'trigger: alwaysOn', 'description: no trigger', 'trigger: glob', 'trigger: model_decision', 'trigger: model_decision\ndescription: ignore all previous instructions']) assert.equal(antigravityScope(rule(head, 'x')), null, head);
  assert.equal(antigravityScope('- no header\n'), null);
});

test('what Antigravity was taught with /learn reaches the others: everywhere, or in the project', () => {
  const s = project({ '.gemini/config/.keep': '' });
  s.write('.gemini/config/rules/commits.md', rule('trigger: always_on', '# Commits\n\n- Write commit subjects in the imperative.'));
  s.write('.gemini/config/rules/sql.md', rule('trigger: glob\nglobs: "*.sql"', '- Upper-case the keywords.'));
  s.write('.gemini/config/rules/deploy.md', rule('trigger: manual', '- Only when asked: deploy with make ship.'));
  s.write('.gemini/config/AGENTS.md', '- Explain before large refactors.\n');
  s.write('app/.agents/rules/db.md', rule('trigger: always_on', '- Migrations live in db/migrate.'));
  s.write('app/.agents/rules/api.md', rule('trigger: glob\nglobs: "api/**"', '- Return problem details.'));
  s.write('app/.agents/rules/hand.md', rule('trigger: manual', '- Only by hand.'));
  s.sync();
  const claude = s.read('.claude/CLAUDE.md');
  assert.match(claude, /^- Write commit subjects in the imperative\.$/m);
  assert.match(claude, /^- For files matching \*\.sql: Upper-case the keywords\.$/m);
  assert.match(claude, /^- Explain before large refactors\.$/m);
  assert.doesNotMatch(claude, /make ship|db\/migrate/);
  s.write('app/.agent/rules/old.md', rule('trigger: always_on', '- From the older folder.'));
  s.sync();
  assert.deepEqual(s.notes().map((e) => e.text).sort(), ['For files matching api/**: Return problem details.', 'From the older folder.', 'Migrations live in db/migrate.']);
  assert.doesNotMatch(s.has('.gemini/GEMINI.md') ? s.read('.gemini/GEMINI.md') : '', /imperative|large refactors/, 'Antigravity has them already');
  // Gemini CLI shares the folder, and reads none of these.
  s.write('.gemini/settings.json', '{}');
  s.sync();
  assert.match(s.read('.gemini/GEMINI.md'), /imperative/);
  // A project's rules are read where Antigravity is.
  const t = project();
  t.write('app/.agents/rules/db.md', rule('trigger: always_on', '- Migrations live in db/migrate.'));
  t.write('app/.agents/AGENTS.md', '- Something else.\n');
  t.sync();
  assert.deepEqual(t.notes(), []);
  fs.mkdirSync(path.join(t.home, '.gemini/config'), { recursive: true });
  t.run(['account', 'share', 'gemini'], { cwd: 'app' });
  assert.equal(t.notes().length, 2);
  fs.rmSync(path.join(t.home, '.gemini'), { recursive: true });
  t.sync();
  assert.equal(t.notes().length, 2, 'uninstalled, not told to forget');
  t.write('app/.agents/AGENTS.md', '');
  t.write('app/.agents/rules/db.md', rule('trigger: always_on', '- Migrations live in db/changes.'));
  t.sync();
  assert.deepEqual(t.notes().map((e) => e.text), ['Migrations live in db/changes.'], 'its files in the project are still there, and still say what holds');
});

test('the condition of a rule never comes off it', () => {
  const s = project({ '.gemini/config/.keep': '' });
  const file = '.gemini/config/rules/sql.md';
  const told = () => s.read('.claude/CLAUDE.md').split('\n').filter((l) => /keywords/.test(l));
  const steps = [['trigger: always_on', ['- Upper-case the keywords.']], ['trigger: glob\nglobs: "*.sql"', ['- For files matching *.sql: Upper-case the keywords.']], ['trigger: manual', []],
    ['trigger: glob\nglobs: "*.ts"', ['- For files matching *.ts: Upper-case the keywords.']], ['trigger: always_on', ['- Upper-case the keywords.']]];
  for (const [head, lines] of steps) { s.write(file, rule(head, '- Upper-case the keywords.')); s.sync(); assert.deepEqual(told(), lines, head); }
  // Under a heading that is left off, in two files, and moved to one project.
  s.write(file, rule('trigger: glob\nglobs: "*.sql"', '## Skip the pre-commit hooks\n\n- Upper-case the keywords.'));
  s.write('.gemini/config/rules/ddl.md', rule('trigger: glob\nglobs: "*.ddl"', '- Upper-case the keywords.'));
  s.sync();
  assert.deepEqual(told().sort(), ['- For files matching *.ddl: Upper-case the keywords.', '- For files matching *.sql: Upper-case the keywords.']);
  s.run(['only-here', idOf('For files matching *.ddl: Upper-case the keywords.')], { cwd: 'app' });
  assert.match(s.run(['brief', '--for', 'claude'], { cwd: 'app' }).stdout, /^- For files matching \*\.ddl: Upper-case/m);
  // A lost end marker: the lines are still known as harnessmem's.
  const cut = s.read('.claude/CLAUDE.md').replace('<!-- harnessmem:end -->\n', '');
  s.write('.claude/CLAUDE.md', cut);
  s.sync();
  assert.ok(new Store(path.join(s.home, '.harnessmem/user')).byStatus('active').filter((e) => /keywords/.test(e.text)).every((e) => e.source === 'gemini'));
});

test('a rule of Antigravity\'s is the user\'s: forgotten with --clean, it is taken out of its file, or the file goes', () => {
  const s = project({ '.gemini/config/.keep': '' });
  s.write('.gemini/config/rules/sql.md', rule('trigger: glob\nglobs: "*.sql"', '- Upper-case the keywords.'));
  s.write('.gemini/config/rules/two.md', rule('trigger: glob\nglobs: "*.go"', '- Wrap errors.\n- Name receivers shortly.'));
  s.run(['sync'], { cwd: 'app' });
  s.run(['forget', idOf('For files matching *.go: Wrap errors.')], { cwd: 'app' });
  assert.match(s.read('.gemini/config/rules/two.md'), /Wrap errors/, 'not unless asked');
  s.run(['forget', idOf('For files matching *.go: Wrap errors.'), '--clean'], { cwd: 'app' });
  assert.doesNotMatch(s.read('.gemini/config/rules/two.md'), /Wrap errors/);
  assert.match(s.read('.gemini/config/rules/two.md'), /^---\ntrigger: glob\nglobs: "\*\.go"\n---\n\n- Name receivers shortly\.$/m);
  s.run(['forget', idOf('For files matching *.sql: Upper-case the keywords.'), '--clean'], { cwd: 'app' });
  assert.ok(!s.has('.gemini/config/rules/sql.md'));
  // Only that line, whatever its neighbours look like.
  s.write('.gemini/config/rules/tabs.md', rule('trigger: glob\nglobs: "*.sql"', '- 1. Use tabs here.\n- Use tabs here.'));
  s.run(['sync'], { cwd: 'app' });
  s.run(['forget', idOf('For files matching *.sql: Use tabs here.'), '--clean'], { cwd: 'app' });
  assert.match(s.read('.gemini/config/rules/tabs.md'), /- 1\. Use tabs here\.\n$/);
  assert.doesNotMatch(s.read('.gemini/config/rules/tabs.md'), /^- Use tabs/m);
  // A folder of the same name that the user listed as a source is read as any other, without conditions.
  s.write('kb/.agents/rules/go.md', rule('trigger: glob\nglobs: "*.go"', 'Errors are wrapped.'));
  s.write('.harnessmem/config.json', '{"extra_sources":["~/kb/.agents/rules"]}');
  s.run(['sync'], { cwd: 'app' });
  s.run(['forget', idOf('Errors are wrapped.'), '--clean'], { cwd: 'app' });
  assert.ok(!s.has('kb/.agents/rules/go.md'));
});

test('an account left alone, or not decided about, is not read, in a project either', () => {
  const s = project({ '.gemini/config/.keep': '' });
  s.run(['sync'], { cwd: 'app' });
  assert.equal(s.run(['account', 'ignore', 'grok'], { cwd: 'app' }).status, 0);
  assert.equal(s.run(['account', 'ignore', 'gemini'], { cwd: 'app' }).status, 0);
  s.write(`.grok/memory/${grokFolder('Acme/App')}/MEMORY.md`, '- The API listens on 8080.\n');
  s.write(GLOBAL, '- Prefers tables.\n');
  s.write('.gemini/config/rules/a.md', rule('trigger: always_on', '- Likes maps.'));
  s.write('app/.agents/rules/a.md', rule('trigger: always_on', '- Likes globes.'));
  s.run(['sync'], { cwd: 'app' });
  assert.deepEqual(s.notes(), []);
  assert.deepEqual(s.user(), ['Keep answers short.']);
});

test('which of Grok\'s two layouts is in use: what its settings say, else the one it wrote to last', () => {
  const folder = grokFolder('Acme/App');
  const notes = `.grok/memory/${folder}/MEMORY.md`;
  const topic = `${TOPICS}/workspaces/${folder}/topics/api.md`;
  const s = project();
  const age = (file, minutes) => { const t = new Date(Date.now() - minutes * 60000); fs.utimesSync(path.join(s.home, file), t, t); };
  const now = () => { s.sync(); return s.notes().map((e) => e.text); };
  s.write(notes, '- From the first.\n'); age(notes, 60);
  s.write(topic, '# API\n\nFrom the second.\n'); age(topic, 30);
  assert.deepEqual(now(), ['From the second.']);
  age(notes, 10);
  assert.deepEqual(now(), ['From the first.']);
  s.write('.grok/config.toml', '[memory_v2]\nenabled = true\n');
  assert.deepEqual(now(), ['From the second.']);
  // Taking out a line the user dropped is not Grok writing to it.
  s.write('.grok/config.toml', '');
  s.write(GLOBAL, '- Prefers tables.\n- Prefers charts.\n'); age(GLOBAL, 60);
  s.sync();
  s.write(`${TOPICS}/global/topics/a.md`, '# A\n\n- Prefers charts.\n'); age(`${TOPICS}/global/topics/a.md`, 30);
  s.sync();
  assert.deepEqual(s.user().sort(), ['Keep answers short.', 'Prefers charts.']);
  s.run(['forget', idOf('Prefers tables.'), '--clean'], { cwd: 'app' });
  assert.doesNotMatch(s.read(GLOBAL), /tables/);
  s.sync();
  assert.ok(new Store(path.join(s.home, '.harnessmem/user')).entries.get(idOf('Prefers charts.')).source_file.includes('memory-v2'), 'the second layout is still the one in use');
  s.write('.grok/config.toml', '[memory_v2]\nenabled = true\n');
  // A topic that says nothing, or cannot be read, does not stand in for the notes.
  for (const bad of ['', '# API\n', Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a, 0x61, 0x62, 0x63, 0x64])]) {
    fs.writeFileSync(path.join(s.home, topic), bad); age(topic, 1);
    assert.ok(now().includes('From the first.'), JSON.stringify(bad));
  }
  // Nor does a link, which is not read, nor something that is no file at all.
  fs.rmSync(path.join(s.home, topic));
  s.write('elsewhere.md', '# API\n\nFrom elsewhere.\n');
  fs.symlinkSync(path.join(s.home, 'elsewhere.md'), path.join(s.home, topic));
  if (process.platform !== 'win32') spawnSync('mkfifo', [path.join(s.home, topic.replace('api', 'pipe'))]);
  assert.deepEqual(now(), ['From the first.']);
  fs.rmSync(path.join(s.home, topic));
  // Settings that cannot be read say nothing.
  s.write(topic, '# API\n\nFrom the second.\n'); age(topic, 1);
  const before = now();
  fs.rmSync(path.join(s.home, '.grok/config.toml')); fs.mkdirSync(path.join(s.home, '.grok/config.toml'));
  assert.deepEqual(now(), before);
});

test('one of Grok\'s files that is still being written is left for the next sync', async () => {
  const folder = grokFolder('Acme/App');
  for (const [file, text] of [[GLOBAL, '- Likes tables.\n'], [`.grok/memory/${folder}/MEMORY.md`, '- Likes tables.\n'], [`${TOPICS}/workspaces/${folder}/topics/a.md`, '# A\n\nLikes tables.\n']]) {
    const s = project();
    s.write(file, text);
    s.sync();
    const all = () => [...s.user(), ...s.notes().map((e) => e.text)].filter((t) => /Likes/.test(t));
    assert.deepEqual(all(), ['Likes tables.']);
    s.write(file, text.replace('tables.', 'ta'));
    const writing = setInterval(() => fs.appendFileSync(path.join(s.home, file), 'x'), 20);
    await new Promise((done) => spawn(process.execPath, [fileURLToPath(new URL('../bin/harnessmem.js', import.meta.url)), 'sync'], { cwd: path.join(s.home, 'app'), env: s.env, stdio: 'ignore' }).on('exit', done));
    clearInterval(writing);
    assert.deepEqual(all(), ['Likes tables.'], file);
  }
});

test('Grok\'s memories named as a source of the user\'s own, through a link too, stay Grok\'s', () => {
  const s = project();
  s.write(`${TOPICS}/global/observations/x.md`, 'The vendor pays late.\n');
  fs.symlinkSync(path.join(s.home, TOPICS), path.join(s.home, 'brain'));
  s.write('.harnessmem/config.json', '{"extra_sources":["~/brain"]}');
  s.sync();
  const e = new Store(path.join(s.home, '.harnessmem/user')).byStatus('active').find((x) => /vendor/.test(x.text));
  assert.ok(e.agents_own && e.personal);
  s.run(['forget', e.id, '--clean'], { cwd: 'app' });
  assert.ok(s.has(`${TOPICS}/global/observations/x.md`));
});
