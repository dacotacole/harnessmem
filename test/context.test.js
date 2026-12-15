import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { syncAll } from '../src/sync.js';
import { briefing } from '../src/brief.js';
import { selectForBudget } from '../src/flags.js';
import { slug } from '../src/adapters.js';
import { sandbox } from './helpers.js';

test('the briefing is capped by size however many notes there are', () => {
  const s = sandbox({ '.claude/.keep': '', '.codex/.keep': '', 'proj/.git/HEAD': '' });
  const mem = `.claude/projects/${slug(path.join(s.home, 'proj'))}/memory`;
  for (let i = 0; i < 120; i++) {
    s.write(`${mem}/note${i}.md`, `---\ntype: project\n---\nNote number ${i}: ${'a fairly ordinary sentence about how this project is set up. '.repeat(3)}\n`);
  }
  const ctx = s.ctx('proj', false);
  const text = briefing(ctx, syncAll(ctx), 'codex');
  assert.match(text, /^harnessmem: 120 notes/);
  assert.ok(text.length < 3200, `briefing was ${text.length} characters`);
  assert.match(text, /\d+ more: search ~\/\.harnessmem\/projects\/[^/]+\/INDEX\.md for the topic\.$/);
  assert.equal(s.read(`.harnessmem/projects/${ctx.scopes[1].key}/INDEX.md`).split('\n').filter((l) => l.startsWith('- [')).length, 120);
});

test('the block budget charges long lines by their size', () => {
  const long = { id: 'a', text: 'x'.repeat(1300), created: '2026-01-01', pinned: false, kind: '' };
  const short = (id) => ({ id, text: 'short rule', created: '2026-01-02', pinned: false, kind: '' });
  const pick = selectForBudget([long, short('b'), short('c')], 10, {});
  assert.deepEqual(pick.loaded.map((e) => e.id), ['b', 'c'], 'an 1,300-character line costs 11 lines and stays on demand');
  assert.equal(pick.lines, 2);
  const pinned = selectForBudget([{ ...long, pinned: true }, short('b')], 10, {});
  assert.deepEqual(pinned.loaded.map((e) => e.id), ['a'], 'a pinned memory is loaded and its size counts');
});
