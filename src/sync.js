// Read every harness's memory into the store, then write each harness what it is missing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnGit } from './run.js';
import { Store, isPrivateNote, isAgentsOwn, storeIndex, SESSION, KEPT } from './store.js';
import { sessionOf } from './codex.js';
import { agentsMemory } from './agents.js';
import { slug, scopedRule, userFiles, projectFiles, claudeFiles, codexAccountFile, singleFiles, projectKey, projectIdentity, mainCheckout, originUrl, worktreesOf } from './adapters.js';
import { loadAccounts, MAIN } from './accounts.js';
import { DEFAULTS, loadConfig, readLocal, writeLocal, updateConfig, syncedProjects, machineId, writesProject } from './config.js';
import { createHash } from 'node:crypto';
import { applyFlags, selectForBudget, topicOf, lookAgain } from './flags.js';
import * as git from './git.js';
import { cloudOn, cloudPull, cloudPush, cloudBranch, cloudSetting, pointer, cachedVisibility, codeBranch } from './cloud.js';
import { parseItems, stripFrontmatter, wholeNote, stripBlock, idOf, importsOf, renderBlock, applyBlock, normalize, bulletOf } from './parse.js';
import { agentFolders, beingDeleted, claudeNotes, deletedHere } from './leaving.js';
import { writeFileAtomic, markdownFiles, acquireLock, lockHolder, failureReason, testPause, sleep } from './disk.js';

const exists = (p) => fs.existsSync(p);
/** Is this path really not there? One that may not be looked at is not gone. */
const absent = (p) => { try { fs.statSync(p); return false; } catch (err) { return err.code === 'ENOENT' || err.code === 'ENOTDIR'; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

/**
 * A guidance file's text, or null when it cannot be read. One that is not UTF-8 (saved as Latin-1 by an
 * older editor, say) throws: decoding it would replace the user's own characters, and writing that back
 * would lose them, so such a file is neither read nor written.
 */
function readGuidance(p) {
  let buf;
  try { buf = fs.readFileSync(p); } catch { return null; }
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf)) throw Object.assign(new Error('it is not UTF-8 text, so harnessmem leaves it exactly as it is'), { code: 'ENOTUTF8' });
  return text;
}

/** Where a repository's file really is, when that is outside the repository (a committed symlink can point anywhere), else null. */
function outside(project, file) {
  let real;
  try { real = fs.realpathSync(file); } catch { return null; }
  let root = project;
  try { root = fs.realpathSync(project); } catch { /* compared as given */ }
  return real === root || real.startsWith(root + path.sep) ? null : real;
}
const outsideError = (real) => Object.assign(new Error(`it is a link to ${real}, outside the project, so harnessmem does not read it`), { code: 'EOUTSIDE' });

function findProject(cwd, home) {
  if (agentsMemory(cwd)) return null; // Codex keeps its memories in a git repository, and works on them there
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (dir === home) break;
    if (exists(path.join(dir, '.git'))) return dir;
    if (dir === path.dirname(dir)) break;
  }
  const markers = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursor', '.cursorrules'];
  return cwd !== home && markers.some((m) => exists(path.join(cwd, m))) ? cwd : null;
}

/**
 * Which store folder a project uses. The folder is named after the project's remote or path,
 * and holds a marker saying exactly which project it belongs to, so two projects whose names
 * collide never share notes or settings. This machine also remembers which folder each
 * checkout used, so a project that gains a remote later keeps its notes (see adoptProject).
 * Reads only; returns { key, identity, moveFrom }.
 */
function resolveProject(root, project) {
  const identity = projectIdentity(project);
  const slugKey = projectKey(project);
  let marker = null;
  try { marker = fs.readFileSync(path.join(root, 'projects', slugKey, '.origin'), 'utf8').trim(); } catch { /* none yet */ }
  const key = marker && marker !== identity
    ? `${slugKey}-${createHash('sha256').update(identity).digest('hex').slice(0, 6)}`
    : slugKey;
  const previous = readLocal(root, 'projects')[mainCheckout(project)];
  // A folder follows its checkout only when it was keyed by the checkout's path and the checkout has since
  // gained a remote. A folder marked as another repository's belongs to that repository: this path was reused.
  let oldMarker = null;
  if (previous) { try { oldMarker = fs.readFileSync(path.join(root, 'projects', previous, '.origin'), 'utf8').trim(); } catch { /* none */ } }
  const mine = !oldMarker || oldMarker === `path:${mainCheckout(project)}`;
  const moveFrom = previous && mine && previous !== key && exists(path.join(root, 'projects', previous)) && !exists(path.join(root, 'projects', key)) ? previous : null;
  // Until the move happens (on the next real sync), keep using the folder that has the notes.
  return { key: moveFrom || key, identity, moveTo: moveFrom ? key : null };
}

/** Record which project a store folder belongs to, and carry a project's notes over when its name changed. */
function adoptProject(ctx, scope) {
  const notes = [];
  // Moving the folder means moving its settings too, which cannot be done while config.json is unreadable.
  if (scope.moveTo && !ctx.config.unreadable) {
    const from = path.join(ctx.root, 'projects', scope.key);
    const to = path.join(ctx.root, 'projects', scope.moveTo);
    try {
      fs.renameSync(from, to);
      updateConfig(ctx.root, (cfg) => {
        if (cfg.projects && cfg.projects[scope.key]) { cfg.projects[scope.moveTo] = cfg.projects[scope.key]; delete cfg.projects[scope.key]; }
      });
      ctx.config = loadConfig(ctx.root);
      scope.key = scope.moveTo;
      scope.storeDir = to;
      try { writeFileAtomic(path.join(to, '.origin'), scope.identity + '\n'); } catch { /* the marker is rewritten below if missing */ }
      notes.push(`${path.basename(ctx.project)} is now identified by its git remote; its notes and settings moved with it.`);
    } catch { /* leave it where it is; try again next time */ }
    scope.moveTo = null;
  }
  try {
    if (exists(scope.storeDir)) {
      const marker = path.join(scope.storeDir, '.origin');
      if (!exists(marker)) writeFileAtomic(marker, scope.identity + '\n');
      const seen = readLocal(ctx.root, 'projects');
      const main = mainCheckout(ctx.project);
      if (seen[main] !== scope.key) writeLocal(ctx.root, 'projects', { ...seen, [main]: scope.key });
    }
  } catch { /* bookkeeping only */ }
  return notes;
}

function buildScopes(ctx) {
  const { home, root, project, config, accounts, resolved } = ctx;
  const promote = config.promote_user_notes !== false;
  const promoted = promote ? project : null;
  const accepted = accounts.slots.filter((s) => s.state === 'accepted');
  const inSpace = (space) => accepted.filter((s) => s.space === space && s.kind !== 'single');
  return [
    { name: 'user', space: MAIN, storeDir: path.join(root, 'user'), files: userFiles(home, config.extra_sources || [], config.ai_memory, promoted, { slots: inSpace(MAIN), legacy: accounts.legacy, held: accounts.held, promote }), base: home },
    // An account kept apart from the rest has a store of its own, so nothing is shared by accident.
    ...accounts.spaces.map((space) => ({ name: 'user', space, storeDir: path.join(root, 'spaces', space), files: userFiles(home, [], false, promoted, { slots: inSpace(space), space, promote }), base: home })),
    ...(project
      ? [{ name: 'project', ...resolved, storeDir: path.join(root, 'projects', resolved.key), files: projectFiles(home, project, { promote, slots: accepted.filter((s) => s.harness === 'claude-code' || (s.harness === 'codex' && s.space === MAIN)), held: accounts.held }), base: project }]
      : []),
  ];
}

const MINUTE = 60 * 1000;
const FOLDERS_KEPT = 1000;

/**
 * Did something that ran in a folder happen in this project? Codex keeps its notes on every project together, each
 * naming the folder it ran in: any folder of the project, of one of its worktrees, or of another clone of the same
 * repository. A repository inside the project is its own project.
 * Once a folder is gone nothing tells what it was, and its path may have been used again for something else since. So
 * this machine remembers when it last saw a folder as this project's, and what happened there later does not count.
 * Returns { test: (folder, when it happened) => boolean, save() }.
 */
function projectTest(ctx) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };
  const [home, here] = [real(ctx.home), real(ctx.project)];
  const url = originUrl(ctx.project);
  const main = real(mainCheckout(ctx.project));
  const project = projectIdentity(ctx.project);
  const ids = new Set([project, `path:${mainCheckout(ctx.project)}`]); // before it had a remote it was known by its path
  const now = Date.now();
  const seen = readLocal(ctx.root, 'folders');
  const learned = {}; // folder -> when it was seen as this project's, or null: it is something else's now
  const last = (from) => (Object.hasOwn(seen, from) && seen[from] && ids.has(seen[from].project) ? Date.parse(seen[from].at) : 0);
  const saw = (from) => { if (!(now - last(from) < 5 * MINUTE)) learned[from] = { project, at: new Date(now).toISOString() }; };
  saw(here);
  const answers = new Map();
  /** Until when what happened in this folder is this project's, in milliseconds: 0 never, Infinity to this day. */
  const until = (folder) => {
    const dir = folder === '~' || folder.startsWith('~/') ? path.join(ctx.home, folder.slice(1)) : folder;
    if (!path.isAbsolute(dir)) return 0;
    const from = real(path.resolve(dir));
    if (!exists(from)) return last(from) && last(from) + 10 * MINUTE; // it is noted every few minutes at most
    const found = findProject(from, home);
    const ours = found ? real(mainCheckout(found)) === main || (!!url && originUrl(found) === url) : from === here || from.startsWith(here + path.sep);
    if (ours) saw(from);
    else if (last(from)) learned[from] = null;
    return ours ? Infinity : 0;
  };
  return {
    test(folder, when) {
      if (!answers.has(folder)) answers.set(folder, until(folder));
      const end = answers.get(folder);
      return end === Infinity || when <= end; // of a folder that is gone, only what says when it happened
    },
    save() {
      if (!Object.keys(learned).length) return;
      try {
        const all = Object.entries({ ...readLocal(ctx.root, 'folders'), ...learned }).filter(([, v]) => v && v.at);
        writeLocal(ctx.root, 'folders', Object.fromEntries(all.sort((x, y) => String(y[1].at).localeCompare(String(x[1].at))).slice(0, FOLDERS_KEPT)));
      } catch { /* learned again next time */ }
    },
  };
}

export function context({ cwd = process.cwd(), env = process.env } = {}) {
  const home = env.HARNESSMEM_HOME_DIR || os.homedir();
  const root = env.HARNESSMEM_STORE || path.join(home, '.harnessmem');
  const project = findProject(path.resolve(cwd), home);
  const ctx = { home, root, project, env };
  reload(ctx);
  return ctx;
}

/** Does the store hold any memories of the user's own? (After a fetch, this says whether the remote had some.) */
const hasMemories = (root) => { try { return fs.readdirSync(path.join(root, 'user')).some((n) => n.endsWith('.md')); } catch { return false; } };

/**
 * An account that has not been decided about must not carry harnessmem's rules: they were put there
 * for another account (the one that used to be signed in to this folder, or the copy it was made from).
 * Takes out the managed block from its files.
 */
function clearUndecided(ctx, { dryRun = false } = {}) {
  const cleared = [];
  for (const slot of ctx.accounts.slots.filter((s) => s.state === 'pending')) {
    const files = slot.harness === 'claude-code' ? claudeFiles(slot).guidance
      : slot.harness === 'codex' ? [codexAccountFile(slot)]
        : singleFiles(ctx.home).filter((f) => f.harness === slot.harness);
    for (const f of files) {
      if (f.mode === 'read' || !exists(f.path)) continue;
      try {
        const real = fs.realpathSync(f.path);
        if (f.mode === 'owned') { cleared.push({ slot, file: f.path }); if (!dryRun) fs.rmSync(real, { force: true }); continue; }
        const before = readGuidance(real);
        if (before === null) continue;
        const after = applyBlock(before, '');
        if (after === before) continue;
        cleared.push({ slot, file: f.path });
        if (!dryRun) writeFileAtomic(real, after);
      } catch { /* read-only or odd: left as it is */ }
    }
  }
  return cleared;
}

/**
 * A file as the store records it: as display() shows it, except that a Claude Code project memory folder under
 * the home folder (named after a checkout's full path, user name included) is named by a hash of that name.
 */
export function hidePath(shown) {
  if (!shown.startsWith('~/') && !path.isAbsolute(shown)) return shown; // a project's own file, relative to it
  return shown.replace(/(^|\/)projects\/([^/]+)(?=\/memory(\/|$))/, (_, a, folder) => `${a}projects/${createHash('sha256').update(folder).digest('hex').slice(0, 8)}`);
}

/** A path as shown to people and recorded as provenance. */
export function display(ctx, p) {
  if (ctx.project && (p === ctx.project || p.startsWith(ctx.project + path.sep))) return path.relative(ctx.project, p) || '.';
  if (p.startsWith(ctx.home + path.sep)) return '~/' + path.relative(ctx.home, p).split(path.sep).join('/');
  return p;
}

const staleCache = new Map();
/**
 * Files in this checkout that are out of date: the default branch has changed (or deleted)
 * them since this branch split off, and neither this branch's commits nor an uncommitted
 * edit touched them. An old clone, or a branch that is behind, would otherwise keep feeding
 * rules the project has already rewritten.
 * Returns { ref, files: Map(path -> 'changed' | 'deleted'), commit }, where ref is the default branch
 * ('' when there is none) and commit names this checkout's commit and that branch's, for caches.
 */
export function staleFiles(project) {
  if (staleCache.has(project)) return staleCache.get(project);
  const none = { ref: '', files: new Map(), commit: '' };
  staleCache.set(project, none);
  const run = (...args) => spawnGit(['-C', project, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = (r) => (r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []);
  // Every candidate for the default branch in one look: where origin's HEAD points, then the usual names.
  const listed = run('for-each-ref', '--format=%(refname) %(objectname) %(symref)', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master');
  if (listed.status !== 0) return none; // not a git repository
  const refs = new Map(lines(listed).map((l) => { const [name, sha, symref] = l.split(' '); return [name, { sha, symref }]; }));
  const short = (name) => name.replace(/^refs\/remotes\//, '').replace(/^refs\/heads\//, '');
  const originHead = refs.get('refs/remotes/origin/HEAD');
  const candidates = [
    ...(originHead && originHead.symref ? [[short(originHead.symref), originHead.sha]] : []),
    ...['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master'].filter((n) => refs.has(n)).map((n) => [short(n), refs.get(n).sha]),
  ];
  const head = run('rev-parse', '-q', '--verify', 'HEAD^{commit}').stdout.trim();
  if (!head) return none;
  const [ref, tip] = candidates[0] || ['', ''];
  const found = { ref, files: new Map(), commit: `${head}:${tip}` };
  staleCache.set(project, found);
  if (!ref || head === tip) return found;
  const base = run('merge-base', 'HEAD', tip).stdout.trim();
  if (!base || base === tip) return found; // nothing on the default branch that this checkout lacks
  // An uncommitted edit counts, unless all it amounts to is harnessmem's own managed block:
  // the tool writes that block itself, and it must not make an outdated file look current.
  const edited = lines(run('status', '--porcelain')).map((l) => l.slice(3).replace(/^.* -> /, '')).filter((name) => {
    const committed = run('show', `HEAD:${name}`);
    const onDisk = readText(path.join(project, name));
    if (committed.status !== 0 || onDisk === null) return true;
    return stripBlock(onDisk).trim() !== stripBlock(committed.stdout).trim();
  });
  const touchedHere = new Set([...lines(run('diff', '--name-only', base, 'HEAD')), ...edited]);
  for (const l of lines(run('diff', '--name-status', '--no-renames', base, tip))) {
    const [status, name] = l.split('\t');
    if (name && !touchedHere.has(name)) found.files.set(name, status === 'D' ? 'deleted' : 'changed');
  }
  return found;
}

/**
 * The memories a file holds, as [{ text, section, file }].
 * where: { project, home, worktree, known }
 *   project   the checkout, when reading a project's files: what lies outside it is not read
 *   home      harnessmem's home folder, where `@~/` imports point (required)
 *   worktree  true in a linked git worktree: its own copy of a file is that branch's (see below)
 *   known     (file) => (text) => was this memory delivered to that file, for parseItems
 */
function readMemories(f, { project = null, home, worktree = false, known = () => null } = {}) {
  // `~/` in an import is harnessmem's home (HARNESSMEM_HOME_DIR in tests), never guessed from the process.
  if (!home) throw new Error('readMemories needs the home folder');
  const stale = project ? staleFiles(project) : { ref: '', files: new Map() };
  const inProject = (file) => !!project && file.startsWith(project + path.sep);
  // What to import from a file: its text here, or the default branch's text when this copy is out of date.
  // raw null: nothing is imported from this copy at all (it is still known to the harness that reads it).
  const current = (file, raw) => {
    const rel = inProject(file) ? path.relative(project, file).split(path.sep).join('/') : null;
    const state = rel ? stale.files.get(rel) : null;
    if (state) {
      out.stale.push(file);
      if (state === 'deleted') return { raw: '', staleRaw: raw };
      const shown = spawnGit(['-C', project, 'show', `${stale.ref}:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return shown.status === 0 ? { raw: shown.stdout, staleRaw: raw } : { raw, staleRaw: null };
    }
    // A linked worktree is one branch's checkout. What its copy says differently from the default branch
    // (or says in a file the default branch does not have) belongs to that branch: the harnesses here
    // know it, but it is not shared with the main checkout, which could never withdraw it once the
    // worktree is gone. Where the branch rewrote a file, the main checkout's version is not handed back.
    if (worktree && rel) {
      const shown = stale.ref ? spawnGit(['-C', project, 'show', `${stale.ref}:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) : null;
      const plain = (t) => stripBlock(t).replace(/\r\n/g, '\n').trim();
      if (shown && shown.status === 0 && plain(shown.stdout) === plain(raw)) return { raw, staleRaw: null };
      if (shown && shown.status === 0) out.superseded.push(file);
      return { raw: null, staleRaw: raw };
    }
    return { raw, staleRaw: null };
  };
  // A repository's file whose real place is outside the repository is not read: it could be anything of the user's.
  const refuse = (file) => {
    const real = inProject(file) ? outside(project, file) : null;
    if (real) out.skipped.push({ path: file, error: outsideError(real).message });
    return !!real;
  };
  const read = (file) => {
    try { return readGuidance(file); } catch (err) { out.skipped.push({ path: file, error: err.message }); return null; }
  };
  const out = [];
  out.files = []; // every file actually read, including ones that held no memory
  out.dirs = [];  // every folder whose listing was read
  out.stale = []; // files read from the default branch because this checkout's copy is out of date
  out.superseded = []; // files this worktree's branch rewrote
  out.skipped = []; // [{ path, error }]: files left unread, and why
  let isDir = false;
  try { isDir = fs.statSync(f.path).isDirectory(); } catch { return out; }
  if (refuse(f.path)) return out;
  if (isDir) {
    out.dirs.push(f.path);
    for (const file of markdownFiles(f.path, f.skip, f.skipPrefix)) {
      if (refuse(file)) continue;
      const onDisk = read(file);
      if (onDisk === null) continue;
      out.dirs.push(path.dirname(file));
      const { raw, staleRaw } = current(file, onDisk);
      if (raw !== null) out.files.push(file);
      // The harness in this checkout still reads the old copy, so it "knows" what that says.
      if (staleRaw !== null) {
        if (f.whole) { const t = stripFrontmatter(staleRaw).trim(); if (normalize(t).length >= 4) out.push({ text: t, section: '', file, knownOnly: true }); }
        else for (const it of parseItems(staleRaw, { known: known(file) })) out.push({ ...it, file, knownOnly: true });
      }
      if (raw === null) continue;
      const scoped = f.scopeOf ? f.scopeOf(raw) : '';
      if (scoped === null) continue;
      if (f.whole) {
        const note = wholeNote(raw, f);
        if (note) out.push({ ...note, section: note.title, file });
      } else {
        for (const it of parseItems(raw, { known: known(file) })) out.push({ ...it, text: scopedRule(scoped, it.text), file });
      }
    }
    return out;
  }
  const onDisk = read(f.path);
  if (onDisk === null) return out;
  const { raw, staleRaw } = current(f.path, onDisk);
  if (raw !== null) out.files.push(f.path);
  if (staleRaw !== null) for (const it of parseItems(staleRaw, { known: known(f.path) })) out.push({ ...it, file: f.path, knownOnly: true });
  if (raw !== null) for (const it of parseItems(raw, { known: known(f.path) })) out.push({ ...it, file: f.path });
  // Files pulled in with @imports are already known to this harness.
  for (const imp of importsOf(onDisk)) {
    const target = imp.startsWith('~/') ? path.join(home, imp.slice(2)) : path.resolve(path.dirname(f.path), imp);
    const sub = readText(target);
    if (sub !== null) for (const it of parseItems(sub)) out.push({ ...it, file: target, imported: true });
  }
  return out;
}

/** Is this file committed to the repository (as opposed to merely sitting in the folder)? */
function isTracked(project, file) {
  if (!project || !file.startsWith(project + path.sep) || !exists(path.join(project, '.git')) || !exists(file)) return false;
  return spawnGit(['-C', project, 'ls-files', '--error-unmatch', '--', file], { stdio: 'ignore' }).status === 0;
}

function gitIgnored(project, file) {
  if (!exists(path.join(project, '.git'))) return true; // not shared through git at all
  const r = spawnGit(['-C', project, 'check-ignore', '-q', file], { stdio: 'ignore' });
  return r.status === 0;
}

/** gitIgnored for many files with one git run: a function of a file. Falls back to one run each when git refuses the list. */
function ignoredAmong(project, files) {
  if (!exists(path.join(project, '.git'))) return () => true;
  const r = spawnGit(['-C', project, 'check-ignore', '--stdin', '-z'], { encoding: 'utf8', input: files.join('\0') + '\0' });
  if (r.status !== 0 && r.status !== 1) return (file) => gitIgnored(project, file); // e.g. a path behind a symlink
  const ignored = new Set(r.stdout.split('\0').filter(Boolean).map((p) => path.resolve(project, p)));
  return (file) => ignored.has(path.resolve(file));
}

const EMPTY_RECHECK_MS = 200;

/**
 * Files that read as empty although this store still holds rules read from them. Another program may be in the
 * middle of saving one (not every program writes all at once), and withdrawing its rules everywhere because of
 * that moment would be a loss. Such a file is looked at again a moment later: if it has text by then, it and its
 * rules are left alone on this sync; if it is still empty, the person emptied it. Returns the files to leave alone.
 */
function suddenlyEmpty(store, origins, readFrom) {
  const hold = new Set();
  const empty = [...readFrom].filter(([shown, file]) => {
    const text = readText(file);
    return text !== null && !text.trim() &&
      [...store.entries.values()].some((e) => ['active', 'flagged'].includes(e.status) && origins.includes(e.origin) && e.source_file === shown);
  });
  if (!empty.length) return hold;
  sleep(EMPTY_RECHECK_MS);
  testPause('empty-recheck');
  for (const [shown, file] of empty) if ((readText(file) || '').trim()) hold.add(shown);
  return hold;
}

/** A repository's own files may not lead the write outside the repository (a committed symlink could point anywhere). */
const withinProject = (ctx, scope, f) => (scope.name === 'project' && ctx.project && path.resolve(f.path).startsWith(ctx.project + path.sep) ? ctx.project : null);

/**
 * Write a harness file. `before` is what this sync read and based its decision on; if the file says something
 * else now (the person saved it, or another program did), the block change is made to what is there now
 * instead, so nothing written meanwhile is lost.
 */
function writeHarnessFile(file, before, change, within) {
  testPause('before-write');
  const now = exists(file) ? readGuidance(file) : '';
  if (now === null) throw new Error('it could not be read as a file');
  const after = now === before ? change(before) : change(now);
  if (after === now && exists(file)) return;
  writeFileAtomic(file, after, { within });
}

/**
 * Sync one scope. Returns a report; with dryRun nothing on disk changes.
 * opts: { dryRun, share, only: [harness], now }
 */
export function syncScope(ctx, scope, opts = {}) {
  const { dryRun = false, share = false, only = null, now = new Date() } = opts;
  const store = new Store(scope.storeDir, { dryRun });
  const report = { scope: scope.name, space: scope.space || MAIN, imported: [], quarantined: [], flagged: [], writes: [], untouched: [], stale: [], skipped: [], withheld: 0, store };
  const known = new Map(); // harness -> Set of memory ids it already has (every account of it together)
  const knows = (h) => known.get(h) || known.set(h, new Set()).get(h);
  const knownBy = new Map(); // account -> Set of memory ids that one account already has
  const knowsBy = (k) => knownBy.get(k) || knownBy.set(k, new Set()).get(k);
  const delivered = new Map(); // harness -> Set of memory ids this run put (or left) in a file it reads
  const delivers = (h) => delivered.get(h) || delivered.set(h, new Set()).get(h);
  // Memories found in one run get rising timestamps, so they keep the order they were written in.
  let seq = 0;
  // Where this run is reading from: this machine, and for a project this checkout (a worktree counts as its
  // main checkout). A memory is only ever withdrawn by the place that imported it, so an older clone or
  // another computer cannot retire it.
  const machine = machineId(ctx.root, { save: !dryRun });
  const originOf = (checkout) => createHash('sha256').update(`${machine}|${checkout}`).digest('hex').slice(0, 8);
  const worktree = scope.name === 'project' && mainCheckout(ctx.project) !== ctx.project;
  const origin = originOf(scope.name === 'project' ? mainCheckout(ctx.project) : '');
  // What an agent keeps for itself is this machine's, not a checkout's: every clone of a project here reads the same.
  const shared = originOf('');
  // Earlier versions recorded a worktree by its own path; what one of this checkout's worktrees imported is this checkout's too.
  const ours = new Set([origin, shared, ...(scope.name === 'project' ? worktreesOf(ctx.project).map(originOf) : [])]);
  const seenAt = new Map(); // id -> the first file it was really read from this run
  const inFile = new Map(); // file as recorded in source_file -> ids found in it this run
  const dirsRead = new Set();
  const missing = new Set(); // sources looked for that are not there at all (a deleted file or folder)
  const superseded = new Set(); // files this worktree's branch rewrote: what the main checkout's copy says is not handed back here
  const unread = new Set(); // files skipped while reading, so not written either
  const readFrom = new Map(); // file as recorded in source_file -> its path
  // Notes about the user that an earlier version kept with the project move to the user store, along
  // with every decision made about them (forgotten, pinned, kept off the cloud branch, held, settled).
  let projectStore = null;
  const earlierCopy = (id) => {
    const proj = ctx.scopes.find((s) => s.name === 'project');
    if (!proj || scope.name !== 'user') return null;
    projectStore = projectStore || new Store(proj.storeDir, { dryRun });
    return projectStore.entries.get(id) || null;
  };

  // Claude Code names a project's memory folder after the project's full path, home folder and user name
  // included. What it noted there travels with the store (as your general preferences, or with a project whose
  // sync is on), so that folder is recorded by a hash; where it really is stays in this machine's local state.
  const sources = readLocal(ctx.root, 'sources');
  const local = {};
  const recordedAs = new Map(); // file -> what recorded() said, asked for every memory read from it
  const recorded = (f, file) => {
    if (!recordedAs.has(file)) recordedAs.set(file, recordedOnce(f, file));
    return recordedAs.get(file);
  };
  const recordedOnce = (f, file) => {
    const shown = display(f.reader ? { ...ctx, project: null } : ctx, file);
    const label = hidePath(shown);
    if (label !== shown && sources[label] !== shown) local[label] = shown;
    return label;
  };
  // Where a recorded file really is on this machine.
  const realPath = (shown) => {
    const real = local[shown] || sources[shown] || shown;
    return real.startsWith('~/') ? path.join(ctx.home, real.slice(2)) : path.resolve(ctx.project || ctx.home, real);
  };

  // What harnessmem delivered to a file, as far as it can tell: memories it holds that came from somewhere else.
  // Only these can be recognised as the remains of a block that lost its end marker.
  const knownIn = (f) => (file) => {
    const here = recorded(f, file);
    return (text) => { const e = store.entries.get(idOf(text)); return !!e && e.source_file !== here; };
  };

  const inProject = scope.name === 'project' ? projectTest(ctx) : undefined;
  const back = []; // withdrawn earlier, and said again now
  const current = (e) => ['active', 'flagged'].includes(e.status);
  // An agent's folder that went, or was deleted and made again, takes nothing it taught with it (see leaving.js).
  const folders = agentFolders(ctx.root, scope.storeDir, scope.files);
  const before = new Set(folders.lost.size ? [...store.entries.values()].filter(current).map((e) => e.id) : []);
  const taughtBy = (f) => [...store.entries.values()].some((e) => current(e) && `${e.source_file}/`.startsWith(`${recorded(f, f.path)}/`));
  const forgottenSessions = new Set(store.byStatus('forgotten').filter((e) => e.kind === SESSION).map((e) => sessionOf(e.source_file)));

  // 1. Read.
  for (const f of scope.files) {
    if (f.mode === 'owned') continue;
    if (f.unknown) { if (f.unknown !== true) report.skipped.push({ file: f, error: f.unknown }); continue; } // nothing can be told from it, so nothing it taught is withdrawn
    if (f.idle) { missing.add(recorded(f, f.path)); continue; }
    if (f.away && !taughtBy(f)) continue;
    let found;
    // One odd file (unreadable, a folder where a file should be) must not stop everything else.
    try { found = f.reader ? f.reader(f, { inProject: inProject && inProject.test, read: readGuidance }) : readMemories(f, { project: scope.name === 'project' ? ctx.project : null, home: ctx.home, worktree, known: knownIn(f) }); }
    catch (err) { report.skipped.push({ file: f, error: err.message }); continue; }
    if (absent(f.path)) missing.add(recorded(f, f.path));
    for (const k of found.skipped) { unread.add(k.path); report.skipped.push({ file: { ...f, path: k.path }, error: k.error }); }
    for (const file of found.superseded) superseded.add(display(ctx, file));
    // A "private" file that is in fact committed to the repository is repository content, not this user's own note.
    const personal = !!f.personal && !(scope.name === 'project' && isTracked(ctx.project, f.path));
    for (const file of found.files) { inFile.set(recorded(f, file), inFile.get(recorded(f, file)) || new Set()); readFrom.set(recorded(f, file), file); }
    for (const dir of found.dirs) dirsRead.add(recorded(f, dir));
    for (const file of found.stale) report.stale.push(display(ctx, file));
    for (const m of found) {
      const id = idOf(m.text);
      // What an agent wrote for itself is still the agent's when the user lists its folder as a source (extra_sources).
      const own = !!f.own || (f.harness === 'extra' && agentsMemory(m.file));
      if (!f.foreign && !f.partial) { knows(f.harness).add(id); if (f.profile) knowsBy(f.profile).add(id); }
      if (m.imported || m.knownOnly) continue;
      if (inFile.has(recorded(f, m.file))) inFile.get(recorded(f, m.file)).add(id); // a file understood only in part is not listed there
      if (!seenAt.has(id) || (seenAt.get(id).own && !own)) seenAt.set(id, { file: recorded(f, m.file), harness: f.harness, own });
      if (f.foreign && !store.entries.has(id)) {
        const earlier = earlierCopy(id);
        if (earlier) {
          store.adopt(earlier, origin);
          projectStore.remove(id);
          (report.moved = report.moved || []).push(earlier);
        }
      }
      // A session carried on since the user forgot its note is summed up again in other words. It stays forgotten.
      if (m.kind === SESSION && !store.entries.has(id) && forgottenSessions.has(sessionOf(recorded(f, m.file)))) continue;
      const { entry, isNew, revived } = store.add({
        text: m.text, source: f.harness, sourceFile: recorded(f, m.file), section: m.section, title: m.title || '', kind: m.kind || '', personal: personal || own, origin: f.reader ? shared : origin, agentsOwn: own,
        now: new Date(m.when ? Math.min(m.when, now.getTime()) : now.getTime() + seq++), // a past session is as old as it is
      });
      if (!entry) continue; // its store file is unreadable: leave that memory alone this run
      if (isNew) (entry.status === 'quarantined' ? report.quarantined : report.imported).push(entry);
      else if (revived) back.push(entry);
      else if (entry.personal && !personal && entry.source_file === recorded(f, m.file)) { entry.personal = false; store.save(entry); }
      // An agent had noted it for itself, and now the user's own file says it too: it is the user's rule.
      else if (isAgentsOwn(entry) && !own) store.claim(entry, { source: f.harness, source_file: recorded(f, m.file), origin, personal });
      // Kept since the folder that said it went, and a file says it again: that one can withdraw it, like any other.
      if (entry.origin === KEPT && current(entry) && (!own || isAgentsOwn(entry))) {
        Object.assign(entry, { source: f.harness, source_file: recorded(f, m.file), origin: f.reader ? shared : origin });
        store.save(entry);
      }
      // Recorded by an earlier version with the folder's real name: it is renamed.
      if (entry.source_file === display(ctx, m.file) && recorded(f, m.file) !== entry.source_file) { entry.source_file = recorded(f, m.file); store.save(entry); }
    }
  }
  // What Claude Code noted in projects harnessmem had not been used in when its folder went: a project's own in that
  // project, and what it noted about the user with the user's preferences.
  const promote = ctx.config.promote_user_notes !== false;
  const left = scope.name === 'project' ? ctx.claudeNotes.left({ project: slug(mainCheckout(ctx.project)) }) : promote ? ctx.claudeNotes.left({ space: scope.space }) : [];
  const has = new Set(left.length ? [...store.entries.values()].flatMap((e) => [e.id, idOf(e.text)]) : []); // one that held a credential is named after its original text
  for (const { file, raw, done } of left) {
    const note = wholeNote(raw, promote ? (scope.name === 'project' ? { exceptType: 'user' } : { noteType: 'user' }) : {});
    if (!note) continue;
    if (!has.has(idOf(note.text))) {
      const { entry } = store.add({ ...note, source: 'claude-code', sourceFile: recorded({}, file), section: note.title, personal: true, origin: KEPT, now: new Date(now.getTime() + seq++) });
      if (!entry) continue;
      (entry.status === 'quarantined' ? report.quarantined : report.imported).push(entry);
    }
    if (!dryRun) done();
  }
  if (!dryRun && inProject) inProject.save();
  if (!dryRun && Object.keys(local).length) { try { writeLocal(ctx.root, 'sources', { ...readLocal(ctx.root, 'sources'), ...local }); } catch { /* only --clean needs it */ } }

  // Forgotten (on another machine, perhaps) but still written in a file a harness here reads. What an agent keeps for
  // itself is left out: nobody can take a line out of that for good but the agent.
  report.stillWritten = store.byStatus('forgotten').filter((e) => seenAt.has(e.id) && !seenAt.get(e.id).own).map((e) => ({ entry: e, ...seenAt.get(e.id) }));

  // A memory whose own source no longer says it is withdrawn: the line was edited or deleted, or
  // the note file is gone. Its replacement, if there is one, was imported above as a new memory.
  // One a person pinned or set to on demand stays: they decided about it, and may have deleted
  // the line on purpose so that its harness stops loading it every time.
  // So does everything from an agent's folder that went: the agent was uninstalled, and nobody told the others to forget.
  report.retired = [];
  report.kept = [];
  const carriedOn = new Map(); // file in a folder that was made again -> does it go on from what it said before?
  const goesOn = (file, ids) => {
    if (!carriedOn.has(file)) {
      const was = [...store.entries.values()].filter((e) => e.source_file === file && ours.has(e.origin) && before.has(e.id));
      carriedOn.set(file, was.filter((e) => ids.has(e.id)).length * 2 >= was.length);
    }
    return carriedOn.get(file);
  };
  // The agent's folder a memory came from, when that is one that went: { dir, how, at }.
  const repoDir = scope.files.map((f) => f.repoDir).find((d) => folders.lost.has(d));
  const wentWith = (e) => {
    const at = folders.lost.size ? realPath(e.source_file) : '';
    const dir = [...folders.lost.keys()].find((d) => at.startsWith(d + path.sep));
    if (dir && dir === repoDir && !(byHand = byHand || { yes: deletedHere(ctx.project, dir) }).yes) return null;
    return dir ? { dir, how: folders.lost.get(dir), at } : null;
  };
  // A file is missing from an agent's folder that is there: is it that the whole folder is being deleted right now?
  const homes = [...new Set(scope.files.map((f) => f.agentDir).filter(Boolean))];
  const going = new Map();
  const leaving = (e) => {
    const at = realPath(e.source_file);
    const dir = homes.find((d) => at.startsWith(d + path.sep));
    if (!dir || !absent(at)) return false;
    return going.has(dir) ? going.get(dir) : going.set(dir, beingDeleted(dir)).get(dir);
  };
  let byHand = null; // was that folder of the repository deleted by the person? Asked once, when it matters
  const emptied = suddenlyEmpty(store, [origin, shared], readFrom);
  for (const e of store.entries.values()) {
    if (!current(e) || !e.origin || !ours.has(e.origin) || !e.source_file) continue;
    if (emptied.has(e.source_file)) continue;
    // A worktree reads the repository's files as of its own branch; only the main checkout withdraws what they said.
    if (worktree && !e.source_file.startsWith('~/') && !path.isAbsolute(e.source_file)) continue;
    const ids = inFile.get(e.source_file);
    const went = wentWith(e);
    // A file in a folder that was made again, and could not be made sense of this time (an agent is writing it, say) or is
    // another project's: whatever it turns out to say, what the one before it said is not for it to withdraw.
    if (went && went.how === 'new' && !ids && !absent(went.at) && !seenAt.has(e.id)) { e.origin = KEPT; store.save(e); continue; }
    const gone = ids ? !ids.has(e.id)
      : (went && absent(went.at)) || [...missing].some((m) => e.source_file === m || e.source_file.startsWith(m + '/')) ||
        (dirsRead.has(path.posix.dirname(e.source_file)) && absent(realPath(e.source_file)));
    if (!gone) continue;
    // Still written somewhere else (the file was renamed, or one of two copies was removed): follow it there.
    const elsewhere = seenAt.get(e.id);
    if (elsewhere) { e.source_file = elsewhere.file; e.source = elsewhere.harness; if (elsewhere.own) Object.assign(e, { agents_own: true, personal: true }); store.save(e); continue; }
    // A file that is there, and still says half of what it did, came along when its folder was made again: what it
    // no longer says was taken out.
    if (went && !(ids && (went.how === 'emptied' || goesOn(e.source_file, ids)))) {
      e.origin = KEPT;
      store.save(e);
      report.kept.push({ entry: e, dir: went.dir });
      continue;
    }
    if (e.pinned || e.on_demand) continue;
    if (!went && leaving(e)) continue; // the next sync sees what is left of it
    store.retire(e);
    report.retired.push(e);
  }
  if (!dryRun && !emptied.size && ![...going.values()].includes(true)) folders.save();

  // Notes a cloud session left on this project's notes branch arrive like any other source.
  const cloud = cloudOn(ctx, scope);
  const network = cloud && !opts.offline && !opts.quick;
  let pulled = null;
  if (network) {
    pulled = cloudPull(ctx, scope, store, now);
    for (const e of pulled.imported) (e.status === 'quarantined' ? report.quarantined : report.imported).push(e);
  }
  // No remote, or a branch that holds code (refused just now, or known to this checkout): nothing to point at.
  const pointTo = cloud && originUrl(ctx.project) && !(pulled && pulled.refused) && !codeBranch(ctx.project, cloudBranch(ctx.config)) ? pointer(cloudBranch(ctx.config)) : '';

  // 2. Check. Anything flagged here is held back from every harness until reviewed.
  // What git said about the paths memories mention is kept for as long as the checkout and its default branch
  // stay on the same commits, so an ordinary session start asks git nothing about them.
  let verdicts = null;
  const commit = scope.name === 'project' ? staleFiles(ctx.project).commit : '';
  const cached = commit ? readLocal(ctx.root, 'paths')[ctx.project] : null;
  if (commit) verdicts = cached && cached.commit === commit ? { ...cached.verdicts } : {};
  report.flagged = applyFlags(store, { fresh: [...report.imported, ...back], project: scope.name === 'project' ? ctx.project : null, verdicts, quick: opts.quick });
  if (verdicts && !dryRun && JSON.stringify(verdicts) !== JSON.stringify(cached && cached.commit === commit ? cached.verdicts : {})) {
    try { writeLocal(ctx.root, 'paths', { ...readLocal(ctx.root, 'paths'), [ctx.project]: { commit, verdicts } }); } catch { /* only a cache */ }
  }
  const review = store.reviewItems();
  const topicsOf = (items) => [...new Set(items.filter((i) => i.kind !== 'injection').map((i) => topicOf(i.entries[0])).filter(Boolean))].slice(0, 3);
  report.review = review.length; // everything held back
  // What still needs the user: items they said "later" to are held back but are not asked about until the week is up.
  const dueOf = (items) => items.filter((i) => !i.entries.some((e) => e.snoozed && Date.parse(e.snoozed) > now.getTime())).length;
  report.due = dueOf(review);
  // The same, as a session kept separate may hear it (see reportFor in cli-output.js).
  const shown = review.filter((i) => !i.entries.some(isAgentsOwn));
  report.apart = { review: shown.length, due: dueOf(shown) };

  // 3. Write, within the size budget.
  const active = store.byStatus('active');
  // A note about a past session is told when a session starts, and found by searching. It is no rule, so it is not
  // loaded into every conversation, unless a person pinned it.
  const rules = active.filter((e) => e.kind !== SESSION || e.pinned);
  const usage = readLocal(ctx.root, 'usage');
  const budget = Number(ctx.config.budget_lines) > 0 ? Number(ctx.config.budget_lines) : DEFAULTS.budget_lines;
  const where = display(ctx, scope.storeDir);
  // Files committed to the repository are left alone unless this project is switched on.
  const mayWriteCommitted = scope.name !== 'project' || opts.writeProject || writesProject(ctx.config, scope.key);
  // A project's files are read by every account that works there. Where one is kept separate, what an agent wrote for
  // itself in another is not put in them: the accounts it may reach are told at session start.
  const apart = scope.name === 'project' && ctx.accounts.spaces.length > 0;
  const done = new Set();
  const created = new Set(); // files this run creates (also tracked in a dry run)
  const there = (p) => exists(p) || created.has(p);
  let agentsMd = new Set();
  let ignored = null; // which of this project's files git ignores, asked once
  const isIgnored = (file) => (ignored = ignored || ignoredAmong(ctx.project, scope.files.filter((x) => x.mode !== 'read').map((x) => x.path)))(file);
  // A harness is written to only where it is on this machine: its file is there, or the folder that shows it is
  // installed. --only narrows that; it never adds a harness that is not here (named in the report instead).
  const onMachine = (f) => exists(f.path) || (f.detect || []).some(exists);
  if (only) {
    const written = scope.files.filter((f) => f.mode !== 'read' && only.includes(f.harness));
    report.onlyFound = [...new Set(written.filter(onMachine).map((f) => f.harness))];
    report.onlyMissing = [...new Set(written.map((f) => f.harness))].filter((h) => !report.onlyFound.includes(h));
  }
  for (const f of scope.files) {
    if (f.mode === 'read') continue;
    try {
    const present = exists(f.path);
    const wanted = onMachine(f) && (!only || only.includes(f.harness));
    if (!wanted || going.get(f.agentDir)) continue; // a file put into a folder that is being deleted would keep it there
    // Creating this file would stop the harness reading its fallback, so leave it be.
    if (!present && f.fallback && there(f.fallback) && !(f.fallbackUnless || []).some(exists)) continue;
    if (unread.has(f.path)) continue; // already named as skipped, with the reason
    const real = present ? fs.realpathSync(f.path) : f.path;
    if (done.has(real)) continue; // e.g. CLAUDE.md symlinked to AGENTS.md
    done.add(real);
    const known = knownIn(f)(f.path);
    if (emptied.has(display(ctx, f.path))) {
      report.skipped.push({ file: f, error: 'it was empty for a moment, as if being saved by another program, so it and its rules are left alone until the next sync' });
      continue;
    }

    const has = new Set(f.profile ? knowsBy(f.profile) : knows(f.harness)); // one account does not know what another holds
    if (f.readsAgentsMd) for (const id of [...knows('agents-md'), ...agentsMd]) has.add(id);
    const committed = scope.name === 'project' && !isIgnored(f.path);
    if (committed && !mayWriteCommitted) {
      if (rules.some((e) => !has.has(e.id) && !e.personal)) report.untouched.push(f);
      // The one exception: where cloud notes are switched on, an existing guidance file carries the line that points to them.
      if (pointTo && f.mode === 'block' && present) {
        const before = readGuidance(f.path);
        if (before === null) throw new Error('it could not be read as a file');
        const after = applyBlock(before, renderBlock([], { pointer: pointTo }), { known });
        if (after !== before) {
          if (!dryRun) writeHarnessFile(f.path, before, (text) => applyBlock(text, renderBlock([], { pointer: pointTo }), { known }), withinProject(ctx, scope, f));
          report.writes.push({ file: f, count: 0, overBudget: 0, onDemand: 0, lines: 0, changed: true, created: false, pointer: true });
        }
      }
      continue;
    }
    const shareable = !committed || share;
    const entries = rules.filter((e) => !has.has(e.id) && (shareable || !e.personal) && !(isAgentsOwn(e) && (committed || apart)) && !superseded.has(e.source_file));
    report.withheld = Math.max(report.withheld, rules.filter((e) => !has.has(e.id) && e.personal && !isAgentsOwn(e) && !shareable).length);
    if (f.harness === 'agents-md') agentsMd = new Set(entries.map((e) => e.id));
    // Grok's terminal is the one agent that reads a user-level file and can be told nothing when a session starts.
    const projects = f.harness === 'grok' && f.mode === 'owned' && scope.space === MAIN && (entries.length || exists(path.join(ctx.root, 'projects'))) ? display(ctx, path.join(ctx.root, 'projects')) : '';
    if (!entries.length && !present && !projects) continue; // never create a file just to say something is under review

    const { loaded, onDemand, lines } = selectForBudget(entries, budget, usage);
    const before = present ? readGuidance(f.path) : '';
    if (before === null) throw new Error('it could not be read as a file');
    const pointer = committed && f.mode === 'block' ? pointTo : '';
    // What a person set to on demand is mentioned in a block that is there anyway. It never adds a block of its own:
    // deleting a line from a file after setting it aside should leave that file shorter, not longer.
    const overflow = onDemand.some((e) => !e.on_demand);
    // A file the team shares does not say what a private memory under review is about, nor that there is one. Nor does
    // one that accounts kept apart both read say it of what an agent wrote for itself in one of them.
    const open = review.filter((i) => !i.entries.some((e) => (committed && e.personal) || (apart && isAgentsOwn(e))));
    const more = loaded.length || overflow || (!committed && open.length) || pointer ? onDemand.length : 0;
    const block = renderBlock(loaded, { more, where, review: open.length, topics: topicsOf(open), pointer, projects });
    let after;
    if (f.mode === 'owned') after = block ? f.header + '\n' + block + '\n' : '';
    else after = applyBlock(before, block, { known });
    // Counted as delivered only once it is in the file (or would be, in a dry run).
    const deliver = () => { for (const e of loaded) delivers(f.harness).add(e.id); };
    // What the file did not say until now: an agent that has already read it is told (justWritten in brief.js).
    const had = `\n${before.replace(/\r\n/g, '\n')}\n`;
    const added = loaded.filter((e) => !had.includes(`\n${bulletOf(e)}\n`));
    // "On demand" is the user's own choice; what simply did not fit is over the budget. Output names them apart.
    const info = { file: f, count: loaded.length, overBudget: onDemand.filter((e) => !e.on_demand).length, onDemand: onDemand.filter((e) => e.on_demand).length, lines };
    if (after === before) {
      deliver();
      if (entries.length) report.writes.push({ ...info, changed: false });
      continue;
    }
    if (after) created.add(f.path);
    // Reported once the file is written, so a file that could not be is only ever named as skipped.
    if (dryRun) { deliver(); report.writes.push({ ...info, added, changed: true, created: !present }); continue; }
    if (f.mode === 'owned' && !after) fs.rmSync(f.path, { force: true });
    else writeHarnessFile(f.path, before, f.mode === 'owned' ? () => after : (text) => applyBlock(text, block, { known }), withinProject(ctx, scope, f));
    deliver();
    report.writes.push({ ...info, added, changed: true, created: !present });
    } catch (err) {
      // A read-only or odd file is skipped and named; every other harness still gets its update.
      report.skipped.push({ file: f, error: failureReason(err) });
    }
  }
  if (cloud) {
    let preferences = cloudSetting(ctx, scope).cloud_preferences ? new Store(ctx.scopes[0].storeDir).byStatus('active').filter((e) => !e.no_cloud && !isAgentsOwn(e)) : [];
    const guard = [];
    // A branch on a public repository is public: the owner's general preferences stay off it, whatever was asked.
    // One that cannot be told apart from a public one is treated as public.
    const seen = preferences.length && pulled && pulled.reachable && !cloudSetting(ctx, scope).cloud_preferences_public ? cachedVisibility(ctx, ctx.project) : 'private';
    if (seen !== 'private') {
      preferences = [];
      guard.push(`Your general preferences were not published to cloud sessions: ${seen === 'public' ? 'this repository can be read by anyone' : 'harnessmem could not tell whether this repository is private, so it treats it as public'}. \`harnessmem project cloud on --with-preferences --even-if-public\` overrides that.`);
    }
    const pushed = pulled
      ? cloudPush(ctx, scope, store, pulled, { dryRun, preferences })
      : { published: store.byStatus('active').filter((e) => isPrivateNote(e) && !e.no_cloud && !isAgentsOwn(e)).length, changed: false, warnings: [] };
    report.cloud = { branch: cloudBranch(ctx.config), ...pushed, live: !!(pulled && pulled.reachable && !pushed.warnings.length), warnings: [...(pulled ? pulled.warnings : []), ...guard, ...pushed.warnings] };
  }
  // The store's own index of what is in circulation, for anything kept on demand. Rewritten only when it changes.
  if (!dryRun && exists(scope.storeDir)) {
    try {
      const file = path.join(scope.storeDir, 'INDEX.md');
      const text = storeIndex(store.byStatus('active').filter((e) => !(apart && isAgentsOwn(e)))); // any session may be pointed to it
      if (text !== (readText(file) || '')) { if (text) writeFileAtomic(file, text); else fs.rmSync(file, { force: true }); }
    } catch { /* the index is a convenience */ }
  }
  report.active = active;
  report.known = known;
  report.delivered = delivered;
  return report;
}

/**
 * Sync every scope. When the store is a git repository with a remote, pull first and
 * push afterwards (skipped for a dry run or with offline: true).
 * The returned array of reports also carries `.notes`: warnings from the git steps.
 */
export function syncAll(ctx, opts = {}) {
  // One sync at a time per store: each reads every file, decides, then writes, and two of them interleaved
  // would each write back a picture of the files the other was changing. A dry run writes nothing.
  if (opts.dryRun) return syncUnlocked(ctx, opts);
  const lock = path.join(ctx.root, 'local', 'sync.lock');
  let release;
  let waited = false;
  try {
    release = acquireLock(lock);
    if (!release) { waited = true; release = acquireLock(lock, { wait: opts.wait === undefined ? 5000 : opts.wait }); }
  } catch { release = () => {}; } // a store that cannot be written to cannot be written over either
  if (!release) {
    const who = lockHolder(lock);
    throw Object.assign(new Error(`another harnessmem sync${who ? ` (${who})` : ''} is still running on this store, so nothing was changed; try again in a moment`), { code: 'SYNC_BUSY' });
  }
  try {
    testPause('locked');
    // The sync this one waited for may have changed the settings, the accounts, or where this project's notes are.
    if (waited) reload(ctx);
    return syncUnlocked(ctx, opts);
  } finally { release(); }
}

/** Read again what context() read: the settings, the accounts, the project's store folder, and so the scopes. */
function reload(ctx) {
  ctx.config = loadConfig(ctx.root);
  ctx.resolved = ctx.project ? resolveProject(ctx.root, ctx.project) : null;
  ctx.accounts = loadAccounts({ home: ctx.home, root: ctx.root, env: ctx.env, config: ctx.config });
  ctx.scopes = buildScopes(ctx);
}

// Stores whose remote this process has already said it left alone, so a command that syncs several times says it once.
const leftAlone = new Set();

function syncUnlocked(ctx, opts) {
  staleCache.clear(); // a long-running process (the MCP server) must look again each time
  lookAgain();
  let useGit = !opts.dryRun && git.isRepo(ctx.root);
  const notes = [];
  // Which notes stay on this machine is decided by the settings. Without them, the ignore rules could only be
  // rewritten from the defaults, and a push could carry what the user kept off the remote: neither is done.
  if (useGit && ctx.config.unreadable && git.remoteUrl(ctx.root)) {
    useGit = false;
    if (!leftAlone.has(ctx.root)) {
      leftAlone.add(ctx.root);
      notes.push(`Nothing was exchanged with the memory remote: ${display(ctx, path.join(ctx.root, 'config.json'))} cannot be used (${ctx.config.unreadable}), and it says which notes stay on this machine. Fix the file (or delete it), then sync again.`);
    }
  }
  // A session start must not wait on the network: a short fetch, and the push is left to the end of the session.
  if (useGit && !opts.offline) notes.push(...git.pull(ctx.root, ctx.config, opts.quick ? { timeout: 4000 } : {}));
  // Another machine may have changed the settings that travel with the store.
  if (useGit && !opts.offline) ctx.config = loadConfig(ctx.root);
  // A machine new to a store held in a remote knows, now that it has fetched, whether anything was there to protect.
  if (ctx.accounts.contact) {
    ctx.accounts = loadAccounts({ home: ctx.home, root: ctx.root, env: ctx.env, config: ctx.config, storeFilled: hasMemories(ctx.root) });
    ctx.scopes = buildScopes(ctx);
  }
  const scopes = opts.scope ? ctx.scopes.filter((s) => s.name === opts.scope) : ctx.scopes;
  const project = scopes.find((s) => s.name === 'project');
  if (!opts.dryRun) ctx.accounts.commit();
  if (!opts.dryRun && !opts.only) clearUndecided(ctx);
  if (project && !opts.dryRun) notes.push(...adoptProject(ctx, project)); // carry notes over before reading them
  ctx.claudeNotes = claudeNotes(ctx, { copy: !opts.quick && !opts.dryRun });
  const reports = scopes.map((s) => syncScope(ctx, s, opts));
  if (!opts.dryRun) ctx.claudeNotes.save();
  if (project && !opts.dryRun) adoptProject(ctx, project); // a store created by this run gets its marker
  if (useGit) notes.push(...(opts.offline || opts.quick ? [] : git.push(ctx.root, ctx.config)));
  reports.notes = notes;
  return reports;
}

/**
 * Memories forgotten on another machine whose text is still written in a file here, so a harness on
 * this machine keeps reading them: [{ entry, file, harness }]. A forget made on this machine has
 * already said where the text is, and is not repeated (resolve in review.js records it as made here).
 */
export function forgottenElsewhere(ctx, reports) {
  // Only the store's git remote brings in what another machine decided. A store that has never had one holds
  // only forgets made here, including those 0.8.0 did not record as made here (its review, checkup and memory server).
  if (!git.isRepo(ctx.root)) return [];
  const here = readLocal(ctx.root, 'forgotten');
  return reports.flatMap((r) => r.stillWritten || []).filter((w) => !here[w.entry.id]);
}

/** With a remote set: does this project's part of the store travel to other machines? null when there is no remote. */
export function projectTravels(ctx) {
  const scope = ctx.scopes.find((s) => s.name === 'project');
  if (!scope || !git.remoteUrl(ctx.root)) return null;
  if (scope.identity.startsWith('path:')) return false; // known by its path, which never leaves this machine (see git.js)
  const keys = syncedProjects(ctx.config);
  return keys === null || keys.includes(scope.key);
}
