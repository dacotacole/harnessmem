// What a command tells whoever runs it when that is an agent working for its user, or someone new: session hooks
// nobody has been asked about, how to type the commands it names when started through npx, and what the first sync did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox, BIN } from './helpers.js';
import { NPX_LINE } from '../src/firstrun.js';

const PKG = path.resolve(path.dirname(BIN), '..');
// Not run by any agent unless a test says so, whatever runs the tests.
const NO_AGENT = { CLAUDECODE: '', CODEX_SANDBOX: '', CODEX_SANDBOX_NETWORK_DISABLED: '' };
const OFFER = /For the agent running this/;
const FIRST = /first sync on this machine/;

function machine() {
  return sandbox({ '.claude/.keep': '', '.codex/AGENTS.md': '- Use pnpm, never npm.\n' });
}
const asked = (s) => JSON.parse(s.read('.harnessmem/local/asked.json'));
/** Make the agent's last hint about hooks a day and more old. */
function nextDay(s) {
  const a = asked(s);
  a.hooks_agent = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  s.write('.harnessmem/local/asked.json', JSON.stringify(a));
}

test('an agent running sync with no session hooks is told what they do and to ask the user, with the command for each answer', () => {
  const s = machine();
  const out = s.run(['sync'], { vars: { ...NO_AGENT, CLAUDECODE: '1' } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, OFFER);
  assert.match(out.stdout, /only when it runs/);
  assert.match(out.stdout, /Claude Code and Codex have none yet/);
  assert.match(out.stdout, /Installing edits ~\/\.claude\/settings\.json and ~\/\.codex\/hooks\.json, so ask the user first/);
  assert.match(out.stdout, /\(here that is the `AskUserQuestion` tool\)/);
  assert.match(out.stdout, /Yes: harnessmem hooks install\n {2}No: harnessmem hooks decline/);
  assert.ok(out.stdout.trimEnd().endsWith('this is said at most once a day.'), 'the output ends with it');
  assert.ok(!s.has('.claude/settings.json'), 'nothing is installed unasked');

  // Said once a day, by sync or status alike.
  assert.doesNotMatch(s.run(['sync'], { vars: NO_AGENT }).stdout, OFFER);
  assert.doesNotMatch(s.run(['status'], { vars: NO_AGENT }).stdout, OFFER);
  nextDay(s);
  const status = s.run(['status'], { vars: { ...NO_AGENT, CODEX_SANDBOX_NETWORK_DISABLED: '1' } }).stdout;
  assert.match(status, OFFER);
  assert.match(status, /`request_user_input` tool/);
  nextDay(s);
  const plain = s.run(['status'], { vars: NO_AGENT }).stdout;
  assert.match(plain, /in your harness's own question prompt, and do not choose/, 'no tool is named when the harness cannot be told');
});

test('once the user says no, an agent is not told about hooks again, and hooks decline previews under --dry-run', () => {
  const s = machine();
  s.run(['sync'], { vars: NO_AGENT });
  const preview = s.run(['hooks', 'decline', '--dry-run'], { vars: NO_AGENT });
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Would note/);
  assert.equal(asked(s).hooks_offer, undefined);
  const no = s.run(['hooks', 'decline'], { vars: NO_AGENT });
  assert.equal(no.status, 0, no.stderr);
  assert.match(no.stdout, /will not suggest session hooks again/);
  assert.ok(asked(s).hooks_offer, 'recorded as the terminal question records its answer');
  nextDay(s);
  assert.doesNotMatch(s.run(['sync'], { vars: NO_AGENT }).stdout, OFFER);
  assert.doesNotMatch(s.run(['status'], { vars: NO_AGENT }).stdout, OFFER);
});

test('the hooks hint is not given to a person at a terminal, under --dry-run, once hooks are installed, or after they are taken out', () => {
  const s = machine();
  // A person: the terminal question is theirs, and this passage is for an agent.
  const person = s.run(['sync'], { person: true, vars: NO_AGENT });
  assert.equal(person.status, 0, person.stderr);
  assert.doesNotMatch(person.stdout, OFFER);
  assert.doesNotMatch(s.run(['status'], { person: true, vars: NO_AGENT }).stdout, OFFER);
  assert.equal(s.has('.harnessmem/local/asked.json') ? asked(s).hooks_agent : undefined, undefined);

  const before = s.read('.harnessmem/local/checkup.json');
  const dry = s.run(['sync', '--dry-run'], { vars: NO_AGENT });
  assert.doesNotMatch(dry.stdout, OFFER);
  assert.doesNotMatch(s.run(['status', '--dry-run'], { vars: NO_AGENT }).stdout, OFFER);
  assert.ok(!s.has('.harnessmem/local/asked.json'), 'a dry run records nothing');
  assert.equal(s.read('.harnessmem/local/checkup.json'), before);

  assert.equal(s.run(['hooks', 'install'], { vars: NO_AGENT }).status, 0);
  assert.doesNotMatch(s.run(['status'], { vars: NO_AGENT }).stdout, OFFER);
  assert.doesNotMatch(s.run(['sync'], { vars: NO_AGENT }).stdout, OFFER);
  // Taking the hooks out is an answer as well.
  assert.equal(s.run(['hooks', 'uninstall'], { vars: NO_AGENT }).status, 0);
  assert.ok(asked(s).hooks_offer);
  assert.doesNotMatch(s.run(['status'], { vars: NO_AGENT }).stdout, OFFER);
});

test('status on a machine with no store yet says nothing about hooks to an agent, and still writes nothing', () => {
  const s = machine();
  const out = s.run(['status'], { vars: NO_AGENT });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, OFFER);
  assert.ok(!s.has('.harnessmem'));
});

/** A copy of this harnessmem where npx keeps what it runs, and how to run it from there. */
function throughNpx(s, extraPath = []) {
  const dir = path.join(s.home, '.npm', '_npx', '0123abcd', 'node_modules', 'harnessmem-cli');
  if (!fs.existsSync(dir)) {
    for (const sub of ['bin', 'src']) {
      fs.mkdirSync(path.join(dir, sub), { recursive: true });
      for (const f of fs.readdirSync(path.join(PKG, sub))) fs.copyFileSync(path.join(PKG, sub, f), path.join(dir, sub, f));
    }
    fs.copyFileSync(path.join(PKG, 'package.json'), path.join(dir, 'package.json'));
  }
  const PATH = [...extraPath, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  return (args, { person = false, bin = path.join(dir, 'bin', 'harnessmem.js') } = {}) => spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8', cwd: s.home, env: { ...s.env, ...NO_AGENT, PATH, ...(person ? { HARNESSMEM_SHOW_HELD: '1' } : {}) },
  });
}
const count = (text, line) => text.split(line).length - 1;

test('run through npx with no harnessmem installed, a command that names commands ends with one line on how to type them', () => {
  if (process.platform === 'win32') return;
  for (const person of [false, true]) {
    const npx = throughNpx(machine());
    const sync = npx(['sync'], { person });
    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(count(sync.stdout, NPX_LINE), 1, 'once per command, however many hints');
    assert.ok(sync.stdout.trimEnd().endsWith(NPX_LINE));
    const status = npx(['status'], { person });
    assert.equal(count(status.stdout, NPX_LINE), 1);
    assert.ok(status.stdout.trimEnd().endsWith(NPX_LINE));
  }
  const s = machine();
  const npx = throughNpx(s);
  assert.match(NPX_LINE, /`npx harnessmem-cli …`/);
  assert.match(NPX_LINE, /`npm install -g harnessmem-cli`/);
  // A failure that names a command carries it too; output that names none does not.
  const typo = npx(['stauts']);
  assert.equal(typo.status, 1);
  assert.equal(count(typo.stderr, NPX_LINE), 1);
  assert.equal(count(npx(['--version']).stdout, NPX_LINE), 0);
  // A sentence about harnessmem is not a command: "Added harnessmem to …", "Removed harnessmem from …".
  s.write('.t3/userdata/settings.json', '{}\n');
  for (const [args, said] of [[['mcp', 'install', 't3'], /^Added harnessmem to T3 Code's MCP servers/], [['mcp', 'uninstall', 't3'], /^Removed harnessmem from T3 Code's MCP servers/]]) {
    const out = npx(args);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, said);
    assert.equal(count(out.stdout, NPX_LINE), 0, args.join(' '));
  }
  // Not through npx, nothing is added.
  assert.equal(count(s.run(['status'], { vars: NO_AGENT }).stdout, NPX_LINE), 0);
});

test('run through npx with harnessmem installed on PATH, the commands work as written and nothing is added', () => {
  if (process.platform === 'win32') return;
  const s = machine();
  // npx puts its own folder on PATH while it runs: that is not an install.
  const npxBin = path.join(s.home, '.npm', '_npx', '0123abcd', 'node_modules', '.bin');
  s.write('.npm/_npx/0123abcd/node_modules/.bin/harnessmem', '#!/bin/sh\n');
  fs.chmodSync(path.join(npxBin, 'harnessmem'), 0o755);
  assert.equal(count(throughNpx(s, [npxBin])(['status']).stdout, NPX_LINE), 1);
  s.write('global/bin/harnessmem', '#!/bin/sh\n');
  fs.chmodSync(path.join(s.home, 'global', 'bin', 'harnessmem'), 0o755);
  const out = throughNpx(s, [npxBin, path.join(s.home, 'global', 'bin')])(['status']);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(count(out.stdout, NPX_LINE), 0);
});

test('the first sync on a machine ends by saying what it changed and how to undo it, once', () => {
  for (const person of [false, true]) {
    const s = sandbox({ '.claude/.keep': '', '.codex/AGENTS.md': '- Use pnpm, never npm.\n', 'proj/.git/HEAD': '', 'proj/AGENTS.md': '- Run make test.\n' });
    s.git('proj', 'add', 'AGENTS.md');
    // A dry run creates nothing, so it is not the first sync.
    assert.doesNotMatch(s.run(['sync', '--dry-run'], { cwd: 'proj', person, vars: NO_AGENT }).stdout, FIRST);
    const out = s.run(['sync'], { cwd: 'proj', person, vars: NO_AGENT });
    assert.equal(out.status, 0, out.stderr);
    const said = out.stdout;
    assert.match(said, FIRST);
    assert.match(said, /It wrote a block into ~\/\.claude\/CLAUDE\.md \(a new file\)\./);
    assert.match(said, /Only the part between the `<!-- harnessmem:start` and `<!-- harnessmem:end -->` lines is harnessmem's/);
    assert.match(said, /Guidance files a repository commits were read, not changed\. `harnessmem project on`/);
    assert.match(said, /What one agent had noted about the user is now given to the others: one note from Codex\. `harnessmem list` shows everything that is shared\./);
    assert.match(said, /`harnessmem uninstall` takes all of this out/);
    // What it says is what happened.
    assert.match(s.read('.claude/CLAUDE.md'), /<!-- harnessmem:start[\s\S]*Use pnpm[\s\S]*<!-- harnessmem:end -->/);
    assert.equal(s.read('proj/AGENTS.md'), '- Run make test.\n');
    assert.equal(s.read('.codex/AGENTS.md'), '- Use pnpm, never npm.\n');
    // Once.
    s.write('.codex/AGENTS.md', '- Use pnpm, never npm.\n- Prefer small commits.\n');
    const again = s.run(['sync'], { cwd: 'proj', person, vars: NO_AGENT });
    assert.match(again.stdout, /updated ~\/\.claude\/CLAUDE\.md/);
    assert.doesNotMatch(again.stdout, FIRST);
  }
});

test('a session start says none of this: no hooks hint, no first-sync passage, no npx line', () => {
  const s = machine();
  const out = s.run(['hook', 'start', '--format', 'claude'], { vars: { ...NO_AGENT, CLAUDECODE: '1' }, input: JSON.stringify({ cwd: s.home, source: 'startup' }) });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, OFFER);
  assert.doesNotMatch(out.stdout, FIRST);
  assert.ok(!out.stdout.includes(NPX_LINE));
  assert.ok(!s.has('.harnessmem/local/asked.json') || !asked(s).hooks_agent);
});

test('the first sync does not say that notes held back for review were given to the other agents', () => {
  // Two agents that disagree: both notes are held, so nothing is shared yet.
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.codex/AGENTS.md': '- Use npm for installs.\n' });
  const out = s.run([], { vars: NO_AGENT }).stdout;
  assert.match(out, FIRST);
  assert.match(out, /conflict held for review/);
  assert.doesNotMatch(out, /now given to the others/);
  assert.match(out, /Nothing is given from one agent to another yet: the 2 notes found are held back from every agent until the user decides/);

  // One note that can be shared and two that are held: the count is of what was shared, and the rest are named.
  const t = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n- Write the failing test before the fix.\n', '.codex/AGENTS.md': '- Use npm for installs.\n' });
  const mixed = t.run([], { vars: NO_AGENT }).stdout;
  assert.match(mixed, /now given to the others: one note from Claude Code\. 2 more are held back from every agent until the user decides/);
});
