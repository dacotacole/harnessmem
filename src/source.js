// A memory that loses in review is withdrawn from every block harnessmem writes, but the
// text that first taught it still sits in some harness's own file. These helpers find
// it so a person can choose to delete it. harnessmem never does this unasked, and never in a
// file it may not write: a repository's committed files, while that project is read only.
import fs from 'node:fs';
import path from 'node:path';
import { idOf, parseItems, stripFrontmatter } from './parse.js';
import { writeFileAtomic } from './disk.js';
import { readLocal, writesProject } from './config.js';
import { spawnGit } from './run.js';
import { isAgentsOwn, KEPT } from './store.js';
import { HARNESSES, antigravityRule, antigravityScope, scopedRule } from './adapters.js';
import { grokNotes } from './grok.js';
import { agentsMemory } from './agents.js';

/** The MEMORY.md the Grok Build terminal keeps for every project, which `/remember` writes to. */
const grokGlobal = (file) => /[\\/]\.grok[\\/]memory[\\/]MEMORY\.md$/.test(file);

function resolvePath(ctx, shown) {
  if (!shown || shown === 'mcp' || !/[\\/.]/.test(shown)) return null;
  // A folder recorded by a hash, so that its real name stays on this machine (see syncScope).
  const real = readLocal(ctx.root, 'sources')[shown];
  if (real) shown = real;
  if (shown.startsWith('~/')) return path.join(ctx.home, shown.slice(2));
  if (path.isAbsolute(shown)) return shown;
  return ctx.project ? path.join(ctx.project, shown) : null;
}

/**
 * A file as the store records it, as the person on this machine should see it: a Claude Code project memory folder
 * recorded by a hash (see hidePath in sync.js) is named by its real path, which this machine keeps in its local
 * state. Only for showing: the hash is what is stored, and what travels.
 */
export function shownSource(ctx, recorded) {
  if (!recorded || !/(^|\/)projects\/[0-9a-f]{8}\/memory(\/|$)/.test(recorded)) return recorded;
  try { return readLocal(ctx.root, 'sources')[recorded] || recorded; } catch { return recorded; }
}

/**
 * Is this a file of the current project that harnessmem only reads? Files a repository shares through git
 * (anything it does not ignore, as a sync decides) are left alone until the project is switched on
 * (`harnessmem project on`, or write_project_files). Deleting a line there is writing there.
 */
function readOnlyFile(ctx, file) {
  if (!file || !ctx.project || !path.resolve(file).startsWith(ctx.project + path.sep)) return false;
  const scope = ctx.scopes.find((s) => s.name === 'project');
  if (writesProject(ctx.config, scope && scope.key)) return false;
  if (!fs.existsSync(path.join(ctx.project, '.git'))) return false; // not shared through git at all
  return spawnGit(['-C', ctx.project, 'check-ignore', '-q', file], { stdio: 'ignore' }).status !== 0;
}

/** The same, for a file as the store records it (~/…, or relative to the project). */
export const readOnlyAt = (ctx, shown) => readOnlyFile(ctx, resolvePath(ctx, shown));

/** Why a line in such a file stays, and what the user can do instead. */
export const READ_ONLY_NOTE = 'That file is committed to this repository, and harnessmem only reads this project\'s committed files, so it leaves the line alone (with --clean too). To remove it, edit the file and commit the change the way the team does, or run `harnessmem project on` to let harnessmem write there.';

/**
 * Where a memory sits in the file it came from, or null.
 *   { file, kind: 'lines', start, end, text }  part of a file (any number of lines)
 *   { file, kind: 'file', text, index }        the whole file is this one memory; `index`
 *                                              is a line in a sibling MEMORY.md that links to it
 * What an agent keeps for itself is never offered: it writes those files over again, so a line taken out would come back.
 * `readOnly` is true when the file is one harnessmem may not write (see readOnlyFile): it is not deleted there.
 */
export function findSource(ctx, entry) {
  if (isAgentsOwn(entry)) return null;
  const file = resolvePath(ctx, entry.source_file);
  if (!file || agentsMemory(file)) return null;
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  // A file with frontmatter whose whole body is this memory (a rule file, or a memory
  // file a harness wrote itself) goes as a file; removing only the body would leave a husk.
  const whole = stripFrontmatter(raw).trim();
  // As it was read: a rule of Antigravity's with its condition, a line dictated to Grok as a heading.
  const scope = entry.source === 'gemini' && antigravityRule(file) ? antigravityScope(raw) || '' : '';
  if (whole !== raw.trim() && !grokGlobal(file) && idOf(scopedRule(scope, scope ? whole.replace(/^(?:[-*+]|\d+[.)])\s+/, '') : whole)) === entry.id) {
    let index = null;
    const indexFile = path.join(path.dirname(file), 'MEMORY.md');
    try {
      const lines = fs.readFileSync(indexFile, 'utf8').split('\n');
      const n = lines.findIndex((l) => l.includes(`(${path.basename(file)})`));
      if (n !== -1) index = { file: indexFile, line: n, text: lines[n] };
    } catch { /* no index beside it */ }
    return { file, shown: shownSource(ctx, entry.source_file), kind: 'file', text: whole, index, readOnly: readOnlyFile(ctx, file) };
  }
  const items = entry.source === 'grok' && grokGlobal(file) ? grokNotes(raw) : parseItems(raw);
  const item = items.find((it) => idOf(scopedRule(scope, it.text)) === entry.id);
  if (item) {
    return { file, shown: shownSource(ctx, entry.source_file), kind: 'lines', start: item.start, end: item.end, text: raw.split(/\r?\n/).slice(item.start, item.end + 1).join('\n'), readOnly: readOnlyFile(ctx, file) };
  }
  return null;
}

/** What to say after forgetting something an agent noted for itself, which it goes on reading, or ''. */
export function agentKeeps(entries) {
  // Reworded since, it is recorded as the user's, and which agent it came from is no longer said.
  const who = (e) => (e.source !== 'extra' && HARNESSES[e.source]) || 'the agent that noted it';
  const own = entries.filter((e) => isAgentsOwn(e) && e.source_file !== 'rewritten in review' && e.origin !== KEPT);
  return [...new Set(own.map(who))].map((name) => {
    const theirs = own.filter((e) => who(e) === name);
    return `${name[0].toUpperCase()}${name.slice(1)} still has ${theirs.length === 1 ? 'it' : theirs.map((e) => e.id).join(' and ')} in its own memories, which harnessmem only reads: to remove it there too, ask ${name} to forget it.`;
  }).join(' ');
}

/** A short description for the question "delete this too?". */
export function describeSource(entry, hit) {
  const where = hit.shown || entry.source_file;
  if (hit.kind === 'file') return `${where} (the whole file is this memory${hit.index ? ', plus its line in MEMORY.md' : ''})`;
  return hit.start === hit.end ? `${where}, line ${hit.start + 1}` : `${where}, lines ${hit.start + 1} to ${hit.end + 1}`;
}

/** Delete it. Looks the memory up again first, so a file that changed meanwhile, or one harnessmem may not write, is left alone. */
export function removeSource(ctx, entry) {
  const hit = findSource(ctx, entry);
  if (!hit || hit.readOnly) return false;
  if (hit.kind === 'file') {
    fs.rmSync(hit.file);
    if (hit.index) {
      const lines = fs.readFileSync(hit.index.file, 'utf8').split('\n');
      if (lines[hit.index.line] === hit.index.text) {
        lines.splice(hit.index.line, 1);
        writeFileAtomic(hit.index.file, lines.join('\n'));
      }
    }
    return true;
  }
  const lines = fs.readFileSync(hit.file, 'utf8').split('\n');
  lines.splice(hit.start, hit.end - hit.start + 1);
  // Do not leave a double blank line where the memory was.
  if (hit.start > 0 && hit.start < lines.length && lines[hit.start - 1].trim() === '' && lines[hit.start].trim() === '') lines.splice(hit.start, 1);
  const { atime, mtime } = fs.statSync(hit.file);
  writeFileAtomic(hit.file, lines.join('\n'));
  // Which of Grok's two layouts is in use can hang on which it wrote to last (see grok.js), and this was not Grok.
  if (grokGlobal(hit.file)) try { fs.utimesSync(hit.file, atime, mtime); } catch { /* as it is */ }
  return true;
}
