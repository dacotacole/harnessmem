// Turning a harness's Markdown memory file into individual memories, and back.
import { createHash } from 'node:crypto';

export const START = '<!-- harnessmem:start';
export const END = '<!-- harnessmem:end -->';
const START_LINE =
  `${START} (managed by harnessmem: use \`harnessmem add\` / \`harnessmem forget\`; edits here are overwritten) -->`;

/**
 * Text without the given characters at its end. A pattern such as /x+$/ looks again from every x in the text, so a
 * long run of them in the middle would take a time that grows with its square; this looks at the end only.
 */
export function trimTail(text, chars) {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) end--;
  return end === text.length ? text : text.slice(0, end);
}

/** Canonical form used to decide whether two memories are the same one. */
export function normalize(text) {
  return trimTail(text
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/\s+/g, ' ')
    .trim(), '.;')
    .toLowerCase();
}

export function idOf(text) {
  return createHash('sha256').update(normalize(text)).digest('hex').slice(0, 8);
}

export function stripFrontmatter(text) {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

/**
 * A file that is one memory: { text, title, kind }, its title being its own description. null when it says nothing, or is
 * not of the type asked for (Claude Code gives each of its notes one).
 */
export function wholeNote(raw, { noteType = '', exceptType = '' } = {}) {
  const body = stripFrontmatter(raw);
  const head = raw.slice(0, raw.length - body.length);
  const desc = /^description:\s*(.+)$/m.exec(head);
  const type = (/^\s*type:\s*["']?([a-z-]+)["']?\s*$/m.exec(head) || [])[1] || '';
  if ((noteType && type !== noteType) || (exceptType && type === exceptType) || normalize(body).length < 4) return null;
  const title = desc ? desc[1].trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').replace(/\\"/g, '"') : '';
  // Claude Code marks what it was corrected on as "feedback"; those are the costliest to forget.
  return { text: body.trim(), title, kind: type === 'feedback' ? 'correction' : '' };
}

const START_RE = /^<!-- harnessmem:start.*-->\s*$/;
const END_RE = /^<!-- harnessmem:end -->\s*$/;
const FENCE_RE = /^\s*(```+|~~~+)/;

/**
 * Which lines sit inside a code fence. Only a fence that actually closes counts: an opener
 * with no closer is ordinary text, so one stray ``` cannot swallow the rest of a file.
 */
export function fencedLines(lines) {
  const inside = new Array(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_RE.exec(lines[i]);
    if (!open) continue;
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim().startsWith(open[1])) { close = j; break; }
    }
    if (close === -1) continue;
    // Quoting a block inside a fence closes after the block's end marker. A "closer" that falls
    // between a start marker and its end marker is a fence line inside a memory, so this opener
    // was never closed: it must not hide the real markers that follow.
    let depth = 0;
    for (let j = i + 1; j < close; j++) {
      const l = lines[j].replace(/\r$/, '');
      if (START_RE.test(l)) depth++;
      else if (END_RE.test(l)) depth = Math.max(0, depth - 1);
    }
    if (depth > 0) continue;
    for (let j = i; j <= close; j++) inside[j] = true;
    i = close;
  }
  return inside;
}

// The fixed lines harnessmem writes in every block. Never memories, wherever they turn up.
const HEADING = '## Shared memory';
const INTRO = 'Noted elsewhere (in your other projects or coding agents, or by you) and synced here by harnessmem.';
const OWN_LINES = [
  /^Noted elsewhere \(in your other projects or coding agents, or by you\) and synced here by harnessmem\.$/,
  /^Learned in your other coding agents and synced here by harnessmem\.$/, // what earlier versions wrote
  /^\d+ more (?:memory is|memories are) not loaded here: /,
  /^\d+ more (?:memory is|memories are) kept on demand: /, // what earlier versions wrote
  /^\d+ (?:memory is|memories are) under review and not shown\./,
  /^Private project notes from the owner's other coding agents are on the `/,
  /^What the user's other agents noted about a project is in `/,
];
const ownLine = (text) => OWN_LINES.some((re) => re.test(text));
const LABEL = /^\*\*[^\n]+?\*\*: /;

/**
 * How far a block whose end marker was lost really reaches. Only lines harnessmem certainly wrote count:
 * its heading, its fixed sentences, and memories `known(text)` says it delivered there. The first line that is
 * none of these (the user's own text, say) ends it, so nothing the user wrote can be taken for the block.
 */
function damagedEnd(lines, start, fenced, known) {
  const at = (i) => (i < lines.length ? lines[i].replace(/\r$/, '') : null);
  if (at(start + 1) !== HEADING) return start;
  let end = start + 1;
  for (let i = start + 2; i < lines.length && !fenced[i];) {
    const l = at(i);
    if (l === '' || /^### \S/.test(l)) { i++; continue; } // blank lines and old-style headings belong only if more follows
    if (ownLine(l)) { end = i++; continue; }
    if (!known || !l.startsWith('- ')) break;
    // A memory runs on over indented lines, blank lines included.
    let last = i;
    for (let j = i + 1; j < lines.length && !fenced[j]; j++) {
      if (at(j).startsWith('  ')) last = j;
      else if (at(j) !== '') break;
    }
    const rest = lines.slice(i + 1, last + 1).map((x) => x.replace(/\r$/, '').replace(/^ {2}/, ''));
    const text = [l.slice(2), ...rest].join('\n');
    if (!known(text) && !(LABEL.test(text) && known(text.replace(LABEL, '')))) break;
    end = last;
    i = last + 1;
  }
  return end;
}

/**
 * Where harnessmem's managed blocks are, by line. A marker only counts as a whole line at
 * the left margin, outside any code fence, so an example of the block quoted in a user's
 * file is never mistaken for the real one. Every reader and writer uses this one function.
 * Returns { blocks: [{ start, end, damaged }], orphans: [line] }.
 *   damaged: a start marker with no end marker. The block covers only what harnessmem certainly
 *            wrote after it (see damagedEnd), so nothing the user wrote after it can be deleted.
 *            `known(text)`: was this memory delivered to this file? Without it, memories are left be.
 *   orphans: end markers with no start marker.
 */
export function findBlocks(lines, fenced = fencedLines(lines), { known = null } = {}) {
  const blocks = [];
  const orphans = [];
  let open = -1;
  const damaged = (start) => ({ start, end: damagedEnd(lines, start, fenced, known), damaged: true });
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    const line = lines[i].replace(/\r$/, '');
    if (START_RE.test(line)) {
      if (open !== -1) blocks.push(damaged(open));
      open = i;
    } else if (END_RE.test(line)) {
      if (open === -1) orphans.push(i);
      else { blocks.push({ start: open, end: i, damaged: false }); open = -1; }
    }
  }
  if (open !== -1) blocks.push(damaged(open));
  return { blocks, orphans };
}

/** Line numbers that belong to harnessmem (blocks and stray markers), as a Set. */
function managedLines(lines, fenced, known = null) {
  const { blocks, orphans } = findBlocks(lines, fenced, { known });
  const out = new Set(orphans);
  for (const b of blocks) for (let i = b.start; i <= b.end; i++) out.add(i);
  return out;
}

/** Remove harnessmem's own managed block, so we never re-import what we exported. */
export function stripBlock(text) {
  const lines = text.split('\n');
  const skip = managedLines(lines);
  if (!skip.size) return text;
  return lines.filter((_, i) => !skip.has(i)).join('\n');
}

/** `@path` import lines (Claude Code style), so imported files count as already known. */
export function importsOf(text) {
  const out = [];
  for (const line of stripBlock(text).split(/\r?\n/)) {
    const m = /^\s*@(\S+)\s*$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** A heading line as { level, name }, without the marks that may close it, or null. */
function headingOf(line) {
  const m = /^(#{1,6})\s+([^]*)$/.exec(line);
  if (!m) return null;
  const name = trimTail(m[2], '#').trimEnd();
  return /[\r\u2028\u2029]/.test(name) ? null : { level: m[1].length, name };
}

const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;
// A line of only ---, ***, ___ or === is a divider or a heading underline, never a memory.
const RULE_LINE = /^\s*([-*_=]\s*){3,}$/;

/**
 * Split Markdown into memories: each top-level bullet is one, each paragraph is one.
 * A lead-in line ending in ":" keeps the list that follows it.
 * Returns [{ text, section, start, end }], where start and end are the first and
 * last line (0-based) the memory occupies in the raw text.
 * known: see findBlocks; lets the remains of a block that lost its end marker be recognised.
 */
export function parseItems(raw, { known = null } = {}) {
  const lines = raw.replace(/^﻿/, '').split(/\r?\n/);
  const fenced = fencedLines(lines);
  const managed = managedLines(lines, fenced, known);
  const items = [];
  let block = [];
  let blockStart = 0;
  let blockEnd = 0;
  let section = '';
  let grouped = false;
  let inComment = false;

  // Frontmatter is not memory.
  let first = 0;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close > 0) first = close + 1;
  }

  const flush = () => {
    if (block.length) {
      let text = block.join('\n').trimEnd();
      if (LIST_ITEM.test(text) && !grouped) text = text.replace(LIST_ITEM, '');
      text = text.trim();
      // Text that quotes harnessmem's own markers (an example of the block, say) is never stored.
      // Nor is one of the block's own sentences, found outside a block that was taken apart.
      if (normalize(text).length >= 4 && !text.includes(START) && !text.includes(END) && !ownLine(text)) {
        items.push({ text, section, start: blockStart, end: blockEnd });
      }
    }
    block = [];
    grouped = false;
  };
  const push = (line, i) => {
    if (!block.length) blockStart = i;
    block.push(line);
    blockEnd = i;
  };

  for (let i = first; i < lines.length; i++) {
    const line = lines[i];
    // Never re-import what harnessmem itself wrote.
    if (managed.has(i)) { flush(); continue; }
    if (fenced[i]) { push(line, i); continue; }
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === '') { flush(); continue; }
    if (trimmed.startsWith('<!--')) {
      if (!trimmed.includes('-->')) inComment = true;
      continue;
    }
    if (RULE_LINE.test(line)) continue;
    const heading = headingOf(line);
    // A top-level heading is the file's title, not a topic; only lower headings name a section.
    if (heading) { flush(); section = heading.level > 1 ? heading.name : ''; continue; }
    if (/^@\S+$/.test(trimmed)) { flush(); continue; }
    if (LIST_ITEM.test(line) && !grouped) {
      const leadIn = block.length && !LIST_ITEM.test(block[0]) && /:\s*$/.test(block[block.length - 1]);
      if (leadIn) grouped = true;
      else flush();
    }
    push(line, i);
  }
  flush();
  return items;
}

/**
 * One memory as the block writes it. The heading it sat under goes in front of it, so it keeps that
 * company without a heading line that the memories after it would seem to sit under too.
 */
export function bulletOf(e) {
  const [first, ...rest] = e.text.split('\n');
  const label = e.section ? `**${e.section}**: ` : '';
  return [`- ${label}${first}`, ...rest.map((l) => (l ? `  ${l}` : ''))].join('\n');
}

/**
 * The block harnessmem writes into a harness's file. Pinned memories come first, then corrections,
 * then the rest in the order they were learned (a stable order, so the file only changes when its
 * memories do).
 * notes: { more, where } memories not loaded here (over the budget, or set to on demand) and the folder they are in;
 *        { review, topics } memories held back until a person reviews them;
 *        { pointer } where cloud sessions find this project's private notes;
 *        { projects } where the notes about each project are, for an agent that cannot be told them at session start.
 */
export function renderBlock(entries, notes = {}) {
  const { more = 0, where = '', review = 0, topics = [], pointer = '', projects = '' } = notes;
  if (!entries.length && !more && !review && !pointer && !projects) return '';
  const tier = (e) => (e.pinned ? 0 : e.kind === 'correction' ? 1 : 2);
  const body = entries.map((e, i) => [e, i]).sort((a, b) => tier(a[0]) - tier(b[0]) || a[1] - b[1]).map(([e]) => bulletOf(e));
  const tail = [];
  if (more) {
    tail.push(`${more} more ${more === 1 ? 'memory is' : 'memories are'} not loaded here: when a topic is not covered above, search \`${where}/INDEX.md\`, then read the \`<id>.md\` it names.`);
  }
  if (pointer) tail.push(pointer);
  if (projects) tail.push(`What the user's other agents noted about a project is in \`${projects}/\`, in the folder named after its git remote (or its path). When you start work in one, read the \`INDEX.md\` there.`);
  if (review) {
    tail.push(`${review} ${review === 1 ? 'memory is' : 'memories are'} under review and not shown.` +
      (topics.length ? ` Ask before assuming anything about: ${topics.join('; ')}.` : ''));
  }
  return [
    START_LINE,
    HEADING,
    '',
    ...(body.length ? [INTRO, '', ...body] : []),
    ...(body.length && tail.length ? [''] : []),
    ...tail.flatMap((t, i) => (i ? ['', t] : [t])),
    END,
  ].join('\n');
}

/**
 * Insert, replace or remove the managed block, leaving the rest of the file untouched.
 * The first block is the one that is kept current; any further complete block (a copy
 * pasted lower down) and any stray end marker are removed. A block whose end marker is
 * missing covers only what harnessmem certainly wrote (see findBlocks), so the user's text
 * after it is kept. `known` is passed on to findBlocks.
 *
 * The block goes at the end, after one line break of the file's own kind (two when the file
 * ends with a line break, so a blank line separates them), and ends with one. Taking it out
 * removes exactly those, so adding and removing it gives back the bytes the file had.
 */
export function applyBlock(text, block, { known = null } = {}) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text.split('\n');
  const { blocks, orphans } = findBlocks(lines, undefined, { known });
  const [main, ...extra] = blocks;
  if (orphans.length || extra.length) {
    const drop = new Set(orphans);
    for (const b of extra) for (let i = b.start; i <= b.end; i++) drop.add(i);
    return applyBlock(lines.filter((_, i) => !drop.has(i)).join('\n'), block, { known });
  }
  if (!main) {
    if (!block) return text;
    const out = block.split('\n').join(eol);
    return text === '' ? out + eol : text + eol + out + eol;
  }
  const head = lines.slice(0, main.start);
  const last = main.end === lines.length - 1; // the block ends the file with no line break after it
  if (block) {
    const out = block.split('\n').map((l, i, all) => (eol === '\r\n' && (i < all.length - 1 || !last) ? `${l}\r` : l));
    return [...head, ...out, ...lines.slice(main.end + 1)].join('\n');
  }
  // Take out the block, the line break that ends it, and the one put before it.
  let before = head.length ? head.join('\n') + '\n' : '';
  if (before.endsWith(eol)) before = before.slice(0, -eol.length);
  else if (before.endsWith('\n')) before = before.slice(0, -1);
  return before + (last ? '' : lines.slice(main.end + 1).join('\n'));
}
