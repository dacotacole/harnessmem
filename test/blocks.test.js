import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseItems, applyBlock, renderBlock, stripBlock, findBlocks } from '../src/parse.js';
import { syncAll } from '../src/sync.js';
import { sandbox } from './helpers.js';

const BLOCK = renderBlock([{ text: 'shared one' }]);

test('an example of the block quoted in a code fence is left alone, and syncing stays stable', () => {
  const mine = [
    '- Claude rule one.', '',
    'This is what the tool writes:', '',
    '```markdown', '<!-- harnessmem:start (managed by harnessmem) -->', '- sample', '<!-- harnessmem:end -->', '```', '',
    '- Rule after the example, must survive.', '',
  ].join('\n');
  const s = sandbox({ '.claude/CLAUDE.md': mine, '.codex/AGENTS.md': '- Codex rule one.\n' });
  syncAll(s.ctx());
  const first = [s.read('.claude/CLAUDE.md'), s.read('.codex/AGENTS.md')];
  assert.ok(first[0].startsWith(mine.trimEnd()), 'the user\'s text, including the quoted example, is untouched');
  assert.match(first[1], /Rule after the example, must survive\./);
  assert.doesNotMatch(first[1], /- sample|```/, 'the quoted example is not stored as a memory');
  for (let i = 0; i < 3; i++) syncAll(s.ctx());
  assert.deepEqual([s.read('.claude/CLAUDE.md'), s.read('.codex/AGENTS.md')], first, 'nothing grows on later syncs');
});

test('an unclosed code fence does not swallow the rest of the file or make files grow', () => {
  const s = sandbox({ '.claude/CLAUDE.md': '- Claude rule one.\n\nRun the tests like so:\n\n```bash\nmake test\n\n- Rule after the broken fence.\n', '.codex/AGENTS.md': '- Codex rule one.\n' });
  syncAll(s.ctx());
  const first = [s.read('.claude/CLAUDE.md'), s.read('.codex/AGENTS.md')];
  assert.match(first[1], /- Rule after the broken fence\./);
  for (let i = 0; i < 3; i++) syncAll(s.ctx());
  assert.deepEqual([s.read('.claude/CLAUDE.md'), s.read('.codex/AGENTS.md')], first);
});

test('a block whose end marker was deleted never costs the user what they wrote after it', () => {
  const damaged = `# Mine\n\n- Own rule.\n\n${BLOCK.replace('<!-- harnessmem:end -->', '').trimEnd()}\n\n## My later section\n\n- Precious rule written after the block.\n`;
  const out = applyBlock(damaged, renderBlock([{ text: 'shared two' }]));
  assert.match(out, /## My later section\n\n- Precious rule written after the block\.\n$/);
  assert.match(out, /- shared two\n<!-- harnessmem:end -->/);
  assert.equal((out.match(/harnessmem:start/g) || []).length, 1);
  assert.deepEqual(parseItems(out).map((i) => i.text).includes('Precious rule written after the block.'), true);
});

test('a second copy of the block and stray end markers are removed', () => {
  const text = `- Own rule.\n\n${BLOCK}\n\n- Between.\n\n${BLOCK}\n<!-- harnessmem:end -->\n`;
  const out = applyBlock(text, renderBlock([{ text: 'fresh' }]));
  assert.equal((out.match(/harnessmem:start/g) || []).length, 1);
  assert.equal((out.match(/harnessmem:end/g) || []).length, 1);
  assert.match(out, /- fresh/);
  assert.doesNotMatch(out, /shared one/);
  assert.match(out, /- Between\./);
  assert.equal(stripBlock(out).includes('harnessmem'), false);
});

test('markers only count as whole lines outside fences', () => {
  const lines = ['text <!-- harnessmem:start x --> inline', '  <!-- harnessmem:start (indented) -->', '<!-- harnessmem:start (real) -->', 'x', '<!-- harnessmem:end -->'];
  assert.deepEqual(findBlocks(lines), { blocks: [{ start: 2, end: 4, damaged: false }], orphans: [] });
});

test('the block is written with the file\'s own line endings, and removal restores the file', () => {
  const crlf = '- One rule.\r\n- Two rule.\r\n';
  const withBlock = applyBlock(crlf, BLOCK);
  assert.equal(/[^\r]\n/.test(withBlock), false, 'no bare LF in a CRLF file');
  assert.equal(applyBlock(withBlock, ''), crlf);
  assert.deepEqual(parseItems(withBlock).map((i) => i.text), ['One rule.', 'Two rule.']);
});

test('dividers, heading underlines and frontmatter behind a BOM are not memories', () => {
  const items = parseItems('﻿---\nname: x\n---\n- Real rule.\n\n-----\n\nTitle here\n==========\n\n***\n\nAnother real rule.\n');
  assert.deepEqual(items.map((i) => i.text), ['Real rule.', 'Title here', 'Another real rule.']);
});
