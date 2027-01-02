// Settling a conflict, cleaning a rule out of its file, and the checkup, as an agent drives them at
// session start: what it is offered, and what happens when it runs the command it was given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.js';
import { idOf } from '../src/parse.js';
import { Store } from '../src/store.js';
import { readLocal, writeLocal } from '../src/config.js';
import { reviewPrompt } from '../src/review.js';
import { specificSigns } from '../src/specific.js';

const cleanup = (t, s) => t.after(() => fs.rmSync(s.home, { recursive: true, force: true }));
const DAY = 86400e3;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const start = (s, cwd = '', format = 'claude') => s.run(['hook', 'start', '--format', format], { input: JSON.stringify({ cwd: path.join(s.home, cwd), source: 'startup' }), cwd });
const storeOf = (s, scope, cwd = '') => new Store(s.ctx(cwd, false).scopes.find((x) => x.name === scope).storeDir);
/** Make memories look learned `days` ago (keeping their order), so the checkup may ask about them. */
function age(s, scope, days, cwd = '') {
  const store = storeOf(s, scope, cwd);
  for (const e of store.entries.values()) { e.created = new Date(Date.parse(e.created) - days * DAY).toISOString(); e.confirmed = ''; store.save(e); }
}
const repo = (files) => {
  const s = sandbox(files);
  s.git('proj', 'init', '-q');
  s.git('proj', 'add', '.');
  s.git('proj', 'commit', '-qm', 'start');
  return s;
};
/** The choices offered for the first question of a session-start text. */
const choices = (text) => {
  const block = text.split('\n1. ')[1].split(/\n\d+\. |\n\n/)[0].split('\n').slice(1);
  return block.filter((l) => /^ {3}\S/.test(l) && !/^ {3}[AB]\. /.test(l) && !/^ {3}If the user answers/.test(l));
};

test('--clean leaves a repository\'s committed file alone while the project is read only, and says what to do instead', (t) => {
  const s = repo({ '.claude/.keep': '', 'proj/AGENTS.md': '# Proj\n\n- Write clean, readable code.\n- Prefer tabs.\n' });
  cleanup(t, s);
  assert.equal(s.run(['sync'], { cwd: 'proj' }).status, 0);
  const out = s.run(['forget', idOf('Prefer tabs.'), '--clean'], { cwd: 'proj' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^Forgot [0-9a-f]{8}\./);
  assert.doesNotMatch(out.stdout, /Deleted/);
  assert.match(out.stdout, /still written in AGENTS\.md, line 4[\s\S]*committed to this repository[\s\S]*edit the file and commit the change[\s\S]*harnessmem project on/);
  assert.equal(s.git('proj', 'status', '--short').stdout, '', 'the committed file is untouched');

  // The checkup does not offer --clean for a committed line: it says the line stays.
  age(s, 'project', 120, 'proj');
  writeLocal(s.ctx().root, 'checkup', { last: ago(100) });
  const tidy = s.run(['tidy'], { cwd: 'proj' }).stdout;
  const write = idOf('Write clean, readable code.');
  assert.match(tidy, new RegExp(`Forget it \\(it stays written in AGENTS\\.md, line 3, which this repository commits\\): forget ${write}$`, 'm'), tidy);
  assert.doesNotMatch(tidy, /--clean/);
  assert.doesNotMatch(start(s, 'proj').stdout, /--clean/);

  // Once the project is switched on, harnessmem may write there, and --clean deletes the line.
  s.run(['project', 'on'], { cwd: 'proj' });
  assert.match(s.run(['forget', write, '--clean'], { cwd: 'proj' }).stdout, /Deleted AGENTS\.md, line 3\./);
  assert.doesNotMatch(fs.readFileSync(path.join(s.home, 'proj', 'AGENTS.md'), 'utf8'), /^- Write clean/m);
});

test('a conflict put to the user offers four choices, and the one picked also takes the losing line out of the user\'s own file', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.codex/AGENTS.md': '- Use npm for installs.\n' });
  cleanup(t, s);
  s.run(['sync']);
  const text = start(s).stdout;
  const offered = choices(text);
  assert.equal(offered.length, 4, text);
  assert.match(offered.join('\n'), /Both are true: keep-both [0-9a-f]{8}\n {3}Not now: later [0-9a-f]{8}/);
  assert.match(text, /If the user answers in their own words instead: for new wording that replaces both, run rewrite [0-9a-f]{8} "<their wording>" --clean \(this also deletes the old lines from the user's own files\)\./);
  // A is right: the command offered deletes B from its own file too, and the choice says so.
  const a = /A\. "(.*?)"/.exec(text)[1];
  const b = /B\. "(.*?)"/.exec(text)[1];
  const bFile = b.includes('pnpm') ? '.claude/CLAUDE.md' : '.codex/AGENTS.md';
  const pick = new RegExp(`A is right, and delete B from ~/${bFile.replace('.', '\\.')}, line 1: (keep [0-9a-f]{8} --clean)$`, 'm').exec(text);
  assert.ok(pick, text);
  const ran = s.run(pick[1].split(' '));
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /Kept [0-9a-f]{8} and forgot [0-9a-f]{8}\.\nDeleted ~\//);
  assert.doesNotMatch(s.read(bFile), new RegExp(`^- ${b.replace('.', '\\.')}$`, 'm'), 'the losing line is gone');
  for (const f of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) assert.match(s.read(f), new RegExp(a.replace('.', '\\.')));
});

test('in a project, "only this project" is offered as the user\'s own answer, and the decision is followed there as a rule', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.codex/AGENTS.md': '- Use npm for installs.\n', 'proj/.git/HEAD': '' });
  cleanup(t, s);
  s.run(['sync'], { cwd: 'proj' });
  const asked = start(s, 'proj').stdout;
  const out = s.run(['only-here', idOf('Use pnpm for installs.'), '--clean'], { cwd: 'proj' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /Deleted ~\/\.claude\/CLAUDE\.md, line 1\./);
  assert.match(s.read('.claude/CLAUDE.md'), /- Use npm for installs\./, 'the general preference is loaded everywhere');
  const text = start(s, 'proj').stdout;
  assert.match(text, /the user decided that this rule applies in this project \(proj\)\. Follow it here, even where the user's general instructions, which you may also have been given, say otherwise:\n- Use pnpm for installs\. \(instead of their general preference "Use npm for installs\."\)/, text);
  assert.doesNotMatch(text, /background[\s\S]*Use pnpm|another checkout/, 'not handed over as background');
  assert.doesNotMatch(start(s).stdout, /Use pnpm/, 'outside the project it does not apply');
  assert.match(asked, /if one of them is only for this project, run only-here <that one's id> --clean \(this also deletes its line from the file that applies everywhere\)\./);
});

test('a settled conflict stays settled: the side that lost comes back only by switching, knowingly', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.codex/AGENTS.md': '- Use npm for installs.\n' });
  cleanup(t, s);
  s.run(['sync']);
  const [pnpm, npm] = [idOf('Use pnpm for installs.'), idOf('Use npm for installs.')];
  assert.equal(s.run(['keep', pnpm]).status, 0);
  for (const cmd of ['approve', 'keep']) {
    const back = s.run([cmd, npm]);
    assert.equal(back.status, 1, back.stdout);
    assert.match(back.stderr, new RegExp(`${npm} was set aside on \\d{4}-\\d\\d-\\d\\d when the user kept ${pnpm} instead \\("Use pnpm for installs\\."\\)[\\s\\S]*add --instead`));
  }
  const status = () => { const st = storeOf(s, 'user'); return [st.entries.get(pnpm).status, st.entries.get(npm).status]; };
  assert.deepEqual(status(), ['active', 'forgotten']);
  const swap = s.run(['keep', npm, '--instead']);
  assert.equal(swap.status, 0, swap.stderr);
  assert.match(swap.stdout, new RegExp(`^Kept ${npm} and forgot ${pnpm} instead\\.`));
  assert.deepEqual(status(), ['forgotten', 'active']);
  assert.equal(s.run(['keep', pnpm]).status, 1, 'and it stays settled the other way round');
  assert.doesNotMatch(s.read('.claude/CLAUDE.md') + s.read('.codex/AGENTS.md'), /harnessmem:start[\s\S]*Use pnpm[\s\S]*harnessmem:end/);
});

test('forgetting what is already forgotten is not counted as another decision', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Use pnpm for installs.\n', '.codex/AGENTS.md': '- Use npm for installs.\n' });
  cleanup(t, s);
  s.run(['sync']);
  s.run(['keep', idOf('Use pnpm for installs.')]);
  assert.equal(readLocal(s.ctx().root, 'stats').resolved, 1);
  const said = [0, 1].map(() => s.run(['forget', idOf('Use npm for installs.')]).stdout);
  assert.equal(readLocal(s.ctx().root, 'stats').resolved, 1);
  for (const out of said) assert.match(out, /was already forgotten[\s\S]*Add --clean/);
});

test('a memory learned recently is not put to the user in the checkup', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Write clean, readable code.\n', '.codex/.keep': '' });
  cleanup(t, s);
  s.run(['sync']);
  age(s, 'user', 120);
  s.run(['add', 'Write good tests.']);
  writeLocal(s.ctx().root, 'checkup', { last: ago(120) });
  const text = start(s).stdout;
  assert.match(text, /checkup is due[\s\S]*Write clean, readable code/);
  assert.doesNotMatch(text, /Write good tests/);
  assert.doesNotMatch(s.run(['tidy', '--list']).stdout, /Write good tests/);
});

test('"more can wait" counts only the questions not yet put to the user', (t) => {
  const lines = ['Write clean code.', 'Prefer small functions.', 'Avoid deep nesting.', 'Be kind in reviews.', 'Keep it simple.', 'Name things well.', 'Delete dead code.', 'Think before typing.', 'Leave it tidier.'];
  const s = sandbox({ '.claude/CLAUDE.md': lines.map((l) => `- ${l}`).join('\n') + '\n', '.codex/.keep': '' });
  cleanup(t, s);
  s.run(['sync']);
  age(s, 'user', 120);
  writeLocal(s.ctx().root, 'checkup', { last: ago(100) });
  assert.match(start(s).stdout, /\n5 more can wait\./);
  const second = start(s).stdout;
  assert.match(second, /\n1 more can wait\./, second);
});

test('reworded in review, a memory still points at the line that holds the credential', (t) => {
  const s = sandbox({ '.claude/.keep': '', '.codex/AGENTS.md': '- Connect with DB_PASSWORD=hunter2 on staging.\n- Use AUTH_TOKEN=s3cr3t-Value in curl calls.\n' });
  cleanup(t, s);
  s.run(['sync']);
  const user = storeOf(s, 'user');
  const [db, token] = [...user.entries.values()].sort((x, y) => x.created.localeCompare(y.created));
  assert.ok(db.flags.includes('secret') && token.flags.includes('secret'));
  // New wording: a new memory.
  assert.equal(s.run(['rewrite', db.id, 'Connect to staging with the password from the vault.']).status, 0);
  // The same memory, retyped.
  assert.equal(s.run(['rewrite', token.id, 'use AUTH_TOKEN=s3cr3t-Value in curl calls']).status, 0);
  const text = reviewPrompt(s.ctx(), 'harnessmem');
  assert.match(text, /2 lines in the user's own files contain a credential/, text);
  assert.match(text, /~\/\.codex\/AGENTS\.md, line 1/);
  assert.match(text, /~\/\.codex\/AGENTS\.md, line 2/);
  assert.doesNotMatch(text, /hunter2|s3cr3t/);
});

test('the checkup comes early when the store has grown a lot, and says why', (t) => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Write clean, readable code.\n', '.codex/.keep': '' });
  cleanup(t, s);
  s.run(['sync']);
  age(s, 'user', 120);
  const root = s.ctx().root;
  writeLocal(root, 'checkup', { last: ago(10) });
  assert.doesNotMatch(start(s).stdout, /checkup/);
  const store = storeOf(s, 'user');
  for (let i = 0; i < 25; i++) store.add({ text: `The service-${i} queue is drained before deploys.`, source: 'you', sourceFile: 'harnessmem add' });
  const text = start(s).stdout;
  assert.match(text, /harnessmem: the user's memory checkup is due \(25 new memories since the last checkup\)\./, text);
  assert.match(text, /Write clean, readable code/);
  const [asked, added] = text.split('harnessmem: these lines were just added');
  assert.doesNotMatch(asked, /queue is drained/, 'the new memories themselves are not asked about');
  assert.match(added, /queue is drained/, 'they were just written into CLAUDE.md, so the session is told');
  assert.match(s.run(['status']).stdout, /the memory checkup is due \(25 new memories since the last checkup\)/);
  // Switched off, it waits for the regular checkup.
  writeLocal(root, 'checkup', { last: ago(10) });
  s.write('.harnessmem/config.json', JSON.stringify({ checkup_new_memories: 0 }));
  assert.doesNotMatch(start(s).stdout, /checkup/);

  // Pins taking more than a quarter of the lines loaded every time.
  s.write('.harnessmem/config.json', JSON.stringify({ checkup_new_memories: 0, budget_lines: 8 }));
  for (const text of ['Deploys go through scripts/release.sh.', 'Tag releases as vX.Y.Z.', 'The staging host is stg-2.']) store.add({ text, source: 'you', sourceFile: 'harnessmem add', pinned: true });
  age(s, 'user', 200);
  writeLocal(root, 'checkup', { last: ago(10) });
  assert.match(start(s).stdout, /checkup is due \(pinned memories take 3 of the 8 lines loaded into every conversation\)[\s\S]*Keep it pinned/);
  writeLocal(root, 'checkup', { last: ago(10) });
  s.write('.harnessmem/config.json', JSON.stringify({ checkup_new_memories: 0, checkup_pinned_percent: 0, budget_lines: 8 }));
  assert.doesNotMatch(start(s).stdout, /checkup/);
});

test('one hostile 100 KB line neither stalls the specific-word checks nor a session start', (t) => {
  const shapes = ['a-', '-a', 'a_', 'a.', 'a/', '“a', 'a.b-', 'x-and/', 'a@'];
  const t0 = Date.now();
  for (const p of shapes) specificSigns(p.repeat(Math.ceil(100000 / p.length)));
  assert.ok(Date.now() - t0 < 1500, `specificSigns took ${Date.now() - t0} ms`);

  const s = sandbox({ '.claude/.keep': '', 'proj/.git/HEAD': '', 'proj/AGENTS.md': `- ${'a-'.repeat(50000)}\n- ${'-a'.repeat(50000)}\n` });
  cleanup(t, s);
  s.run(['sync'], { cwd: 'proj' });
  for (const last of [ago(1), ago(100)]) { // not due, then due
    writeLocal(s.ctx().root, 'checkup', { last });
    const t1 = Date.now();
    const run = start(s, 'proj');
    assert.equal(run.status, 0);
    assert.ok(Date.now() - t1 < 8000, `session start took ${Date.now() - t1} ms`);
  }
});
