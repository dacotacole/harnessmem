// The command line itself: its options, its commands' names, the settings file, and what a dry run promises.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox as makeSandbox } from './helpers.js';
import { Store } from '../src/store.js';
import { loadAccounts } from '../src/accounts.js';
import { idOf } from '../src/parse.js';

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const sandbox = (files) => { const s = makeSandbox(files); made.push(s.home); return s; };

/** Every file and folder under the sandbox, with each file's content, so any write at all shows as a difference. */
function snapshot(home) {
  const out = {};
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { out[path.relative(home, p) + '/'] = ''; walk(p); } else out[path.relative(home, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(home);
  return out;
}

/** Claude Code and Codex in use, one memory from each, and a project. Synced once. */
function inUse() {
  const s = sandbox({
    '.claude/CLAUDE.md': '- Answer in short paragraphs.\n',
    '.codex/AGENTS.md': '- Use pnpm, never npm.\n',
    'proj/AGENTS.md': '# Proj\n',
  });
  s.git('proj', 'init', '-q');
  assert.equal(s.run(['sync']).status, 0);
  return s;
}
const userStore = (s) => new Store(path.join(s.home, '.harnessmem', 'user'));
const idFor = (s, text) => [...userStore(s).entries.values()].find((e) => e.text.includes(text)).id;

test('a settings file that does not parse is reported with its line, is never overwritten, and commands that would change it refuse', () => {
  const s = inUse();
  const broken = '{\n  "budget_lines": 20,\n  "checkup_days": 0,\n  "extra_sources": ["~/brain"],\n}\n';
  s.write('.harnessmem/config.json', broken);
  // Looking still works, on the defaults, and says why.
  const status = s.run(['status'], { cwd: 'proj' });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stderr, /~\/\.harnessmem\/config\.json cannot be used: it is not valid JSON \(line 5\)/);
  assert.match(status.stdout, /budget: 40 lines/);
  // Settings commands refuse before changing anything, and the person's settings are still there.
  for (const args of [['project', 'on'], ['project', 'sync', 'on'], ['account', 'separate', 'codex'], ['remote', path.join(s.home, 'nowhere.git')]]) {
    const out = s.run(args, { cwd: 'proj' });
    assert.notEqual(out.status, 0, args.join(' '));
    assert.match(out.stderr, /waits until the file is fixed/, args.join(' '));
  }
  assert.equal(s.read('.harnessmem/config.json'), broken);
  assert.ok(!s.has('.harnessmem/.git'), 'the remote was not set up');
  // A sync keeps working, and leaves the file alone too.
  const sync = s.run(['sync'], { cwd: 'proj' });
  assert.equal(sync.status, 0, sync.stderr);
  assert.match(sync.stderr, /not valid JSON/);
  assert.equal(s.read('.harnessmem/config.json'), broken);
});

test('the session-start hook says once that the settings file is broken, and still exits 0', () => {
  const s = inUse();
  s.write('.harnessmem/config.json', '{ "budget_lines": 20, }');
  const out = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }) });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.match(/config\.json cannot be used/g).length, 1);
});

test('a setting of the wrong type is ignored with a message, and nothing crashes, the session-start hook included', () => {
  const s = inUse();
  s.write('.harnessmem/config.json', JSON.stringify({ extra_sources: '~/brain', ai_memory: 1, budget_lines: 12 }));
  for (const args of [['status'], ['sync'], ['list']]) {
    const out = s.run(args, { cwd: 'proj' });
    assert.equal(out.status, 0, `${args}: ${out.stderr}`);
    assert.match(out.stderr, /"extra_sources" should be a list of paths/);
    assert.match(out.stderr, /"ai_memory" should be "auto", a folder, or false/);
  }
  assert.match(s.run(['status'], { cwd: 'proj' }).stdout, /budget: 12 lines/, 'the settings that are fine still apply');
  const hook = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }) });
  assert.equal(hook.status, 0, hook.stderr);
  assert.match(hook.stdout, /"extra_sources" should be a list/);
  const log = s.read('.harnessmem/local/hooks.log').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(!log[log.length - 1].error, 'the hook ran to the end');
});

test('with --dry-run no command writes anything anywhere, and each says what it would have done', () => {
  const s = inUse();
  const id = idFor(s, 'pnpm');
  const before = snapshot(s.home);
  const commands = [
    ['add', 'Always run the tests before pushing.'], ['add', '--pin', 'Use pnpm, never npm.'], ['forget', id], ['forget', id, '--clean'],
    ['pin', id], ['unpin', id], ['on-demand', id], ['load', id], ['keep', id], ['rewrite', id, 'Use yarn.'], ['later', id], ['only-here', id],
    ['cloud', 'hide', id], ['project', 'on'], ['project', 'sync', 'on'], ['project', 'cloud', 'on'], ['remote', path.join(s.home, 'x.git')],
    ['tidy', '--done'], ['hooks', 'install'], ['hooks', 'install', 'claude'], ['hooks', 'uninstall'], ['mcp', 'install', 't3'],
    ['account', 'separate', 'codex'], ['account', 'add', path.join(s.home, 'proj')], ['uninstall'], ['sync'],
  ];
  for (const args of commands) {
    const out = s.run([...args, '--dry-run'], { cwd: 'proj' });
    assert.equal(out.status, 0, `${args.join(' ')}: ${out.stderr}`);
    assert.match(out.stdout, /[Ww]ould|Dry run|Nothing would change/, args.join(' '));
    assert.deepEqual(snapshot(s.home), before, `${args.join(' ')} --dry-run wrote something`);
  }
  // Where a dry run means nothing, it is refused rather than ignored.
  for (const args of [['hooks', 'check'], ['mcp']]) {
    const out = s.run([...args, '--dry-run'], { cwd: 'proj' });
    assert.notEqual(out.status, 0, args.join(' '));
    assert.match(out.stderr, /--dry-run does not apply here/);
  }
  assert.deepEqual(snapshot(s.home), before);
});

test('an unknown option, or one missing its value, is an error that names it and the nearest real one, and nothing runs', () => {
  const s = sandbox({ '.codex/AGENTS.md': '- Use pnpm, never npm.\n', '.claude/settings.json': '{}' });
  const before = snapshot(s.home);
  const typo = s.run(['--dryrun']);
  assert.notEqual(typo.status, 0);
  assert.match(typo.stderr, /unknown option --dryrun \(did you mean --dry-run\?\)/);
  for (const [args, said] of [[['--only'], /--only needs a value/], [['--only', '--dry-run'], /--only needs a value/], [['--only='], /--only needs a value/],
    [['brief', '--for'], /--for needs a value/], [['list', '--al'], /did you mean --all\?/]]) {
    const out = s.run(args);
    assert.notEqual(out.status, 0, args.join(' '));
    assert.match(out.stderr, said, args.join(' '));
  }
  assert.deepEqual(snapshot(s.home), before, 'nothing was synced or created');
  // Text that starts with dashes can still be added after --.
  assert.equal(s.run(['add', '--', '--no-verify is never used here.']).status, 0);
});

test('a mistyped command gets one line with the nearest command, not the whole help', () => {
  const s = sandbox();
  for (const [typo, meant] of [['stauts', 'status'], ['sycn', 'sync'], ['revew', 'review']]) {
    const out = s.run([typo]);
    assert.equal(out.status, 1);
    assert.equal(out.stdout, '');
    assert.equal(out.stderr.trim().split('\n').length, 1);
    assert.match(out.stderr, new RegExp(`unknown command "${typo}"\\. Did you mean \`harnessmem ${meant}\`\\? \`harnessmem --help\``));
  }
  assert.ok(!s.has('.harnessmem'));
});

test('adding a memory that is already known applies --pin and --correction, and says what changed', () => {
  const s = inUse();
  const id = idFor(s, 'pnpm');
  const pin = s.run(['add', '--pin', 'Use pnpm, never npm.']);
  assert.equal(pin.status, 0, pin.stderr);
  assert.match(pin.stdout, new RegExp(`Already known as ${id}: now pinned\\.`));
  assert.equal(userStore(s).entries.get(id).pinned, true);
  const fix = s.run(['add', '--correction', 'Use pnpm, never npm.']);
  assert.match(fix.stdout, /now marked as a correction/);
  assert.equal(userStore(s).entries.get(id).kind, 'correction');
  assert.match(s.run(['add', 'Use pnpm, never npm.']).stdout, /Already known as .*nothing to change/);
});

test('adding a forgotten memory again brings it back, and says so; a sync alone never does', () => {
  const s = inUse();
  const text = 'Always run the tests before pushing.';
  assert.equal(s.run(['add', text]).status, 0);
  const id = idOf(text);
  assert.equal(s.run(['forget', id]).status, 0);
  s.run(['sync']);
  assert.equal(userStore(s).entries.get(id).status, 'forgotten');
  // Codex's own file still says the forgotten pnpm line: syncing does not revive it.
  const pnpm = idFor(s, 'pnpm');
  assert.equal(s.run(['forget', pnpm]).status, 0);
  s.run(['sync']);
  assert.equal(userStore(s).entries.get(pnpm).status, 'forgotten');
  const back = s.run(['add', '--pin', text]);
  assert.equal(back.status, 0, back.stderr);
  assert.match(back.stdout, new RegExp(`Brought back ${id}, which had been dropped, and is now pinned\\.`));
  const e = userStore(s).entries.get(id);
  assert.equal(e.status, 'active');
  assert.equal(e.pinned, true);
  assert.match(s.read('.claude/CLAUDE.md'), /run the tests before pushing/);
});

test('harness names mean the same thing in --only, brief --for and hooks install, and --only lists only what it writes', () => {
  const s = inUse();
  s.write('.codex/AGENTS.md', '- Use pnpm, never npm.\n- Prefer small commits.\n');
  const only = s.run(['--only', 'claude', '--dry-run']);
  assert.equal(only.status, 0, only.stderr);
  assert.match(only.stdout, /~\/\.claude\/CLAUDE\.md/);
  assert.doesNotMatch(only.stdout, /~\/\.codex\/AGENTS\.md/);
  assert.equal(s.run(['--only', 'grok-build,antigravity', '--dry-run']).status, 0);
  const reads = s.run(['--only', 'cline']);
  assert.notEqual(reads.status, 0);
  assert.match(reads.stderr, /only reads Cline/);
  const unknown = s.run(['--only', 'claud-code']);
  assert.match(unknown.stderr, /unknown harness "claud-code" \(did you mean claude-code\?\)/);
  assert.equal(s.run(['brief', '--for', 'claude-code'], { cwd: 'proj' }).status, 0);
  assert.match(s.run(['brief', '--for', 'grok-build'], { cwd: 'proj' }).stdout, /Grok Build \(Cursor\)/);
  const grok = s.run(['brief', '--for', 'grok'], { cwd: 'proj' });
  assert.notEqual(grok.status, 0);
  assert.match(grok.stderr, /Grok Build terminal gives a session nothing a hook prints.*\(the Grok Build app is grok-build\)/);
  assert.match(s.run(['hooks', 'install', 'claude-code', '--dry-run']).stdout, /Claude Code's session hook/);
  assert.match(s.run(['hooks', 'install', 'grok', '--dry-run']).stdout, /the grok session hook: it is not on this machine/, 'the terminal, not the app');
  assert.match(s.run(['hooks', 'install', 'cline', '--dry-run']).stderr, /Cline has no session hook\. hooks install takes: claude, codex, grok-build, antigravity, grok/);
  const help = s.run(['--help']).stdout.split('\n').find((l) => l.includes('--only'));
  assert.doesNotMatch(help, /ai-memory|cloud|extra|cline/);
});

test('with no coding agent installed, sync and status say so and name where they looked', () => {
  const s = sandbox();
  const sync = s.run(['sync']);
  assert.equal(sync.status, 0);
  assert.match(sync.stdout, /No coding agent was found on this machine/);
  assert.match(sync.stdout, /~\/\.claude, ~\/\.codex/);
  assert.doesNotMatch(sync.stdout, /already in sync/);
  assert.match(s.run(['status']).stdout, /No coding agent was found/);
});

test('a store folder that cannot be created is named, with the reason, instead of a raw system error', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Answer in short paragraphs.\n', blocked: 'a file where a folder should be' });
  const out = s.run(['add', 'Use pnpm.'], { vars: { HARNESSMEM_STORE: path.join(s.home, 'blocked', 'store') } });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /the store folder ~\/blocked\/store cannot be created \(~\/blocked is a file, not a folder\)\. Nothing was saved\. Set HARNESSMEM_STORE/);
  assert.doesNotMatch(out.stderr, /ENOTDIR|ENOENT/);
});

test('uninstall after the store was deleted still removes the blocks it can find, and does not claim the store is there', () => {
  const s = inUse();
  s.write('.claude.json', JSON.stringify({ projects: { [path.join(s.home, 'proj')]: {} } }));
  assert.equal(s.run(['project', 'on'], { cwd: 'proj' }).status, 0);
  assert.equal(s.run(['add', '--project', 'Run make test before pushing.'], { cwd: 'proj' }).status, 0);
  assert.match(s.read('proj/AGENTS.md'), /make test/);
  fs.rmSync(path.join(s.home, '.harnessmem'), { recursive: true, force: true });
  const out = s.run(['uninstall']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(s.read('proj/AGENTS.md'), '# Proj\n');
  assert.doesNotMatch(out.stdout, /Your memories stay in/);
  assert.match(out.stdout, /There is no store at ~\/\.harnessmem/);
  assert.ok(!s.has('.harnessmem'), 'uninstall did not create a store');
});

test('--user and --project choose the copy, or say it is not there; pin changes every copy; a project id outside it says whose it is', () => {
  const s = inUse();
  const text = 'Prefer small commits.';
  assert.equal(s.run(['add', text]).status, 0);
  assert.equal(s.run(['add', '--project', text], { cwd: 'proj' }).status, 0);
  const id = idOf(text);
  const pin = s.run(['pin', id], { cwd: 'proj' });
  assert.equal(pin.status, 0, pin.stderr);
  const project = fs.readdirSync(path.join(s.home, '.harnessmem', 'projects'))[0];
  const projectStore = () => new Store(path.join(s.home, '.harnessmem', 'projects', project));
  assert.equal(userStore(s).entries.get(id).pinned, true);
  assert.equal(projectStore().entries.get(id).pinned, true, 'the project copy is pinned too');
  assert.equal(s.run(['unpin', id, '--project'], { cwd: 'proj' }).status, 0);
  assert.equal(projectStore().entries.get(id).pinned, false);
  assert.equal(userStore(s).entries.get(id).pinned, true, '--project left the user copy alone');
  const pnpm = idFor(s, 'pnpm');
  const wrong = s.run(['pin', pnpm, '--project'], { cwd: 'proj' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /is not stored for this project, only for you \(all projects\)/);
  const list = s.run(['list', '--project'], { cwd: 'proj' }).stdout;
  assert.match(list, /This project/);
  assert.doesNotMatch(list, /You \(all projects\)|pnpm/);
  // An id only the project has, used outside it.
  const only = 'Deploy with make release.';
  assert.equal(s.run(['add', '--project', only], { cwd: 'proj' }).status, 0);
  const away = s.run(['pin', idOf(only)]);
  assert.notEqual(away.status, 0);
  assert.match(away.stderr, /no memory matches id "[0-9a-f]{8}"; it is a note about another project \(.+\): run this inside that project/);
});

test('in a separate account\'s session, sync and status keep to that account', () => {
  const claudeJson = (uuid, org = '') => JSON.stringify({ oauthAccount: { accountUuid: uuid, ...(org ? { organizationName: org } : {}) } });
  const s = sandbox({ '.claude/CLAUDE.md': '- Personal: I use fish shell.\n', '.claude.json': claudeJson('personal'), '.codex/AGENTS.md': '- Personal: Use pnpm.\n' });
  assert.equal(s.run(['sync']).status, 0);
  s.write('.claude_work/.claude.json', claudeJson('work', 'Acme Corp'));
  s.write('.claude_work/CLAUDE.md', '- At work, indent with tabs.\n');
  assert.equal(s.run(['account', 'separate', 'claude-code@claude_work']).status, 0);
  s.write('.codex_other/auth.json', '{}'); // another account nobody has decided about
  s.write('.codex/AGENTS.md', '- Personal: Use pnpm.\n- Personal: my bank is a credit union.\n');
  const work = { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') };
  const sync = s.run(['sync'], { vars: work });
  assert.equal(sync.status, 0, sync.stderr);
  assert.doesNotMatch(sync.stdout, /~\/\.claude\/CLAUDE\.md|You \(all projects\)|credit union|new from Codex/);
  assert.doesNotMatch(sync.stdout, /waiting for you to decide/, 'the other undecided account is not counted here');
  assert.match(s.read('.claude/CLAUDE.md'), /credit union/, 'the personal files were still brought up to date');
  s.git('.harnessmem', 'init', '-q');
  s.git('.harnessmem', 'remote', 'add', 'origin', 'https://example.invalid/me/private-memories.git');
  const status = s.run(['status'], { vars: work }).stdout;
  assert.doesNotMatch(status, /example\.invalid/);
  assert.match(status, /synced through its git remote/);
});

test('a machine already known to a store with a remote keeps its own agents without asking again', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Answer in short paragraphs.\n', '.claude/.claude.json': '{}' });
  const root = path.join(s.home, '.harnessmem');
  s.write('.harnessmem/local/machine.json', JSON.stringify({ id: 'abc' }));
  s.git('.harnessmem', 'init', '-q');
  s.git('.harnessmem', 'remote', 'add', 'origin', 'https://example.invalid/x.git');
  const accounts = loadAccounts({ home: s.home, root, env: { HARNESSMEM_HOME_DIR: s.home } });
  assert.equal(accounts.slots.find((x) => x.harness === 'claude-code').state, 'accepted');
});
