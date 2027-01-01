// Where each harness keeps its memory on disk. Paths checked against each
// harness's documentation in December 2026; see docs/HARNESSES.md.
//
// mode:  'block'  harnessmem reads the file and maintains one marked block inside it
//        'owned'  harnessmem owns the whole file (for harnesses that load a rules directory)
//        'read'   harnessmem only reads it
// whole: when the path is a directory, each file in it is one memory
//        (otherwise one memory per bullet or paragraph)
// personal: private to this user, so not written into files a team shares
//        through git unless asked (--share)
// detect: harnessmem creates the file when one of these paths exists (the harness is installed)
// fallback: when the file is missing the harness reads this one instead, so
//        creating the file would hide the fallback's content from it; harnessmem leaves it alone
// agentDir, notesDir, repoDir: the agent's own folder this file is in, the one it keeps there for a project, or the one
//        in the project itself. Gone, the agent was uninstalled, and what it taught stays (see leaving.js)
// reader: reads a file an agent keeps its own memories in (codex.js, grok.js); idle: the agent does not use that
//        one here, so what it once taught is withdrawn. away: the agent is not on this machine, so a file of its kind is
//        read only if something was learned from it while it was
// scopeOf: what a file's own header says about when its rules apply (see antigravityScope)
// partial: only one of the two agents that share this name reads the file, so the other is still told what is in it
// readsAgentsMd: the harness also loads AGENTS.md, so anything there is already known to it
import fs from 'node:fs';
import path from 'node:path';
import { codexPreferences, codexProjectNotes } from './codex.js';
import { grokPreferences, grokProjectNotes } from './grok.js';
import { lint } from './lint.js';

export const HARNESSES = {
  'claude-code': 'Claude Code',
  'agents-md': 'AGENTS.md',
  codex: 'Codex',
  opencode: 'opencode',
  gemini: 'Gemini CLI / Antigravity',
  // The Cursor app is now Grok Build; its files are still under .cursor.
  cursor: 'Grok Build (Cursor)',
  copilot: 'GitHub Copilot',
  windsurf: 'Windsurf / Devin Desktop',
  grok: 'Grok Build terminal',
  cline: 'Cline',
  extra: 'Extra source',
  'ai-memory': 'ai-memory',
  cloud: 'a cloud session',
};

/**
 * Other names people use for a harness. Every command that takes a harness name (--only, brief --for,
 * hooks install) reads names through this one table, so a name means the same thing everywhere.
 * `grok` is the Grok Build terminal, as in HARNESSES; the Grok Build app (once Cursor) is `grok-build`.
 */
export const HARNESS_ALIASES = { claude: 'claude-code', 'grok-build': 'cursor', 'grok-app': 'cursor', 'grok-terminal': 'grok', antigravity: 'gemini' };

/** The harnesses harnessmem writes to. The rest (Cline, extra sources, ai-memory, cloud sessions) are only read. */
export const WRITTEN = ['claude-code', 'agents-md', 'codex', 'opencode', 'gemini', 'cursor', 'copilot', 'windsurf', 'grok'];

/** A harness's id from any name people use for it, or null. */
export function harnessId(name) {
  const n = String(name || '').trim().toLowerCase();
  return HARNESSES[n] ? n : HARNESS_ALIASES[n] || null;
}

/** Claude Code names a project's folder after its path, with every non-alphanumeric as "-". */
export const slug = (p) => p.replace(/[^A-Za-z0-9]/g, '-');

/**
 * A linked worktree's .git is a file that points into the main checkout's .git.
 * Returns the folder holding the repository's shared git data and the main checkout it
 * belongs to, so a worktree is the same project as the checkout it was made from.
 */
export function repository(project) {
  const dot = path.join(project, '.git');
  const plain = { gitDir: dot, main: project };
  try {
    if (fs.statSync(dot).isDirectory()) return plain;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, 'utf8'));
    if (!m) return plain;
    const own = path.resolve(project, m[1].trim());
    let common = own; // a submodule has no commondir: its git data is its own
    try { common = path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim()); } catch { /* not a worktree */ }
    return { gitDir: common, main: common !== own && path.basename(common) === '.git' ? path.dirname(common) : project };
  } catch { return plain; }
}

/** The main checkout a git worktree belongs to (or the folder itself when it is not a worktree). */
export const mainCheckout = (project) => repository(project).main;

/** The linked worktrees of a main checkout that git still knows about, by path. */
export function worktreesOf(project) {
  const dir = path.join(repository(project).gitDir, 'worktrees');
  const found = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return found; }
  for (const name of names) {
    try { found.push(path.dirname(fs.readFileSync(path.join(dir, name, 'gitdir'), 'utf8').trim())); } catch { /* half-removed */ }
  }
  return found;
}

/** The repository's origin exactly as git's settings have it, or ''. */
function originAsWritten(project) {
  try {
    const cfg = fs.readFileSync(path.join(repository(project).gitDir, 'config'), 'utf8'); // a worktree shares its main checkout's remote
    const m = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(cfg);
    if (m) return m[1];
  } catch { /* no git config */ }
  return '';
}

/** The repository's origin, normalised (host/path, lower case, no scheme, user or .git), or '' when it has none. */
export function originUrl(project) {
  return originAsWritten(project).replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/\.git$/, '').replace(':', '/').toLowerCase();
}

/** What a project is, exactly: its origin when it has one, otherwise its main checkout's path. */
export const projectIdentity = (project) => (originUrl(project) ? `url:${originUrl(project)}` : `path:${mainCheckout(project)}`);

/**
 * The readable name of a project's store folder: its git remote when there is one, so the
 * same repository on two machines shares its memories; otherwise its path. Two different
 * projects can share this name (acme/web-app and acme-web/app); the store keeps them apart
 * with a marker file (see resolveProject in sync.js).
 */
export function projectKey(project) {
  const url = originUrl(project);
  return url ? slug(url).replace(/^-+|-+$/g, '') : slug(mainCheckout(project));
}

const FAMILY_BASE = { 'claude-code': '.claude', codex: '.codex' };

const CURSOR_HEADER = '---\ndescription: Shared memory synced from other coding agents by harnessmem\nalwaysApply: true\n---\n';
const ALWAYS_ON_HEADER = '---\ntrigger: always_on\n---\n';

/** Codex prefers AGENTS.override.md over AGENTS.md when both exist. */
const codexFile = (dir) => {
  const override = path.join(dir, 'AGENTS.override.md');
  return fs.existsSync(override) ? override : path.join(dir, 'AGENTS.md');
};

/**
 * ai-memory (github.com/akitaonrails/ai-memory) keeps a cross-project profile, "how this
 * person usually works", as one Markdown file per entry in `profile/` folders under
 * <data_dir>/wiki/. Those map onto user-level memory, so they are read (never written).
 * Its per-project session pages are left alone: they are summaries, not rules.
 */
function aiMemoryProfiles(home, setting = 'auto') {
  if (!setting) return [];
  const dataDir = setting === 'auto' ? path.join(home, '.local', 'share', 'ai-memory')
    : setting.startsWith('~/') ? path.join(home, setting.slice(2)) : setting;
  const found = [];
  const walk = (dir, depth) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of names) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      if (d.name === 'profile') found.push(path.join(dir, d.name));
      else if (depth < 4) walk(path.join(dir, d.name), depth + 1);
    }
  };
  walk(path.join(dataDir, 'wiki'), 0);
  return found.sort();
}

/** Where one Claude Code account keeps its notes on a project: one folder per checkout, named after its path, and shared across that checkout's worktrees. */
function claudeNotesOf(dir, project) {
  const notesDir = path.join(dir, 'projects', slug(mainCheckout(project)));
  return { agentDir: dir, notesDir, path: path.join(notesDir, 'memory') };
}

/**
 * One Claude Code account's user-level files: what it noted about the user while working in
 * a project (`foreign`: only that account sees it there), its CLAUDE.md, and its rules.
 * `profile` names the account, so what one account already has is not assumed of another.
 */
export function claudeFiles(slot, project = null) {
  const profile = slot.key;
  const d = slot.dir;
  return {
    notes: project ? [{ harness: 'claude-code', profile, ...claudeNotesOf(d, project), mode: 'read', whole: true, personal: true, skip: ['MEMORY.md'], noteType: 'user', foreign: true }] : [],
    guidance: [
      { harness: 'claude-code', profile, agentDir: d, path: path.join(d, 'CLAUDE.md'), mode: 'block', detect: [d] },
      { harness: 'claude-code', profile, agentDir: d, path: path.join(d, 'rules'), mode: 'read' },
    ],
  };
}

/** One Codex account's user-level file. */
export const codexAccountFile = (slot) => ({ harness: 'codex', profile: slot.key, agentDir: slot.dir, path: codexFile(slot.dir), mode: 'block', detect: [slot.dir] });

/** One value from the header of a rule file: a word, a quoted text, a text folded over several lines, or a list. */
function headerValue(lines, name) {
  const at = lines.findIndex((l) => l.startsWith(`${name}:`));
  if (at === -1) return '';
  const first = lines[at].slice(name.length + 1).trim();
  const more = lines.slice(at + 1);
  const end = more.findIndex((l) => l.trim() && !/^\s/.test(l) && !l.startsWith('- '));
  const below = (end === -1 ? more : more.slice(0, end)).map((l) => l.trim()).filter(Boolean);
  const plain = (v) => (/^(["'])(.*)\1$/.exec(v.trim()) || ['', '', v.trim()])[2];
  if (/^[>|][-+\d]*$/.test(first)) return below.join(' ');
  if (!first) return below.every((l) => l.startsWith('- ')) ? below.map((l) => plain(l.slice(2))).join(', ') : '';
  if (first.startsWith('[') && first.endsWith(']')) return first.slice(1, -1).split(',').map(plain).join(', ');
  return /^["']/.test(first) ? plain(first) : [first.replace(/\s#.*$/, ''), ...below].join(' ').trim();
}

/**
 * When a rule of Antigravity's applies, from the header of its file: '' for always, else a few words to put in front
 * of the rule, or null for one that is not to be passed on: a rule the user calls up by hand, a file without a valid
 * trigger, which Antigravity itself leaves out, or a condition too long to repeat with every rule (cut short it would
 * say something else). https://antigravity.google/docs/rules
 */
export function antigravityScope(raw) {
  const lines = raw.slice(0, 8192).replace(/^\uFEFF/, '').split(/\r?\n/);
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (end === -1) return null;
  const value = (name) => headerValue(lines.slice(1, end), name);
  const trigger = value('trigger');
  if (trigger === 'always_on') return '';
  const when = trigger === 'glob' ? value('globs') || value('glob') : trigger === 'model_decision' ? value('description') : '';
  if (!when || when.length > 400 || lint(when).length) return null;
  return trigger === 'glob' ? `For files matching ${when}` : `When this applies (${when})`;
}

/** A rule with the condition it applies under, as one text: whoever is told the one is told the other. */
export const scopedRule = (scope, text) => (scope ? `${scope}: ${text}` : text);

/** Is this a file in one of the folders Antigravity keeps rules in, each with its condition in a header? */
export const antigravityRule = (file) => /[\\/](\.gemini[\\/]config|\.agents?)[\\/]rules[\\/]/.test(file);

/** Is Gemini CLI here too? It shares ~/.gemini with Antigravity, and keeps a settings.json there. */
const geminiCliHere = (home) => fs.existsSync(path.join(home, '.gemini', 'settings.json'));

/** The user-level files of the agents that keep one set (opencode, Gemini, Copilot, Windsurf, Grok Build). */
export function singleFiles(home) {
  const h = (...p) => path.join(home, ...p);
  const DIRS = { opencode: h('.config', 'opencode'), gemini: h('.gemini'), copilot: h('.copilot'), grok: h('.grok') };
  return [
    { harness: 'opencode', path: h('.config', 'opencode', 'AGENTS.md'), mode: 'block', detect: [h('.config', 'opencode')], fallback: h('.claude', 'CLAUDE.md') },
    { harness: 'gemini', path: h('.gemini', 'GEMINI.md'), mode: 'block', detect: [h('.gemini')] },
    // Where only Antigravity looks, and where its /learn command saves what it was taught for every project.
    ...[['AGENTS.md'], ['config', 'AGENTS.md'], ['config', 'GEMINI.md']].map((f) => ({ harness: 'gemini', path: h('.gemini', ...f), mode: 'read', partial: geminiCliHere(home) })),
    { harness: 'gemini', path: h('.gemini', 'config', 'rules'), mode: 'read', scopeOf: antigravityScope, partial: geminiCliHere(home) },
    { harness: 'copilot', path: h('.copilot', 'copilot-instructions.md'), mode: 'block', detect: [h('.copilot')] },
    { harness: 'windsurf', agentDir: h('.devin'), path: h('.devin', 'global_rules.md'), mode: 'block', detect: [h('.devin')] },
    { harness: 'windsurf', agentDir: h('.codeium', 'windsurf'), path: h('.codeium', 'windsurf', 'memories', 'global_rules.md'), mode: 'block' },
    { harness: 'grok', path: h('.grok', 'rules'), mode: 'read', skip: ['harnessmem.md'] },
    ...grokPreferences(home),
    { harness: 'grok', path: h('.grok', 'rules', 'harnessmem.md'), mode: 'owned', header: '', detect: [h('.grok')] },
  ].map((f) => (DIRS[f.harness] ? { agentDir: DIRS[f.harness], ...f } : f));
}

/**
 * The user-level files for one space. `slots` are the accounts (Claude Code, Codex) that belong to it;
 * `legacy` names agents whose default folder was not found, so their usual files are still listed.
 * Only the main space also reads ai-memory and extra sources, and holds the single-set harnesses
 * (minus `held`, those still waiting for a decision or left alone). `promote` false keeps what Codex noted about the user
 * with Codex, as it keeps Claude Code's with the project it was written in.
 */
export function userFiles(home, extra = [], aiMemory = 'auto', project = null, { slots = null, legacy = ['claude-code', 'codex'], space = 'main', held = new Set(), promote = true } = {}) {
  const h = (...p) => path.join(home, ...p);
  const mine = slots || [
    { key: 'claude-code', harness: 'claude-code', dir: h('.claude') },
    { key: 'codex', harness: 'codex', dir: h('.codex') },
  ];
  const all = [...mine, ...(space === 'main' && slots ? legacy.map((f) => ({ key: f, harness: f, dir: h(FAMILY_BASE[f]) })) : [])];
  const claude = all.filter((s) => s.harness === 'claude-code').map((s) => claudeFiles(s, project));
  const codex = all.filter((s) => s.harness === 'codex').map(codexAccountFile);
  // Last, so that a memory also written in a file of the user's own is recorded as coming from there.
  const learned = all.filter((s) => s.harness === 'codex').flatMap((s) => codexPreferences(s, { on: promote }));
  if (space !== 'main') return [...claude.flatMap((c) => c.notes), ...claude.flatMap((c) => c.guidance), ...codex, ...learned];
  return [
    // What Claude Code noted about the user while working in this project is about the user, not the
    // project, so it belongs with their preferences everywhere. `foreign`: Claude Code only sees it here.
    ...claude.flatMap((c) => c.notes),
    ...aiMemoryProfiles(home, aiMemory).map((p) => ({ harness: 'ai-memory', path: p, mode: 'read', whole: true, skipPrefix: '_' })),
    ...extra.map((p) => ({ harness: 'extra', path: p.startsWith('~/') ? h(p.slice(2)) : p, mode: 'read', whole: true, skip: ['MEMORY.md', 'README.md'] })),
    ...claude.flatMap((c) => c.guidance),
    ...codex,
    ...singleFiles(home).filter((f) => !held.has(f.harness)),
    ...learned,
  ];
}

/**
 * The context files Gemini CLI is set to load (`context.fileName` in its settings, the project's over the
 * user's), or null when nothing says so and it loads only GEMINI.md.
 */
function geminiContextFiles(home, project) {
  for (const file of [path.join(project, '.gemini', 'settings.json'), path.join(home, '.gemini', 'settings.json')]) {
    let names;
    try { names = (JSON.parse(fs.readFileSync(file, 'utf8')).context || {}).fileName; } catch { continue; }
    if (typeof names === 'string') return [names];
    if (Array.isArray(names)) return names.filter((n) => typeof n === 'string');
  }
  return null;
}

export function projectFiles(home, project, { promote = true, slots = null, held = new Set() } = {}) {
  const h = (...p) => path.join(home, ...p);
  const p = (...q) => path.join(project, ...q);
  // GEMINI.md is shared by Gemini CLI and Antigravity. Antigravity also reads AGENTS.md; Gemini CLI reads it only when
  // its settings name it. With Gemini CLI there too (it keeps a settings.json) and not set to, GEMINI.md gets everything.
  const antigravity = [h('.gemini', 'config'), h('.gemini', 'antigravity-cli')].some((d) => fs.existsSync(d));
  const geminiFiles = geminiContextFiles(home, project);
  const geminiCli = geminiCliHere(home);
  const geminiReadsAgentsMd = geminiFiles ? geminiFiles.includes('AGENTS.md') : antigravity && !geminiCli;
  // Codex reads AGENTS.override.md instead of AGENTS.md when both are there; every other harness still reads AGENTS.md.
  const override = p('AGENTS.override.md');
  const overridden = fs.existsSync(override);
  // Uninstalling Claude Code takes the project's .claude folder too. Without Claude Code here, that is what its going means.
  const claudeHere = fs.existsSync(h('.claude')) || (slots || []).some((s) => s.harness === 'claude-code');
  const inClaude = claudeHere ? {} : { repoDir: p('.claude') };
  return [
    // AGENTS.md goes first: several harnesses below also read it.
    { harness: 'agents-md', path: p('AGENTS.md'), mode: 'block', detect: [...(overridden ? [] : [h('.codex')]), h('.config', 'opencode'), h('.grok')] },
    ...(overridden ? [{ harness: 'codex', path: override, mode: 'block' }] : []),
    // Claude Code reads AGENTS.md only while the project has no CLAUDE.md of its own.
    { harness: 'claude-code', path: p('CLAUDE.md'), mode: 'block', detect: [h('.claude')], fallback: p('AGENTS.md'), fallbackUnless: [p('.claude', 'CLAUDE.md'), p('CLAUDE.local.md')] },
    { harness: 'claude-code', ...inClaude, path: p('.claude', 'CLAUDE.md'), mode: 'read' },
    { harness: 'claude-code', ...inClaude, path: p('.claude', 'rules'), mode: 'read' },
    { harness: 'claude-code', path: p('CLAUDE.local.md'), mode: 'read', personal: true },
    // Each of the user's accounts has notes of its own; a project's notes are the project's, whichever account wrote them.
    ...(slots || [{ key: 'claude-code', dir: h('.claude') }]).filter((s) => !s.harness || s.harness === 'claude-code').map((s) => (
      { harness: 'claude-code', profile: s.key, ...claudeNotesOf(s.dir, project), mode: 'read', whole: true, personal: true, skip: ['MEMORY.md'], ...(promote ? { exceptType: 'user' } : {}) })),
    { harness: 'gemini', path: p('GEMINI.md'), mode: 'block', detect: [h('.gemini')], readsAgentsMd: geminiReadsAgentsMd },
    // Antigravity's own folders in a project, where its /learn command saves what it was taught here. Read where Antigravity is.
    ...(held.has('gemini') ? [] : ['AGENTS.md', 'GEMINI.md']).map((f) => ({ harness: 'gemini', path: p('.agents', f), mode: 'read', partial: geminiCli, away: !antigravity })),
    ...(held.has('gemini') ? [] : ['.agents', '.agent']).map((d) => ({ harness: 'gemini', path: p(d, 'rules'), mode: 'read', scopeOf: antigravityScope, partial: geminiCli, away: !antigravity })),
    { harness: 'cursor', path: p('.cursorrules'), mode: 'read' },
    { harness: 'cursor', path: p('.cursor', 'rules'), mode: 'read', whole: true, skip: ['harnessmem.mdc'] },
    { harness: 'cursor', path: p('.cursor', 'rules', 'harnessmem.mdc'), mode: 'owned', header: CURSOR_HEADER, detect: [p('.cursor')], readsAgentsMd: true },
    { harness: 'copilot', path: p('.github', 'copilot-instructions.md'), mode: 'block', readsAgentsMd: true },
    { harness: 'windsurf', path: p('.windsurf', 'rules'), mode: 'read', whole: true, skip: ['harnessmem.md'] },
    { harness: 'windsurf', path: p('.devin', 'rules'), mode: 'read', whole: true, skip: ['harnessmem.md'] },
    { harness: 'windsurf', path: p('.devin', 'rules', 'harnessmem.md'), mode: 'owned', header: ALWAYS_ON_HEADER, detect: [p('.devin')], readsAgentsMd: true },
    { harness: 'windsurf', path: p('.windsurf', 'rules', 'harnessmem.md'), mode: 'owned', header: ALWAYS_ON_HEADER, detect: [p('.windsurf')], fallback: p('.devin'), readsAgentsMd: true },
    { harness: 'grok', path: p('.grok', 'rules'), mode: 'read' },
    { harness: 'cline', path: p('.clinerules'), mode: 'read' },
    { harness: 'cline', path: p('.cline', 'rules'), mode: 'read' },
    ...(held.has('grok') ? [] : grokProjectNotes(home, originAsWritten(project), [project, mainCheckout(project), ...worktreesOf(project)])),
    // What Codex noted for itself about this project, whichever of the user's accounts it was signed in to.
    ...(slots || [{ key: 'codex', harness: 'codex', dir: h('.codex') }]).filter((s) => s.harness === 'codex').flatMap(codexProjectNotes),
  ];
}
