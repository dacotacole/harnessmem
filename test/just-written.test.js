// An agent reads its instruction files as it starts, and the hook that syncs them runs after that. What that sync
// has just written into a file the agent reads is therefore told to it too, once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { sandbox } from './helpers.js';
import { decide } from '../src/accounts.js';

const start = (s, format, { cwd = 'proj', source = 'startup', vars } = {}) => {
  const r = s.run(['hook', 'start', '--format', format], { cwd, vars, input: JSON.stringify({ cwd: path.join(s.home, cwd), source }) });
  assert.equal(r.status, 0);
  return r.stdout;
};
const runs = (s) => s.read('.harnessmem/local/hooks.log').trim().split('\n').map((l) => JSON.parse(l));

test('a new preference written into the agent\'s own file at session start is told to that session, once', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm.\n', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const first = start(s, 'codex');
  assert.match(s.read('.codex/AGENTS.md'), /- Use pnpm\./);
  assert.match(first, /added to ~\/\.codex\/AGENTS\.md/);
  assert.match(first, /^- Use pnpm\.$/m);
  assert.equal(runs(s).at(-1).added, 1);
  assert.match(s.run(['hooks', 'status'], { cwd: 'proj' }).stdout, /0 notes, 1 just written to its files, \d+ characters passed/);
  assert.doesNotMatch(start(s, 'codex'), /Use pnpm/, 'it reads the file by itself from now on');

  s.write('.claude/CLAUDE.md', '- Use pnpm.\n- Commit messages are one line.\n');
  const later = start(s, 'codex', { source: 'resume' });
  assert.match(later, /^- Commit messages are one line\.$/m, 'a resumed session does not have it either');
  assert.doesNotMatch(later, /Use pnpm/, 'only what is new');
});

test('new project facts written into AGENTS.md at session start are told to the agents that read it', () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', '.gemini/config/.keep': '', 'plain/AGENTS.md': '- Run the gate first.\n', 'plain/CLAUDE.md': '- The release branch is osprey.\n' });
  s.run(['project', 'on'], { cwd: 'plain' });
  s.write('plain/CLAUDE.md', s.read('plain/CLAUDE.md') + '- The database is marmot.\n');
  const out = start(s, 'codex', { cwd: 'plain' });
  assert.match(s.read('plain/AGENTS.md'), /marmot/);
  assert.match(out, /added to AGENTS\.md/);
  assert.match(out, /^- The database is marmot\.$/m);
  assert.doesNotMatch(out, /Run the gate/, 'what was already there is not repeated');
  s.write('plain/CLAUDE.md', s.read('plain/CLAUDE.md') + '- The error prefix is QX.\n');
  const agy = JSON.parse(start(s, 'antigravity', { cwd: 'plain' }));
  assert.match(agy.injectSteps[0].systemMessage.systemMessage, /^- The error prefix is QX\.$/m);
});

test('the Grok Build app is told what was just written into the project files it reads', () => {
  const s = sandbox({ '.claude/.keep': '', '.cursor/.keep': '', 'plain/AGENTS.md': '- Run the gate first.\n', 'plain/CLAUDE.md': '' });
  s.run(['project', 'on'], { cwd: 'plain' });
  s.write('plain/CLAUDE.md', '- The database is marmot.\n');
  const text = JSON.parse(start(s, 'cursor', { cwd: 'plain' })).additional_context;
  assert.match(text, /^- The database is marmot\.$/m);
});

test('Claude Code with no CLAUDE.md in the project is told what was just written into its AGENTS.md', () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'plain/AGENTS.md': '- Run the gate first.\n' });
  s.run(['project', 'on'], { cwd: 'plain' });
  fs.mkdirSync(path.join(s.home, 'plain', '.agents', 'rules'), { recursive: true });
  s.write('.gemini/config/.keep', '');
  s.write('plain/.agents/rules/r.md', '---\ntrigger: always_on\n---\n- The release branch is osprey.\n');
  const out = start(s, 'claude', { cwd: 'plain' });
  assert.match(s.read('plain/AGENTS.md'), /osprey/);
  assert.match(out, /^- The release branch is osprey\.$/m);
});

test('a file the session\'s agent does not read is not told', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm.\n', '.codex/.keep': '', '.gemini/GEMINI.md': '', 'proj/.git/HEAD': '' });
  const out = start(s, 'claude');
  assert.match(s.read('.codex/AGENTS.md'), /Use pnpm/);
  assert.doesNotMatch(out, /Use pnpm|added to/, 'Claude Code wrote it, and Codex\'s and Antigravity\'s files are not its own');
});

test('a session is told only what was written into its own account\'s file', () => {
  const claudeJson = (uuid) => JSON.stringify({ oauthAccount: { accountUuid: uuid } });
  const s = sandbox({ '.claude/CLAUDE.md': '', '.claude.json': claudeJson('personal'), '.codex/AGENTS.md': '- Use pnpm.\n', 'proj/.git/HEAD': '' });
  s.run(['sync']);
  s.write('.claude_work/.claude.json', claudeJson('work'));
  s.write('.claude_work/CLAUDE.md', '');
  const vars = { CLAUDE_CONFIG_DIR: path.join(s.home, '.claude_work') };
  s.write('.codex/AGENTS.md', s.read('.codex/AGENTS.md') + '- Commit messages are one line.\n');
  assert.doesNotMatch(start(s, 'claude', { vars }), /one line|just added/, 'an undecided account is given nothing');

  decide(s.ctx(), 'claude-code@claude_work', 'share');
  s.write('.codex/AGENTS.md', s.read('.codex/AGENTS.md') + '- Tag releases as vX.Y.Z.\n');
  const out = start(s, 'claude', { vars });
  assert.match(out, /added to ~\/\.claude_work\/CLAUDE\.md/);
  assert.match(out, /Tag releases/);
  assert.doesNotMatch(out, /~\/\.claude\/CLAUDE\.md/, 'the other account\'s file is not this session\'s');
});

test('a long run of new facts is capped, and the rest is left to the file', () => {
  const rules = Array.from({ length: 30 }, (_, i) => `- Rule number ${i} says to keep the ${'very '.repeat(20)}long checklist up to date.`).join('\n') + '\n';
  const s = sandbox({ '.claude/CLAUDE.md': rules, '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const out = start(s, 'codex');
  assert.ok(out.length < 3400, `told ${out.length} characters`);
  assert.match(out, /\d+ more were added to ~\/\.codex\/AGENTS\.md; read that file for them\./);
});

test('the preview shows what would be told, and writes nothing', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm.\n', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const out = s.run(['brief', '--for', 'codex'], { cwd: 'proj' }).stdout;
  assert.match(out, /^- Use pnpm\.$/m);
  assert.ok(!s.has('.codex/AGENTS.md'));
});
