// Small helpers most commands share: colour, wording, which account a session may see, and finding a memory by id.
import fs from 'node:fs';
import path from 'node:path';
import { display } from './sync.js';
import { Store } from './store.js';
import { MAIN, FAMILIES, sessionSlot } from './accounts.js';
import { harnessRunning } from './firstrun.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const bold = paint(1), dim = paint(2), green = paint(32), yellow = paint(33), cyan = paint(36);

export const oneLine = (text, max = 88) => {
  const first = text.split('\n')[0];
  const s = text.includes('\n') ? `${first} …` : first;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What a file does not load: memories that did not fit, and memories the user set to on demand, named apart. */
export const unloaded = (w) => `${w.overBudget ? `, ${w.overBudget} over the budget` : ''}${w.onDemand ? `, ${w.onDemand} on demand` : ''}`;
export const title = (ctx, scope, space = MAIN) => bold(scope === 'user' ? (space === MAIN ? 'You (all projects)' : `You, in the "${space}" account${ctx.accounts.slots.filter((x) => x.space === space).length > 1 ? 's' : ''}`) : `This project (${path.basename(ctx.project)})`);
/** The account folders that are not the default, where a session hook should be installed too. */
export const hookDirs = (ctx, all = false) => ctx.accounts.slots.filter((s) => FAMILIES[s.harness] && !s.isDefault && (all || s.state !== 'ignored')).map((s) => ({ harness: s.harness, dir: s.dir, key: s.key }));

// An agent may run commands in a pseudo-terminal, which looks like a person's terminal. Where its harness says it is
// running (see harnessRunning), the run is the agent's all the same: no questions, and the text written for agents.
const agentRunning = () => !!harnessRunning(process.env);

// Text held as a possible injection is for a person to read; a command whose output is not going to a terminal, or
// that an agent runs, is not. HARNESSMEM_SHOW_HELD=1 prints it anyway, for a person reading through a pipe or a
// pager (docs/SECURITY.md).
export const showsHeld = () => (!!process.stdout.isTTY && !agentRunning()) || !!process.env.HARNESSMEM_SHOW_HELD;
export const shownText = (e, n) => (e.status === 'quarantined' && !showsHeld() ? '(held text is shown only in a terminal)' : oneLine(e.text, n));

/** A person at a terminal: the only one who is asked questions, or may release held text. */
export const isPerson = () => !!process.stdin.isTTY && !!process.stdout.isTTY && !agentRunning();

/** The undecided accounts this command may ask about: in a separate account's session, only that one. */
export const pendingHere = (ctx) => ctx.accounts.pending.filter((s) => !ctx.view || s === ctx.view.slot);

/**
 * Inside a session of an account kept apart (CLAUDE_CONFIG_DIR or CODEX_HOME names it, as they do in that
 * account's own sessions), commands show and change that account's memories only: whatever a session prints
 * is sent to that account's provider. Returns null when every account may be shown, else { slot, space },
 * where space is null for an account nobody has decided about. A person at a terminal adds --all-accounts.
 */
export function sessionView(ctx, flags) {
  const slot = sessionSlot(ctx.accounts, ctx.env);
  if (!slot || (slot.state === 'accepted' && slot.space === MAIN)) return null;
  if (flags['all-accounts']) {
    if (!showsHeld()) throw new Error('--all-accounts shows your other accounts and their memories, so it is for a person at a terminal: run it there yourself');
    return null;
  }
  return { slot, space: slot.state === 'accepted' ? slot.space : null };
}
/** May this scope be shown here? A project's notes are the project's, whichever account is asking (once it is decided). */
export const inView = (ctx, scope, space = MAIN) => !ctx.view || (ctx.view.space !== null && (scope === 'project' || space === ctx.view.space));
export const undecidedHere = 'This account has not been set up in harnessmem yet, so none of your memories are shown to it or changed from it. Decide first: harnessmem accounts';

export function stores(ctx) {
  return ctx.scopes.filter((s) => inView(ctx, s.name, s.space || MAIN)).map((s) => ({ scope: s.name, space: s.space || MAIN, store: new Store(s.storeDir) }));
}

/**
 * Every stored copy of the one memory an id (or id prefix) names. Ids are content hashes, so the
 * same memory can exist both for you and for a project; a prefix that fits two different
 * memories is refused rather than guessed.
 */
export function findEntries(ctx, prefix) {
  if (!prefix) throw new Error('give the id shown by `harnessmem list` or `harnessmem review`');
  const hits = stores(ctx).flatMap(({ scope, store }) =>
    [...store.entries.values()].filter((e) => e.id.startsWith(prefix)).map((entry) => ({ scope, store, entry })));
  const ids = [...new Set(hits.map((h) => h.entry.id))];
  if (!ids.length) throw new Error(`no memory matches id "${prefix}"${elsewhere(ctx, prefix)}`);
  if (ids.length > 1) {
    const shown = ids.slice(0, 6).map((id) => `  ${id}  ${shownText(hits.find((h) => h.entry.id === id).entry, 60)}`).join('\n');
    throw new Error(`"${prefix}" matches ${ids.length} memories; give more of the id:\n${shown}`);
  }
  return hits;
}

/** An id that is not here may be a note about another project: say so, so it is not taken for a typo. */
function elsewhere(ctx, prefix) {
  if (ctx.view && ctx.view.space === null) return '';
  let keys = [];
  try { keys = fs.readdirSync(path.join(ctx.root, 'projects')); } catch { return ''; }
  const here = ctx.scopes.find((s) => s.name === 'project');
  const owners = keys.filter((k) => (!here || k !== here.key) && (() => { try { return fs.readdirSync(path.join(ctx.root, 'projects', k)).some((n) => n.endsWith('.md') && n.startsWith(prefix)); } catch { return false; } })());
  if (!owners.length) return '';
  return `; it is a note about ${owners.length === 1 ? 'another project' : `${owners.length} other projects`} (${owners.slice(0, 3).join(', ')}): run this inside ${owners.length === 1 ? 'that project' : 'the one you mean'}`;
}

/** The copies to act on: only the scope asked for with --user/--project, which must hold one. */
export function scoped(ctx, prefix, scope) {
  const hits = findEntries(ctx, prefix);
  if (!scope) return hits;
  const mine = hits.filter((h) => h.scope === scope);
  if (!mine.length) {
    const other = scope === 'user' ? 'this project' : 'you (all projects)';
    throw new Error(scope === 'project' && !ctx.project ? 'not inside a project (no git repository or agent files here)' : `${hits[0].entry.id} is not stored for ${scope === 'user' ? 'you (all projects)' : 'this project'}, only for ${other}: leave out --${scope}`);
  }
  return mine;
}

/** One copy to act on: the scope asked for with --user/--project, else one that is still in play. */
export function findEntry(ctx, prefix, scope = null) {
  const hits = scoped(ctx, prefix, scope);
  return hits.find((h) => h.entry.status !== 'forgotten') || hits[0];
}

/** What is wrong with config.json, in one sentence, or ''. */
export function configProblem(ctx) {
  const c = ctx.config;
  if (!c.unreadable && !(c.ignored || []).length) return '';
  const file = display(ctx, path.join(ctx.root, 'config.json'));
  return c.unreadable
    ? `harnessmem: ${file} cannot be used: ${c.unreadable}. harnessmem runs on its default settings, and will not change that file, until it is fixed (or deleted).`
    : `harnessmem: in ${file}, ${c.ignored.join('; ')}. ${c.ignored.length === 1 ? 'That setting is' : 'Those settings are'} ignored until it is fixed.`;
}

/** Commands that change settings in config.json stop here while that file cannot be read, before they change anything. */
export function settingsWritable(ctx, why = 'This command changes settings in it') {
  if (ctx.config.unreadable) throw new Error(`${display(ctx, path.join(ctx.root, 'config.json'))} cannot be used: ${ctx.config.unreadable}. ${why}, so it waits until the file is fixed (or deleted); nothing was changed.`);
}

/** No coding agent's folder on this machine at all: worth saying, since "in sync" would be true but useless. */
const LOOKED_FOR = ['~/.claude', '~/.codex', '~/.cursor', '~/.gemini', '~/.config/opencode', '~/.copilot', '~/.devin', '~/.codeium/windsurf', '~/.grok'];
export const noAgents = (ctx) => !ctx.accounts.slots.length && !fs.existsSync(path.join(ctx.home, '.cursor'));
export const noAgentsLine = () => `No coding agent was found on this machine, so there is nothing to sync yet. harnessmem looks for Claude Code, Codex, Grok Build, Gemini CLI or Antigravity, opencode, GitHub Copilot, Windsurf and the Grok Build terminal (${LOOKED_FOR.join(', ')}). Install one and run harnessmem again.`;
