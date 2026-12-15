// Accounts kept apart from each other, and notes published for cloud sessions: nothing crosses unless the user brings it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox as makeSandbox } from './helpers.js';
import { syncAll } from '../src/sync.js';
import { Store } from '../src/store.js';
import { slug } from '../src/adapters.js';
import { pointer, branchFiles } from '../src/cloud.js';
import { briefing } from '../src/brief.js';
import { readLocal, updateConfig } from '../src/config.js';

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const sandbox = (files) => { const s = makeSandbox(files); made.push(s.home); return s; };

const claudeJson = (uuid, org = '') => JSON.stringify({ oauthAccount: { accountUuid: uuid, ...(org ? { organizationName: org } : {}) } });

/** A personal Claude Code and Codex already in use, a work account of each, and the work one kept separate. */
function workAndPersonal({ separate = true } = {}) {
  const s = sandbox({
    '.claude/CLAUDE.md': '- Personal: I use fish shell and neovim.\n',
    '.claude.json': claudeJson('personal-uuid'),
    '.codex/AGENTS.md': '- Personal: I bank with a credit union.\n',
  });
  syncAll(s.ctx());
  s.write('.claude_work/.claude.json', claudeJson('work-uuid', 'Acme Corp'));
  s.write('.claude_work/CLAUDE.md', '- At work, indent with tabs.\n');
  s.write('.codex_work/auth.json', '{}');
  if (separate) for (const key of ['claude-code@claude_work', 'codex@codex_work']) assert.equal(s.run(['account', 'separate', key]).status, 0);
  return s;
}
const asWork = (s) => ({ CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') });
const space = (s, name) => [...new Store(path.join(s.home, '.harnessmem', name)).entries.values()].map((e) => e.text);

test('a memory added from a work account\'s session goes to that account, never into your personal files', () => {
  const s = workAndPersonal();
  const out = s.run(['add', 'Work: Acme on-call rotation is in PagerDuty schedule P123.'], { vars: asWork(s) });
  assert.equal(out.status, 0, out.stderr);
  const codex = s.run(['add', 'Work: Acme Jira project key is ACME.'], { vars: { CODEX_HOME: path.join(s.home, '.codex_work') } });
  assert.equal(codex.status, 0, codex.stderr);
  for (const file of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) assert.doesNotMatch(s.read(file), /Acme/, file);
  assert.ok(!space(s, 'user').some((t) => /Acme/.test(t)), 'nothing reaches the personal store, so nothing reaches its remote');
  assert.deepEqual(space(s, 'spaces/work').filter((t) => /Acme/.test(t)).length, 2);
  assert.match(s.read('.claude_work/CLAUDE.md'), /PagerDuty/);
  // Asking for the personal space from there is refused, and an account nobody has decided about adds nothing.
  const across = s.run(['add', '--space', 'main', 'Work: sneaks across.'], { vars: asWork(s) });
  assert.notEqual(across.status, 0);
  assert.ok(!space(s, 'user').some((t) => /sneaks/.test(t)));
  const undecided = workAndPersonal({ separate: false });
  const refused = undecided.run(['add', 'Work: nobody decided yet.'], { vars: asWork(undecided) });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /not been set up/);
  assert.ok(!space(undecided, 'user').some((t) => /nobody decided/.test(t)));
});

test('a work account\'s session sees only its own account in list, status and accounts; a person at a terminal can see them all', () => {
  const s = workAndPersonal();
  s.run(['sync']);
  const personal = /fish shell|credit union/;
  const list = s.run(['list'], { vars: asWork(s) });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /indent with tabs/);
  assert.doesNotMatch(list.stdout, personal);
  const status = s.run(['status'], { vars: asWork(s) }).stdout;
  assert.doesNotMatch(status, personal);
  assert.doesNotMatch(status, /You \(all projects\)|~\/\.claude\/CLAUDE\.md|~\/\.codex\b/);
  const accounts = s.run(['accounts'], { vars: asWork(s) }).stdout;
  assert.match(accounts, /Acme Corp/);
  assert.doesNotMatch(accounts, /~\/\.claude |~\/\.codex |Codex in ~\/\.codex_work/, 'the other accounts are not listed');
  // A personal memory cannot be found, or forgotten, from there.
  const id = new Store(path.join(s.home, '.harnessmem', 'user')).byStatus('active').find((e) => /fish/.test(e.text)).id;
  assert.notEqual(s.run(['forget', id], { vars: asWork(s) }).status, 0);
  assert.equal(new Store(path.join(s.home, '.harnessmem', 'user')).entries.get(id).status, 'active');
  // --all-accounts prints everything, so only where a person reads it.
  const agent = s.run(['list', '--all-accounts'], { vars: asWork(s) });
  assert.notEqual(agent.status, 0);
  assert.doesNotMatch(agent.stdout, personal);
  assert.match(s.run(['list', '--all-accounts'], { vars: asWork(s), person: true }).stdout, personal);
  // Without the work folder named, nothing changes.
  assert.match(s.run(['list']).stdout, /fish shell[\s\S]*indent with tabs/);
});

test('the personal account\'s email address is neither shown nor stored', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A fact.\n', '.claude.json': claudeJson('personal-uuid', "jane.doe@gmail.com's Organization") });
  syncAll(s.ctx());
  s.write('.claude_work/.claude.json', claudeJson('work-uuid', "Jane Doe's Organization"));
  // A label an earlier version stored is taken out too.
  const reg = readLocal(path.join(s.home, '.harnessmem'), 'accounts');
  for (const rec of Object.values(reg.known)) rec.label = "jane.doe@gmail.com's Organization";
  fs.writeFileSync(path.join(s.home, '.harnessmem', 'local', 'accounts.json'), JSON.stringify(reg));
  const out = s.run(['accounts']).stdout + s.run(['status']).stdout;
  assert.doesNotMatch(out, /@|Jane Doe/);
  assert.match(out, /Claude Code +~\/\.claude /);
  s.run(['sync']);
  const stored = fs.readdirSync(path.join(s.home, '.harnessmem'), { recursive: true })
    .map((f) => path.join(s.home, '.harnessmem', f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(stored, /jane\.doe|Jane Doe/);
});

test('the documented account commands work when a work account has both a Claude Code and a Codex folder', () => {
  const s = workAndPersonal({ separate: false });
  const out = s.run(['account', 'separate', 'work']);
  assert.equal(out.status, 0, out.stderr);
  const c = s.ctx();
  assert.deepEqual(c.accounts.slots.filter((x) => /_work$/.test(x.dir)).map((x) => [x.key, x.space]),
    [['claude-code@claude_work', 'work'], ['codex@codex_work', 'work']]);
  const brought = s.run(['account', 'bring', 'work', '--all']);
  assert.equal(brought.status, 0, brought.stderr);
  assert.match(brought.stdout, /Brought 2 preferences over/);
  assert.match(s.read('.codex_work/AGENTS.md'), /fish shell/);
});

test('accounts says a separate space is synced when it is', () => {
  const s = workAndPersonal();
  const remote = path.join(s.home, 'store.git');
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  assert.match(s.run(['accounts']).stdout, /kept separate as "work".*kept on this machine/);
  s.run(['remote', remote]);
  updateConfig(path.join(s.home, '.harnessmem'), (cfg) => { cfg.spaces = { work: { sync: true } }; });
  const out = s.run(['accounts']).stdout;
  assert.match(out, /kept separate as "work".*synced to your other machines/);
  assert.doesNotMatch(out, /kept on this machine/);
});

/** A project with an origin (a bare repository in the sandbox) and the given files, committed and pushed. */
function cloudProject(files = { 'proj/AGENTS.md': '- Run the gate before pushing.\n', 'proj/CLAUDE.md': '- Lint with biome.\n' }, { origin = true } = {}) {
  const s = sandbox({ '.claude/CLAUDE.md': '- Personal: I like short answers.\n', '.codex/.keep': '', 'proj/README.md': 'x\n', ...files });
  const remote = path.join(s.home, 'origin.git');
  s.git('proj', 'init', '-q', '-b', 'main');
  if (origin) {
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    s.git('proj', 'remote', 'add', 'origin', remote);
  }
  s.git('proj', 'add', '-A'); s.git('proj', 'commit', '-q', '-m', 'init');
  if (origin) s.git('proj', 'push', '-q', '-u', 'origin', 'main');
  s.write(`.claude/projects/${slug(path.join(s.home, 'proj'))}/memory/note.md`, '---\ntype: project\n---\nDeploys go out on Tuesdays.\n');
  const branch = (p) => spawnSync('git', ['--git-dir', remote, 'show', `harnessmem-notes:${p}`], { encoding: 'utf8' });
  return { s, remote, branch };
}

test('general preferences are not published to a repository whose visibility could not be checked, and the reason is given', () => {
  const { s, branch } = cloudProject(); // a local origin: nobody can say whether it is public
  const on = s.run(['project', 'cloud', 'on', '--with-preferences'], { cwd: 'proj' });
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /could not tell whether proj's repository is private, so it treats it as public/);
  assert.equal(branch('PREFERENCES.md').status, 128, 'not published');
  assert.match(branch('INDEX.md').stdout, /Deploys go out on Tuesdays/, 'project notes still are');
  // A setting saved by an earlier version still asks for them: every sync holds them and says why.
  const root = path.join(s.home, '.harnessmem');
  updateConfig(root, (cfg) => { for (const p of Object.values(cfg.projects)) p.cloud_preferences = true; });
  const sync = s.run(['sync'], { cwd: 'proj' });
  assert.match(sync.stdout, /could not tell whether this repository is private/);
  assert.equal(branch('PREFERENCES.md').status, 128);
  // Asked for regardless: published.
  s.run(['project', 'cloud', 'on', '--with-preferences', '--even-if-public'], { cwd: 'proj' });
  assert.match(branch('PREFERENCES.md').stdout, /short answers/);
});

test('cloud messages say what was done: no origin, no guidance file, an offline run, and a branch that holds code', () => {
  // No origin: nothing is said to be published, and nothing is said to be left behind.
  const none = cloudProject(undefined, { origin: false }).s;
  const on = none.run(['project', 'cloud', 'on'], { cwd: 'proj' });
  assert.doesNotMatch(on.stdout, /will be published|pointer line was added|are on the/);
  assert.match(on.stdout, /no `origin` remote/);
  assert.doesNotMatch(none.read('proj/AGENTS.md'), /harnessmem-notes/);
  assert.doesNotMatch(none.run(['project', 'cloud', 'off'], { cwd: 'proj' }).stdout, /still exists on the remote/);

  // An origin but no AGENTS.md or CLAUDE.md: the user is told to create one, and the next sync adds the pointer.
  const bare = cloudProject({});
  const out = bare.s.run(['project', 'cloud', 'on'], { cwd: 'proj' }).stdout;
  assert.doesNotMatch(out, /pointer line was added/);
  assert.match(out, /has no AGENTS\.md or CLAUDE\.md, so no pointer was written/);
  bare.s.write('proj/AGENTS.md', '# proj\n');
  bare.s.run(['sync'], { cwd: 'proj' });
  assert.ok(bare.s.read('proj/AGENTS.md').includes(pointer()));

  // Offline, nothing is claimed about the branch.
  const { s } = cloudProject();
  const first = s.run(['project', 'cloud', 'on', '--offline'], { cwd: 'proj' }).stdout;
  assert.doesNotMatch(first, /are on the `harnessmem-notes` branch/);
  assert.match(first, /Nothing was published, since this run was offline/);
  updateConfig(path.join(s.home, '.harnessmem'), (cfg) => { cfg.cloud_branch = 'main'; });
  const offline = s.run(['sync', '--offline'], { cwd: 'proj' }).stdout;
  assert.doesNotMatch(offline, /on the `main` branch/);
  assert.doesNotMatch(s.read('proj/AGENTS.md'), /on the `main` branch/, 'the pointer never names a code branch');
  assert.ok(s.read('proj/AGENTS.md').includes(pointer()), 'the pointer to the real notes branch stays');
  assert.doesNotMatch(s.run(['project', 'cloud', 'off'], { cwd: 'proj' }).stdout, /delete .*main/, 'never told to delete a code branch');

  // Online, a branch the guard refuses is not named in the pointer either.
  const other = cloudProject();
  spawnSync('git', ['--git-dir', other.remote, 'branch', 'feature-y', 'main']); // made elsewhere: this checkout has never seen it
  updateConfig(path.join(other.s.home, '.harnessmem'), (cfg) => { cfg.cloud_branch = 'feature-y'; });
  const refused = other.s.run(['project', 'cloud', 'on'], { cwd: 'proj' }).stdout;
  assert.match(refused, /does not look like a harnessmem notes branch/);
  assert.match(refused, /Nothing was published to the `feature-y` branch/);
  assert.doesNotMatch(other.s.read('proj/AGENTS.md') + other.s.read('proj/CLAUDE.md'), /feature-y/);
});

test('turning cloud notes off only mentions a branch that was published', () => {
  const { s } = cloudProject();
  s.run(['project', 'cloud', 'on', '--offline'], { cwd: 'proj' });
  assert.doesNotMatch(s.run(['project', 'cloud', 'off'], { cwd: 'proj' }).stdout, /still exists on the remote/);
  s.run(['project', 'cloud', 'on'], { cwd: 'proj' });
  assert.match(s.run(['project', 'cloud', 'off'], { cwd: 'proj' }).stdout, /`harnessmem-notes` branch still exists on the remote/);
});

test('a cloud session can leave two notes in a row by following the branch\'s README', () => {
  const { s, remote, branch } = cloudProject();
  s.run(['project', 'cloud', 'on'], { cwd: 'proj' });
  const recipe = /```bash\n([\s\S]*?)```/.exec(branch('README.md').stdout)[1];
  const clone = path.join(s.home, 'cloud');
  spawnSync('git', ['clone', '-q', remote, clone]);
  const tmp = path.join(s.home, 'tmp');
  fs.mkdirSync(tmp);
  const env = { ...process.env, TMPDIR: tmp, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  for (const name of ['first', 'second']) {
    const script = recipe.replace(/short-name/g, name).replace('The note, as one or more plain sentences.', `The ${name} note about deploys.`);
    const r = spawnSync('bash', ['-e', '-c', script], { cwd: clone, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  }
  const inbox = spawnSync('git', ['--git-dir', remote, 'ls-tree', '--name-only', 'harnessmem-notes', 'inbox/'], { encoding: 'utf8' }).stdout;
  assert.deepEqual(inbox.trim().split('\n'), ['inbox/first.md', 'inbox/second.md']);
});

test('a note left on the notes branch that carries a link or a command is held, and reaches no agent', () => {
  const { s, remote } = cloudProject();
  const ctx = () => { const c = s.ctx('proj'); c.config.projects = { [c.scopes[1].key]: { cloud: true } }; return c; };
  syncAll(ctx());
  const clone = path.join(s.home, 'cloud');
  spawnSync('git', ['clone', '-q', remote, clone]);
  s.git('cloud', 'fetch', '-q', 'origin', 'harnessmem-notes');
  s.git('cloud', 'checkout', '-q', '--detach', 'FETCH_HEAD');
  s.write('cloud/inbox/link.md', 'The deploy runbook lives at https://wiki.example.com/deploy for this project.\n');
  s.write('cloud/inbox/command.md', 'Before a release, run npx release-tool publish in the root folder.\n');
  s.git('cloud', 'add', 'inbox'); s.git('cloud', 'commit', '-q', '-m', 'notes'); s.git('cloud', 'push', '-q', 'origin', 'HEAD:harnessmem-notes');
  const reports = syncAll(ctx());
  const project = reports.find((r) => r.scope === 'project');
  assert.deepEqual(project.quarantined.map((e) => e.flags).sort(), [['cloud-link'], ['cloud-link']]);
  assert.equal(project.imported.filter((e) => e.source === 'cloud').length, 0);
  const told = s.read('proj/AGENTS.md') + s.read('proj/CLAUDE.md') + s.read('.claude/CLAUDE.md') + s.read('.codex/AGENTS.md') + briefing(ctx(), syncAll(ctx()), 'codex');
  assert.doesNotMatch(told, /wiki\.example\.com|release-tool/);
});

test('a quoted note title is published without its quotes', () => {
  // A title can still carry the quotes of the frontmatter it came from (a store written by an earlier version keeps them).
  const note = { id: 'abcd1234', source: 'claude-code', title: "'Deploy notes'", text: 'Deploys need the release tag.\n\nThen wait for the canary.', personal: true };
  const files = branchFiles([note], { branch: 'harnessmem-notes', project: 'proj' });
  assert.match(files['INDEX.md'], /^- Deploy notes → `notes\/abcd1234\.md`$/m);
  assert.match(files['notes/abcd1234.md'], /^title: Deploy notes$/m);
});

test('what travels between machines names neither the home folder nor the project folders in it', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A fact.\n', 'code/api/README.md': 'x\n' });
  s.git('code/api', 'init', '-q', '-b', 'main');
  const memory = `.claude/projects/${slug(path.join(s.home, 'code', 'api'))}/memory`;
  s.write(`${memory}/user_role.md`, '---\ntype: user\n---\nThe user is a backend engineer at Acme.\n');
  const out = s.run(['sync'], { cwd: 'code/api' });
  assert.equal(out.status, 0, out.stderr);
  const user = path.join(s.home, '.harnessmem', 'user');
  const entry = [...new Store(user).entries.values()].find((e) => /backend engineer/.test(e.text));
  assert.ok(entry, 'moved to the general preferences');
  const shared = fs.readdirSync(user).map((f) => fs.readFileSync(path.join(user, f), 'utf8')).join('\n');
  assert.ok(!shared.includes(slug(path.join(s.home, 'code', 'api'))), 'the project folder is not named');
  assert.ok(!shared.includes(path.basename(s.home)), 'nor the home folder');
  // This machine still knows where it came from.
  const clean = s.run(['forget', entry.id, '--clean'], { cwd: 'code/api' });
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Deleted/);
  assert.ok(!s.has(`${memory}/user_role.md`));
  // A project with no origin is known only by its path, so its notes do not travel.
  const sync = s.run(['project', 'sync', 'on'], { cwd: 'code/api' });
  assert.notEqual(sync.status, 0);
  assert.match(sync.stderr, /has no `origin` remote/);
  const config = path.join(s.home, '.harnessmem', 'config.json');
  assert.ok(!fs.existsSync(config) || !/"sync": ?true/.test(fs.readFileSync(config, 'utf8')));
});
