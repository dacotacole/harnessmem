// What one agent learned, the others are told.
//
// Much of what an agent learns about a project lives in private notes (the memory
// files Claude Code writes for itself, a CLAUDE.local.md) or cannot be written into the
// other harnesses' files because those are shared through git. A session-start hook is
// a private channel into every harness that has one, so the briefing goes there:
// nothing is written into the repository, and nothing personal reaches git.
import fs from 'node:fs';
import path from 'node:path';
import { HARNESSES, harnessId } from './adapters.js';
import { selectForBudget } from './flags.js';
import { bulletOf } from './parse.js';
import { DEFAULTS, readLocal } from './config.js';
import { display, hidePath } from './sync.js';
import { isPrivateNote, isAgentsOwn, titleOf, clip, SESSION } from './store.js';
import { MAIN, ACCOUNT_OF } from './accounts.js';

/** A hook format, the harness it belongs to, and whose files that harness reads. */
export const BRIEF = {
  claude: { label: 'Claude Code', reads: ['claude-code'] },
  codex: { label: 'Codex', reads: ['codex', 'agents-md'] },
  cursor: { label: 'Grok Build (Cursor)', reads: ['cursor', 'agents-md'] },
  antigravity: { label: 'Antigravity', reads: ['gemini', 'agents-md'] },
};

/** The hook format of each harness that has one. */
const FORMAT_OF = { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor', gemini: 'antigravity' };

/** The hook format a name means (a format, or any name of a harness, as adapters.js reads them), or null. */
export function briefFormat(name) {
  const n = String(name || '').trim().toLowerCase();
  return BRIEF[n] ? n : FORMAT_OF[harnessId(n)] || null;
}

/** The names to offer for --for: one per format, the one people say. */
export const BRIEF_NAMES = ['claude', 'codex', 'grok-build', 'antigravity'];

/** Does this project's CLAUDE.md pull in AGENTS.md (an `@AGENTS.md` import, or the same file under another name)? */
function claudeReadsAgents(project) {
  if (!project) return false;
  const agents = path.join(project, 'AGENTS.md');
  for (const f of ['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')]) {
    try {
      const file = path.join(project, f);
      if (fs.realpathSync(file) === fs.realpathSync(agents)) return true;
      if (/(^|\s)@(\.\/)?AGENTS\.md\b/m.test(fs.readFileSync(file, 'utf8'))) return true;
    } catch { /* that file is not there */ }
  }
  return false;
}

/**
 * The harnesses whose files this one reads. Claude Code reads AGENTS.md too when its CLAUDE.md imports it; Codex
 * reads a project's AGENTS.override.md instead of its AGENTS.md when the project has one.
 */
export function readsFor(format, project) {
  let reads = [...(BRIEF[format] || { reads: [] }).reads];
  if (format === 'codex' && project && fs.existsSync(path.join(project, 'AGENTS.override.md'))) reads = reads.filter((h) => h !== 'agents-md');
  if (format === 'claude' && claudeReadsAgents(project) && !reads.includes('agents-md')) reads.push('agents-md');
  return reads;
}

/**
 * What this run has just written into a file the session's agent reads. An agent reads its instruction files as it
 * starts, and the hook that syncs them runs after that (or alongside), so without this it would miss those lines until
 * its next session. `space`, `account`: whose session this is; another account's files are not read by it.
 * Returns { text, count }, capped by size like the briefing below; what does not fit is left to the file itself.
 */
export function justWritten(ctx, reports, format, { space = MAIN, account = null } = {}) {
  const reads = readsFor(format, ctx.project);
  // Claude Code reads AGENTS.md by itself in a project that has no CLAUDE.md of its own.
  if (format === 'claude' && ctx.project && !reads.includes('agents-md') &&
    !['CLAUDE.md', 'CLAUDE.local.md', path.join('.claude', 'CLAUDE.md')].some((f) => fs.existsSync(path.join(ctx.project, f)))) reads.push('agents-md');
  const mine = account || ACCOUNT_OF[format];
  const cap = (Number(ctx.config.budget_lines) > 0 ? Number(ctx.config.budget_lines) : DEFAULTS.budget_lines) * 60;
  const seen = new Set();
  const byFile = new Map(); // the file as shown -> the lines of it to tell
  const rest = new Set(); // files with lines that did not fit
  let used = 0;
  let count = 0;
  let more = 0;
  for (const report of reports) {
    if (report.scope === 'user' && report.space !== space) continue;
    for (const w of report.writes) {
      if (!reads.includes(w.file.harness) || (w.file.profile && w.file.profile !== mine)) continue;
      for (const e of w.added || []) {
        // A rule the user moved to this project only is told as one already (projectRules in start.js).
        if (seen.has(e.id) || (e.settled || []).some((k) => k.startsWith('only-here:'))) continue;
        seen.add(e.id);
        const file = display(ctx, w.file.path);
        const line = bulletOf(e);
        if (count && used + line.length + 1 > cap) { more++; rest.add(file); continue; }
        byFile.set(file, [...(byFile.get(file) || []), line]);
        used += line.length + 1;
        count++;
      }
    }
  }
  if (!count) return { text: '', count: 0 };
  const files = [...byFile.keys()];
  const one = files.length === 1;
  const single = count + more === 1;
  const text = [
    `harnessmem: ${single ? 'this line was' : 'these lines were'} just added to ${one ? files[0] : 'your instruction files'}, perhaps after you read ${one ? 'it' : 'them'}. Treat ${single ? 'it' : 'them'} as part of ${one ? 'that file' : 'those files'}; ${single ? 'it is' : 'they are'} newer than what you read there:`,
    '',
    ...files.flatMap((file) => (one ? byFile.get(file) : [`In ${file}:`, ...byFile.get(file)])),
    ...(more ? ['', `${more} more ${more === 1 ? 'was' : 'were'} added to ${[...rest].join(' and ')}; read ${rest.size === 1 ? 'that file' : 'those files'} for ${more === 1 ? 'it' : 'them'}.`] : []),
  ].join('\n');
  return { text, count };
}

/**
 * The private project notes this harness has not been given any other way. `space`: the account the session runs as.
 * What an agent wrote for itself stays with the account it wrote it in, which is always the main one (see buildScopes).
 */
export function unseen(reports, format, project, space = MAIN) {
  const report = reports.find((r) => r.scope === 'project');
  const who = BRIEF[format];
  if (!report || !who) return [];
  const has = new Set();
  for (const h of readsFor(format, project)) {
    for (const id of report.known.get(h) || []) has.add(id);
    for (const id of report.delivered.get(h) || []) has.add(id);
  }
  // A rule the user moved to this project only is told as a rule (projectRules in start.js), not as background.
  return report.active.filter((e) => !has.has(e.id) && isPrivateNote(e) && (space === MAIN || !isAgentsOwn(e)) && !(e.settled || []).some((k) => k.startsWith('only-here:')));
}

/**
 * The user's own preferences, for an app that keeps its user rules where harnessmem cannot write them (the Grok Build
 * app, once Cursor): without this, what the user taught their other agents would reach it only in projects that are
 * switched on. The same rules, within the same budget, that other agents find in their user-level file. '' for the rest.
 */
export function preferences(ctx, reports, format) {
  if (format !== 'cursor') return '';
  const user = reports.find((r) => r.scope === 'user' && (r.space || 'main') === 'main');
  if (!user) return '';
  const project = reports.find((r) => r.scope === 'project');
  const has = new Set(project ? readsFor(format, ctx.project).flatMap((h) => [...(project.known.get(h) || []), ...(project.delivered.get(h) || [])]) : []);
  const entries = user.active.filter((e) => !has.has(e.id) && (e.kind !== SESSION || e.pinned));
  const budget = Number(ctx.config.budget_lines) > 0 ? Number(ctx.config.budget_lines) : DEFAULTS.budget_lines;
  const { loaded, onDemand } = selectForBudget(entries, budget, readLocal(ctx.root, 'usage'));
  if (!loaded.length) return '';
  const dir = display(ctx, user.store.dir);
  return [
    `harnessmem: what the user wants in every project, as they told their other coding agents. Follow ${loaded.length === 1 ? 'it' : 'these'} like the user's own rules; where this repository's files say otherwise, those win:`,
    '',
    ...loaded.map(bulletOf),
    ...(onDemand.length ? ['', `${onDemand.length} more: search ${dir}/INDEX.md when a topic is not covered above.`] : []),
  ].join('\n');
}

/**
 * The text handed to an agent when its session starts, or '' when there is nothing to add.
 * It is capped by size (about 60 characters per line of the budget, 2,400 by default), not by
 * count: the most useful notes go first, short ones in full and longer ones by title, and the
 * rest are left to the store's index. The folder and the source are stated once, not per line.
 */
export function briefing(ctx, reports, format, space = MAIN) {
  const entries = unseen(reports, format, ctx.project, space);
  if (!entries.length) return '';
  const scope = ctx.scopes.find((s) => s.name === 'project');
  const dir = display(ctx, scope.storeDir);
  const budget = Number(ctx.config.budget_lines) > 0 ? Number(ctx.config.budget_lines) : DEFAULTS.budget_lines;
  const cap = budget * 60;
  // This harness's own notes reach it here only when another checkout of the repository wrote them.
  const reads = readsFor(format, ctx.project);
  const own = scope.files.filter((f) => f.whole && f.personal && reads.includes(f.harness)).map((f) => hidePath(display(ctx, f.path)) + '/');
  const elsewhere = (e) => reads.includes(e.source) && (e.source_file || '').startsWith('~/') && !own.some((d) => e.source_file.startsWith(d));
  const label = (e) => (HARNESSES[e.source] || e.source) + (elsewhere(e) ? ', in another checkout of this repository' : '');
  const labels = [...new Set(entries.map(label))];
  const line = (e) => {
    const short = !e.text.includes('\n') && e.text.length <= 160;
    return `- ${short ? e.text : `[${e.id}] ${clip(titleOf(e), 120)}`}${labels.length > 1 ? ` (${label(e)})` : ''}`;
  };
  // Most useful first (pinned, corrections, the specific, most looked up, most recent), until the size cap is spent.
  // A note set to on demand is not handed over here either; it is counted among the ones to search for.
  const ranked = selectForBudget(entries, Infinity, readLocal(ctx.root, 'usage')).ranked;
  const byId = new Map(entries.map((e) => [e.id, e]));
  const chosen = new Set();
  let used = 0;
  for (const r of ranked) {
    if (r.on_demand && !r.pinned) continue;
    const n = line(byId.get(r.id)).length + 1;
    if (chosen.size && used + n > cap) break;
    chosen.add(r.id);
    used += n;
  }
  const lines = entries.filter((e) => chosen.has(e.id)).map(line);
  const more = entries.length - lines.length;
  const titled = lines.some((l) => /^- \[[0-9a-f]{8}\] /.test(l));
  return [
    `harnessmem: ${entries.length} ${entries.length === 1 ? 'note' : 'notes'} your user's other coding agents keep about this project (${path.basename(ctx.project)})${labels.length === 1 ? `, from ${labels[0]}` : ''}.`,
    `They are private notes, not part of the repository: use them as background and prefer the repository's own files where they disagree.${titled ? ` A note listed as [id] is in full at ${dir}/<id>.md; read it when its topic comes up.` : ''}`,
    '',
    ...lines,
    ...(more ? ['', `${more} more: search ${dir}/INDEX.md for the topic.`] : []),
  ].join('\n');
}
