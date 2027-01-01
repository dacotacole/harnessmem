// What an agent taught, once the agent itself is gone.
//
// A line deleted from a file is a decision: the memory is withdrawn everywhere. An agent's whole folder deleted is
// not. That is how an agent is uninstalled (`rm -rf ~/.claude`), and the point of harnessmem is that the next agent
// then knows what this one knew. So a memory whose folder went is kept (see KEPT in store.js) instead of withdrawn.
//
// Two things make that hold:
//   agentFolders  tells a folder that is gone, or was deleted and made again, from one in which a file was deleted
//   claudeNotes   keeps a copy of Claude Code's notes, which it files by project, for the projects harnessmem has
//                 not been used in yet: those would otherwise go with the folder
// Both are kept in <store>/local, which never leaves this machine.
import fs from 'node:fs';
import path from 'node:path';
import { readLocal, writeLocal } from './config.js';
import { markdownFiles, sleep } from './disk.js';
import { redactSecrets } from './lint.js';
import { spawnGit } from './run.js';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Which folder is this: its number on the disk and when it was made, so that one deleted and made again is told from
 * the one that was there (a disk may give the new one the old one's number). null: there is none. undefined: that
 * cannot be told. Where a disk does not record when a folder was made, the system answers with its last change
 * instead. An answer that may be that ends in "?": one that is the same as the last change, and no better for the folder
 * it is in.
 */
export function folderId(dir) {
  const records = (s) => s.birthtimeNs !== s.ctimeNs;
  try {
    const s = fs.statSync(dir, { bigint: true });
    if (!s.isDirectory()) return null;
    const above = records(s) ? s : fs.statSync(`${dir}${path.sep}..`, { bigint: true });
    return `${s.ino}:${s.birthtimeNs}${above.dev === s.dev && records(above) ? '' : '?'}`;
  } catch (err) { return ['ENOENT', 'ENOTDIR'].includes(err.code) ? null : undefined; }
}

/** Do two answers of folderId's name the same folder? */
export function sameFolder(a, b) {
  const [x, y] = [String(a), String(b)];
  if (x.endsWith('?') && y.endsWith('?')) return x.split(':')[0] === y.split(':')[0];
  return x.replace('?', '') === y.replace('?', '');
}

// Folders harnessmem reads memories from. Deleting one of these is about what it holds, not about the agent.
const MEMORIES = ['rules', 'memory', 'memory-v2', 'memories', 'memories_v2'];

/** The folders an agent keeps in its own: when none of them is left, the agent's folder was emptied. */
function inside(dir) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return names.filter((d) => d.isDirectory() && !MEMORIES.includes(d.name)).slice(0, 100).map((d) => folderId(path.join(dir, d.name))).filter(Boolean);
}

/** How much there is in a folder, counted no deeper than three levels. */
function amount(dir, depth = 3) {
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  return names.reduce((n, d) => n + 1 + (depth > 1 && d.isDirectory() ? amount(path.join(dir, d.name), depth - 1) : 0), 0);
}

const LOOK_AGAIN_MS = 250;

/**
 * Is this folder being deleted right now? Leaving Claude Code is often one move: quit it, which starts a sync at the end
 * of the session, and delete its folder, which takes a while. A file missing at that moment was not taken out of the
 * folder by itself. Asked only when something is missing, since it takes a moment.
 */
export function beingDeleted(dir) {
  const before = amount(dir);
  if (folderId(dir) === null) return true;
  sleep(LOOK_AGAIN_MS);
  return folderId(dir) === null || amount(dir) < before;
}

/**
 * What became of the folders of the agents a scope reads from since this store was last synced here. `files` name
 * them (see adapters.js): `agentDir`, an agent's own; `notesDir`, the one it keeps for a project; `repoDir`, its folder
 * in the repository, which git deletes and makes again as it goes from branch to branch, so only its absence counts.
 * Returns { lost: Map(folder -> 'gone' | 'new' | 'emptied'), save() }.
 */
export function agentFolders(root, storeDir, files) {
  const key = path.relative(root, storeDir).split(path.sep).join('/');
  const saved = readLocal(root, 'homes');
  const was = isObject(saved) && isObject(saved[key]) ? saved[key] : {};
  const now = {};
  const lost = new Map();
  for (const f of files) {
    if (f.repoDir && folderId(f.repoDir) === null) lost.set(f.repoDir, 'gone');
    const dir = f.notesDir || f.agentDir;
    if (!dir || Object.hasOwn(now, dir)) continue;
    const id = folderId(dir);
    const before = isObject(was[dir]) ? was[dir] : null;
    now[dir] = before;
    if (id === undefined) continue;
    if (id === null) { lost.set(dir, 'gone'); continue; } // what was there stays on record, for when it is back
    const holds = f.notesDir ? [] : inside(dir); // Claude Code itself clears out old sessions there
    if (before && !sameFolder(before.id, id)) lost.set(dir, 'new');
    else if (before && Array.isArray(before.holds) && before.holds.length && !before.holds.some((x) => holds.some((y) => sameFolder(x, y)))) lost.set(dir, 'emptied');
    now[dir] = { id, ...(holds.length ? { holds } : {}) };
  }
  return {
    lost,
    save() {
      const next = Object.fromEntries(Object.entries({ ...was, ...now }).filter(([, v]) => v));
      if (JSON.stringify(next) === JSON.stringify(was)) return;
      try { writeLocal(root, 'homes', { ...readLocal(root, 'homes'), [key]: next }); } catch { /* looked at afresh next time */ }
    },
  };
}

/**
 * Was this folder of a repository deleted here, by the person, rather than taken out of the repository by a commit?
 * Then the last commit still has it, or no commit ever did.
 */
export function deletedHere(project, dir) {
  const rel = path.relative(project, dir).split(path.sep).join('/');
  const run = (...args) => spawnGit(['-C', project, ...args], { encoding: 'utf8', timeout: 5000 }); // looking back through a long history takes a while
  const has = run('ls-tree', '--name-only', 'HEAD', '--', rel);
  if (has.status !== 0 || has.stdout.trim()) return true;
  const ever = run('rev-list', '-1', 'HEAD', '--', rel);
  return ever.status !== 0 || !ever.stdout.trim();
}

const NOTE_MAX = 256 * 1024; // a note is a few lines; something this long is not one

/** The notes in one account's projects folder, as { project: { file: { seen, at } } }, or null when it cannot be read. `seen` changes when the file does. */
function notesIn(projects) {
  const found = Object.create(null);
  let names;
  try { names = fs.readdirSync(projects, { withFileTypes: true }); } catch { return null; }
  for (const d of names) {
    if (!d.isDirectory()) continue;
    const dir = path.join(projects, d.name, 'memory');
    for (const file of markdownFiles(dir, ['MEMORY.md'])) {
      let s;
      try { s = fs.statSync(file); } catch { continue; }
      if (s.size > NOTE_MAX) continue;
      (found[d.name] = found[d.name] || Object.create(null))[path.relative(dir, file).split(path.sep).join('/')] = { seen: `${s.mtimeMs} ${s.size}`, at: file };
    }
  }
  return found;
}

/**
 * A copy of what Claude Code noted in every project, for the day its folder is gone. Claude Code files its notes by
 * project, and harnessmem takes them over when it is used in that project: whoever deletes ~/.claude before then would
 * lose them. Credentials are taken out before anything is written, and only accounts harnessmem may read are copied.
 *
 *   notes  what is in the folder now: kept the same as the folder, so a note deleted there is deleted here
 *   left   what was in a folder that is gone: waits for the project it is about, then goes (see left)
 *
 * With `copy` false (a session start, which must be quick) only what is gone is looked at.
 */
export function claudeNotes(ctx, { copy = true } = {}) {
  const before = readLocal(ctx.root, 'claude-notes');
  const all = {};
  for (const [key, was] of Object.entries(before || {})) if (isObject(was) && typeof was.dir === 'string') all[key] = { ...was, notes: isObject(was.notes) ? was.notes : {}, left: isObject(was.left) ? was.left : {} };
  const slots = ctx.accounts.slots.filter((s) => s.harness === 'claude-code');
  for (const key of new Set([...Object.keys(all), ...slots.map((s) => s.key)])) {
    const slot = slots.find((s) => s.key === key);
    const mine = all[key] || { dir: slot.dir, notes: {}, left: {} };
    const projects = path.join(slot ? slot.dir : mine.dir, 'projects');
    const id = folderId(projects);
    if (id === undefined) continue; // it may not be looked at: nothing is known to be gone
    const copied = Object.keys(mine.notes);
    // The folder went, or everything in it at once. One project deleted alone was deleted on purpose.
    const gone = copied.length > 0 && (!id || !sameFolder(mine.folder, id) || !copied.some((name) => folderId(path.join(projects, name))));
    if (gone) {
      const left = { ...mine.left };
      for (const [name, files] of Object.entries(mine.notes)) left[name] = { ...left[name], ...Object.fromEntries(Object.entries(files || {}).map(([file, note]) => [file, note && note.text])) };
      Object.assign(mine, { left, notes: {} });
    }
    if (id) mine.folder = id;
    if (slot) mine.dir = slot.dir;
    if (slot && slot.state === 'ignored') mine.notes = {};
    if (slot && slot.state === 'accepted') {
      mine.space = slot.space;
      const found = copy && id ? notesIn(projects) : null;
      const missing = found && Object.entries(mine.notes).some(([name, files]) => Object.keys(files).some((file) => !(found[name] || {})[file]));
      if (found && !(missing && beingDeleted(slot.dir))) mine.notes = copies(found, mine.notes);
    }
    if (Object.keys(mine.notes).length || Object.keys(mine.left).length) all[key] = mine;
    else delete all[key];
  }
  return {
    /**
     * The notes left from folders that are gone, as [{ file, raw, done }]: of one project, or of all. `file` is where
     * each was; `done` takes it off the list, once it is in the store. One that is back in its place is read from there.
     */
    left({ project = null, space = null } = {}) {
      const out = [];
      for (const mine of Object.values(all)) {
        if (space !== null && mine.space !== space) continue;
        for (const name of project === null ? Object.keys(mine.left) : [project]) {
          for (const [file, raw] of Object.entries(Object.hasOwn(mine.left, name) ? mine.left[name] : {})) {
            const at = path.join(mine.dir, 'projects', name, 'memory', file);
            const done = () => { delete mine.left[name][file]; if (!Object.keys(mine.left[name]).length) delete mine.left[name]; };
            if (fs.existsSync(at)) done();
            else if (typeof raw === 'string') out.push({ file: at, raw, done });
          }
        }
      }
      return out;
    },
    save() {
      for (const [key, mine] of Object.entries(all)) if (!Object.keys(mine.notes).length && !Object.keys(mine.left).length) delete all[key];
      if (JSON.stringify(all) === JSON.stringify(before)) return;
      const file = path.join(ctx.root, 'local', 'claude-notes.json');
      const isNew = !fs.existsSync(file);
      try { writeLocal(ctx.root, 'claude-notes', all); if (isNew) fs.chmodSync(file, 0o600); } catch { /* copied again next time */ }
    },
  };
}

/** The copies of these notes, each read only when it changed since it was last copied. */
function copies(found, had) {
  const out = Object.create(null);
  for (const [name, files] of Object.entries(found)) {
    for (const [file, { seen, at }] of Object.entries(files)) {
      const old = Object.hasOwn(had, name) && Object.hasOwn(had[name], file) ? had[name][file] : null;
      let note = old && old.seen === seen ? old : null;
      try { note = note || { seen, text: redactSecrets(fs.readFileSync(at, 'utf8')).text }; } catch { note = old; } // being replaced: next time
      if (note) (out[name] = out[name] || {})[file] = note;
    }
  }
  return out;
}
