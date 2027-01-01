// Writing files so that nobody, harnessmem or another program, ever reads half of one, and taking turns:
// two session-start hooks fire together in ordinary use, and each would otherwise read a file while the
// other was rewriting it, then write back what little it saw.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Block this thread for ms milliseconds (a sync is synchronous from start to end). */
export const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

// For tests only: HARNESSMEM_TEST_PAUSE="<point>:<ms>" holds a sync at one named point, so a test can force
// an interleaving that otherwise depends on timing. Read here and nowhere else.
const PAUSE = /^([a-z-]+):(\d+)$/.exec(process.env.HARNESSMEM_TEST_PAUSE || '');
export function testPause(point) {
  if (PAUSE && PAUSE[1] === point) sleep(Number(PAUSE[2]));
}

/** Where a write to `file` really lands: through any symlinks, so the link itself survives. */
function target(file) {
  let p = path.resolve(file);
  for (let i = 0; i < 40; i++) {
    let st;
    try { st = fs.lstatSync(p); } catch { return p; } // a new file, or a link that points at nothing yet
    if (!st.isSymbolicLink()) return p;
    p = path.resolve(path.dirname(p), fs.readlinkSync(p));
  }
  throw Object.assign(new Error('it is a chain of links that never ends'), { code: 'ELOOP' });
}

const inside = (dir, p) => p === dir || p.startsWith(dir + path.sep);

/**
 * Write `data` to `file` all at once: into a temporary file in the same folder, then renamed over the target,
 * so a reader sees the old bytes or the new ones and a crash, a full disk or a killed hook leaves the old file
 * whole. Keeps the file's permissions, and writes through a symlink rather than replacing it.
 * `within`: a folder the real target must be in (a repository's own files may not lead outside it).
 */
export function writeFileAtomic(file, data, { within = null } = {}) {
  const real = target(file);
  if (within) {
    let root = path.resolve(within);
    try { root = fs.realpathSync(root); } catch { /* compared as given */ }
    let dir = path.dirname(real);
    try { dir = fs.realpathSync(dir); } catch { /* not there yet: compared as given */ }
    if (!inside(root, path.join(dir, path.basename(real)))) {
      throw Object.assign(new Error(`it is a link to ${real}, outside the project, and harnessmem does not write there`), { code: 'EOUTSIDE' });
    }
  }
  let mode = null;
  try {
    mode = fs.statSync(real).mode & 0o7777;
    // A rename would replace a file even where the person took away write permission; respect that.
    fs.accessSync(real, fs.constants.W_OK);
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  fs.mkdirSync(path.dirname(real), { recursive: true });
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode === null ? 0o666 : 0o600);
  } catch (err) {
    // A folder this user may not add files to, around a file they may change: the only way left is in place.
    if ((err.code === 'EACCES' || err.code === 'EPERM') && mode !== null) { fs.writeFileSync(real, data); return real; }
    throw err;
  }
  try {
    fs.writeFileSync(fd, data);
    if (mode !== null) fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, real);
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ }
    throw err;
  }
  return real;
}

// What link() answers where the disk cannot make a hard link.
const NO_LINKS = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'];

/** Create `file` with `data` only if it does not exist yet. Returns false when another process got there first. */
export function createOnce(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  try { fs.linkSync(tmp, file); return true; } // a hard link fails if the name is taken, and appears complete
  catch (err) {
    if (err.code === 'EEXIST') return false;
    // A disk with no hard links (FAT, some network shares): take the name exclusively instead. The file is
    // empty for an instant there, which a lock's reader allows for.
    if (!NO_LINKS.includes(err.code)) throw err;
    try { fs.writeFileSync(file, data, { flag: 'wx' }); return true; }
    catch (err2) { if (err2.code === 'EEXIST') return false; throw err2; }
  }
  finally { fs.rmSync(tmp, { force: true }); }
}

/** Why a file could not be written, in words a person understands. */
export function failureReason(err) {
  switch (err && err.code) {
    case 'EACCES': case 'EPERM': return 'it is read-only, or harnessmem has no permission to change it';
    case 'EROFS': return 'it is on a read-only disk';
    case 'ENOSPC': case 'EDQUOT': return 'the disk is full, so it was left as it was';
    case 'EFBIG': return 'it would be larger than this system allows, so it was left as it was';
    case 'EISDIR': return 'it is a folder, not a file';
    default: return (err && err.message) || String(err);
  }
}

// Locks: a file created exclusively, holding who took it. One sync per store at a time.
const held = new Map(); // lock file -> how many times this process holds it
const HOST = os.hostname();
// Past this, a lock is taken over even if its owner seems alive (a sync never legitimately takes this long).
const STALE_MS = 2 * 60 * 1000;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** A lock whose owner has gone: died on this machine, never finished writing it, or held it far too long. */
function isStale(file) {
  let st;
  let info = null;
  try { st = fs.statSync(file); } catch { return { stale: false }; }
  const raw = (() => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } })();
  try { info = JSON.parse(raw); } catch { /* being written, or left half-written */ }
  const age = Date.now() - st.mtimeMs;
  if (age > STALE_MS) return { stale: true, raw };
  if (!info) return { stale: age > 2000, raw };
  return { stale: info.host === HOST && !alive(info.pid), raw };
}

/**
 * Take the lock at `file`, waiting up to `wait` ms for another process to finish. Returns a function that
 * lets it go, or null when the lock is still held by someone else. Holding it again in the same process is fine.
 */
export function acquireLock(file, { wait = 0 } = {}) {
  const release = () => {
    const n = held.get(file) - 1;
    if (n > 0) { held.set(file, n); return; }
    held.delete(file);
    try { fs.rmSync(file, { force: true }); } catch { /* gone already */ }
  };
  if (held.has(file)) { held.set(file, held.get(file) + 1); return release; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const me = JSON.stringify({ pid: process.pid, host: HOST, at: new Date().toISOString() });
  const until = Date.now() + wait;
  for (let pause = 10; ; pause = Math.min(pause * 2, 100)) {
    try {
      // Written whole and then linked into place, so the lock never exists without its owner in it.
      if (createOnce(file, me)) { held.set(file, 1); return release; }
    } catch (err) { if (err.code !== 'EEXIST') throw err; }
    const { stale, raw } = isStale(file);
    if (stale) {
      // Move the dead lock aside and check it is the one judged dead, not a fresh one another process just took.
      const aside = `${file}.${process.pid}.stale`;
      try {
        fs.renameSync(file, aside);
        const now = (() => { try { return fs.readFileSync(aside, 'utf8'); } catch { return null; } })();
        if (now !== raw) { try { fs.linkSync(aside, file); } catch { /* someone else holds it now */ } }
        fs.rmSync(aside, { force: true });
      } catch { /* another process moved it first */ }
      continue;
    }
    if (Date.now() >= until) return null;
    sleep(Math.min(pause, until - Date.now()));
  }
}

/** Who holds a lock, for a message: "process 123", or '' when unknown. */
export function lockHolder(file) {
  try { const info = JSON.parse(fs.readFileSync(file, 'utf8')); return info.pid ? `process ${info.pid}` : ''; } catch { return ''; }
}

/**
 * Add one line to a log, even while other processes add theirs, and keep it to the last `keep` lines.
 * Appends never truncate; trimming happens now and then, by whoever holds the log's lock, through a rename.
 */
export function appendLine(file, line, keep) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const release = acquireLock(`${file}.lock`, { wait: 200 });
  try {
    fs.appendFileSync(file, line + '\n');
    if (!release) return;
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    if (lines.length > keep * 2) writeFileAtomic(file, lines.slice(-keep).join('\n') + '\n');
  } finally { if (release) release(); }
}

const STEADY_MS = 250;

/**
 * Which of these files are being written to right now? Agents do not write their memories all at once. Waits only for
 * one written in the last second.
 */
export function unsteady(files) {
  const look = (file) => { try { const s = fs.statSync(file); return { at: s.mtimeMs, is: `${s.mtimeMs} ${s.size}` }; } catch { return { at: 0, is: '' }; } };
  const recent = files.map((file) => [file, look(file)]).filter(([, seen]) => Math.abs(Date.now() - seen.at) < 1000);
  if (!recent.length) return new Set();
  sleep(STEADY_MS);
  return new Set(recent.filter(([file, seen]) => look(file).is !== seen.is).map(([file]) => file));
}

/** The Markdown files in a folder and the folders in it, in order of name. `skip`: names to leave out. */
export function markdownFiles(dir, skip = [], skipPrefix = '') {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of names.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, d.name);
    if (skipPrefix && d.name.startsWith(skipPrefix)) continue;
    if (d.isDirectory()) out.push(...markdownFiles(full, skip, skipPrefix));
    else if (/\.(md|mdc)$/.test(d.name) && !skip.includes(d.name)) out.push(full);
  }
  return out;
}
