// Optional transport: when the store is a git repository with a remote, a sync
// pulls before it reads and pushes after it writes, so machines stay in step.
import fs from 'node:fs';
import path from 'node:path';
import { spawnGit } from './run.js';
import { syncedProjects, loadConfig, DEFAULTS } from './config.js';
import { writeFileAtomic } from './disk.js';

// How long one sync waits for the remote. A fetch that runs out of time is not followed by a push,
// so a remote that never answers costs this once.
const DEADLINE = 15000;
const HEADER = '# Managed by harnessmem';
// One memory's file in the store.
const ENTRY = /^(user|projects\/[^/]+|spaces\/[^/]+)\/[0-9a-f]{8}\.md$/;

function result(r) {
  // No git on this machine: say that, rather than an empty reason.
  if (r.error && r.error.code === 'ENOENT') return { ok: false, out: '', err: 'git was not found on this machine', missing: true };
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim(), timedOut: !!(r.error && r.error.code === 'ETIMEDOUT') };
}

function git(root, args, timeout = 30000) {
  return result(spawnGit(['-C', root, ...args], { encoding: 'utf8', timeout }));
}

/**
 * A call that talks to the remote. It runs in a process group of its own, so that when it runs
 * out of time whatever it started (an ssh, a helper for https) is stopped with it, not left behind.
 */
function remoteGit(root, args, timeout) {
  const group = process.platform !== 'win32';
  const r = spawnGit(['-C', root, ...args], { encoding: 'utf8', timeout, detached: group });
  if (group && r.pid && (r.error || r.signal)) { try { process.kill(-r.pid, 'SIGKILL'); } catch { /* already gone */ } }
  return result(r);
}

/** A file as it is in a commit, exactly; null when the commit does not have it. */
function show(root, ref, rel) {
  const r = spawnGit(['-C', root, 'show', `${ref}:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

const lines = (r) => (r.ok ? r.out.split('\n').filter(Boolean) : []);

/** The line of git's error output that says why, whole: a rejection, then a fatal error, then any error. */
function reason(err) {
  const all = String(err || '').split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean);
  return all.find((l) => /\[(remote )?rejected\]/.test(l)) || all.find((l) => /^fatal:/.test(l)) || all.find((l) => /^error:/.test(l)) ||
    all.find((l) => !/^(hint:|To |From )/.test(l)) || '';
}
const LOCKED = /cannot lock ref|unable to create '[^']*\.lock'|\.lock': File exists/i;
const seconds = (ms) => `${Math.round(ms / 1000)} seconds`;

export const isRepo = (root) => fs.existsSync(path.join(root, '.git'));
export const remoteUrl = (root) => (isRepo(root) ? git(root, ['remote', 'get-url', 'origin']).out : '');

function identity(root) {
  return git(root, ['config', 'user.email']).out ? [] : ['-c', 'user.name=harnessmem', '-c', 'user.email=harnessmem@localhost'];
}

/**
 * Project folders known by their checkout's path, as a project without an `origin` remote is: the folder's name
 * and its marker spell out that path, home folder and user name included, and no other machine has that
 * checkout anyway. They never travel, whatever the settings say. A folder from before the markers is known by
 * its name: a path's name starts with the dash its leading slash became, which a remote's name never does
 * (see projectKey in adapters.js).
 */
function pathKeyed(root) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, 'projects')); } catch { return []; }
  return names.filter((name) => {
    if (name.startsWith('-')) return true;
    try { return fs.readFileSync(path.join(root, 'projects', name, '.origin'), 'utf8').startsWith('path:'); } catch { return false; }
  }).sort();
}

/** Does this path in the store travel to other machines under these settings? `local`: what pathKeyed() found. */
function travels(rel, config, local = []) {
  const [top, name] = rel.split('/');
  if (top === 'local') return false;
  if (top === 'projects') {
    if (local.includes(name)) return false;
    const keys = syncedProjects(config);
    return keys === null || keys.includes(name);
  }
  if (top === 'spaces') return !!(config.spaces && config.spaces[name] && config.spaces[name].sync);
  return true;
}

/**
 * What may leave this machine. Usage counts and review statistics never do; project
 * notes only for projects that were switched on.
 */
function writeIgnore(root, config) {
  const local = pathKeyed(root);
  const keys = syncedProjects(config);
  // '.*.tmp': a file being written (see disk.js); one left behind by a killed process must not travel.
  const lines = [`${HEADER}: what is kept on this machine only.`, 'local/', '.*.tmp'];
  if (keys) lines.push('projects/*', ...keys.filter((k) => !local.includes(k)).map((k) => `!projects/${k}/`));
  // An account kept apart (a work account, say) keeps its memories on this machine unless its space is switched on.
  const open = Object.entries(config.spaces || {}).filter(([, v]) => v && v.sync).map(([k]) => k);
  lines.push('spaces/*', ...open.map((k) => `!spaces/${k}/`));
  const text = lines.join('\n') + '\n';
  const file = path.join(root, '.gitignore');
  let before = null;
  try { before = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  if (before !== text) writeFileAtomic(file, text);
  writeExclude(root, local);
}

const EXCLUDE_HEADER = '# harnessmem: project folders named after a path on this machine, kept off the remote';

/**
 * The folders pathKeyed() finds are excluded in the repository's own exclude file, which stays on this machine:
 * naming them in .gitignore would send the very names they are kept back for. Lines anyone else wrote there stay.
 */
function writeExclude(root, names) {
  const file = path.join(root, '.git', 'info', 'exclude');
  if (!isRepo(root)) return;
  let before = '';
  try { before = fs.readFileSync(file, 'utf8'); } catch { /* new */ }
  const lines = before.split('\n');
  const at = lines.indexOf(EXCLUDE_HEADER);
  if (at !== -1) {
    let end = at + 1;
    while (end < lines.length && lines[end].startsWith('/projects/')) end++;
    lines.splice(at, end - at);
  }
  let text = lines.join('\n').replace(/\n+$/, '');
  if (names.length) text += `${text ? '\n' : ''}${[EXCLUDE_HEADER, ...names.map((n) => `/projects/${n}/`)].join('\n')}`;
  if (text) text += '\n';
  if (text !== before) writeFileAtomic(file, text);
}

function commitAll(root, config) {
  writeIgnore(root, config);
  // Re-read the ignore rules for project notes, so a project switched off stops being tracked.
  // That is recorded as a deletion; the pull on every machine puts such files back (see keepLocal).
  git(root, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', 'projects', 'spaces']);
  git(root, ['add', '-A']);
  if (git(root, ['diff', '--cached', '--quiet']).ok) return false;
  return git(root, [...identity(root), 'commit', '-q', '-m', 'harnessmem: sync']).ok;
}

/**
 * Files in a commit that say it is not a memory store: anything but a harnessmem store, apart from
 * what a new repository starts with (a README, a licence, ignore rules). [] when it is fine to use.
 */
function foreignFiles(root, ref) {
  const ignore = show(root, ref, '.gitignore');
  if (ignore && ignore.startsWith(HEADER)) return [];
  const files = lines(git(root, ['ls-tree', '-r', '--name-only', ref]));
  const starter = (f) => /^(readme|license|licence|copying)(\.[a-z]+)?$/i.test(f) || f === '.gitignore' || f === '.gitattributes';
  // A store pushed before the ignore rules carried their header is recognised by its shape.
  const stored = (f) => f === 'config.json' || /^(user|projects\/[^/]+|spaces\/[^/]+)\/([0-9a-f]{8}\.md|INDEX\.md|\.origin)$/.test(f);
  return files.some((f) => !starter(f) && !stored(f)) ? files : [];
}

function refusal(url, files) {
  const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? `, and ${files.length - 3} more` : '');
  return `${url} already holds files that are not a harnessmem store (${shown}), so nothing was sent to it or taken from it. ` +
    'Use an empty private repository for your memories, and point the store at it with `harnessmem remote <address>`.';
}

/** Make the store a git repository (if it is not one) and point it at a remote. */
export function setRemote(root, url, config = DEFAULTS) {
  fs.mkdirSync(root, { recursive: true });
  if (!isRepo(root)) {
    const init = git(root, ['init', '-q', '-b', 'main']);
    if (!init.ok) throw new Error(init.missing ? 'git was not found on this machine. Install git, then run `harnessmem remote <url>` again.' : `git init failed: ${reason(init.err) || 'no reason given'}`);
  }
  writeIgnore(root, config);
  const r = git(root, ['remote', remoteUrl(root) ? 'set-url' : 'add', 'origin', url]);
  if (!r.ok) throw new Error(`could not set the remote: ${reason(r.err)}`);
}

/**
 * Set the remote as `setRemote` does, then look at what the remote already holds before anything is
 * sent there or taken from it. A repository with other content is refused, and the store is left as it was.
 * Returns { unreachable: '' or the reason the remote could not be reached }.
 */
export function connect(root, url, config = DEFAULTS, { offline = false } = {}) {
  const created = !isRepo(root);
  const hadIgnore = fs.existsSync(path.join(root, '.gitignore'));
  const previous = remoteUrl(root);
  setRemote(root, url, config);
  if (offline) return { unreachable: '' };
  const why = unreachable(root);
  if (why) return { unreachable: why };
  const probe = 'refs/harnessmem-probe';
  const fetched = remoteGit(root, ['fetch', '-q', '--no-tags', 'origin', `+refs/heads/*:${probe}/*`], DEADLINE);
  const refs = lines(git(root, ['for-each-ref', '--format=%(refname)', probe]));
  const foreign = refs.map((ref) => foreignFiles(root, ref)).find((f) => f.length) || [];
  for (const ref of refs) git(root, ['update-ref', '-d', ref]);
  if (!fetched.ok) return { unreachable: fetched.timedOut ? `no answer within ${seconds(DEADLINE)}` : reason(fetched.err) || 'no answer' };
  if (!foreign.length) return { unreachable: '' };
  // Put things back as they were.
  if (created) {
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    if (!hadIgnore) fs.rmSync(path.join(root, '.gitignore'), { force: true });
  } else if (previous) git(root, ['remote', 'set-url', 'origin', previous]);
  else git(root, ['remote', 'remove', 'origin']);
  throw new Error(refusal(url, foreign));
}

// Stores whose last pull did not complete: their push waits for the next sync, so a remote that
// did not answer is not asked again straight away, and nothing goes to a remote that was refused.
const held = new Set();

/**
 * Files under projects/ and spaces/ that the pull could take off this machine's disk: those kept here
 * only (ignored), and those the remote no longer has. Read before the pull, so they can be put back.
 */
function keepLocal(root, upstream) {
  const kept = new Map();
  const add = (rel, untracked) => {
    try { kept.set(rel, { data: fs.readFileSync(path.join(root, rel)), untracked }); } catch { /* not on disk */ }
  };
  for (const rel of lines(git(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--', 'projects', 'spaces']))) add(rel, true);
  for (const rel of lines(git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=D', 'HEAD', upstream, '--', 'projects', 'spaces']))) if (!kept.has(rel)) add(rel, false);
  return kept;
}

/**
 * Turning sync off for a project or a space only stops it travelling. Git records that as a deletion,
 * and a pull would carry the deletion to every machine's disk: put back what this machine had.
 * A file that still travels and was deleted on purpose elsewhere (a memory moved to another store) stays deleted.
 */
function restoreLocal(root, kept, config, upstream) {
  const settle = [];
  const local = pathKeyed(root);
  for (const [rel, { data, untracked }] of kept) {
    const file = path.join(root, rel);
    let now = null;
    try { now = fs.readFileSync(file); } catch { /* gone */ }
    if (now && now.equals(data)) continue;
    if (now && travels(rel, config, local)) {
      // Kept here only until now, and another machine's copy arrived: decide between the two like any other edit.
      if (untracked && ENTRY.test(rel)) settle.push({ rel, base: null, mine: data.toString('utf8'), theirs: show(root, upstream, rel) });
      continue;
    }
    if (!now && travels(rel, config, local) && !untracked) continue;
    writeFileAtomic(file, data);
  }
  return settle;
}


/** Memory files and settings that this machine and the remote both changed since they last met, with all three versions. */
function changedOnBoth(root, base, local, upstream) {
  const names = (a, b) => lines(git(root, ['diff', '--name-only', '--no-renames', a, b]));
  let both;
  if (base) {
    const here = new Set(names(base, local));
    both = names(base, upstream).filter((f) => here.has(f));
  } else both = names(local, upstream);
  return both.filter((f) => f === 'config.json' || ENTRY.test(f))
    .map((rel) => ({ rel, base: base ? show(root, base, rel) : null, mine: show(root, local, rel), theirs: show(root, upstream, rel) }))
    .filter((it) => it.mine !== null && it.theirs !== null);
}

// What a person decides about a memory, in groups that go together: whether it is in play, how it is
// loaded, whether it goes to cloud sessions. Where two machines decided differently, the newer decision
// (its `confirmed` time) wins the whole group; a forget wins a tie.
const GROUPS = {
  status: ['status', 'flag', 'flag_with', 'flag_note', 'flag_reason', 'snoozed', 'approved', 'flags', 'settled'],
  load: ['pinned', 'on_demand'],
  cloud: ['no_cloud'],
};
const GROUPED = new Set(Object.values(GROUPS).flat());

function parseEntry(raw) {
  const m = raw === null ? null : /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const fields = new Map();
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(': ');
    if (i > 0) fields.set(line.slice(0, i), line.slice(i + 2));
  }
  return { fields, body: m[2] };
}

function described(group, e) {
  const get = (k) => e.fields.get(k) || '';
  if (group === 'status') return get('status') || 'active';
  if (group === 'load') return get('pinned') === 'true' ? 'pinned' : get('on_demand') === 'true' ? 'on demand' : 'loaded when it fits';
  return get('no_cloud') === 'true' ? 'kept off the notes branch' : 'allowed on the notes branch';
}

/** One memory changed on both sides: returns { text, decided: [what was chosen, per group] }, or null to leave the file as git left it. */
function mergeEntry({ base, mine, theirs }) {
  const b = parseEntry(base) || { fields: new Map(), body: null };
  const m = parseEntry(mine);
  const t = parseEntry(theirs);
  if (!m || !t) return null;
  const get = (e, k) => e.fields.get(k) || '';
  const out = new Map(t.fields);
  const set = (k, v) => { if (v) out.set(k, v); else out.delete(k); };
  // Anything else (where it was read from, its heading) comes from the side that changed it, else the remote.
  for (const k of new Set([...m.fields.keys(), ...t.fields.keys()])) {
    if (GROUPED.has(k) || k === 'confirmed') continue;
    if (get(m, k) !== get(b, k) && get(t, k) === get(b, k)) set(k, get(m, k));
  }
  const mt = get(m, 'confirmed');
  const tt = get(t, 'confirmed');
  set('confirmed', mt > tt ? mt : tt);
  const decided = [];
  for (const [group, keys] of Object.entries(GROUPS)) {
    const val = (e) => keys.map((k) => get(e, k)).join('\n');
    if (val(m) === val(b) || val(m) === val(t)) continue; // nothing decided here, or the same decision
    let mineWins = true;
    if (val(t) !== val(b)) {
      const mf = get(m, 'status') === 'forgotten';
      const tf = get(t, 'status') === 'forgotten';
      // A forget is undone only by a decision made after it.
      if (group === 'status' && mf !== tf) mineWins = mf ? !(tt > mt) : mt > tt;
      else mineWins = mt > tt;
      decided.push({ id: get(t, 'id'), what: described(group, mineWins ? m : t), here: mineWins });
    }
    if (mineWins) for (const k of keys) set(k, get(m, k));
  }
  const body = m.body !== b.body && t.body === b.body ? m.body : t.body;
  const head = [...out].map(([k, v]) => `${k}: ${v}`).join('\n');
  return { text: `---\n${head}\n---\n${body}`, decided };
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Settings merged key by key: what only one side changed is kept; one setting changed on both sides takes the remote's value. */
function merge3(base, mine, theirs) {
  if (isObject(mine) && isObject(theirs)) {
    const b = isObject(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const inMine = k in mine;
      const inTheirs = k in theirs;
      if (!inMine) { if (!(k in b) || !same(b[k], theirs[k])) out[k] = theirs[k]; continue; }
      if (!inTheirs) { if (!(k in b) || !same(b[k], mine[k])) out[k] = mine[k]; continue; }
      out[k] = merge3(b[k], mine[k], theirs[k]);
    }
    return out;
  }
  if (same(base, theirs)) return mine;
  return theirs;
}

function mergeConfig({ base, mine, theirs }) {
  const parse = (s) => { try { return s === null ? null : JSON.parse(s); } catch { return undefined; } };
  const b = parse(base);
  const m = parse(mine);
  const t = parse(theirs);
  if (!isObject(m) || !isObject(t)) return null;
  return JSON.stringify(merge3(b === undefined ? null : b, m, t), null, 2) + '\n';
}

/**
 * After the rebase: settings and memories both machines changed are merged as settings and as
 * decisions, not as lines of text. Returns a line saying what was decided, or ''.
 */
function settle(root, items) {
  const changed = [];
  const decided = [];
  const write = (rel, text) => {
    const file = path.join(root, rel);
    let now = null;
    try { now = fs.readFileSync(file, 'utf8'); } catch { return; } // removed meanwhile: leave it
    if (now === text) return;
    writeFileAtomic(file, text);
    changed.push(rel);
  };
  const config = items.find((it) => it.rel === 'config.json');
  if (config) { const text = mergeConfig(config); if (text) write('config.json', text); }
  for (const it of items.filter((x) => x.rel !== 'config.json')) {
    const merged = mergeEntry(it);
    if (!merged) continue;
    write(it.rel, merged.text);
    decided.push(...merged.decided);
  }
  const cfg = loadConfig(root);
  const local = pathKeyed(root);
  const tracked = changed.filter((rel) => travels(rel, cfg, local));
  if (tracked.length) {
    git(root, ['add', '--', ...tracked]);
    if (!git(root, ['diff', '--cached', '--quiet']).ok) git(root, [...identity(root), 'commit', '-q', '-m', 'harnessmem: sync']);
  }
  if (!decided.length) return '';
  const n = new Set(decided.map((d) => d.id)).size;
  return `Two machines decided differently about ${n} ${n === 1 ? 'memory' : 'memories'}; the newer decision was kept: ` +
    `${decided.map((d) => `${d.id} ${d.what} (${d.here ? 'this machine' : 'another machine'})`).join(', ')}.`;
}

/** Bring in what other machines pushed. Returns warnings and notes (empty when all is well). */
export function pull(root, config = DEFAULTS, { timeout = DEADLINE } = {}) {
  held.delete(root);
  if (!remoteUrl(root)) return [];
  commitAll(root, config);
  let fetched = remoteGit(root, ['fetch', '-q', 'origin'], timeout);
  if (!fetched.ok && LOCKED.test(fetched.err)) fetched = remoteGit(root, ['fetch', '-q', 'origin'], timeout); // another sync at the same moment
  if (!fetched.ok) {
    held.add(root);
    if (fetched.timedOut) return [`Could not reach the memory remote: it did not answer within ${seconds(timeout)}. Working from the local copy; check the address with \`harnessmem remote\`, and that this machine can reach it.`];
    const why = LOCKED.test(fetched.err) ? 'another sync was updating the store at the same moment' : reason(fetched.err);
    return [`Could not reach the memory remote${why ? ` (${why})` : ''}; working from the local copy. Check the address with \`harnessmem remote\`.`];
  }
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']).out || 'main';
  const upstream = `origin/${branch}`;
  const url = remoteUrl(root);
  const refuse = (files) => { held.add(root); return [refusal(url, files)]; };
  if (!git(root, ['rev-parse', '--verify', '-q', upstream]).ok) {
    // Nothing of ours there yet. A repository whose other branches hold something else is not for memories.
    for (const ref of lines(git(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']))) {
      const files = ref.endsWith('/HEAD') ? [] : foreignFiles(root, ref);
      if (files.length) return refuse(files);
    }
    return [];
  }
  const local = git(root, ['rev-parse', '--verify', '-q', 'HEAD']).out;
  const base = local ? git(root, ['merge-base', 'HEAD', upstream]).out : '';
  if (base && base === git(root, ['rev-parse', upstream]).out) return []; // nothing new on the remote
  // Meeting this remote for the first time: it must be empty or a memory store.
  if (!base) { const files = foreignFiles(root, upstream); if (files.length) return refuse(files); }
  const kept = keepLocal(root, upstream);
  const notes = [];
  let r;
  if (!local) {
    r = git(root, ['reset', '-q', '--hard', upstream]);
    if (!r.ok) notes.push('Could not load the memory remote.');
  } else {
    const both = changedOnBoth(root, base, local, upstream);
    // Replay local changes on top of the remote. Where both changed one file, git takes the remote's lines,
    // and settle() then decides memories and settings properly.
    r = git(root, [...identity(root), 'rebase', '-q', '-X', 'ours', upstream]);
    // One machine removed a memory's file while another changed it: keep the changed one. Anything else is for a person.
    for (let round = 0; !r.ok && round < 50; round++) {
      const stuck = git(root, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
      const kinds = git(root, ['status', '--porcelain']).out.split('\n').filter((l) => /^(UD|DU) /.test(l));
      if (!stuck.length || kinds.length !== stuck.length) break;
      for (const f of stuck) git(root, fs.existsSync(path.join(root, f)) ? ['add', '--', f] : ['rm', '-q', '--', f]);
      r = git(root, [...identity(root), '-c', 'core.editor=true', 'rebase', '--continue']);
    }
    if (!r.ok) {
      git(root, ['rebase', '--abort']);
      held.add(root);
      notes.push(`The memory store has diverged from its remote and could not be merged automatically. Resolve it in ${root} with git.`);
    } else {
      const line = settle(root, both);
      if (line) notes.push(line);
    }
  }
  const after = loadConfig(root);
  const more = restoreLocal(root, kept, after, upstream);
  if (r.ok && more.length) { const line = settle(root, more.filter((it) => it.theirs !== null)); if (line) notes.push(line); }
  writeIgnore(root, after);
  return notes;
}

/** Record this sync and send it to the remote. Returns warnings. */
export function push(root, config = DEFAULTS) {
  commitAll(root, config);
  if (!remoteUrl(root) || held.has(root)) return []; // the pull has already said why
  if (!git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok) return [];
  let r = remoteGit(root, ['push', '-q', '-u', 'origin', 'HEAD'], DEADLINE);
  if (!r.ok && LOCKED.test(r.err)) r = remoteGit(root, ['push', '-q', '-u', 'origin', 'HEAD'], DEADLINE); // another sync at the same moment
  if (r.ok) return [];
  const later = 'it will be retried on the next sync.';
  if (r.timedOut) return [`Could not push to the memory remote: it did not answer within ${seconds(DEADLINE)}; ${later}`];
  if (LOCKED.test(r.err)) return [`Could not push to the memory remote: another sync was updating it at the same moment; ${later}`];
  const why = reason(r.err);
  return [`Could not push to the memory remote${why ? ` (${why})` : ''}; ${later}`];
}

/** How many saved syncs are not on the remote yet. 0 when there is no remote. Looks only at what is on this machine. */
export function unpushed(root) {
  if (!remoteUrl(root) || !git(root, ['rev-parse', '--verify', '-q', 'HEAD']).ok) return 0;
  const branch = git(root, ['symbolic-ref', '--short', 'HEAD']).out || 'main';
  const known = git(root, ['rev-parse', '--verify', '-q', `origin/${branch}`]).ok;
  const r = git(root, ['rev-list', '--count', known ? `origin/${branch}..HEAD` : 'HEAD']);
  return r.ok ? Number(r.out) || 0 : 0;
}

/** Can the remote be reached with the credentials this machine has? Returns '' or the reason it cannot. */
export function unreachable(root, timeout = 8000) {
  const r = remoteGit(root, ['ls-remote', '--heads', 'origin'], timeout);
  if (r.ok) return '';
  return r.timedOut ? `no answer within ${seconds(timeout)}` : reason(r.err) || 'no answer';
}

/** Let git pack the store's history when it judges that worthwhile. */
export function tidy(root) {
  if (isRepo(root)) git(root, ['gc', '--auto', '--quiet']);
}
