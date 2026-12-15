import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, BIN } from './helpers.js';
import { syncAll } from '../src/sync.js';
import { decide, bring, bringable, foundApps, discoverSlots, deriveSpace } from '../src/accounts.js';
import { installT3, uninstallT3 } from '../src/t3.js';
import { callTool } from '../src/mcp.js';
import { Store } from '../src/store.js';

const claudeJson = (uuid, org = '') => JSON.stringify({ oauthAccount: { accountUuid: uuid, ...(org ? { organizationName: org } : {}) } });
const slotOf = (c, key) => c.accounts.byKey.get(key);

/** A machine that already uses harnessmem for a personal Claude Code and Codex, plus a work account folder. */
function twoAccounts(extra = {}) {
  const s = sandbox({
    '.claude/CLAUDE.md': '- Prefer small commits.\n- Use pnpm for every JavaScript project.\n',
    '.claude.json': claudeJson('personal-uuid'),
    '.codex/AGENTS.md': '- Review migrations before running them.\n',
    ...extra,
  });
  // Used before: the personal accounts are known, and the work folder shows up afterwards.
  syncAll(s.ctx());
  s.write('.claude_work/.claude.json', claudeJson('work-uuid', 'Acme Corp'));
  s.write('.claude_work/CLAUDE.md', '- At work, indent with tabs.\n');
  return s;
}

test('accounts already on the machine are carried over as they were, and another account folder waits to be asked about', () => {
  const s = twoAccounts();
  const c = s.ctx();
  assert.equal(slotOf(c, 'claude-code').state, 'accepted');
  assert.equal(slotOf(c, 'codex').state, 'accepted');
  const work = slotOf(c, 'claude-code@claude_work');
  assert.equal(work.state, 'pending');
  assert.equal(work.kind, 'found');
  syncAll(c);
  // Undecided: nothing is read from it and nothing is written to it.
  assert.equal(s.read('.claude_work/CLAUDE.md'), '- At work, indent with tabs.\n');
  const store = new Store(path.join(s.home, '.harnessmem', 'user'));
  assert.ok(![...store.entries.values()].some((e) => /tabs/.test(e.text)), 'its rules did not enter the shared store');
  assert.match(s.read('.claude/CLAUDE.md'), /Review migrations/, 'the accounts already in use sync as before');
});

test('an account kept separate neither receives your preferences nor leaks its own', () => {
  const s = twoAccounts();
  const c = s.ctx();
  assert.match(decide(c, 'work', 'separate'), /kept separate, as "work"/);
  const after = s.ctx();
  syncAll(after);
  assert.equal(after.accounts.spaces.join(), 'work');
  // Its own rule is kept in a store of its own...
  const mine = new Store(path.join(s.home, '.harnessmem', 'user'));
  const theirs = new Store(path.join(s.home, '.harnessmem', 'spaces', 'work'));
  assert.deepEqual([...theirs.entries.values()].map((e) => e.text), ['- At work, indent with tabs.'.slice(2)]);
  assert.ok(![...mine.entries.values()].some((e) => /tabs/.test(e.text)));
  // ...and it carries none of the personal ones.
  assert.doesNotMatch(s.read('.claude_work/CLAUDE.md'), /small commits|pnpm|migrations/);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /tabs/);
  assert.doesNotMatch(s.read('.codex/AGENTS.md'), /tabs/);
});

test('bringing preferences over copies only the chosen ones', () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'separate');
  const c = s.ctx();
  const items = bringable(c);
  const pnpm = items.find((e) => /pnpm/.test(e.text));
  const { copied } = bring(c, 'work', [pnpm.id.slice(0, 5)]);
  assert.equal(copied.length, 1);
  syncAll(s.ctx());
  const text = s.read('.claude_work/CLAUDE.md');
  assert.match(text, /Use pnpm for every JavaScript project/);
  assert.doesNotMatch(text, /small commits|migrations/);
  // The brought copy is not read back as the work account's own writing, and survives later syncs.
  syncAll(s.ctx());
  assert.match(s.read('.claude_work/CLAUDE.md'), /pnpm/);
  assert.throws(() => bring(c, 'claude-code', [pnpm.id]), /not kept separate/);
  assert.throws(() => bring(c, 'work', ['zzzzzzzz']), /no shared memory matches/);
});

test('sharing everything with an account puts it back with the rest', () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'share');
  syncAll(s.ctx());
  assert.match(s.read('.claude_work/CLAUDE.md'), /Review migrations/);
  assert.match(s.read('.codex/AGENTS.md'), /indent with tabs/);
});

test('a different account signed in to the same folder is undecided, loses the old account\'s rules, and the old one is remembered', () => {
  const s = twoAccounts();
  assert.match(s.read('.claude/CLAUDE.md'), /harnessmem:start/);
  s.write('.claude.json', claudeJson('someone-else'));
  const c = s.ctx();
  const slot = slotOf(c, 'claude-code');
  assert.equal(slot.state, 'pending');
  assert.equal(slot.reason, 'changed');
  syncAll(c);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /harnessmem:start/, 'the rules put there for the old account are taken out');
  assert.match(s.read('.claude/CLAUDE.md'), /Prefer small commits/, 'what the user wrote is untouched');
  // Back to the first account: nothing to ask, and its rules return.
  s.write('.claude.json', claudeJson('personal-uuid'));
  assert.equal(slotOf(s.ctx(), 'claude-code').state, 'accepted');
  syncAll(s.ctx());
  assert.match(s.read('.claude/CLAUDE.md'), /Review migrations/);
});

test('a directory that only now shows who is signed in keeps its decision', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Prefer small commits.\n', '.codex/AGENTS.md': '- Review migrations.\n' });
  syncAll(s.ctx()); // recorded without a fingerprint
  s.write('.claude.json', claudeJson('personal-uuid'));
  assert.equal(slotOf(s.ctx(), 'claude-code').state, 'accepted');
});

test('what one machine decided about an account, another reaches too', () => {
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-remote-'));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const a = twoAccounts();
  decide(a.ctx(), 'work', 'separate');
  const sh = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(sh(a.home, '--version').status, 0);
  const root = a.ctx().root;
  fs.mkdirSync(root, { recursive: true });
  // The decision is part of the store's settings, which travel.
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
  const fp = Object.keys(cfg.accounts);
  assert.equal(fp.length, 1);
  assert.deepEqual(cfg.accounts[fp[0]], { space: 'work' });
  assert.ok(!JSON.stringify(cfg).includes('work-uuid'), 'only a hash of the account id is stored');
  assert.ok(!JSON.stringify(cfg).includes('Acme'), 'no organisation or person is named');
  // A new machine with the same work account signed in reaches the same decision without being asked.
  const b = sandbox({ '.claude_work/.claude.json': claudeJson('work-uuid'), '.claude_work/CLAUDE.md': '- At work, indent with tabs.\n' });
  fs.mkdirSync(path.join(b.home, '.harnessmem'), { recursive: true });
  fs.writeFileSync(path.join(b.home, '.harnessmem', 'config.json'), JSON.stringify({ accounts: cfg.accounts }));
  const slot = slotOf(b.ctx(), 'claude-code@claude_work');
  assert.equal(slot.state, 'accepted');
  assert.equal(slot.space, 'work');
});

test('a machine new to a store held in a remote is asked before anything is handed out', () => {
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-remote-'));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const home = sandbox({ '.claude/CLAUDE.md': '- Prefer small commits.\n' });
  spawnSync(process.execPath, [BIN, 'remote', remote], { env: home.env });
  assert.equal(home.run(['sync']).status, 0);
  const work = sandbox({ '.claude/.keep': '', '.codex/.keep': '' });
  spawnSync(process.execPath, [BIN, 'remote', remote], { env: work.env });
  const out = work.run(['sync']);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(!work.has('.codex/AGENTS.md'), 'nothing was written to a new machine\'s agents');
  assert.match(out.stdout, /waiting for you/);
  assert.match(work.run(['status']).stdout, /Needs attention[\s\S]*is new, so nothing is shared with it until you decide/);
  assert.equal(work.run(['account', 'share', 'codex']).status, 0);
  assert.match(work.read('.codex/AGENTS.md'), /Prefer small commits/);
});

test('a first run on a fresh store does not ask about the agents already there', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A fact.\n', '.codex/.keep': '', '.gemini/.keep': '' });
  const c = s.ctx();
  assert.deepEqual(c.accounts.pending, []);
  const out = s.run(['sync']);
  assert.doesNotMatch(out.stdout, /waiting for you/);
  assert.match(s.read('.codex/AGENTS.md'), /A fact/);
});

test('a new harness that turns up later waits to be asked about', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Prefer small commits.\n', '.codex/.keep': '' });
  syncAll(s.ctx());
  s.write('.devin/.keep', '');
  const c = s.ctx();
  assert.equal(slotOf(c, 'windsurf').state, 'pending');
  syncAll(c);
  assert.ok(!s.has('.devin/global_rules.md'));
  decide(s.ctx(), 'windsurf', 'share');
  syncAll(s.ctx());
  assert.match(s.read('.devin/global_rules.md'), /Prefer small commits/);
});

test('leaving an account alone leaves it alone', () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'ignore');
  syncAll(s.ctx());
  assert.equal(s.read('.claude_work/CLAUDE.md'), '- At work, indent with tabs.\n');
  assert.equal(slotOf(s.ctx(), 'claude-code@claude_work').state, 'ignored');
});

test('a dry run, and just looking, leave no trace of what was seen', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A fact.\n', '.claude_work/.claude.json': claudeJson('w'), '.claude_work/CLAUDE.md': '- Work.\n' });
  s.run(['sync', '--dry-run']);
  s.run(['accounts']);
  assert.ok(!s.has('.harnessmem'));
});

test('directories are told apart sensibly', () => {
  const s = sandbox({
    '.claude/.keep': '',
    '.claude_work/.claude.json': claudeJson('w'),
    '.claude-code-router/config.json': '{}',
    '.claude_empty/.keep': '',
    '.codex_work/auth.json': '{}',
    '.codex/.keep': '',
  });
  const keys = discoverSlots(s.home, {}).map((x) => x.key);
  assert.deepEqual(keys.sort(), ['claude-code', 'claude-code@claude_work', 'codex', 'codex@codex_work']);
  // The environment names a folder too, and a copy of the same folder is the same account.
  const viaEnv = discoverSlots(s.home, { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') }).filter((x) => x.harness === 'claude-code');
  assert.equal(viaEnv.length, 2);
  assert.equal(deriveSpace({ dir: path.join(s.home, '.claude_work') }), 'work');
  assert.equal(deriveSpace({ dir: path.join(s.home, '.codex-work') }), 'work');
});

test('a Claude Code and a Codex account of the same name share one separate space', () => {
  const s = sandbox({ '.claude/.keep': '', '.claude_work/.claude.json': claudeJson('w'), '.codex/.keep': '', '.codex_work/auth.json': '{}' });
  syncAll(s.ctx());
  const c = s.ctx();
  decide(c, 'claude-code@claude_work', 'separate');
  decide(s.ctx(), 'codex@codex_work', 'separate');
  assert.deepEqual(s.ctx().accounts.spaces, ['work']);
  assert.equal(s.ctx().scopes.filter((x) => x.name === 'user').length, 2);
});

test('a session of an account that is not decided yet is asked one question about itself, and told nothing else', () => {
  const s = twoAccounts();
  s.write('proj/.git/config', '[core]\n');
  s.write('proj/CLAUDE.md', '- Repo rule.\n');
  const vars = { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') };
  const out = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }), vars });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /this Claude Code account is new to harnessmem/);
  assert.match(out.stdout, /`AskUserQuestion` tool/);
  assert.match(out.stdout, /account separate claude-code@claude_work/);
  assert.match(out.stdout, /account share claude-code@claude_work/);
  assert.match(out.stdout, /account bring claude-code@claude_work/);
  assert.doesNotMatch(out.stdout, /small commits|pnpm|migrations/, 'no stored preference is quoted in the session');
  assert.doesNotMatch(out.stdout, /Acme/, 'nor is the account named');
  // Asked once a day, not at every start.
  const again = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }), vars });
  assert.equal(again.stdout, '');
  // The personal account's own session is never told that another account exists.
  const mine = s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ cwd: path.join(s.home, 'proj'), source: 'startup' }) });
  assert.doesNotMatch(mine.stdout, /account|work/i);
  const log = fs.readFileSync(path.join(s.home, '.harnessmem', 'local', 'hooks.log'), 'utf8');
  assert.match(log, /"account":"claude-code@claude_work"/);
});

test('a harness found for the first time is raised from another session without naming any account', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- A.\n', '.codex/.keep': '' });
  syncAll(s.ctx());
  s.write('.devin/.keep', '');
  s.write('.claude_work/.claude.json', claudeJson('w'));
  const out = s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) });
  assert.match(out.stdout, /Windsurf \/ Devin Desktop was found on this machine/);
  assert.match(out.stdout, /account share windsurf/);
  assert.match(out.stdout, /account ignore windsurf/);
  assert.doesNotMatch(out.stdout, /claude_work|\.claude_work/, 'another account is not mentioned');
});

test('a session of one account is not asked about, or shown, another account\'s held memories', () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'separate');
  // A conflict inside the work space only.
  s.write('.claude_work/CLAUDE.md', '- At work, indent with tabs.\n- At work, indent with spaces.\n');
  syncAll(s.ctx());
  const work = new Store(path.join(s.home, '.harnessmem', 'spaces', 'work'));
  assert.equal(work.reviewItems().length, 1);
  const mine = s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) });
  assert.doesNotMatch(mine.stdout, /tabs|spaces|waiting on the user/, 'the personal session hears nothing of it');
  const theirs = s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }), vars: { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') } });
  assert.match(theirs.stdout, /indent with tabs/);
  assert.match(theirs.stdout, /decision is waiting on the user/);
});

test('the memory server only reaches the memories of the account it runs in', async () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'separate');
  syncAll(s.ctx());
  const c = s.ctx();
  const personal = await callTool({ ...c, space: 'main' }, 'memory_search', { query: 'indent tabs' });
  assert.match(personal, /No matching memories/);
  const work = await callTool({ ...c, space: 'work' }, 'memory_search', { query: 'indent tabs' });
  assert.match(work, /indent with tabs/);
  assert.doesNotMatch(await callTool({ ...c, space: 'work' }, 'memory_search', { query: 'pnpm' }), /pnpm/);
  await callTool({ ...c, space: 'work' }, 'memory_add', { text: 'Deploys at work need a ticket.', scope: 'user' });
  assert.ok(![...new Store(path.join(s.home, '.harnessmem', 'user')).entries.values()].some((e) => /ticket/.test(e.text)));
  assert.ok([...new Store(path.join(s.home, '.harnessmem', 'spaces', 'work')).entries.values()].some((e) => /ticket/.test(e.text)));
  await assert.rejects(callTool({ ...c, space: null }, 'memory_search', { query: 'anything' }), /not been set up in harnessmem yet/);
});

test('a separate account\'s memories stay off the git remote unless its space is switched on', () => {
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-remote-'));
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  const s = twoAccounts();
  const bin = BIN;
  spawnSync(process.execPath, [bin, 'remote', remote], { env: s.env });
  decide(s.ctx(), 'work', 'separate');
  assert.equal(s.run(['sync']).status, 0);
  const tree = () => spawnSync('git', ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.ok(tree().some((f) => f.startsWith('user/')), 'your own preferences are pushed');
  assert.ok(!tree().some((f) => f.startsWith('spaces/')), 'the work account\'s are not');
  assert.ok(fs.existsSync(path.join(s.home, '.harnessmem', 'spaces', 'work')));
});

test('hooks go into every account folder, and uninstall takes them and the blocks out again', () => {
  const s = twoAccounts();
  const out = s.run(['hooks', 'install']);
  assert.match(out.stdout, /Claude Code \(\.claude_work\) will sync/);
  assert.match(out.stdout, /undecided: its first session will ask/);
  assert.match(fs.readFileSync(path.join(s.home, '.claude_work', 'settings.json'), 'utf8'), /hook start --format claude/);
  assert.match(s.run(['hooks', 'status']).stdout, /Claude Code \(\.claude_work\): hook installed/);
  decide(s.ctx(), 'work', 'share');
  syncAll(s.ctx());
  assert.match(s.read('.claude_work/CLAUDE.md'), /harnessmem:start/);
  const gone = s.run(['uninstall']);
  assert.equal(gone.status, 0, gone.stderr);
  assert.doesNotMatch(s.read('.claude_work/CLAUDE.md'), /harnessmem:start/);
  assert.ok(!fs.existsSync(path.join(s.home, '.claude_work', 'settings.json')), 'the settings file harnessmem created is gone again');
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /harnessmem:start/);
});

test('bringing preferences over is not done in front of an agent', () => {
  const s = twoAccounts();
  decide(s.ctx(), 'work', 'separate');
  const refused = s.run(['account', 'bring', 'work']);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /run this in a terminal yourself/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /small commits|pnpm|migrations/);
  const id = bringable(s.ctx()).find((e) => /pnpm/.test(e.text)).id;
  const done = s.run(['account', 'bring', 'work', id]);
  assert.equal(done.status, 0, done.stderr);
  assert.match(s.read('.claude_work/CLAUDE.md'), /pnpm/);
  // At a terminal (here: a person's choice from a list), it can be picked by number.
  const s2 = twoAccounts();
  decide(s2.ctx(), 'work', 'separate');
  const picked = s2.run(['account', 'bring', 'work'], { person: true, input: '1\n' });
  assert.equal(picked.status, 0, picked.stderr);
  assert.match(picked.stdout, /Your shared preferences/);
  assert.match(picked.stdout, /Brought 1 preference over/);
});

test('status says so when an account is waiting, and stays quiet for one account', () => {
  const single = sandbox({ '.claude/CLAUDE.md': '- A.\n', '.codex/.keep': '' });
  assert.doesNotMatch(single.run(['status']).stdout, /Accounts/);
  const s = twoAccounts();
  const out = s.run(['status']).stdout;
  assert.match(out, /Accounts\n/);
  assert.match(out, /Acme Corp[\s\S]*new: waiting for you/);
  assert.match(out, /Needs attention[\s\S]*Acme Corp[^\n]*is new, so nothing is shared with it until you decide: harnessmem accounts/);
});

test('T3 Code is recognised, and its settings are only touched on request', () => {
  const s = sandbox({ '.claude/.keep': '', '.t3/userdata/settings.json': JSON.stringify({ theme: 'dark', mcpServers: { docs: { url: 'https://example.invalid/mcp' } } }) });
  assert.deepEqual(foundApps(s.home, {}).map((a) => a.id), ['t3-code']);
  assert.match(s.run(['status']).stdout, /T3 Code/);
  syncAll(s.ctx());
  assert.equal(JSON.parse(s.read('.t3/userdata/settings.json')).mcpServers.harnessmem, undefined, 'nothing is added unasked');
  const out = s.run(['mcp', 'install', 't3']);
  assert.equal(out.status, 0, out.stderr);
  const after = JSON.parse(s.read('.t3/userdata/settings.json'));
  assert.equal(after.theme, 'dark');
  assert.ok(after.mcpServers.docs, 'other servers are kept');
  assert.equal(after.mcpServers.harnessmem.args[1], 'mcp');
  assert.ok(path.isAbsolute(after.mcpServers.harnessmem.command));
  assert.match(s.run(['mcp', 'install', 't3']).stdout, /already/);
  const gone = s.run(['mcp', 'uninstall', 't3']);
  assert.equal(gone.status, 0);
  assert.equal(JSON.parse(s.read('.t3/userdata/settings.json')).mcpServers.harnessmem, undefined);
  assert.ok(JSON.parse(s.read('.t3/userdata/settings.json')).mcpServers.docs);
});

test('T3 Code settings that are not valid JSON, or already name something else, are left alone', () => {
  const bad = sandbox({ '.t3/userdata/settings.json': '{ nope' });
  assert.throws(() => installT3(bad.home, {}), /not valid JSON/);
  assert.equal(bad.read('.t3/userdata/settings.json'), '{ nope');
  const taken = sandbox({ '.t3/userdata/settings.json': JSON.stringify({ mcpServers: { harnessmem: { command: 'something-else' } } }) });
  assert.throws(() => installT3(taken.home, {}), /not harnessmem's/);
  assert.equal(uninstallT3(taken.home, {}), '', 'and it is not removed either');
  assert.throws(() => installT3(sandbox({}).home, {}), /was not found/);
  const viaEnv = sandbox({ 'elsewhere/userdata/settings.json': '{}' });
  assert.match(installT3(viaEnv.home, { T3CODE_HOME: path.join(viaEnv.home, 'elsewhere') }), /Added harnessmem/);
});

test('an account folder in an unusual place can be added by hand (a T3 Code provider, say)', () => {
  const s = sandbox({ '.claude/.keep': '', 'work-home/claude/.keep': '' });
  syncAll(s.ctx());
  assert.equal(s.run(['account', 'add', path.join(s.home, 'work-home', 'claude')]).status, 0);
  const slot = s.ctx().accounts.slots.find((x) => x.kind === 'added');
  assert.ok(slot);
  assert.equal(slot.state, 'pending');
  assert.match(slot.key, /^claude-code@claude/);
  assert.notEqual(s.run(['account', 'add', path.join(s.home, 'nope')]).status, 0);
});
