// The tidy pass and the loading order: what only you know is loaded first, general advice a current
// model may already follow goes last, and a person can set it to on demand, forget it or keep it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { sandbox } from './helpers.js';
import { specificSigns, isSpecific, datedSigns } from '../src/specific.js';
import { selectForBudget } from '../src/flags.js';
import { syncAll } from '../src/sync.js';
import { Store } from '../src/store.js';
import { briefing } from '../src/brief.js';
import { callTool } from '../src/mcp.js';
import { slug } from '../src/adapters.js';
import { DEFAULTS, readLocal, writeLocal } from '../src/config.js';
import { checkupItems, checkupState, checkupPrompt, walkTidy, harnessModels, modelChanges, noteModels, tidyNotice, confirmWait } from '../src/tidy.js';
import { startText } from '../src/start.js';

const tidyCandidates = (ctx) => checkupItems(ctx).filter((i) => i.kind === 'general');

const GENERAL = [
  'Write clean, readable code.',
  'Always add error handling.',
  'Prefer small functions.',
  'Be concise.',
  'Comment why, not what.',
  'Do not use emojis in commit messages.',
  'Use and/or sparingly in docs.',
  'Spell out i.e. and e.g. in prose.',
];
const SPECIFIC = {
  'Always use pnpm, never npm.': 'tool',
  'Branch off main.': 'tool',
  'Write new services in Go.': 'name',
  'I prefer tabs.': 'yours',
  'We squash merge.': 'yours',
  'Ask before deleting files.': 'asks',
  'The API lives in services/api.': 'path',
  'Copy .env.example before running anything.': 'path',
  'Keep functions under 50 lines.': 'number',
  'Run `make check` before pushing.': 'code',
  'Name database columns in snake_case.': 'identifier',
  'Deploy with --prod only from a tag.': 'flag',
  'Say "done" only when the tests pass.': 'quoted',
  'Error pages link to status.example.com.': 'link',
};

test('general advice is told apart from what names something only you would know', () => {
  for (const text of GENERAL) assert.equal(isSpecific(text), false, `${text} -> ${specificSigns(text).join(', ')}`);
  for (const [text, sign] of Object.entries(SPECIFIC)) assert.ok(specificSigns(text).includes(sign), `${text} should show "${sign}", got ${specificSigns(text).join(', ') || 'nothing'}`);
});

test('the loading order puts the specific before general advice, and never loads what is on demand', () => {
  const at = (d) => `2026-0${d}-01T00:00:00.000Z`;
  const general = { id: 'g', text: 'Write clean, readable code.', created: at(9), kind: '' }; // newest, so it would win on recency alone
  const specific = { id: 's', text: 'Always use pnpm, never npm.', created: at(1), kind: '' };
  assert.deepEqual(selectForBudget([general, specific], 1, {}).loaded.map((e) => e.id), ['s']);
  // Being looked up a lot still counts, but after the question of whether it is specific at all.
  assert.deepEqual(selectForBudget([general, specific], 1, { g: 50 }).loaded.map((e) => e.id), ['s']);
  const shelved = { ...specific, id: 'o', on_demand: true };
  const pick = selectForBudget([general, shelved], Infinity, {});
  assert.deepEqual(pick.loaded.map((e) => e.id), ['g'], 'on demand is never loaded, however much room there is');
  assert.deepEqual(pick.onDemand.map((e) => e.id), ['o']);
  assert.deepEqual(selectForBudget([{ ...general, pinned: true }, specific], 1, {}).loaded.map((e) => e.id), ['g'], 'pinned still goes first');
});

test('the default budget is 40 lines per harness', () => {
  assert.equal(DEFAULTS.budget_lines, 40);
  const lines = Array.from({ length: 50 }, (_, i) => `- Fact number ${i + 1} about this setup.`).join('\n');
  const s = sandbox({ '.claude/CLAUDE.md': `${lines}\n`, '.codex/AGENTS.md': '# Codex\n' });
  assert.equal(s.run(['sync']).status, 0);
  const status = s.run(['status']).stdout;
  assert.match(status, /budget: 40 lines per harness/);
  assert.match(status, /\.codex\/AGENTS\.md\s+40 lines loaded, 10 over the budget/);
});

/** Make every memory stored for the user look learned long ago: one learned within a checkup period is not asked about. */
function ageAll(s, days = 100) {
  const store = new Store(s.ctx().scopes[0].storeDir);
  for (const e of store.entries.values()) { e.created = new Date(Date.parse(e.created) - days * 86400e3).toISOString(); store.save(e); } // the same order as before
}

const tidyable = (files = {}) => { const s = rawTidyable(files); s.run(['sync']); ageAll(s); return s; };
// These are about the checkup's other questions, so "still true?" (which would also ask about the two
// specific lines here, 100 days old) is switched off; it has its own tests further down.
const rawTidyable = (files) => sandbox({ '.harnessmem/config.json': JSON.stringify({ checkup_still_true: 0 }), ...files,
  '.claude/CLAUDE.md': [
    '- Write clean, readable code.',
    '- Prefer small functions.',
    '- Be kind in code review comments.',
    '- Avoid deep nesting.',
    '- Always use pnpm, never npm.',
    '- Ask before deleting files.',
  ].join('\n') + '\n',
  '.codex/AGENTS.md': '# Codex\n',
});
const idOf = (ctx, text) => [...new Store(ctx.scopes[0].storeDir).entries.values()].find((e) => e.text === text).id;
const entry = (ctx, id) => new Store(ctx.scopes[0].storeDir).entries.get(id);

test('tidy suggests only general advice that nobody pinned, corrected, kept or looked up lately', () => {
  const s = tidyable();
  s.run(['sync']);
  s.run(['add', '--pin', 'Comment why, not what.']);
  s.run(['add', '--correction', 'Be concise.']);
  const ctx = s.ctx();
  const texts = () => tidyCandidates(s.ctx()).map((c) => c.entry.text);
  assert.deepEqual(texts(), ['Write clean, readable code.', 'Prefer small functions.', 'Be kind in code review comments.', 'Avoid deep nesting.'], 'oldest first, specific ones left out');
  // Looked up through the memory server within 30 days: still in use.
  writeLocal(ctx.root, 'lookups', { [idOf(ctx, 'Prefer small functions.')]: new Date().toISOString() });
  assert.ok(!texts().includes('Prefer small functions.'));
  writeLocal(ctx.root, 'lookups', { [idOf(ctx, 'Prefer small functions.')]: new Date(Date.now() - 40 * 86400e3).toISOString() });
  assert.ok(texts().includes('Prefer small functions.'), 'a lookup more than 30 days ago does not count');
  // Kept by a person within 90 days.
  assert.equal(s.run(['load', idOf(ctx, 'Avoid deep nesting.')]).status, 0);
  assert.ok(!texts().includes('Avoid deep nesting.'));
});

test('the tidy walk: on demand (and its line deleted), keep, pin, forget, a few at a time', async () => {
  const s = tidyable();
  s.run(['sync']);
  const ctx = s.ctx();
  const ids = ['Write clean, readable code.', 'Prefer small functions.', 'Be kind in code review comments.', 'Avoid deep nesting.'].map((t) => idOf(ctx, t));
  const answers = ['o', 'y', 'k', 'p', 'f', 'n'];
  const asked = [];
  const printed = [];
  const done = await walkTidy(ctx, { ask: async (q) => { asked.push(q); return answers.shift() ?? 'q'; }, print: (l) => printed.push(l) });
  assert.deepEqual({ ...done, scopes: [...done.scopes] }, { kept: 1, onDemand: 1, pinned: 1, unpinned: 0, loaded: 0, reworded: 0, forgotten: 1, scopes: ['user'] });
  assert.match(printed.join('\n'), /Memory checkup: 4 memories may no longer earn their place\.\n  4  read like general advice/);
  assert.match(asked[1], /It is still written in ~\/\.claude\/CLAUDE\.md, line 1:[\s\S]*Agents that read that file still load it every session\. Delete it there too\? \[y\/N\]/);

  const claude = s.read('.claude/CLAUDE.md');
  assert.doesNotMatch(claude, /Write clean, readable code/, 'the line was deleted from the file it came from');
  assert.match(claude, /Avoid deep nesting/, 'forgotten, but its line was kept when asked not to delete it');
  assert.equal(entry(ctx, ids[0]).on_demand, true);
  assert.ok(entry(ctx, ids[1]).confirmed);
  assert.equal(entry(ctx, ids[2]).pinned, true);
  assert.equal(entry(ctx, ids[3]).status, 'forgotten');

  // A memory set to on demand stays when its line is gone: it is searchable, listed in INDEX.md, and not loaded.
  syncAll(s.ctx());
  assert.equal(entry(s.ctx(), ids[0]).status, 'active');
  assert.match(s.read('.harnessmem/user/INDEX.md'), /Write clean, readable code/);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /harnessmem:start/, 'setting a line aside leaves its file shorter, with no block added just to point at it');
  const codex = s.read('.codex/AGENTS.md');
  assert.doesNotMatch(codex, /Write clean, readable code/);
  assert.match(codex, /1 more memory is not loaded here/, 'a block that is there anyway still points to it');
  assert.match(codex, /Be kind in code review comments/);
  assert.match(await callTool(s.ctx(), 'memory_search', { query: 'clean readable' }), /Write clean, readable code/);
  assert.deepEqual(checkupItems(s.ctx()), [], 'nothing is asked about twice');
});

test('the tidy walk asks before each further batch, and quits when told', async () => {
  const lines = ['Write clean code.', 'Prefer small functions.', 'Avoid deep nesting.', 'Be kind in reviews.', 'Keep it simple.', 'Name things well.', 'Delete dead code.'];
  const s = sandbox({ '.claude/CLAUDE.md': lines.map((l) => `- ${l}`).join('\n') + '\n', '.codex/AGENTS.md': '' });
  s.run(['sync']);
  ageAll(s);
  const asked = [];
  const answers = ['s', 's', 's', 's', 's', 'n'];
  const done = await walkTidy(s.ctx(), { ask: async (q) => { asked.push(q); return answers.shift() ?? 'q'; }, print: () => {} });
  assert.equal(asked.length, 6);
  assert.match(asked[5], /2 more\. Keep going\? \[Y\/n\]/);
  assert.equal(done.scopes.size, 0, 'skipping changes nothing');
  const quit = await walkTidy(s.ctx(), { ask: async () => 'q', print: () => {} });
  assert.equal(quit.onDemand + quit.kept + quit.pinned + quit.forgotten, 0);
});

test('on-demand and load from the command line, with --clean for the source line', () => {
  const s = tidyable();
  s.run(['sync']);
  const id = idOf(s.ctx(), 'Prefer small functions.');
  const off = s.run(['on-demand', id]);
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /On demand: Prefer small functions\./);
  assert.match(off.stdout, /still written in ~\/\.claude\/CLAUDE\.md, line 2, so agents that read that file load it every session\. Add --clean/);
  assert.doesNotMatch(s.read('.codex/AGENTS.md'), /Prefer small functions/);
  assert.match(s.run(['list']).stdout, /Prefer small functions\.\n.*on demand/);
  const on = s.run(['load', id]);
  assert.match(on.stdout, /Loaded again when it fits the budget: Prefer small functions\./);
  assert.match(s.read('.codex/AGENTS.md'), /Prefer small functions/);
  // Pinning takes it off on demand; setting it on demand takes the pin off.
  s.run(['on-demand', id]);
  s.run(['pin', id]);
  assert.deepEqual([entry(s.ctx(), id).pinned, entry(s.ctx(), id).on_demand], [true, false]);
  const clean = s.run(['on-demand', id, '--clean']);
  assert.match(clean.stdout, /Deleted ~\/\.claude\/CLAUDE\.md, line 2\./);
  assert.deepEqual([entry(s.ctx(), id).pinned, entry(s.ctx(), id).on_demand], [false, true]);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /Prefer small functions/);
  s.run(['sync']);
  assert.equal(entry(s.ctx(), id).status, 'active', 'not withdrawn when its line is deleted');
  assert.match(s.run(['on-demand', 'ffffffff']).stderr, /no memory matches id "ffffffff"/);
});

test('tidy run by an agent hands it the questions and the commands; --list is the plain list', () => {
  const s = tidyable();
  s.run(['sync']);
  const asked = s.run(['tidy']);
  assert.equal(asked.status, 0);
  const out = asked.stdout;
  const id = idOf(s.ctx(), 'Write clean, readable code.');
  assert.match(out, /^Memory checkup: 4 memories may no longer earn their place \(4 general advice\)\./);
  assert.match(out, /question prompt[\s\S]*Do not choose for them\.\nRecord each answer by running: harnessmem <action> <id>/);
  assert.ok(out.includes([
    '1. Reads like general advice a current model may already follow, and loaded every time: "Write clean, readable code." (from Claude Code, ~/.claude/CLAUDE.md, ',
  ].join('')), out);
  assert.ok(out.includes([
    `   Keep loading it: keep ${id}`,
    `   Load it only on demand, and delete it from ~/.claude/CLAUDE.md, line 1: on-demand ${id} --clean`,
    `   Forget it, and delete it from ~/.claude/CLAUDE.md, line 1: forget ${id} --clean`,
  ].join('\n')), out);
  assert.doesNotMatch(out, /pnpm|Ask before deleting/);
  assert.match(out, /If the user wants to stop here until the next checkup: harnessmem tidy --done/);
  // The agent records each answer with the command it was given; what is answered is not asked again.
  assert.match(s.run(['keep', id]).stdout, new RegExp(`Confirmed ${id}`));
  const prefer = idOf(s.ctx(), 'Prefer small functions.');
  s.run(['on-demand', prefer, '--clean']);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /Prefer small functions/);
  assert.doesNotMatch(s.run(['tidy']).stdout, /Write clean|Prefer small/);
  // --list is the plain list, for a person.
  const list = s.run(['tidy', '--list']).stdout;
  assert.match(list, /^Read like general advice a current model may already follow\n/);
  assert.match(list, /Be kind in code review comments\.\n\s+all projects; Claude Code, ~\/\.claude\/CLAUDE\.md, \d{4}-\d\d-\d\d/);
  assert.match(list, /2 memories may no longer earn their place \(2 general advice\)\./);
  assert.match(s.run(['status']).stdout, /2 memories look like general advice a current model may already follow: harnessmem tidy/);
  for (const t of ['Be kind in code review comments.', 'Avoid deep nesting.']) s.run(['keep', idOf(s.ctx(), t)]);
  assert.doesNotMatch(s.run(['status']).stdout, /general advice/);
  assert.match(s.run(['tidy']).stdout, /^Nothing to look at/);
});

test('a change of model is noticed from the harness settings, and the user is asked through the agent once', () => {
  const s = tidyable();
  s.write('.claude/settings.json', JSON.stringify({ model: 'model-a' }));
  s.write('.codex/config.toml', 'model = "codex-1"\napproval_policy = "never"\n\n[profiles.fast]\nmodel = "codex-mini"\n');
  s.write('.gemini/settings.json', JSON.stringify({ model: { name: 'gem-2' } }));
  assert.deepEqual(harnessModels(s.ctx()), { 'claude-code': 'model-a', codex: 'codex-1', gemini: 'gem-2' }, 'a profile\'s model is not the default one');
  // The end-of-session hook records a model seen for the first time.
  s.run(['hook', 'end-run'], { input: '{}' });
  assert.equal(readLocal(s.ctx().root, 'models')['claude-code'], 'model-a');
  s.write('.claude/settings.json', JSON.stringify({ model: 'model-b' }));
  assert.deepEqual(modelChanges(s.ctx()), [{ harness: 'claude-code', from: 'model-a', to: 'model-b' }]);
  // Neither a hook nor a sync without a person records the change, so it is still there to be told.
  s.run(['hook', 'end-run'], { input: '{}' });
  s.run(['sync']);
  assert.equal(readLocal(s.ctx().root, 'models')['claude-code'], 'model-a');
  assert.match(s.run(['status']).stdout, /Claude Code now uses model-b \(it was model-a\)\. 4 memories look like general advice/);
  // The next session start puts the general advice to the user, though the checkup itself is not due yet.
  const start = () => s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) }).stdout;
  assert.match(start(), /harnessmem: Claude Code now uses model-b \(it was model-a\), so some of what the user's agents are told may now go without saying\. 4 memories may no longer earn their place \(4 general advice\)/);
  assert.deepEqual(modelChanges(s.ctx()), [], 'told once');
  assert.doesNotMatch(start(), /may no longer earn/);
  noteModels(s.ctx(), { seen: true });
  assert.equal(tidyNotice([{ harness: 'codex', from: 'a', to: 'b' }], 0), '', 'with nothing to tidy there is nothing to say');
  assert.equal(tidyNotice([], 1), '1 memory looks like general advice a current model may already follow: harnessmem tidy');
});

test('a memory search records when each memory was last looked up', async () => {
  const s = tidyable();
  s.run(['sync']);
  const before = Date.now();
  assert.match(await callTool(s.ctx(), 'memory_search', { query: 'nesting' }), /Avoid deep nesting/);
  const at = readLocal(s.ctx().root, 'lookups')[idOf(s.ctx(), 'Avoid deep nesting.')];
  assert.ok(Date.parse(at) >= before - 1000, at);
  assert.ok(!tidyCandidates(s.ctx()).some((c) => c.entry.text === 'Avoid deep nesting.'));
});

test('the session briefing leaves out notes set to on demand and counts them as searchable', () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const mem = `.claude/projects/${slug(path.join(s.home, 'proj'))}/memory`;
  s.write(`${mem}/feedback_tests.md`, '---\ntype: feedback\n---\nRun the integration suite with `make it` before a release.\n');
  s.write(`${mem}/feedback_style.md`, '---\ntype: feedback\n---\nKeep explanations short and plain.\n');
  const ctx = s.ctx('proj', false);
  const reports = syncAll(ctx);
  assert.match(briefing(ctx, reports, 'codex'), /Keep explanations short and plain/);
  const store = new Store(ctx.scopes[1].storeDir);
  const style = [...store.entries.values()].find((e) => /short and plain/.test(e.text));
  style.on_demand = true;
  store.save(style);
  const text = briefing(ctx, syncAll(ctx), 'codex');
  assert.doesNotMatch(text, /short and plain/);
  assert.match(text, /make it/);
  assert.match(text, /1 more: search .*INDEX\.md for the topic\./);
});

const DAY = 86400e3;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
/** Make a stored memory look as if it was learned `days` ago and never confirmed since. */
const age = (ctx, text, days, fields = {}) => {
  const store = new Store(ctx.scopes[0].storeDir);
  const e = [...store.entries.values()].find((x) => x.text === text);
  Object.assign(e, { created: ago(days), confirmed: '' }, fields);
  store.save(e);
  return e.id;
};

const crowded = () => {
  // "Still true?" is off here too: pnpm, loaded and 140 days old, would be asked about, and that has its own tests.
  const s = sandbox({ '.claude/CLAUDE.md': '- Always use pnpm, never npm.\n', '.codex/AGENTS.md': '# Codex\n', '.harnessmem/config.json': JSON.stringify({ budget_lines: 1, checkup_still_true: 0 }) });
  s.run(['sync']);
  s.run(['add', '--pin', 'Deploys go through scripts/release.sh.']);
  s.run(['add', 'The staging database is called rag-staging.']);
  s.run(['add', 'Run the e2e suite with PW_HEADLESS=1 set.']);
  s.run(['add', 'Lint with biome before committing.']);
  s.run(['on-demand', idOf(s.ctx(), 'Lint with biome before committing.')]);
  const ctx = s.ctx();
  age(ctx, 'Always use pnpm, never npm.', 140); // old, and loaded by Claude Code from its own file every session
  const ids = {
    pin: age(ctx, 'Deploys go through scripts/release.sh.', 120),
    staging: age(ctx, 'The staging database is called rag-staging.', 130),
    e2e: age(ctx, 'Run the e2e suite with PW_HEADLESS=1 set.', 125),
    biome: age(ctx, 'Lint with biome before committing.', 120),
  };
  return { s, ids };
};
const items = (s) => checkupItems(s.ctx(), { reports: syncAll(s.ctx(), { dryRun: true, offline: true }) }).map((i) => [i.kind, i.entry.text]);

test('the checkup asks about pins and about memories no agent loads or looks up, once they are old enough', () => {
  const { s, ids } = crowded();
  assert.deepEqual(items(s), [
    ['pinned', 'Deploys go through scripts/release.sh.'],
    ['unused', 'The staging database is called rag-staging.'],
    ['unused', 'Run the e2e suite with PW_HEADLESS=1 set.'],
    ['unused', 'Lint with biome before committing.'],
  ], 'pnpm is loaded by Claude Code from its own file, so it is in use');
  const ctx = s.ctx();
  writeLocal(ctx.root, 'lookups', { [ids.e2e]: ago(10) });
  age(ctx, 'Deploys go through scripts/release.sh.', 120, { confirmed: ago(10) });
  assert.deepEqual(items(s).map(([, t]) => t), ['The staging database is called rag-staging.', 'Lint with biome before committing.'], 'looked up, or confirmed, within the period');
  // A memory learned recently is not asked about, used or not.
  age(ctx, 'The staging database is called rag-staging.', 5);
  assert.deepEqual(items(s).map(([, t]) => t), ['Lint with biome before committing.']);
});

test('the checkup walk: unpin, forget, keep, and load again what was on demand', async () => {
  const { s, ids } = crowded();
  writeLocal(s.ctx().root, 'checkup', { last: ago(100) });
  const reports = syncAll(s.ctx(), { dryRun: true, offline: true });
  const answers = ['u', 'f', 'k', 'l'];
  const printed = [];
  const done = await walkTidy(s.ctx(), { ask: async () => answers.shift() ?? 'q', print: (l) => printed.push(l) }, new Date(), { reports });
  assert.deepEqual({ ...done, scopes: [...done.scopes] }, { kept: 1, onDemand: 0, pinned: 0, unpinned: 1, loaded: 1, reworded: 0, forgotten: 1, scopes: ['user'] });
  const out = printed.join('\n');
  assert.match(out, /1  pinned, so loaded into every conversation whatever the budget\n  3  loaded by none of your agents, and not looked up in 90 days/);
  assert.match(out, /1 of 4\. Pinned, so loaded into every conversation whatever the budget, all projects:/);
  assert.match(out, /4 of 4\. Kept on demand, and not looked up in 90 days, all projects:/);
  const ctx = s.ctx();
  assert.deepEqual([entry(ctx, ids.pin).pinned, entry(ctx, ids.staging).status, entry(ctx, ids.biome).on_demand], [false, 'forgotten', false]);
  assert.ok(entry(ctx, ids.e2e).confirmed);
  assert.ok(Date.now() - Date.parse(readLocal(ctx.root, 'checkup').last) < 60e3, 'the checkup is recorded as done');
  assert.deepEqual(items(s), [], 'everything decided stays decided for a period');
});

test('the checkup comes due after 90 days: status says so, and the agent asks the user at session start', () => {
  const s = tidyable();
  s.run(['sync']);
  const ctx = s.ctx();
  assert.ok(readLocal(ctx.root, 'checkup').last, 'the first sync starts the clock');
  assert.doesNotMatch(s.run(['status']).stdout, /checkup/, 'not due yet');
  writeLocal(ctx.root, 'checkup', { last: ago(100) });
  const status = s.run(['status']).stdout;
  assert.match(status, /Needs attention[\s\S]*the memory checkup is due \(the last was 100 days ago\): 4 general advice: harnessmem tidy/);
  assert.doesNotMatch(status, /4 memories look like general advice/, 'said once, not twice');

  const start = () => s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) }).stdout;
  const first = start();
  assert.match(first, /the user's memory checkup is due \(the last was 100 days ago\)\. 4 memories may no longer earn their place \(4 general advice\)/);
  assert.match(first, /AskUserQuestion/);
  assert.match(first, /Record each answer by running: .*<action> <id>/);
  assert.match(first, /Write clean, readable code\..*Keep loading it: keep [0-9a-f]{8}/s);
  assert.doesNotMatch(first, /more can wait/);
  assert.doesNotMatch(start(), /checkup is due/, 'each memory is put to the user at most once a fortnight');
  const saved = readLocal(ctx.root, 'checkup');
  writeLocal(ctx.root, 'checkup', { ...saved, asked: Object.fromEntries(Object.keys(saved.asked).map((id) => [id, ago(15)])) });
  assert.match(start(), /checkup is due/, 'and again after that, while unanswered');
  // A preview shows it whenever it is due and records nothing.
  const before = readLocal(ctx.root, 'checkup');
  assert.match(startText(s.ctx(), syncAll(s.ctx(), { dryRun: true }), 'codex', { preview: true }).checkup, /checkup is due/);
  assert.deepEqual(readLocal(ctx.root, 'checkup'), before);
  // Answering every question through the agent is the checkup: the next session start records it as done.
  for (const t of ['Write clean, readable code.', 'Prefer small functions.', 'Be kind in code review comments.', 'Avoid deep nesting.']) s.run(['keep', idOf(s.ctx(), t)]);
  assert.doesNotMatch(start(), /checkup/);
  assert.ok(Date.now() - Date.parse(readLocal(ctx.root, 'checkup').last) < 60e3);
  assert.doesNotMatch(s.run(['status']).stdout, /checkup is due/);
});

test('a session start asks four at a time; the rest come from tidy, and tidy --done ends the checkup', () => {
  const lines = ['Write clean code.', 'Prefer small functions.', 'Avoid deep nesting.', 'Be kind in reviews.', 'Keep it simple.', 'Name things well.', 'Delete dead code.'];
  const s = sandbox({ '.claude/CLAUDE.md': lines.map((l) => `- ${l}`).join('\n') + '\n', '.codex/AGENTS.md': '' });
  s.run(['sync']);
  ageAll(s);
  writeLocal(s.ctx().root, 'checkup', { last: ago(100) });
  const first = s.run(['hook', 'start', '--format', 'codex'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) }).stdout;
  assert.match(first, /request_user_input/);
  assert.match(first, /4\. Reads like general advice/);
  assert.doesNotMatch(first, /5\. Reads like general advice/);
  assert.match(first, /3 more can wait\. If the user wants to go on, run `[^`]*tidy` for the next questions; if they want no more until the next checkup, run `[^`]*tidy --done`\./);
  assert.match(s.run(['tidy']).stdout, /7\. Reads like general advice/, 'tidy hands over the rest');
  assert.match(s.run(['tidy', '--done']).stdout, /^Checkup done\. The next one is in 90 days\./);
  assert.equal(checkupState(s.ctx(), checkupItems(s.ctx())).due, false);
});

test('checkup_days 0 switches the reminder off, and tidy still works', () => {
  const s = tidyable();
  s.write('.harnessmem/config.json', JSON.stringify({ checkup_days: 0 }));
  s.run(['sync']);
  writeLocal(s.ctx().root, 'checkup', { last: ago(400) });
  assert.doesNotMatch(s.run(['status']).stdout, /checkup is due/);
  assert.equal(checkupPrompt(s.ctx(), syncAll(s.ctx(), { dryRun: true }), 'harnessmem'), '');
  assert.match(s.run(['tidy']).stdout, /4 general advice/);
});

test('memories over the budget and memories you set to on demand are named apart, in the block, sync and status', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `- Fact number ${i + 1} about this setup.`).join('\n');
  const s = sandbox({ '.claude/CLAUDE.md': `${lines}\n`, '.codex/AGENTS.md': '# Codex\n' });
  s.write('.harnessmem/config.json', '{ "budget_lines": 9 }');
  s.run(['sync']);
  s.run(['on-demand', idOf(s.ctx(), 'Fact number 1 about this setup.')]);
  s.write('.harnessmem/config.json', '{ "budget_lines": 8 }');
  const sync = s.run(['sync']).stdout;
  assert.match(sync, /~\/\.codex\/AGENTS\.md \(8 shared, 3 over the budget, 1 on demand, Codex\)/);
  const status = s.run(['status']).stdout;
  assert.match(status, /\.codex\/AGENTS\.md\s+8 lines loaded, 3 over the budget, 1 on demand/);
  // The block counts both together, without calling them on demand: that is a choice the user makes.
  const block = s.read('.codex/AGENTS.md');
  assert.match(block, /4 more memories are not loaded here: when a topic is not covered above, search `~\/\.harnessmem\/user\/INDEX\.md`/);
  assert.doesNotMatch(block, /on demand/);
});

// "Still true?": a memory that names something specific stays loaded, so harnessmem asks about it now and
// then. First after 30 days, then less and less often while it keeps proving true, and only a few in any
// 30 days, so the questions never arrive in a pile.
const STAGING = 'The staging database is called rag-staging for now.';
const settled = (config = null) => {
  const s = sandbox({
    '.claude/CLAUDE.md': [
      '- Always use pnpm, never npm.',
      `- ${STAGING}`,
      '- Deploys go through scripts/release.sh.',
      '- The API lives in services/api.',
      '- Run the e2e suite with PW_HEADLESS=1 set.',
      '- Write clean, readable code.',
    ].join('\n') + '\n',
    '.codex/AGENTS.md': '# Codex\n',
    ...(config ? { '.harnessmem/config.json': JSON.stringify(config) } : {}),
  });
  s.run(['sync']);
  const ctx = s.ctx();
  const ids = {
    pnpm: age(ctx, 'Always use pnpm, never npm.', 400),
    staging: age(ctx, STAGING, 200),
    deploy: age(ctx, 'Deploys go through scripts/release.sh.', 300),
    api: age(ctx, 'The API lives in services/api.', 250),
    e2e: age(ctx, 'Run the e2e suite with PW_HEADLESS=1 set.', 20),
    clean: age(ctx, 'Write clean, readable code.', 400),
  };
  return { s, ids };
};
const toConfirm = (s, opts = {}) => checkupItems(s.ctx(), { reports: syncAll(s.ctx(), { dryRun: true, offline: true }), ...opts }).filter((i) => i.kind === 'unconfirmed').map((i) => i.entry.text);
/** Move the open round of "still true?" questions, and when each was last put to the user, `days` into the past. */
const pastRound = (s, days) => {
  const saved = readLocal(s.ctx().root, 'checkup');
  writeLocal(s.ctx().root, 'checkup', { ...saved, truth: { ...saved.truth, at: ago(days) }, asked: Object.fromEntries(Object.keys(saved.asked || {}).map((id) => [id, ago(days)])) });
};
const startOf = (s) => s.run(['hook', 'start', '--format', 'claude'], { input: JSON.stringify({ cwd: s.home, source: 'startup' }) }).stdout;

test('wording that ties a memory to a moment is told apart from a standing rule', () => {
  for (const [text, sign] of Object.entries({
    [STAGING]: 'temporary',
    'We are currently migrating the tests to Vitest.': 'temporary',
    'Use the old billing API until the new one ships.': 'temporary',
    'The login page is not yet translated.': 'temporary',
    'Deploys are frozen from 2026-12-20.': 'date',
    'Pin Node to 20.11 in CI.': 'version',
    'Call the v2 endpoints.': 'version',
  })) assert.ok(datedSigns(text).includes(sign), `${text} should show "${sign}", got ${datedSigns(text).join(', ') || 'nothing'}`);
  for (const text of ['Always use pnpm, never npm.', 'The API lives in services/api.', 'Keep functions under 50 lines.', 'Ask before deleting files.', 'Run the e2e suite with PW_HEADLESS=1 set.']) {
    assert.deepEqual(datedSigns(text), [], text);
  }
});

test('"still true?" is asked about loaded memories 30 days old, a few at a time, the likeliest to have changed first', () => {
  const { s } = settled();
  assert.deepEqual([DEFAULTS.checkup_still_true_days, DEFAULTS.checkup_still_true], [30, 3]);
  assert.deepEqual(items(s), [
    ['general', 'Write clean, readable code.'],
    ['unconfirmed', STAGING],
    ['unconfirmed', 'Always use pnpm, never npm.'],
    ['unconfirmed', 'Deploys go through scripts/release.sh.'],
  ], 'last in line; worded as temporary first, then the most overdue; three at most; 20 days is not old enough');
  // A pin or on demand is asked about in its own way, or not at all.
  const ctx = s.ctx();
  age(ctx, 'Deploys go through scripts/release.sh.', 300, { on_demand: true });
  age(ctx, 'Always use pnpm, never npm.', 400, { pinned: true });
  assert.deepEqual(items(s).filter(([k]) => k !== 'general'), [['pinned', 'Always use pnpm, never npm.'], ['unconfirmed', STAGING], ['unconfirmed', 'The API lives in services/api.']]);
});

test('each confirmation makes a memory wait as long again as it has lasted, up to a year', () => {
  const { s } = settled({ checkup_still_true: 10 });
  const ctx = s.ctx();
  const day = 86400e3;
  const wait = (decidedAt) => confirmWait(ctx, 0, decidedAt * day); // learned on day 0, last decided about on this day
  assert.deepEqual([0, 30, 60, 120, 200, 500].map(wait), [30, 30, 60, 120, 200, 360], 'never confirmed: 30 days; then 30, 60, 120 … and a year at most');
  // Learned 100 days ago and confirmed at 55 days old, 45 days ago: it waits 55, so not yet.
  age(ctx, 'The API lives in services/api.', 100, { confirmed: ago(45) });
  assert.ok(!toConfirm(s).includes('The API lives in services/api.'));
  // Confirmed at 40 days old, 60 days ago: it waited its 40.
  age(ctx, 'The API lives in services/api.', 100, { confirmed: ago(60) });
  assert.ok(toConfirm(s).includes('The API lives in services/api.'));
  // Confirmed 100 days ago at 300 days old: a memory that has lasted is left alone for longer.
  age(ctx, 'Always use pnpm, never npm.', 400, { confirmed: ago(100) });
  assert.ok(!toConfirm(s).includes('Always use pnpm, never npm.'));
  // Any decision by a person counts as one, as it does for the rest of the checkup.
  const id = idOf(ctx, 'Deploys go through scripts/release.sh.');
  s.run(['keep', id]);
  assert.ok(!toConfirm(s).includes('Deploys go through scripts/release.sh.'));
  assert.ok(Date.now() - Date.parse(entry(s.ctx(), id).confirmed) < 60e3);
});

test('checkup_still_true sets how many are asked in a round, its days how soon, and 0 switches the question off', () => {
  const kinds = (s) => items(s).map(([k]) => k);
  assert.deepEqual(kinds(settled({ checkup_still_true: 1 }).s), ['general', 'unconfirmed']);
  assert.deepEqual(kinds(settled({ checkup_still_true: 0 }).s), ['general']);
  assert.deepEqual(kinds(settled({ checkup_still_true: 10 }).s), ['general', 'unconfirmed', 'unconfirmed', 'unconfirmed', 'unconfirmed']);
  assert.deepEqual(toConfirm(settled({ checkup_still_true_days: 350 }).s), ['Always use pnpm, never npm.']);
  assert.deepEqual(toConfirm(settled({ checkup_still_true_days: 0 }).s).length, 3, '0 days is read as the default; the switch is checkup_still_true');
  const bad = settled({ checkup_still_true: 'many', checkup_still_true_days: 'soon' }).s.run(['status']);
  assert.match(bad.stderr + bad.stdout, /"checkup_still_true" should be a number of memories, such as 3/);
  assert.match(bad.stderr + bad.stdout, /"checkup_still_true_days" should be a number of days, such as 30/);
});

test('an answered "still true?" question is not replaced by the next in line until the next round', () => {
  const { s, ids } = settled();
  const out = s.run(['tidy']).stdout; // an agent ran it: the questions are handed over, with the command for each answer
  assert.match(out, /^Memory checkup: 4 memories may no longer earn their place \(1 general advice, 3 to confirm\)\./);
  assert.ok(out.includes(`2. Still loaded, and not confirmed in 200 days: "${STAGING}" (from Claude Code, ~/.claude/CLAUDE.md, `), out);
  assert.ok(out.includes([
    `   Still true: keep ${ids.staging}`,
    `   It changed (ask them for the new wording), and delete it from ~/.claude/CLAUDE.md, line 2: rewrite ${ids.staging} "<their wording>" --clean`,
    `   No longer true: forget it, and delete it from ~/.claude/CLAUDE.md, line 2: forget ${ids.staging} --clean`,
  ].join('\n')), out);
  assert.doesNotMatch(out, /services\/api|PW_HEADLESS/, 'the fourth and the too-young one are not asked about');
  // Each answer is recorded with the command given, and what is left is only what was already asked.
  assert.match(s.run(['keep', ids.staging]).stdout, new RegExp(`Confirmed ${ids.staging}`));
  const changed = s.run(['rewrite', ids.deploy, 'Deploys go through scripts/ship.sh.', '--clean']);
  assert.equal(changed.status, 0, changed.stderr);
  assert.doesNotMatch(s.read('.claude/CLAUDE.md'), /release\.sh/, 'the old wording is gone from the file it came from');
  assert.match(s.read('.codex/AGENTS.md'), /Deploys go through scripts\/ship\.sh\./);
  assert.deepEqual(items(s), [['general', 'Write clean, readable code.'], ['unconfirmed', 'Always use pnpm, never npm.']], 'the API memory waits for the next round');
  assert.match(s.run(['tidy', '--list']).stdout, /Still loaded, and not confirmed in a while\n[0-9a-f]{8}  Always use pnpm, never npm\.[\s\S]*Still true: harnessmem keep <id> {3}It changed: harnessmem rewrite <id>/);
  s.run(['keep', ids.pnpm]);
  s.run(['keep', ids.clean]);
  assert.match(s.run(['tidy']).stdout, /^Nothing to look at/);
  // Finishing the checkup does not open the next round either: that comes 30 days after this one began.
  assert.deepEqual(items(s), []);
  pastRound(s, 29);
  assert.deepEqual(items(s), []);
  pastRound(s, 31);
  assert.deepEqual(items(s), [['unconfirmed', 'The API lives in services/api.']]);
});

test('one account\'s "still true?" questions do not use up another\'s', () => {
  const { s } = settled();
  const ctx = s.ctx();
  const asked = (spaces) => toConfirm(s, { spaces }).length;
  // Three were put to the user in a work account's sessions in this round.
  const saved = readLocal(ctx.root, 'checkup');
  writeLocal(ctx.root, 'checkup', { ...saved, truth: { at: ago(2), ids: { aaaaaaaa: 'work', bbbbbbbb: 'work', cccccccc: 'work' } } });
  assert.equal(asked(new Set(['main'])), 3, 'a personal session still has its own three');
  assert.equal(asked(new Set(['work'])), 0);
  assert.equal(asked(null), 0, 'a list over every account counts them all');
  // A round that is over counts for nothing.
  writeLocal(ctx.root, 'checkup', { ...saved, truth: { at: ago(31), ids: { aaaaaaaa: '', bbbbbbbb: '', cccccccc: '' } } });
  assert.equal(asked(null), 3);
});

test('the checkup walk for "still true?": confirm, reword (the old line deleted when agreed), forget', async () => {
  const { s, ids } = settled();
  const reports = syncAll(s.ctx(), { dryRun: true, offline: true });
  const answers = ['s', 'e', 'The staging database is called rag-stage.', 'y', 'k', 'f', 'n'];
  const asked = [];
  const printed = [];
  const done = await walkTidy(s.ctx(), { ask: async (q) => { asked.push(q); return answers.shift() ?? 'q'; }, print: (l) => printed.push(l) }, new Date(), { reports });
  assert.deepEqual({ ...done, scopes: [...done.scopes] }, { kept: 1, onDemand: 0, pinned: 0, unpinned: 0, loaded: 0, reworded: 1, forgotten: 1, scopes: ['user'] });
  const out = printed.join('\n');
  assert.match(out, /Memory checkup: 4 memories may no longer earn their place\.\n  1  read like general advice[^\n]*\n  3  still loaded, and not confirmed in a while/);
  assert.match(out, /2 of 4\. Still loaded, and not confirmed in 200 days, all projects:/);
  assert.match(asked[1], /\[k\] still true {2}\[e\] it changed {2}\[f\] no longer true, forget it {2}\[s\] skip {2}\[q\] quit/);
  assert.match(asked[2], /New wording: /);
  assert.match(asked[3], /It is still written in ~\/\.claude\/CLAUDE\.md, line 2:[\s\S]*Agents that read that file are still told the old wording\. Delete it there too\? \[y\/N\]/);
  assert.match(out, /Confirmed\. It is not asked about again for 360 days\./, 'pnpm has lasted 400 days, so it is left alone for the longest wait there is');
  const ctx = s.ctx();
  assert.equal(entry(ctx, ids.staging).status, 'forgotten');
  assert.equal(entry(ctx, idOf(ctx, 'The staging database is called rag-stage.')).status, 'active');
  assert.ok(Date.now() - Date.parse(entry(ctx, ids.pnpm).confirmed) < 60e3);
  assert.equal(entry(ctx, ids.deploy).status, 'forgotten');
  const claude = s.read('.claude/CLAUDE.md');
  assert.doesNotMatch(claude, /rag-staging/, 'the old wording was deleted from the file it came from');
  assert.match(claude, /scripts\/release\.sh/, 'a forgotten line is kept when asked not to delete it');
  syncAll(s.ctx());
  assert.match(s.read('.codex/AGENTS.md'), /The staging database is called rag-stage\./);
  assert.doesNotMatch(s.read('.codex/AGENTS.md'), /rag-staging|release\.sh/);
  assert.ok(!toConfirm(s).includes('The staging database is called rag-stage.'), 'the new wording is new: it is not asked about for 30 days');
  // An empty new wording changes nothing.
  const again = settled();
  const left = await walkTidy(again.s.ctx(), { ask: async (q) => (/New wording/.test(q) ? '' : /\[o\]/.test(q) ? 's' : /it changed/.test(q) ? 'e' : 'q'), print: () => {} }, new Date(), { reports: syncAll(again.s.ctx(), { dryRun: true, offline: true }) });
  assert.equal(left.reworded, 0);
  assert.equal(entry(again.s.ctx(), again.ids.staging).status, 'active');
});

test('a round of "still true?" comes on its own every 30 days: three at session start, once, and nothing else with it', () => {
  const { s, ids } = settled();
  const ctx = s.ctx();
  assert.doesNotMatch(startOf(s), /confirmed|checkup/, 'the clock has only just started');
  assert.match(s.run(['status']).stdout, /3 memories have gone a while without being confirmed as still true: harnessmem tidy/, 'status says so quietly');
  writeLocal(ctx.root, 'checkup', { last: ago(40) }); // 40 days in: the checkup is not due, a round is
  const first = startOf(s);
  assert.match(first, /harnessmem: 3 of the memories the user's agents are given have gone a while without being confirmed, and may no longer be true\./);
  assert.match(first, /AskUserQuestion[\s\S]*If they would rather not now, run nothing: it is asked again in 30 days\./);
  assert.match(first, /1\. Still loaded, and not confirmed in 200 days: "The staging database is called rag-staging for now\."[\s\S]*Still true: keep [0-9a-f]{8}[\s\S]*3\. Still loaded/);
  assert.doesNotMatch(first, /general advice|Write clean|services\/api|4\. /, 'the checkup\'s other questions wait for the checkup, and the fourth memory for the next round');
  assert.equal(startOf(s), '', 'once in a round, answered or not');
  assert.match(s.read('.codex/AGENTS.md'), /rag-staging for now/, 'nothing is held back while the questions wait');
  // Two are answered. Nothing takes their place in this round; the next has the one left, then the next in line.
  s.run(['keep', ids.staging]);
  s.run(['forget', ids.deploy]);
  pastRound(s, 20);
  assert.equal(startOf(s), '');
  pastRound(s, 31);
  const next = startOf(s);
  assert.match(next, /harnessmem: 2 of the memories/);
  assert.match(next, /Always use pnpm, never npm\.[\s\S]*The API lives in services\/api\./);
  // With nothing old enough to ask about, the round begins empty and the store is not looked at again for 30 days.
  const quiet = settled({ checkup_still_true_days: 500 }).s;
  writeLocal(quiet.ctx().root, 'checkup', { last: ago(40) });
  assert.equal(startOf(quiet), '');
  assert.equal(startOf(settled({ checkup_still_true: 0 }).s), '');
});

test('when the checkup is due, "still true?" comes after its other questions, and status counts them', () => {
  const { s } = settled();
  writeLocal(s.ctx().root, 'checkup', { last: ago(100) });
  assert.match(s.run(['status']).stdout, /the memory checkup is due \(the last was 100 days ago\): 1 general advice, 3 to confirm: harnessmem tidy/);
  assert.doesNotMatch(s.run(['status']).stdout, /gone a while without being confirmed/, 'said once, not twice');
  const first = startOf(s);
  assert.match(first, /the user's memory checkup is due \(the last was 100 days ago\)\. 4 memories may no longer earn their place \(1 general advice, 3 to confirm\)/);
  assert.match(first, /1\. Reads like general advice[\s\S]*2\. Still loaded, and not confirmed in 200 days: "The staging database is called rag-staging for now\."[\s\S]*4\. Still loaded/);
  assert.doesNotMatch(first, /services\/api/);
  assert.doesNotMatch(startOf(s), /checkup is due/, 'and not again for a fortnight');
});

test('a change of model does not bring "still true?" forward', () => {
  const { s } = settled();
  s.write('.claude/settings.json', JSON.stringify({ model: 'model-a' }));
  s.run(['hook', 'end-run'], { input: '{}' });
  s.write('.claude/settings.json', JSON.stringify({ model: 'model-b' }));
  const start = startOf(s);
  assert.match(start, /Claude Code now uses model-b \(it was model-a\)[\s\S]*1 memory may no longer earn its place \(1 general advice\)/);
  assert.doesNotMatch(start, /Still loaded|to confirm/);
  assert.equal(readLocal(s.ctx().root, 'checkup').truth, undefined, 'nothing was put to the user, so no round has begun');
});
