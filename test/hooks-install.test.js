// Installing, checking and removing the session hooks: what lands in other programs' settings files, and
// what a hook command does when the folders it names are unusual.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { sandbox, BIN } from './helpers.js';
import { hookStatus, refreshHooks, command } from '../src/hooks.js';

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function home(files = {}) {
  const s = sandbox(files);
  made.push(s.home);
  return s;
}

const PKG = path.resolve(path.dirname(BIN), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version;

/** A copy of this harnessmem at `dir` (bin, src and package.json are all it needs). */
function copyTo(dir, version = null) {
  fs.mkdirSync(dir, { recursive: true });
  for (const sub of ['bin', 'src']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const f of fs.readdirSync(path.join(PKG, sub))) fs.copyFileSync(path.join(PKG, sub, f), path.join(dir, sub, f));
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
  if (version) pkg.version = version;
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  return path.join(dir, 'bin', 'harnessmem.js');
}

/** Run a hook command the way an app does: through sh, with a bare PATH and a session payload on stdin. */
function runAsApp(s, command, cwd = s.home) {
  return spawnSync('/bin/sh', ['-c', command], {
    encoding: 'utf8', cwd, timeout: 20000, input: JSON.stringify({ session_id: 'x', cwd, hook_event_name: 'SessionStart', source: 'startup' }),
    env: { PATH: '/usr/bin:/bin', HOME: s.home, HARNESSMEM_HOME_DIR: s.home },
  });
}
const startCommand = (s, file = '.claude/settings.json') => JSON.parse(s.read(file)).hooks.SessionStart.at(-1).hooks[0].command;
const logLines = (s) => s.read('.harnessmem/local/hooks.log').trim().split('\n').map((l) => JSON.parse(l));

test('a hook installed from a folder named with a space, $, a backtick and a quote runs, and runs nothing else', () => {
  if (process.platform === 'win32') return;
  const s = home({ '.claude/.keep': '', 'proj/.git/HEAD': '' });
  const bin = copyTo(path.join(s.home, "tools/my $HOME `touch PWNED` it's here"));
  const out = spawnSync(process.execPath, [bin, 'hooks', 'install'], { encoding: 'utf8', env: s.env, cwd: s.home });
  assert.equal(out.status, 0, out.stderr);
  const cmd = startCommand(s);
  assert.equal(runAsApp(s, cmd.replace(/ hook start.*$/, ' version')).stdout.trim(), VERSION);
  const r = runAsApp(s, cmd, path.join(s.home, 'proj'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(s.home, 'PWNED')) && !fs.existsSync(path.join(s.home, 'proj', 'PWNED')), 'the backtick ran nothing');
  assert.deepEqual(logLines(s).map((l) => [l.event, l.format]), [['start', 'claude']]);
  const [h] = hookStatus(s.home);
  assert.deepEqual([h.installed, h.broken, h.outdated], [true, null, false]);
  assert.match(spawnSync(process.execPath, [bin, 'hooks', 'uninstall'], { encoding: 'utf8', env: s.env, cwd: s.home }).stdout, /Removed/);
  assert.ok(!s.has('.claude/settings.json'));
});

test('hooks installed through npx run a kept copy of that version: no registry, and it survives a cleared npm cache', () => {
  if (process.platform === 'win32') return;
  const s = home({ '.claude/.keep': '', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const cache = path.join(s.home, '.npm', '_npx', '0123abcd');
  const npxBin = copyTo(path.join(cache, 'node_modules', 'harnessmem-cli'));
  const out = spawnSync(process.execPath, [npxBin, 'hooks', 'install'], { encoding: 'utf8', env: s.env, cwd: s.home });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /a copy of this harnessmem kept in ~\/\.harnessmem\/local\/app/);
  const cmd = startCommand(s);
  assert.doesNotMatch(cmd, /\bnpx -y\b/);
  assert.ok(!cmd.includes(cache), 'nothing in npm\'s cache is named');
  assert.ok(cmd.includes(path.join(s.home, '.harnessmem', 'local', 'app', VERSION, 'bin', 'harnessmem.js')), cmd);
  fs.rmSync(path.join(s.home, '.npm'), { recursive: true, force: true }); // npm's cache cleared
  const r = runAsApp(s, cmd, path.join(s.home, 'proj'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(logLines(s).at(-1).error, undefined);

  // The same version installed another way neither calls this one older nor rewrites it, and the other way round.
  assert.deepEqual(hookStatus(s.home).map((h) => [h.outdated, h.broken]), [[false, null], [false, null]]);
  assert.deepEqual(refreshHooks(s.home, [], command()), []);
  assert.doesNotMatch(s.run(['status']).stdout, /older harnessmem/);
  assert.equal(startCommand(s), cmd);
});

test('T3 Code\'s MCP server added through npx runs a kept copy of that version, so it survives a cleared npm cache', () => {
  if (process.platform === 'win32') return;
  const s = home({ '.claude/.keep': '', '.t3/userdata/settings.json': '{}\n' });
  const cache = path.join(s.home, '.npm', '_npx', '0123abcd');
  const npxBin = copyTo(path.join(cache, 'node_modules', 'harnessmem-cli'));
  const out = spawnSync(process.execPath, [npxBin, 'mcp', 'install', 't3'], { encoding: 'utf8', env: s.env, cwd: s.home });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Added harnessmem to T3 Code's MCP servers/);
  const server = JSON.parse(s.read('.t3/userdata/settings.json')).mcpServers.harnessmem;
  assert.ok(!JSON.stringify(server).includes(cache), 'nothing in npm\'s cache is named');
  assert.deepEqual(server.args, [path.join(s.home, '.harnessmem', 'local', 'app', VERSION, 'bin', 'harnessmem.js'), 'mcp']);
  fs.rmSync(path.join(s.home, '.npm'), { recursive: true, force: true }); // npm's cache cleared
  const r = spawnSync(server.command, server.args, {
    encoding: 'utf8', cwd: s.home, timeout: 20000, env: { PATH: '/usr/bin:/bin', HOME: s.home, HARNESSMEM_HOME_DIR: s.home },
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't3' } } })}\n`,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout.split('\n')[0]).result.serverInfo.version, VERSION);
});

test('uninstall removes the copies of harnessmem kept for hooks installed through npx, and says so, dry run included', () => {
  if (process.platform === 'win32') return;
  const s = home({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.t3/userdata/settings.json': '{}\n' });
  const npxBin = copyTo(path.join(s.home, '.npm', '_npx', '0123abcd', 'node_modules', 'harnessmem-cli'));
  const npx = (args) => spawnSync(process.execPath, [npxBin, ...args], { encoding: 'utf8', env: s.env, cwd: s.home });
  for (const args of [['sync'], ['hooks', 'install'], ['mcp', 'install', 't3']]) assert.equal(npx(args).status, 0, args.join(' '));
  const kept = path.join('.harnessmem', 'local', 'app', VERSION);
  assert.ok(s.has(path.join(kept, 'bin', 'harnessmem.js')));
  const dry = npx(['uninstall', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, new RegExp(`^Would remove:[\\s\\S]*~/\\.harnessmem/local/app/${VERSION.replace(/\./g, '\\.')} \\(the copy of harnessmem kept for hooks and T3 Code installed through npx\\)`, 'm'));
  assert.ok(s.has(path.join(kept, 'bin', 'harnessmem.js')), 'a dry run deletes nothing');
  const out = npx(['uninstall']);
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, new RegExp(`^Removed:[\\s\\S]*~/\\.harnessmem/local/app/${VERSION.replace(/\./g, '\\.')} \\(the copy of harnessmem kept for hooks and T3 Code installed through npx\\)`, 'm'));
  assert.ok(!s.has(kept));
  assert.ok(!s.has('.claude/settings.json'));
  assert.equal(JSON.parse(s.read('.t3/userdata/settings.json')).mcpServers, undefined);
  assert.ok(fs.readdirSync(path.join(s.home, '.harnessmem', 'user')).some((n) => n.endsWith('.md')), 'the memories stay');
  assert.match(out.stdout, /Your memories stay in ~\/\.harnessmem/);
});

test('only an older version, or a shape no version writes now, counts as out of date', () => {
  const s = home({ '.claude/.keep': '' });
  const write = (command) => s.write('.claude/settings.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `${command} hook start --format claude` }] }] } }));
  const older = copyTo(path.join(s.home, 'old'), '0.1.0');
  const newer = copyTo(path.join(s.home, 'new'), '99.0.0');
  const cases = [
    [`PATH='/x':"$PATH" node '${older}'`, true],
    [`PATH='/x':"$PATH" node '${newer}'`, false],
    [`PATH="/x:$PATH" node "${BIN}"`, false], // how this version wrote it before quoting changed: same version
    ['PATH="/x:$PATH" npx -y harnessmem', true], // unpinned: asks the registry at every start
    [`PATH="/x:$PATH" npx -y harnessmem-cli@${VERSION}`, false],
    ['npx -y harnessmem-cli@0.1.0', true],
    [`npx -y harnessmem@${VERSION}`, true], // the name it had before it was published: not this package
  ];
  for (const [cmd, outdated] of cases) {
    write(cmd);
    const [h] = hookStatus(s.home);
    assert.equal(h.installed, true, cmd);
    assert.equal(h.outdated, outdated, cmd);
  }
  write(`PATH='/x':"$PATH" node '${newer}'`);
  assert.deepEqual(refreshHooks(s.home, [], command()), [], 'a hook from a newer version is not taken back to this one');
});

test('hooks uninstall says so when a settings file cannot be read, and changes nothing in it', () => {
  const bad = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node \\"/x/harnessmem.js\\" hook start"}]}]},}';
  const s = home({ '.claude/settings.json': bad });
  const out = s.run(['hooks', 'uninstall']);
  assert.equal(out.status, 1);
  assert.doesNotMatch(out.stdout, /Removed/);
  assert.match(out.stdout, /~\/\.claude\/settings\.json: not changed, because it is not valid JSON .*harnessmem's hook is still in it/);
  assert.equal(s.read('.claude/settings.json'), bad);
});

test('one unreadable settings file is named and left alone, and the other harnesses still get their hooks', () => {
  for (const [what, text] of [['a trailing comma', '{"model":"x",}\n'], ['comments', '// mine\n{"model":"x"}\n'], ['a byte-order mark', '\ufeff{"model":"x"}\n'], ['nothing', '']]) {
    const s = home({ '.claude/settings.json': text, '.codex/.keep': '' });
    const out = s.run(['hooks', 'install']);
    assert.equal(out.status, 1, what);
    assert.match(out.stdout, /! Claude Code: not installed, because .*\.claude\/settings\.json was left as it is: it (is not valid JSON|starts with a byte-order mark|is empty)/, what);
    assert.match(out.stdout, /✓ Codex will sync/, what);
    assert.match(s.read('.codex/hooks.json'), /hook start --format codex/, what);
    assert.equal(s.read('.claude/settings.json'), text, what);
  }
});

test('settings harnessmem does not understand are left exactly as they are, with a reason', () => {
  const odd = [
    ['[]', /top level is not a JSON object/],
    ['{"hooks":"x"}', /"hooks" entry is not an object/],
    ['{"hooks":{"SessionStart":{"hooks":[]}}}', /"hooks\.SessionStart" entry is not a list/],
  ];
  for (const [text, why] of odd) {
    const s = home({ '.claude/settings.json': text });
    const out = s.run(['hooks', 'install']);
    assert.match(out.stdout, why, text);
    assert.doesNotMatch(out.stdout, /✓/, text);
    assert.doesNotMatch(out.stderr, /TypeError/, text);
    assert.equal(s.read('.claude/settings.json'), text, text);
  }
  // A group with no handler list is the user's business: kept as it is, through install and uninstall.
  const group = '{"hooks":{"SessionStart":[{"matcher":"x"}]}}';
  const s = home({ '.claude/settings.json': group });
  assert.equal(s.run(['hooks', 'install']).status, 0);
  assert.deepEqual(JSON.parse(s.read('.claude/settings.json')).hooks.SessionStart[0], { matcher: 'x' });
  s.run(['hooks', 'uninstall']);
  assert.equal(s.read('.claude/settings.json'), group);
});

test('install then uninstall gives back every settings file byte for byte, and removes the ones harnessmem made', () => {
  const claude = '{\n    "model": "opus",\n    "statusLine": "café ☕ \\u00e9",\n    "permissions": { "allow": ["Bash(ls)", "Read"] },\n' +
    '    "hooks": {\n        "SessionStart": [\n            {\n                "hooks": [\n                    { "type": "command", "command": "echo hi" }\n                ]\n            }\n        ],\n' +
    '        "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "echo pre" }] }]\n    }\n}\n';
  const cursor = '{\r\n\t"hooks": {\r\n\t\t"stop": [ { "command": "echo done" } ]\r\n\t}\r\n}';
  const anti = '{"other": {"Stop": [{"type": "command", "command": "echo bye"}]}}';
  const s = home({ '.claude/settings.json': claude, '.codex/.keep': '', '.cursor/hooks.json': cursor, '.gemini/config/hooks.json': anti });
  assert.equal(s.run(['hooks', 'install']).status, 0);
  const installed = s.read('.claude/settings.json');
  assert.ok(installed.startsWith(claude.slice(0, claude.indexOf('            }\n        ],'))), 'what was there is kept, character for character');
  assert.match(installed, /\n            {\n                "hooks": \[\n                    {\n                        "type": "command",/, 'the added entry is indented like the file');
  assert.match(s.read('.cursor/hooks.json'), /\r\n\t\t"sessionStart": \[/);
  assert.equal(JSON.parse(s.read('.cursor/hooks.json')).version, undefined, 'an existing file is not given a version');
  s.run(['hooks', 'install']); // a second install changes nothing more
  assert.equal(s.read('.claude/settings.json'), installed);
  const out = s.run(['hooks', 'uninstall']);
  assert.equal(out.status, 0);
  assert.match(out.stdout, /~\/\.codex\/hooks\.json, and the file, which harnessmem had created/);
  assert.equal(s.read('.claude/settings.json'), claude);
  assert.equal(s.read('.cursor/hooks.json'), cursor);
  assert.equal(s.read('.gemini/config/hooks.json'), anti);
  assert.ok(!s.has('.codex/hooks.json'));
  // Cursor's file created from nothing goes too, version and all.
  const t = home({ '.cursor/.keep': '' });
  t.run(['hooks', 'install']);
  assert.equal(JSON.parse(t.read('.cursor/hooks.json')).version, 1);
  t.run(['hooks', 'uninstall']);
  assert.ok(!t.has('.cursor/hooks.json'));
});

test('a harness that is not on this machine gets no file, even when named', () => {
  const s = home({ '.claude/.keep': '' });
  const out = s.run(['hooks', 'install', 'grok-build']);
  assert.match(out.stdout, /Grok Build \(Cursor\): not installed, because it is not on this machine/);
  assert.ok(!s.has('.cursor'));
});

test('after a store remote hangs, session starts skip it for a while instead of waiting each time', () => {
  if (process.platform === 'win32') return;
  const s = home({ '.claude/CLAUDE.md': '- A fact.\n', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const marker = '37.9017';
  s.write('hang-ssh.sh', `#!/bin/sh\nsleep ${marker}\n`);
  fs.chmodSync(path.join(s.home, 'hang-ssh.sh'), 0o755);
  assert.equal(s.run(['remote', 'ssh://git@example.invalid/store.git', '--offline']).status, 0);
  const vars = { GIT_SSH_COMMAND: path.join(s.home, 'hang-ssh.sh') };
  const start = () => {
    const t = Date.now();
    const r = s.run(['hook', 'start', '--format', 'codex'], { cwd: 'proj', input: '{}', vars });
    assert.equal(r.status, 0);
    return Date.now() - t;
  };
  assert.ok(start() >= 3500, 'the first start waits out the fetch');
  const second = start();
  assert.ok(second < 2500, `the next start did not wait (${second} ms)`);
  const [first, next] = logLines(s).slice(-2);
  assert.match(first.remote, /did not answer within/);
  assert.equal(next.fetch_skipped, true);
  assert.match(s.run(['hooks', 'status']).stdout, /remote skipped: it hung recently/);
  // Ten minutes on, it is tried again.
  s.write('.harnessmem/local/remote_hung.json', JSON.stringify({ at: new Date(Date.now() - 11 * 60 * 1000).toISOString() }));
  assert.ok(start() >= 3500);
});

test('hooks status lists every check run with its folder in full, marked as a check', () => {
  const s = home({ '.claude/.keep': '', '.codex/.keep': '', '.cursor/.keep': '', 'proj/.git/HEAD': '' });
  s.run(['hooks', 'install']);
  assert.equal(s.run(['hooks', 'check'], { cwd: 'proj' }).status, 0);
  const runs = s.run(['hooks', 'status'], { cwd: 'proj' }).stdout.split('Most recent hook runs')[1].trim().split('\n').slice(1);
  assert.equal(runs.length, 3);
  for (const line of runs) assert.match(line, /start\s+\w+\s+~\/proj\s+.*\(hooks check\)$/);
});

test('only session details handed over as an object count as the app having run the hook', () => {
  const s = home({ '.claude/.keep': '' });
  s.run(['hooks', 'install']);
  s.run(['hook', 'start', '--format', 'claude'], { input: '[1,2]' });
  assert.deepEqual(logLines(s).at(-1).stdin_keys, []);
  assert.match(s.run(['hooks', 'status']).stdout, /never run by Claude Code itself yet/);
});

test('hooks status knows a run of each harness as its own, in the folder it ran for', () => {
  const s = home({ '.claude/.keep': '', '.codex/.keep': '', '.cursor/.keep': '', '.grok/.keep': '', '.gemini/config/.keep': '', '.gemini/antigravity-cli/.keep': '', 'proj/.git/HEAD': '' });
  s.run(['hooks', 'install']);
  const cwd = path.join(s.home, 'proj');
  const lines = () => s.run(['hooks', 'status'], { cwd: 'proj' }).stdout.split('\n\n')[0].split('\n').filter((l) => /hook installed/.test(l));
  assert.equal(lines().filter((l) => l.startsWith('?')).length, 5);
  const payload = { claude: { session_id: 'x', cwd }, codex: { session_id: 'x', cwd }, cursor: { conversation_id: 'x', workspace_roots: [cwd] }, grok: { sessionId: 'x', cwd }, antigravity: { conversationId: 'x', cwd, workspacePaths: [cwd] } };
  const LABEL = { claude: 'Claude Code', codex: 'Codex', cursor: 'Grok Build (Cursor)', grok: 'Grok Build terminal', antigravity: 'Antigravity' };
  const seen = [];
  for (const [format, input] of Object.entries(payload)) {
    s.run(['hook', 'start', '--format', format], { cwd: 'proj', input: JSON.stringify(input) });
    seen.push(LABEL[format]);
    assert.deepEqual(lines().filter((l) => l.startsWith('✓')).map((l) => l.slice(2, l.indexOf(':'))).sort(), [...seen].sort(), format);
  }
  assert.doesNotMatch(s.run(['hooks', 'status'], { cwd: 'proj' }).stdout, /only proven when the app itself runs it/);
});

test('a run of another account is not taken for the first one\'s', () => {
  const s = home({ '.claude/.keep': '', '.claude_work/.credentials.json': '{}', 'proj/.git/HEAD': '' });
  s.run(['sync'], { cwd: 'proj' });
  s.run(['account', 'share', 'claude_work'], { cwd: 'proj' });
  s.run(['hooks', 'install'], { cwd: 'proj' });
  s.run(['hook', 'start', '--format', 'claude'], { cwd: 'proj', input: JSON.stringify({ session_id: 'x', cwd: path.join(s.home, 'proj') }), vars: { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') } });
  const out = s.run(['hooks', 'status'], { cwd: 'proj' }).stdout;
  assert.match(out, /\? Claude Code: hook installed, never run/);
  assert.match(out, /✓ Claude Code \(\.claude_work\): hook installed, last started/);
  assert.match(out, /Start a new session in Claude Code, then run this again/);
});

test('where to trust Codex\'s hooks is said for its app and for the terminal, until Codex has run one', () => {
  const s = home({ '.codex/.keep': '', '.claude/.keep': '', 'proj/.git/HEAD': '' });
  const how = /Codex skips a new hook until you trust it\. In the Codex app: Settings > Hooks .*In the terminal: .*\/hooks/;
  assert.match(s.run(['hooks', 'install']).stdout, how);
  const status = s.run(['hooks', 'status']).stdout;
  assert.match(status, how);
  assert.ok(status.indexOf('Codex: hook installed') < status.search(how), 'under its own line');
  s.run(['hook', 'start', '--format', 'codex'], { cwd: 'proj', input: JSON.stringify({ session_id: 'x', cwd: path.join(s.home, 'proj') }) });
  assert.doesNotMatch(s.run(['hooks', 'status']).stdout, how);
  s.run(['hooks', 'uninstall']);
  assert.doesNotMatch(s.run(['hooks', 'status']).stdout, how, 'nothing to trust');
});

test('a session payload that arrives late is still read', async () => {
  const s = home({ '.claude/.keep': '', 'proj/.git/HEAD': '' });
  const child = spawn(process.execPath, [BIN, 'hook', 'start', '--format', 'claude'], { env: s.env, cwd: s.home, stdio: ['pipe', 'ignore', 'ignore'] });
  setTimeout(() => child.stdin.write(JSON.stringify({ session_id: 'x', cwd: path.join(s.home, 'proj') })), 450); // stdin stays open
  const code = await new Promise((done) => child.on('exit', done));
  child.stdin.destroy();
  assert.equal(code, 0);
  const last = logLines(s).at(-1);
  assert.equal(last.project, path.join(s.home, 'proj'));
  assert.deepEqual(last.stdin_keys, ['session_id', 'cwd']);
});

test('a session hook with an unreadable accounts file exits 0 and says why in the log', () => {
  const s = home({ '.claude/.keep': '', '.harnessmem/local/accounts.json': '{"slots":5}' });
  const r = s.run(['hook', 'start', '--format', 'claude'], { input: '{}' });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.ok(logLines(s).at(-1).error);
});
