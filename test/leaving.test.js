// Uninstalling an agent takes nothing it taught with it: its folder deleted, emptied, or deleted and made again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { sandbox } from './helpers.js';
import { Store, KEPT } from '../src/store.js';
import { slug } from '../src/adapters.js';
import { folderId, sameFolder } from '../src/leaving.js';

const note = (type, text, description = '') => `---\nname: x\n${description ? `description: ${description}\n` : ''}metadata:\n  type: ${type}\n---\n${text}\n`;

/** Claude Code with rules and notes on two projects, next to other agents. */
function machine(files = {}) {
  const s = sandbox({
    '.claude/CLAUDE.md': '- Keep answers short.\n- Use tabs.\n', '.claude/rules/go.md': '- Wrap errors.\n', '.claude/settings.json': '{}', '.claude/todos/x.json': '[]',
    '.codex/AGENTS.md': '', '.codex/sessions/x': '', 'app/.git/HEAD': '', 'other/.git/HEAD': '', ...files,
  });
  const claude = (project, dir = '.claude') => `${dir}/projects/${slug(path.join(s.home, project))}`;
  for (const p of ['app', 'other']) {
    s.write(`${claude(p)}/memory/MEMORY.md`, '- [db](db.md)\n');
    s.write(`${claude(p)}/memory/db.md`, note('project', `The ${p} database is pg-${p}.`, `Database of ${p}`));
    s.write(`${claude(p)}/memory/me.md`, note('user', `While in ${p}, said they like tables.`));
    s.write(`${claude(p)}/session.jsonl`, '{}');
  }
  const store = (dir) => new Store(path.join(s.home, '.harnessmem', dir));
  const user = () => store('user');
  const notes = (p = 'app') => store(`projects/${slug(path.join(s.home, p))}`);
  const texts = (st) => st.byStatus('active').map((e) => e.text).sort();
  const sync = (cwd = 'app', ...args) => { const r = s.run(['sync', ...args], { cwd }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const rm = (rel) => fs.rmSync(path.join(s.home, rel), { recursive: true, force: true });
  const brief = (format, cwd = 'app') => s.run(['brief', '--for', format], { cwd }).stdout;
  const all = (...ps) => [...texts(user()), ...ps.flatMap((p) => texts(notes(p)))].sort();
  return { ...s, claude, user, notes, texts, sync, rm, brief, all };
}
/** Everything in the store and the files around it, to compare before and after. */
function snapshot(home) {
  const out = {};
  const walk = (dir) => { for (const d of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, d.name); if (d.isDirectory()) walk(p); else out[path.relative(home, p)] = fs.readFileSync(p, 'utf8'); } };
  walk(home);
  return out;
}

const APP = ['Keep answers short.', 'The app database is pg-app.', 'Use tabs.', 'While in app, said they like tables.', 'Wrap errors.'];

test('uninstalling Claude Code takes nothing it taught with it, however its folder goes', () => {
  const ways = {
    deleted: (s) => s.rm('.claude'),
    'deleted and made again by another app of theirs': (s) => { s.rm('.claude'); s.write('.claude/settings.json', '{}'); s.write(`${s.claude('app')}/new.jsonl`, '{}'); },
    emptied: (s) => { for (const n of fs.readdirSync(path.join(s.home, '.claude'))) s.rm(`.claude/${n}`); },
    'emptied, and used again': (s) => { for (const n of fs.readdirSync(path.join(s.home, '.claude'))) s.rm(`.claude/${n}`); s.write(`${s.claude('app')}/new.jsonl`, '{}'); },
    renamed: (s) => fs.renameSync(path.join(s.home, '.claude'), path.join(s.home, 'old-claude')),
  };
  for (const [how, go] of Object.entries(ways)) {
    const s = machine();
    s.sync();
    assert.deepEqual(s.all('app'), APP);
    go(s);
    const said = s.sync();
    assert.match(said, /✓ \d+ kept from Claude Code \(~\/\.claude was deleted; your other agents still have them\)/, how);
    assert.doesNotMatch(said, /withdrawn/, how);
    for (const t of APP) assert.ok(s.all('app').includes(t), `${how}: ${t}`);
    assert.match(s.read('.codex/AGENTS.md'), /Keep answers short[\s\S]*Use tabs|Use tabs[\s\S]*Keep answers short/, how);
    assert.match(s.brief('codex'), /The app database is pg-app/, how);
    assert.match(s.sync(), /already in sync/, how);
    const before = snapshot(s.home);
    assert.match(s.sync(), /already in sync/, how);
    assert.deepEqual(snapshot(s.home), before, `${how}: nothing more to do`);
    // And it stays so once the folder is there again, which is when "the file no longer says it" would be true.
    fs.mkdirSync(path.join(s.home, s.claude('app'), 'memory'), { recursive: true });
    s.write('.claude/CLAUDE.md', '- Something new.\n');
    s.sync();
    s.sync();
    for (const t of [...APP, 'Something new.']) assert.ok(s.all('app').includes(t), `${how}, then back: ${t}`);
  }
});

test('deleting a line, a file or Claude Code\'s memory of a project still withdraws what it said', () => {
  const s = machine();
  s.sync();
  const gone = (t) => assert.ok(!s.all('app').includes(t), t);
  s.write('.claude/CLAUDE.md', '- Keep answers short.\n');
  assert.match(s.sync(), /1 withdrawn/);
  gone('Use tabs.');
  s.rm('.claude/CLAUDE.md');
  s.sync();
  gone('Keep answers short.');
  s.rm('.claude/rules');
  s.sync();
  gone('Wrap errors.');
  s.rm(`${s.claude('app')}/memory/me.md`);
  s.sync();
  gone('While in app, said they like tables.');
  // Claude Code clears out a project's old sessions by itself, each with a folder: that is not what counts here.
  s.write(`${s.claude('app')}/one/x`, '');
  s.sync();
  s.rm(`${s.claude('app')}/one`);
  s.rm(`${s.claude('app')}/memory`);
  s.write(`${s.claude('app')}/two/x`, '');
  s.sync();
  assert.deepEqual(s.all('app'), []);
});

test('deleting what Claude Code keeps on its projects, to free the disk, keeps the notes that were in there', () => {
  for (const which of ['.claude/projects', null]) {
    const s = machine();
    s.sync();
    s.rm(which || s.claude('app'));
    assert.match(s.sync(), /1 kept from Claude Code \(its folder for this project was deleted/);
    for (const t of APP) assert.ok(s.all('app').includes(t), t);
    s.write('.claude/CLAUDE.md', '- Keep answers short.\n');
    s.sync();
    assert.ok(!s.all('app').includes('Use tabs.'), 'its own files go on counting');
  }
});

test('notes on projects harnessmem was not used in yet are there when it is, and then only once', () => {
  const s = machine();
  s.sync();
  const copy = path.join(s.home, '.harnessmem/local/claude-notes.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  assert.ok(!s.has(`.harnessmem/projects/${slug(path.join(s.home, 'other'))}`));
  assert.deepEqual(s.all('app'), APP, 'nothing of another project is passed on while Claude Code is there');
  s.rm('.claude');
  s.sync();
  assert.ok(s.texts(s.user()).includes('While in other, said they like tables.'), 'about the user, so for everywhere');
  assert.ok(!JSON.stringify([s.all('app'), s.brief('codex')]).includes('pg-other'), 'about another project, so not here');
  assert.match(s.sync('other'), /1 new from Claude Code/);
  const db = s.notes('other').byStatus('active')[0];
  assert.deepEqual([db.text, db.title, db.source, db.personal, db.origin], ['The other database is pg-other.', 'Database of other', 'claude-code', true, KEPT]);
  assert.ok(!JSON.stringify(db).includes(slug(s.home)), 'the folder is named by a hash, as ever');
  assert.match(s.brief('codex', 'other'), /pg-other/);
  assert.ok(!fs.existsSync(copy) || !fs.readFileSync(copy, 'utf8').includes('pg-'), 'the copy is gone once it is in the store');
  s.run(['forget', db.id], { cwd: 'other' });
  s.sync('other');
  assert.deepEqual(s.texts(s.notes('other')), []);
});

test('the notes on the other projects are saved whichever way the folder goes, and when it is in use again', () => {
  const ways = {
    'all its projects deleted': (s) => { for (const p of ['app', 'other']) s.rm(s.claude(p)); },
    'made again, and used in that very project': (s) => { s.rm('.claude'); s.write(`${s.claude('other')}/memory/new.md`, note('project', 'The other cache is valkey.')); },
  };
  for (const [how, go] of Object.entries(ways)) {
    const s = machine();
    s.sync();
    go(s);
    s.sync();
    s.sync('other');
    assert.ok(s.texts(s.notes('other')).includes('The other database is pg-other.'), how);
  }
});

test('the notes wait for their project however long it takes, and through another time around', () => {
  const s = machine({ 'third/.git/HEAD': '' });
  s.sync();
  s.rm('.claude');
  s.sync();
  s.write(`${s.claude('third')}/memory/a.md`, note('project', 'The third one is written in Go.'));
  s.sync();
  s.rm('.claude');
  s.sync();
  s.sync('other');
  s.sync('third');
  assert.deepEqual([...s.texts(s.notes('other')), ...s.texts(s.notes('third'))], ['The other database is pg-other.', 'The third one is written in Go.']);
});

test('a store from before harnessmem kept track of the folders is safe from the first sync without one', () => {
  const s = machine();
  s.sync();
  s.sync('other');
  s.rm('.harnessmem/local/homes.json');
  s.rm('.harnessmem/local/claude-notes.json');
  s.rm('.claude');
  s.sync();
  s.write(`${s.claude('other')}/memory/new.md`, note('project', 'The other cache is valkey.'));
  s.sync('other');
  for (const t of [...APP, 'While in other, said they like tables.']) assert.ok(s.all('app').includes(t), t);
});

test('the copy of the notes follows the folder while it is there', () => {
  const s = machine({ 'third/.git/HEAD': '' });
  const held = () => fs.readFileSync(path.join(s.home, '.harnessmem/local/claude-notes.json'), 'utf8');
  const key = ['sk', 'live', '51HxYzAbCdEfGhIjKlMnOpQr'].join('_');
  s.write(`${s.claude('third')}/memory/pay.md`, note('project', `Payments use ${key} in staging.`));
  s.write(`${s.claude('other')}/memory/old.md`, note('project', 'The other queue is rabbit.'));
  s.sync();
  assert.ok(held().includes('rabbit') && !held().includes(key), 'a credential is taken out before it is written');
  s.rm(`${s.claude('other')}/memory/old.md`);
  s.write(`${s.claude('other')}/memory/db.md`, note('project', 'The other database is maria.'));
  s.sync();
  assert.ok(!/rabbit|pg-other/.test(held()) && held().includes('maria'));
  s.rm(s.claude('other')); // one project deleted alone: on purpose
  s.sync();
  assert.ok(!held().includes('maria'));
  s.write(`${s.claude('app')}/memory/pay.md`, note('project', `App payments use ${key} too.`));
  s.sync();
  s.rm('.claude');
  s.sync();
  assert.equal(s.texts(s.notes()).filter((t) => /App payments/.test(t)).length, 1, 'the store has it already, under the name of what it said before');
  s.sync('third');
  const [pay] = s.notes('third').byStatus('active');
  assert.match(pay.text, /^Payments use .* in staging\.$/);
  assert.ok(!JSON.stringify(snapshot(s.home)).includes(key));
  s.sync('other');
  assert.deepEqual(s.texts(s.notes('other')), []);
});

test('a note put back in its place is read from there, not from the copy', () => {
  const s = machine();
  s.sync();
  fs.renameSync(path.join(s.home, '.claude'), path.join(s.home, 'saved'));
  s.sync();
  fs.renameSync(path.join(s.home, 'saved'), path.join(s.home, '.claude'));
  s.write(`${s.claude('other')}/memory/db.md`, note('project', 'The other database is maria.'));
  s.sync('other');
  assert.deepEqual(s.texts(s.notes('other')), ['The other database is maria.']);
  s.rm(`${s.claude('other')}/memory/db.md`);
  s.sync('other');
  assert.deepEqual(s.texts(s.notes('other')), []);
  // The same for what was in the store and kept: the file that says it again can withdraw it again.
  s.sync();
  s.write('.claude/CLAUDE.md', '- Use tabs.\n');
  s.sync();
  assert.ok(!s.all('app').includes('Keep answers short.') && s.all('app').includes('Use tabs.'));
  s.rm(`${s.claude('app')}/memory/db.md`);
  s.sync();
  assert.ok(!s.all('app').includes('The app database is pg-app.'));
});

test('a folder that was replaced by a copy of itself goes on as before', () => {
  const s = machine();
  s.sync();
  s.rm('.claude/todos');
  const again = (text) => { s.rm('.claude/CLAUDE.md'); fs.cpSync(path.join(s.home, '.claude'), path.join(s.home, 'tmp'), { recursive: true }); s.rm('.claude'); fs.renameSync(path.join(s.home, 'tmp'), path.join(s.home, '.claude')); s.write('.claude/CLAUDE.md', text); };
  again('- Keep answers short.\n- Use spaces.\n');
  assert.match(s.sync(), /1 withdrawn/);
  assert.ok(s.all('app').includes('Use spaces.') && !s.all('app').includes('Use tabs.'));
  again('- Nothing like before.\n');
  s.sync();
  for (const t of ['Keep answers short.', 'Use spaces.', 'Nothing like before.']) assert.ok(s.all('app').includes(t), t);
  again('- Nothing like before.\n- The second rule.\n- The third rule.\n');
  s.sync();
  again('- The second rule.\n- Something else.\n'); // one of three: written anew, and one of them happens to be the same
  s.sync();
  for (const t of ['Nothing like before.', 'The second rule.', 'The third rule.', 'Something else.']) assert.ok(s.all('app').includes(t), t);
});

test('the same for every other agent', () => {
  const agents = {
    Codex: ['.codex', '.codex/AGENTS.md'], opencode: ['.config/opencode', '.config/opencode/AGENTS.md'], 'Gemini CLI / Antigravity': ['.gemini', '.gemini/GEMINI.md'],
    'GitHub Copilot': ['.copilot', '.copilot/copilot-instructions.md'], 'Windsurf / Devin Desktop': ['.devin', '.devin/global_rules.md'], 'Grok Build terminal': ['.grok', '.grok/rules/mine.md'],
    'Windsurf / Devin Desktop ': ['.codeium/windsurf', '.codeium/windsurf/memories/global_rules.md'],
  };
  for (const [name, [dir, file]] of Object.entries(agents)) {
    for (const back of [false, true]) {
      const s = sandbox({ '.claude/CLAUDE.md': '', [file]: '- Prefer small commits.\n', [`${dir}/sub/x`]: '' });
      const has = () => /Prefer small commits/.test(s.read('.claude/CLAUDE.md'));
      s.run(['sync']);
      assert.ok(has(), name);
      fs.rmSync(path.join(s.home, dir), { recursive: true });
      if (back) fs.mkdirSync(path.join(s.home, dir, 'sub'), { recursive: true });
      assert.match(s.run(['sync']).stdout, new RegExp(`1 kept from ${name.trim().replace(/[/]/g, '\\/')} \\(~/${dir.replace(/\./g, '\\.')} was deleted; your other agents still have it\\)`), name);
      s.run(['sync']);
      assert.ok(has(), `${name}${back ? ', made again' : ''}`);
      // Deleting the file alone is still a decision.
      const t = sandbox({ '.claude/CLAUDE.md': '', [file]: '- Prefer small commits.\n', [`${dir}/sub/x`]: '' });
      t.run(['sync']);
      fs.rmSync(path.join(t.home, file));
      t.run(['sync']);
      assert.doesNotMatch(t.read('.claude/CLAUDE.md'), /Prefer small commits/, name);
    }
  }
});

test('what an agent wrote for itself stays too, still marked as its own, and is its own again when it is back', () => {
  const SUMMARY = '.codex/memories_v2/memory_summary.md';
  const files = { '.codex/config.toml': '[features]\nmemories = true\n', [SUMMARY]: 'v1\n\n## User Profile\n\nRuns a bakery.\n\n## User preferences\n\n- Likes maps.\n\n## General Tips\n\n- None.\n' };
  const old = new Date(Date.now() - 60000);
  const s = machine(files);
  const settle = () => fs.utimesSync(path.join(s.home, SUMMARY), old, old);
  settle();
  s.sync();
  const maps = () => s.user().byStatus('active').find((e) => e.text === 'Likes maps.');
  assert.ok(maps().agents_own && maps().origin !== KEPT);
  s.rm('.codex');
  fs.mkdirSync(path.join(s.home, '.codex/sessions'), { recursive: true });
  s.sync();
  assert.ok(maps() && maps().agents_own && maps().origin === KEPT);
  for (const [f, t] of Object.entries(files)) s.write(f, t);
  settle();
  s.sync();
  assert.ok(maps().origin !== KEPT && maps().agents_own);
  const { id } = maps();
  assert.match(s.run(['forget', id], { cwd: 'app' }).stdout, /Codex still has it in its own memories/);
  const t = machine(files);
  fs.utimesSync(path.join(t.home, SUMMARY), old, old);
  t.sync();
  t.rm('.codex');
  t.sync();
  assert.doesNotMatch(t.run(['forget', id], { cwd: 'app' }).stdout, /still has it/, 'it does not any more');
});

test('a file in the new folder that cannot be made sense of does not speak for the old one', () => {
  const SUMMARY = '.codex/memories_v2/memory_summary.md';
  const summary = (like) => `v1\n\n## User Profile\n\nRuns a bakery.\n\n## User preferences\n\n- ${like}\n\n## General Tips\n\n- None.\n`;
  const s = machine({ '.codex/config.toml': '[features]\nmemories = true\n', [SUMMARY]: summary('Likes maps.') });
  const write = (text) => { s.write(SUMMARY, text); const old = new Date(Date.now() - 60000); fs.utimesSync(path.join(s.home, SUMMARY), old, old); };
  write(summary('Likes maps.'));
  s.sync();
  s.rm('.codex');
  s.write('.codex/config.toml', '[features]\nmemories = true\n');
  write('{"another": "layout"}\n');
  s.sync();
  write(summary('Likes charts.'));
  s.sync();
  assert.deepEqual(s.texts(s.user()).filter((t) => /^Likes/.test(t)), ['Likes charts.', 'Likes maps.']);
});

test('a folder whose own folders were made again is not a folder that went', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '', '.config/opencode/AGENTS.md': '- Use tabs.\n', '.config/opencode/node_modules/x': '' });
  s.run(['sync']);
  fs.rmSync(path.join(s.home, '.config/opencode/node_modules'), { recursive: true });
  s.write('.config/opencode/AGENTS.md', '- Use spaces.\n');
  s.write('.config/opencode/node_modules/y', '');
  s.run(['sync']);
  assert.match(s.read('.claude/CLAUDE.md'), /Use spaces/);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /Use tabs/);
  // Nor is one of which the rules were the only folder.
  const t = sandbox({ '.codex/AGENTS.md': '', '.claude/rules/go.md': '- Wrap errors.\n' });
  t.run(['sync']);
  assert.match(t.read('.codex/AGENTS.md'), /Wrap errors/);
  fs.rmSync(path.join(t.home, '.claude/rules'), { recursive: true });
  t.run(['sync']);
  assert.doesNotMatch(t.read('.codex/AGENTS.md'), /Wrap errors/);
});

test('accounts kept apart stay apart when one of them goes', () => {
  const s = machine({ '.claude_work/CLAUDE.md': '- Bill by the hour.\n', '.claude_work/.credentials.json': '{}', '.codex_work/AGENTS.md': '', '.codex_work/auth.json': '{}' });
  s.write(`${s.claude('other', '.claude_work')}/memory/boss.md`, note('user', 'Reports to the audit team.'));
  s.sync();
  assert.equal(s.run(['account', 'separate', 'work'], { cwd: 'app' }).status, 0);
  s.sync();
  const work = () => s.texts(new Store(path.join(s.home, '.harnessmem/spaces/work')));
  assert.deepEqual(work(), ['Bill by the hour.']);
  s.rm('.claude_work');
  s.sync();
  s.sync();
  assert.deepEqual(work(), ['Bill by the hour.', 'Reports to the audit team.']);
  assert.match(s.read('.codex_work/AGENTS.md'), /Bill by the hour/);
  assert.doesNotMatch(JSON.stringify(s.texts(s.user())) + s.read('.codex/AGENTS.md') + s.read('.claude/CLAUDE.md'), /audit|by the hour/);
  s.rm('.claude');
  s.sync();
  assert.doesNotMatch(JSON.stringify(work()) + s.read('.codex_work/AGENTS.md'), /tables|answers short/);
});

test('a session of an account kept apart does not hear of it when another\'s agent goes', () => {
  const s = machine({ '.claude_work/.credentials.json': '{}', '.codex/config.toml': '[features]\nmemories = true\n' });
  const old = new Date(Date.now() - 60000);
  const file = '.codex/memories_v2/rollout_summaries/2026-12-20T09-00-00-ab01-fix.md';
  s.write(file, `thread_id: 00000000-0000-4000-8000-000000000001\nupdated_at: 2026-12-20T10:00:00+00:00\nrollout_path: /x/rollout-1.jsonl\ncwd: ${path.join(s.home, 'app')}\ngit_branch: main\n\nThe staging key rotates on Mondays.\n`);
  fs.utimesSync(path.join(s.home, file), old, old);
  s.sync();
  assert.ok(s.texts(s.notes()).includes('The staging key rotates on Mondays.'));
  s.run(['account', 'separate', 'claude_work'], { cwd: 'app' });
  s.rm('.codex');
  s.write('.codex/config.toml', '');
  const work = s.run(['sync', '--dry-run'], { cwd: 'app', vars: { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') } });
  assert.equal(work.status, 0, work.stderr);
  assert.doesNotMatch(work.stdout, /kept from Codex/);
  assert.match(s.sync(), /1 kept from Codex/);
  assert.ok(s.texts(s.notes()).includes('The staging key rotates on Mondays.'));
});

test('an account that is left alone, or not decided about, is not copied', () => {
  const s = machine({ '.claude_work/.credentials.json': '{}' });
  s.write(`${s.claude('other', '.claude_work')}/memory/a.md`, note('project', 'Something of the other account.'));
  s.sync();
  const held = () => fs.readFileSync(path.join(s.home, '.harnessmem/local/claude-notes.json'), 'utf8');
  assert.doesNotMatch(held(), /other account/);
  s.run(['account', 'share', 'claude_work'], { cwd: 'app' });
  s.sync();
  assert.match(held(), /other account/);
  s.run(['account', 'ignore', 'claude_work'], { cwd: 'app' });
  s.sync();
  assert.doesNotMatch(held(), /other account/);
  s.rm('.claude_work');
  s.sync('other');
  assert.doesNotMatch(JSON.stringify(snapshot(path.join(s.home, '.harnessmem'))), /other account/);
});

test('with Claude Code gone, so may a project\'s .claude folder be: its rules go to the others', () => {
  const go = (setup) => {
    const s = machine({ 'repo/.claude/rules/api.md': '- Return problem details.\n', 'repo/.claude/CLAUDE.md': '- Run make lint.\n', 'repo/README.md': 'x\n' });
    s.git('repo', 'init', '-q', '-b', 'main');
    setup(s);
    s.sync('repo');
    return s;
  };
  const key = (s) => slug(path.join(s.home, 'repo'));
  const rules = (s) => s.texts(new Store(path.join(s.home, '.harnessmem/projects', key(s))));
  const commit = (s, ...files) => { s.git('repo', 'add', ...files); s.git('repo', 'commit', '-q', '-m', 'x'); };
  for (const [how, setup] of Object.entries({ committed: (s) => commit(s, '-A'), 'never committed': (s) => commit(s, 'README.md'), ignored: (s) => { s.write('repo/.gitignore', '.claude/\n'); commit(s, '-A'); }, 'no commits': () => {} })) {
    const s = go(setup);
    assert.deepEqual(rules(s), ['Return problem details.', 'Run make lint.'], how);
    s.rm('.claude');
    s.rm('repo/.claude');
    s.sync('repo');
    assert.deepEqual(rules(s), ['Return problem details.', 'Run make lint.'], how);
    assert.match(s.brief('codex', 'repo'), /Return problem details/, `${how}: no file of the repository says it any more`);
  }
  const taken = go((s) => commit(s, '-A')); // taken out by a commit: the repository's decision
  taken.rm('.claude');
  taken.git('repo', 'rm', '-rq', '.claude');
  commit(taken, '-A');
  taken.sync('repo');
  assert.deepEqual(rules(taken), []);
  const here = go((s) => commit(s, '-A')); // Claude Code is still here
  here.rm('repo/.claude');
  here.sync('repo');
  assert.deepEqual(rules(here), []);
});

test('Claude Code installed again is told what it had taught the others', () => {
  const s = machine();
  s.sync();
  s.rm('.claude');
  s.sync();
  fs.mkdirSync(path.join(s.home, '.claude'));
  s.sync();
  assert.match(s.read('.claude/CLAUDE.md'), /Keep answers short/);
  assert.match(s.brief('claude'), /The app database is pg-app/);
  // Deleting its file now is not what keeps or withdraws them: they are harnessmem's to hand out.
  s.rm('.claude/CLAUDE.md');
  s.sync();
  assert.match(s.read('.claude/CLAUDE.md'), /Keep answers short/);
});

test('a sync at the very moment the folder is being deleted withdraws nothing', async () => {
  const s = machine();
  for (let i = 0; i < 120; i++) s.write(`.claude/todos/${String(i).padStart(3, '0')}.json`, '[]');
  s.sync();
  // What `rm -rf` does, slowly: the rules and a project's notes are gone, and the rest is going.
  s.rm('.claude/CLAUDE.md');
  s.rm(s.claude('other'));
  const script = `const fs = require('fs'); const d = ${JSON.stringify(path.join(s.home, '.claude'))}; const all = fs.readdirSync(d + '/todos');
    const step = () => { const n = all.shift(); if (n) { fs.rmSync(d + '/todos/' + n); setTimeout(step, 15); } else fs.rmSync(d, { recursive: true }); }; step(); console.log('going');`;
  const rm = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const done = new Promise((resolve) => { rm.on('close', resolve); });
  await new Promise((resolve) => { rm.stdout.once('data', resolve); });
  const said = s.sync();
  assert.ok(s.has('.claude/todos'), 'it was still going on');
  assert.ok(!s.has('.claude/CLAUDE.md'), 'and nothing was put back in');
  assert.doesNotMatch(said, /withdrawn/);
  for (const t of APP) assert.ok(s.all('app').includes(t), t);
  await done;
  s.sync();
  s.sync('other');
  for (const t of [...APP, 'The other database is pg-other.']) assert.ok(s.all('app', 'other').includes(t), t);
});

test('a dry run says what would be kept and writes nothing', () => {
  const s = machine();
  s.sync();
  s.rm('.claude');
  const before = snapshot(s.home);
  const said = s.sync('app', '--dry-run');
  assert.match(said, /kept from Claude Code/);
  assert.match(said, /While in other, said they like tables/);
  assert.deepEqual(snapshot(s.home), before);
  s.sync();
  assert.ok(s.texts(s.user()).includes('While in other, said they like tables.'), 'and the real one still finds it');
});

test('a session start keeps them as well, without making a copy of the notes', () => {
  const s = machine();
  s.sync();
  s.rm('.harnessmem/local/claude-notes.json');
  const start = (cwd) => s.run(['hook', 'start', '--format', 'codex'], { cwd, input: JSON.stringify({ cwd: path.join(s.home, cwd), source: 'startup' }) });
  start('app');
  assert.ok(!s.has('.harnessmem/local/claude-notes.json'));
  s.sync();
  s.rm('.claude');
  assert.match(start('app').stdout, /pg-app/);
  assert.match(start('other').stdout, /pg-other/);
  for (const t of APP) assert.ok(s.all('app').includes(t), t);
});

test('a decision already made about a memory holds when its folder goes', () => {
  const s = machine();
  s.sync();
  const id = (t) => s.user().byStatus('active').find((e) => e.text === t).id;
  const [tabs, wrap] = [id('Use tabs.'), id('Wrap errors.')];
  s.run(['forget', tabs], { cwd: 'app' });
  s.run(['pin', wrap], { cwd: 'app' });
  s.rm('.claude');
  s.sync();
  assert.ok(!s.all('app').includes('Use tabs.'));
  s.run(['unpin', wrap], { cwd: 'app' });
  s.write('.claude/rules/other.md', '- Other.\n');
  s.sync();
  assert.ok(s.all('app').includes('Wrap errors.'), 'kept for good, not only while it was pinned');
  assert.match(s.run(['list'], { cwd: 'app' }).stdout, /~\/\.claude\/rules\/go\.md \(deleted since\)/);
});

test('with notes about the user kept with their project, they stay there when the folder goes', () => {
  const s = machine({ '.harnessmem/config.json': '{"promote_user_notes": false}' });
  s.sync();
  s.rm('.claude');
  s.sync();
  assert.ok(!s.texts(s.user()).some((t) => /like tables/.test(t)));
  s.sync('other');
  assert.deepEqual(s.texts(s.notes('other')), ['The other database is pg-other.', 'While in other, said they like tables.']);
});

test('which folder is which', () => {
  const s = sandbox({ 'a/x': '', 'b/x': '' });
  const at = (n) => path.join(s.home, n);
  const a = folderId(at('a'));
  assert.ok(sameFolder(a, folderId(at('a'))) && !sameFolder(a, folderId(at('b'))));
  s.write('a/y', '');
  fs.rmSync(at('a/x'));
  assert.ok(sameFolder(a, folderId(at('a'))), 'whatever changes in it');
  fs.rmSync(at('a'), { recursive: true });
  assert.equal(folderId(at('a')), null);
  // Made and never changed since, which is also what a disk that records nothing says: the folder above tells.
  fs.mkdirSync(at('c'));
  assert.doesNotMatch(folderId(at('c')), /\?$/);
  s.write('a/x', '');
  assert.ok(!sameFolder(a, folderId(at('a'))));
  assert.equal(folderId(at('a/x')), null, 'a file is no folder');
  // A disk that does not record when a folder was made gives its last change instead.
  assert.ok(sameFolder('7:100?', '7:200?') && !sameFolder('7:100?', '8:100?'));
  assert.ok(sameFolder('7:100?', '7:100') && !sameFolder('7:100?', '7:200') && !sameFolder('7:100', '7:200'));
  assert.ok(!sameFolder(undefined, '7:100'));
});

test('odd contents in the state kept for this do no harm', () => {
  for (const text of ['', '[]', 'null', '{"user": 3}', '{"claude-code": 1}', '{"claude-code": {"dir": "/x", "notes": [], "left": {"y": 3}}}', '{"claude-code": {"dir": "/x", "notes": {"a": {"b": 1}, "c": null}, "left": {"y": {"z": 1}}}}', '{"gone": {"dir": "/x", "space": "main", "notes": {"a": {"b": 1, "d": {"text": 4}}}}}', '{"user": {"/x": 1}}']) {
    const s = machine();
    s.sync();
    s.write('.harnessmem/local/homes.json', text);
    s.write('.harnessmem/local/claude-notes.json', text);
    s.rm('.claude');
    s.sync();
    for (const t of APP) assert.ok(s.all('app').includes(t), `${text}: ${t}`);
  }
});
