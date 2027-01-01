// Session hooks, so nobody has to remember to run a sync. Each harness has its own
// config file and its own shape for it; formats checked against each harness's
// documentation in December 2026 (see docs/HARNESSES.md).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, appendLine } from './disk.js';
import { parseTree, member, append, remove, replace } from './jsonedit.js';
import { tomlValue } from './toml.js';

const LOG_LINES = 200;

// This copy of harnessmem: its folder, its version, and the name it has on npm (the command is `harnessmem`).
const SELF = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageAt = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { return {}; } };
const versionAt = (dir) => packageAt(dir).version || null;
export const VERSION = versionAt(SELF);
export const PACKAGE = packageAt(SELF).name || 'harnessmem-cli';

/**
 * A command line split into words the way a POSIX shell reads quotes (no expansion). Enough to recognise
 * harnessmem's own hook in a settings file, however it was quoted, and to find the files it names.
 */
export function words(cmd) {
  const out = [];
  let cur = null;
  for (let i = 0; i < cmd.length;) {
    const c = cmd[i];
    if (/\s/.test(c)) { if (cur !== null) out.push(cur); cur = null; i++; continue; }
    cur = cur || '';
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      cur += cmd.slice(i + 1, j < 0 ? cmd.length : j);
      i = j < 0 ? cmd.length : j + 1;
    } else if (c === '"') {
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (cmd[i] === '\\' && '"\\$`'.includes(cmd[i + 1] || '')) i++;
        cur += cmd[i];
      }
      i++;
    } else if (c === '\\' && i + 1 < cmd.length && process.platform !== 'win32') { cur += cmd[i + 1]; i += 2; }
    else { cur += c; i++; }
  }
  if (cur !== null) out.push(cur);
  return out;
}

// The word of a command that is harnessmem: its script, its command, or its package (`harnessmem-cli`, and the
// bare `harnessmem` that builds from before it was published ran through npx), with the version it is pinned to.
const PROGRAM = /(?:^|[\\/])harnessmem(?:\.js|-cli)?(?:@([0-9A-Za-z.+-]+))?$/;

/**
 * Is this command harnessmem's own hook? The one test of that: { w, at, pinned, event } (where harnessmem is named,
 * the version it is pinned to, and 'start' or 'end'), or null when it is not ours.
 */
function ours(cmd) {
  if (typeof cmd !== 'string') return null;
  const w = words(cmd);
  for (let i = 0; i + 2 < w.length; i++) {
    const m = PROGRAM.exec(w[i]);
    if (m && w[i + 1] === 'hook' && /^(start|end)$/.test(w[i + 2])) return { w, at: i, pinned: m[1] || null, event: w[i + 2] };
  }
  return null;
}
const mine = (h) => !!ours(h && h.command);
const startsSession = (cmd) => (ours(cmd) || {}).event === 'start';

/**
 * The same test for a file that cannot be parsed, or one in another format (Codex's config.toml): each quoted
 * string in it (JSON's "…" with its escapes, TOML's '…' as written) and each line is tried as a command.
 */
function mentionsOurs(text) {
  const tries = String(text || '').split('\n');
  for (const m of String(text || '').matchAll(/"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'/g)) {
    if (m[2] !== undefined) { tries.push(m[2]); continue; }
    try { tries.push(JSON.parse(`"${m[1]}"`)); } catch { tries.push(m[1]); }
  }
  return tries.some((t) => !!ours(t));
}

/**
 * Which harnessmem a hook command runs, as far as can be told: { version, legacy, files }.
 * `legacy` marks shapes no current version writes: Node named first by its full path (gone after a Node
 * upgrade), an unpinned npx (asks the registry at every session start), an npx of any name but this package's
 * (the name it had before it was published is somebody else's to register), or a double-quoted path that the
 * shell would expand. `files` are the paths it depends on.
 */
function hookTarget(cmd) {
  const o = ours(cmd);
  if (!o) return null;
  const { w, at, pinned } = o;
  const prog = w[at];
  const npx = w.slice(0, at).includes('npx');
  const files = [];
  let version = null;
  let legacy = false;
  if (npx) {
    version = pinned;
    legacy = !pinned || !prog.startsWith(`${PACKAGE}@`);
  } else if (path.isAbsolute(prog)) {
    files.push(prog);
    // bin/harnessmem.js sits next to the package.json that names the version
    version = versionAt(path.resolve(path.dirname(prog), '..'));
  }
  const first = w[0];
  if (at === 1 && path.isAbsolute(first)) { legacy = true; files.unshift(first); }
  if (/"[^"]*[$`][^"]*harnessmem(?:\.js)?"/.test(cmd)) legacy = true;
  return { version, legacy, files };
}

/** -1, 0 or 1, comparing two x.y.z versions (anything after the numbers is ignored). */
function compareVersions(a, b) {
  const n = (v) => String(v).split(/[.+-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// A path in single quotes is read by a POSIX shell exactly as written: nothing inside is expanded.
const sq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// On Windows the app may hand the command to cmd, PowerShell or a POSIX shell, and no one quoting is literal in
// all three; a path with one of these characters is refused rather than written so that it could run as code.
const WINDOWS_UNSAFE = /["%!$`']/;

/** The command that runs a given harnessmem script with this Node. */
function runWith(bin) {
  const node = process.execPath;
  if (process.platform === 'win32') {
    const bad = [node, bin].find((p) => WINDOWS_UNSAFE.test(p));
    if (bad) throw new Error(`${bad} has a character (one of " % ! $ \` ') that the app's shell could read as part of a command; move it to a folder without one`);
    return `"${node}" "${bin}"`;
  }
  // This Node's folder comes first; if an upgrade later removes it, any `node` in the usual places still works.
  return `PATH=${nodeFolder()}/opt/homebrew/bin:/usr/local/bin:"$PATH" node ${sq(bin)}`;
}

/**
 * This Node's folder and the separator after it, for the front of PATH; '' when the folder's name holds a `:`,
 * which PATH would read as two folders: then the `node` found in the usual places runs instead.
 */
function nodeFolder() {
  const dir = path.dirname(process.execPath);
  return dir.includes(':') ? '' : `${sq(dir)}:`;
}

export const running = () => fs.realpathSync(process.argv[1]);
export const viaNpx = (bin) => bin.includes(`${path.sep}_npx${path.sep}`);

/**
 * How to invoke this same harnessmem again (by an agent, or from a hook).
 * Desktop apps do not start with the shell's PATH, so a bare `node` is often not
 * found there: the command names this Node binary's folder by its full path.
 */
export function command() {
  const bin = running();
  if (viaNpx(bin)) {
    // Run through npx: its cache path is not stable, so call npx again, for this same version.
    if (process.platform === 'win32') return `npx -y ${PACKAGE}@${VERSION}`;
    const dir = nodeFolder();
    return `${dir ? `PATH=${dir}"$PATH" ` : ''}npx -y ${PACKAGE}@${VERSION}`;
  }
  return runWith(bin);
}

/** Copy this harnessmem (it has no dependencies) to `dest`, whole or not at all. */
function copySelf(dest) {
  if (versionAt(dest) === VERSION && fs.existsSync(path.join(dest, 'bin', 'harnessmem.js'))) return;
  const tmp = `${dest}.${process.pid}.tmp`;
  const copy = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const d of fs.readdirSync(from, { withFileTypes: true })) {
      if (d.isDirectory()) copy(path.join(from, d.name), path.join(to, d.name));
      else if (d.isFile()) fs.copyFileSync(path.join(from, d.name), path.join(to, d.name));
    }
  };
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    copy(path.join(SELF, 'bin'), path.join(tmp, 'bin'));
    copy(path.join(SELF, 'src'), path.join(tmp, 'src'));
    fs.copyFileSync(path.join(SELF, 'package.json'), path.join(tmp, 'package.json'));
    fs.rmSync(dest, { recursive: true, force: true }); // an incomplete copy left by an earlier attempt
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (versionAt(dest) !== VERSION) throw err; // another process finished the same copy first: fine
  }
}

/**
 * The command a session hook should run. Normally the same as command(). Run through npx, the npx cache is
 * no place to point a hook at, and calling npx at every session start costs half a second or more, asks the
 * registry, and fails offline: harnessmem keeps a copy of this version in the store's machine-local folder
 * and the hook runs that, so it keeps working when npm's cache is cleared.
 */
export function hookCommand(root) {
  if (!viaNpx(running()) || !root) return command();
  try {
    return runWith(keptBin(root));
  } catch {
    return command(); // pinned to this version, at least
  }
}

/**
 * The harnessmem another program should start (a hook, T3 Code's MCP server): this one, or, run through npx, a copy
 * of this version kept in the store's machine-local folder, since npm may clear its cache at any time. Throws when
 * that copy cannot be made.
 */
export function keptBin(root) {
  const bin = running();
  if (!viaNpx(bin) || !root) return bin;
  const dest = path.join(root, 'local', 'app', VERSION);
  copySelf(dest);
  return path.join(dest, 'bin', 'harnessmem.js');
}

/**
 * Remove the copies kept for npx installs (see keptBin) that nothing runs any more: every version but this one
 * whose folder no harness's hook settings (nor T3 Code's MCP settings) name. `files` are those settings files.
 * `all` takes this version's copy too (uninstall); `dryRun` only says which would go. Returns the versions removed.
 */
export function pruneCopies(root, files = [], { all = false, dryRun = false } = {}) {
  const app = path.join(root, 'local', 'app');
  let names = [];
  try { names = fs.readdirSync(app); } catch { return []; }
  const texts = files.map((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } });
  // A folder being copied right now (`<version>.<pid>.tmp`) is another process's, and is left to it.
  const unused = names.filter((name) => /^\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/.test(name) && !name.endsWith('.tmp') && (all || name !== VERSION)).filter((name) => {
    const dir = path.join(app, name);
    if (SELF === dir || SELF.startsWith(dir + path.sep)) return false; // the copy running now
    return !texts.some((t) => t.includes(dir + path.sep) || t.includes(JSON.stringify(dir + path.sep).slice(1, -1)));
  });
  if (dryRun) return unused;
  for (const name of unused) { try { fs.rmSync(path.join(app, name), { recursive: true, force: true }); } catch { /* next time */ } }
  if (all) { try { fs.rmdirSync(app); } catch { /* something is still in it */ } }
  return unused;
}

/** Every settings file a hook of harnessmem's could be in, for pruneCopies. */
export function hookFiles(home, dirs = []) {
  const targets = [...Object.values(HARNESS_HOOKS).map((h) => ({ h, dir: null })), ...dirs.filter((d) => HARNESS_HOOKS[d.harness]).map((d) => ({ h: HARNESS_HOOKS[d.harness], dir: d.dir }))];
  return targets.flatMap(({ h, dir }) => [h.file(home, dir), ...(h.alsoIn ? h.alsoIn(home, dir) : [])]);
}

/** Every command in a settings file that is harnessmem's own. */
function ourCommands(data) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (typeof v.command === 'string' && mine(v)) out.push(v.command);
      Object.values(v).forEach(walk);
    }
  };
  walk(data);
  return out;
}

// What a settings file harnessmem creates holds before anything is added to it.
const NEW_FILE = '{}\n';

/** A settings file's text, or why it is left alone. A missing file reads as a new, empty one. */
function readSettings(file) {
  if (!fs.existsSync(file)) return { text: NEW_FILE, created: true };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return { problem: `it cannot be read (${err.code || err.message})` }; }
  if (text.charCodeAt(0) === 0xfeff) return { text, problem: 'it starts with a byte-order mark, which harnessmem does not write around' };
  if (!text.trim()) return { text, problem: 'it is empty, which is not valid JSON' };
  try { parseTree(text); } catch (err) { return { text, problem: `it is not valid JSON (${String(err.message).split('\n')[0]})` }; }
  return { text };
}

const indexOf = (container, entry) => (container.members || container.items).indexOf(entry);
const commandOf = (node) => { const c = member(node, 'command'); return c && c.value.type === 'string' ? c.value.value : null; };
const isOurs = (node) => node.type === 'object' && !!ours(commandOf(node));

/**
 * The checks every shape shares: the file is an object, `hooks` (if there) is an object, and each event harnessmem
 * uses (if there) is a list. Anything else is something harnessmem does not understand, and it is left as it is.
 */
function understood(root, events) {
  if (root.type !== 'object') return 'its top level is not a JSON object';
  const hooks = member(root, 'hooks');
  if (!hooks) return null;
  if (hooks.value.type !== 'object') return 'its "hooks" entry is not an object';
  for (const ev of events) {
    const e = member(hooks.value, ev);
    if (e && e.value.type !== 'array') return `its "hooks.${ev}" entry is not a list`;
  }
  return null;
}

/**
 * Take one of harnessmem's handlers out, and with it any container left empty that only held it.
 * `grouped`: Claude Code and Codex put handlers in groups ({ hooks: [handler] }); the others list them directly.
 * Returns the new text, or null when there is none left.
 */
function takeOne(text, events, grouped) {
  const root = parseTree(text);
  const hooks = member(root, 'hooks');
  if (!hooks || hooks.value.type !== 'object') return null;
  // An entry that was all its list held takes the list with it, and so on up to `hooks`.
  const drop = (e, entry) => {
    if (e.value.items.length > 1) return remove(text, e.value, indexOf(e.value, entry));
    if (hooks.value.members.length > 1) return remove(text, hooks.value, indexOf(hooks.value, e));
    return remove(text, root, indexOf(root, hooks));
  };
  for (const ev of events) {
    const e = member(hooks.value, ev);
    if (!e || e.value.type !== 'array') continue;
    for (const g of e.value.items) {
      if (!grouped) { if (isOurs(g.value)) return drop(e, g); continue; }
      if (g.value.type !== 'object') continue;
      const hs = member(g.value, 'hooks');
      if (!hs || hs.value.type !== 'array') continue; // a group with no handler list is left as it is
      const h = hs.value.items.find((x) => isOurs(x.value));
      if (!h) continue;
      // A group with more in it than our handler (a matcher, another handler) is the user's: only ours goes.
      if (g.value.members.length > 1 || hs.value.items.length > 1) return remove(text, hs.value, indexOf(hs.value, h));
      return drop(e, g);
    }
  }
  return null;
}

/** Edit a file's text: take harnessmem's handlers out, then add `add` ({ event: handler }) when given. */
function editHooks(text, events, grouped, add, { created = false, version = false } = {}) {
  const problem = understood(parseTree(text), events);
  if (problem) return { problem };
  for (let next = takeOne(text, events, grouped); next !== null; next = takeOne(text, events, grouped)) text = next;
  if (!add) return { text };
  if (created && version) text = append(text, parseTree(text), 'version', 1);
  for (const ev of events) {
    const entry = grouped ? { hooks: [add[ev]] } : add[ev];
    const root = parseTree(text);
    const hooks = member(root, 'hooks');
    const e = hooks && member(hooks.value, ev);
    if (!hooks) text = append(text, root, 'hooks', { [ev]: [entry] });
    else if (!e) text = append(text, hooks.value, ev, [entry]);
    else text = append(text, e.value, null, entry);
  }
  return { text };
}

// A session start does local work plus one 4-second fetch; if something hangs beyond that, the harness must not wait a minute.
const START_TIMEOUT = 20;

const HARNESS_HOOKS = {
  'claude-code': {
    label: 'Claude Code',
    file: (home, dir) => path.join(dir || path.join(home, '.claude'), 'settings.json'),
    detect: (home, dir) => [dir || path.join(home, '.claude')],
    // An end hook gets 1.5s unless it sets a timeout; ours hands off to the background anyway.
    edit: (text, cmd, opts) => editHooks(text, ['SessionStart', 'SessionEnd'], true, cmd && {
      SessionStart: { type: 'command', command: `${cmd} hook start --format claude`, timeout: START_TIMEOUT },
      SessionEnd: { type: 'command', command: `${cmd} hook end`, timeout: 30 },
    }, opts),
  },
  codex: {
    label: 'Codex',
    file: (home, dir) => path.join(dir || path.join(home, '.codex'), 'hooks.json'),
    detect: (home, dir) => [dir || path.join(home, '.codex')],
    // Codex warns when hooks are declared in both hooks.json and config.toml.
    blocked(home, dir) {
      try {
        return /^\s*\[\[?hooks/m.test(fs.readFileSync(path.join(dir || path.join(home, '.codex'), 'config.toml'), 'utf8'))
          ? 'its hooks are declared in its config.toml; add `harnessmem hook start --format codex` (SessionStart) and `harnessmem hook end` (SessionEnd) there'
          : null;
      } catch { return null; }
    },
    // Where a person declared the hooks themselves, status must still see them.
    alsoIn: (home, dir) => [path.join(dir || path.join(home, '.codex'), 'config.toml')],
    note: 'Codex skips a new hook until you approve it: it asks the next time it starts (or run /hooks there); trust the two harnessmem entries.',
    // Codex allows an end hook 3s at most; ours hands off to the background at once.
    edit: (text, cmd, opts) => editHooks(text, ['SessionStart', 'SessionEnd'], true, cmd && {
      SessionStart: { type: 'command', command: `${cmd} hook start --format codex`, timeout: START_TIMEOUT },
      SessionEnd: { type: 'command', command: `${cmd} hook end`, timeout: 3 },
    }, opts),
  },
  cursor: {
    label: 'Grok Build (Cursor)',
    file: (home) => path.join(home, '.cursor', 'hooks.json'),
    detect: (home) => [path.join(home, '.cursor')],
    // The format's version is written into a file harnessmem creates; an existing file's own is left alone.
    edit: (text, cmd, opts) => editHooks(text, ['sessionStart', 'sessionEnd'], false, cmd && {
      sessionStart: { command: `${cmd} hook start --format cursor`, timeout: START_TIMEOUT },
      sessionEnd: { command: `${cmd} hook end --format cursor`, timeout: 30 },
    }, { ...opts, version: true }),
    emptied: (text) => text === append(NEW_FILE, parseTree(NEW_FILE), 'version', 1),
  },
  // The Grok Build terminal, unlike the Grok Build app above. It gives a session nothing a start hook prints, so this
  // hook keeps the files in step and no more.
  grok: {
    label: 'Grok Build terminal',
    file: (home) => path.join(home, '.grok', 'hooks', 'harnessmem.json'),
    detect: (home) => [path.join(home, '.grok')],
    // It also runs the hooks in Claude Code's settings, unless told not to: with harnessmem's there, it needs none here.
    alsoIn(home) {
      const set = (name) => tomlValue(path.join(home, '.grok', 'config.toml'), name);
      // Not once Grok has copied Claude Code's settings into its own, either.
      return set('compat.claude.hooks') === 'false' || set('claude_compat.imported') === 'true' ? [] : [path.join(home, '.claude', 'settings.json')];
    },
    covered: (home) => HARNESS_HOOKS.grok.alsoIn(home).some((f) => { try { return mentionsOurs(fs.readFileSync(f, 'utf8')); } catch { return false; } }),
    edit: (text, cmd, opts) => editHooks(text, ['SessionStart', 'SessionEnd'], true, cmd && {
      SessionStart: { type: 'command', command: `${cmd} hook start --format grok`, timeout: START_TIMEOUT },
      SessionEnd: { type: 'command', command: `${cmd} hook end --format grok`, timeout: 30 },
    }, opts),
  },
  antigravity: {
    label: 'Antigravity',
    file: (home) => path.join(home, '.gemini', 'config', 'hooks.json'),
    detect: (home) => [path.join(home, '.gemini', 'config'), path.join(home, '.gemini', 'antigravity-cli')],
    // Antigravity has no session-end event; what a session taught is picked up when the next one starts.
    // Its hooks are named at the top level, and the name "harnessmem" is harnessmem's own.
    edit(text, cmd) {
      const root = parseTree(text);
      if (root.type !== 'object') return { problem: 'its top level is not a JSON object' };
      const m = member(root, 'harnessmem');
      if (!cmd) return { text: m ? remove(text, root, indexOf(root, m)) : text };
      const value = { SessionStart: [{ type: 'command', command: `${cmd} hook start --format antigravity`, timeout: START_TIMEOUT }] };
      return { text: m ? replace(text, m.value, value) : append(text, root, 'harnessmem', value) };
    },
  },
};

export const HOOK_HARNESSES = Object.keys(HARNESS_HOOKS);

/**
 * Write harnessmem's hook into one harness's settings file, or say why not. Only the entries that change are
 * rewritten; the rest of the file keeps its bytes. A file that cannot be read, or holds something harnessmem
 * does not understand, is left exactly as it is.
 */
function writeHook(h, file, cmd) {
  const r = readSettings(file);
  if (r.problem) return { problem: r.problem };
  const out = h.edit(r.text, cmd, { created: !!r.created });
  if (out.problem) return { problem: out.problem };
  if (out.text !== r.text || r.created) writeFileAtomic(file, out.text);
  return {};
}

/** Would harnessmem's hook go into this settings file? What writeHook would find, without writing. */
export function canInstall(name, file) {
  const r = readSettings(file);
  return !r.problem && !HARNESS_HOOKS[name].edit(r.text, command(), { created: !!r.created }).problem;
}

/**
 * Install (or refresh) hooks for the named harnesses, or for every one found on this
 * machine. Everything else in each config file is left as it is. `dirs` are other accounts'
 * directories ([{ harness, dir, key }]): each gets the same hook, so a session signed in to
 * that account runs harnessmem too.
 * Returns [{ harness, label, file, note } | { harness, label, covered } (it runs another harness's hook) | { harness, label, skipped, file?, unreadable? }].
 */
export function installHooks(home, names = [], cmd = command(), dirs = []) {
  names = names.map((n) => ({ 'grok-build': 'cursor', 'grok-app': 'cursor', 'grok-terminal': 'grok', claude: 'claude-code' }[n] || n));
  for (const n of names) if (!HARNESS_HOOKS[n]) throw new Error(`no hooks for "${n}" (known: ${HOOK_HARNESSES.join(', ')})`);
  const found = (n) => HARNESS_HOOKS[n].detect(home).some((p) => fs.existsSync(p));
  // Claude Code's first: another that runs its hooks needs none of its own then.
  const targets = (names.length ? names : HOOK_HARNESSES.filter(found)).map((name) => ({ name, dir: null, key: name })).sort((a, b) => (b.name === 'claude-code') - (a.name === 'claude-code'));
  for (const d of dirs) if ((!names.length || names.includes(d.harness)) && HARNESS_HOOKS[d.harness] && fs.existsSync(d.dir)) targets.push({ name: d.harness, dir: d.dir, key: d.key });
  return targets.map(({ name, dir, key }) => {
    const h = HARNESS_HOOKS[name];
    const label = dir ? `${h.label} (${path.basename(dir)})` : h.label;
    // A harness that is not on this machine gets no file, even when named.
    if (!dir && !found(name)) return { harness: name, key, label, skipped: `it is not on this machine (there is no ${h.detect(home)[0]})` };
    const why = h.blocked && h.blocked(home, dir);
    if (why) return { harness: name, key, label, skipped: why };
    const file = h.file(home, dir);
    if (h.covered && h.covered(home) && !fs.existsSync(file)) return { harness: name, key, label, covered: true };
    const w = writeHook(h, file, cmd);
    if (w.problem) return { harness: name, key, label, file, unreadable: true, skipped: `${file} was left as it is: ${w.problem}` };
    return { harness: name, key, label, file, note: h.note || '' };
  });
}

/**
 * What taking harnessmem's hooks out of every harness's settings file would do, decided without writing anything:
 * [{ harness, label, file, text } | { ..., deleted: true } | { harness, label, file, error }]. `text` is the file's
 * new content; deleted, a file harnessmem created that would be left with nothing else in it; an error, a file
 * that holds harnessmem's hook and cannot be changed. Files without a hook of ours are not listed. Both
 * `hooks uninstall` and its dry run come from this, so the preview is exactly what the command does.
 */
export function uninstallPlan(home, dirs = []) {
  const plan = [];
  const targets = [...Object.keys(HARNESS_HOOKS).map((name) => ({ name, dir: null })), ...dirs.filter((d) => HARNESS_HOOKS[d.harness]).map((d) => ({ name: d.harness, dir: d.dir }))];
  for (const { name, dir } of targets) {
    const h = HARNESS_HOOKS[name];
    const file = h.file(home, dir);
    const label = dir ? `${h.label} (${path.basename(dir)})` : h.label;
    if (!fs.existsSync(file)) continue;
    // One unreadable settings file must not stop the others from being cleaned.
    try {
      const r = readSettings(file);
      const out = r.problem ? r : h.edit(r.text, null);
      if (out.problem) {
        if (mentionsOurs(r.text)) plan.push({ harness: name, label, file, error: `${out.problem}, so harnessmem's hook is still in it` });
        continue;
      }
      if (out.text === r.text) continue;
      // Nothing left but what harnessmem's own install put there: the file goes.
      if (out.text === NEW_FILE || (h.emptied && h.emptied(out.text))) plan.push({ harness: name, label, file, deleted: true });
      else plan.push({ harness: name, label, file, text: out.text });
    } catch (err) {
      plan.push({ harness: name, label, file, error: err.message });
    }
  }
  return plan;
}

/**
 * Take harnessmem's hooks out of every harness's settings file, as uninstallPlan decides. Returns
 * [{ harness, label, file, deleted? } | { harness, label, file, error }]: an error is a file that still holds
 * harnessmem's hook and could not be changed.
 */
export function uninstallHooks(home, dirs = []) {
  return uninstallPlan(home, dirs).map(({ text, ...step }) => {
    if (step.error) return step;
    try {
      if (step.deleted) fs.rmSync(step.file);
      else writeFileAtomic(step.file, text);
      return step;
    } catch (err) {
      return { harness: step.harness, label: step.label, file: step.file, error: err.message };
    }
  });
}

/** How each harness wants a session-start hook to hand text to the agent. */
export function startOutput(format, text) {
  if (!text) return '';
  if (format === 'cursor') return JSON.stringify({ additional_context: text });
  if (format === 'antigravity') return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
  return text; // Claude Code and Codex add plain output to the conversation
}

/**
 * Does this harness have harnessmem's own hook for this event ('start' or 'end')? For one that runs other harnesses'
 * hooks too, by its hook format. Only a command that names the format counts: one that does not (as the app's end hook
 * did before 0.10.0) cannot be told from another harness's, and is better run twice than not at all. Nor does one that
 * points at a file that has gone: it does nothing.
 */
export function hasOwnHook(home, format, event) {
  const h = HARNESS_HOOKS[format];
  try { return !!h && ourCommands(JSON.parse(fs.readFileSync(h.file(home), 'utf8'))).some((c) => c.includes(`hook ${event} --format ${format}`) && hookTarget(c).files.every((f) => fs.existsSync(f))); } catch { return false; }
}

/** The hook formats whose harness is on this machine, and whether harnessmem's hook is installed for each. */
export function hookStatus(home, dirs = []) {
  const format = { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor', grok: 'grok', antigravity: 'antigravity' };
  const targets = [
    ...Object.entries(HARNESS_HOOKS).map(([name, h]) => ({ name, h, dir: null, key: name })),
    ...dirs.filter((d) => HARNESS_HOOKS[d.harness]).map((d) => ({ name: d.harness, h: HARNESS_HOOKS[d.harness], dir: d.dir, key: d.key })),
  ];
  return targets
    .filter(({ h, dir }) => h.detect(home, dir).some((p) => fs.existsSync(p)))
    .map(({ name, h, dir, key }) => {
      let installed = false;
      let broken = null;
      let outdated = false;
      let version = null;
      let where = h.file(home, dir);
      // Hooks a person declared in another file (Codex's config.toml) are installed, but not ours to rewrite.
      const other = (h.alsoIn ? h.alsoIn(home, dir) : []).find((f) => { try { return mentionsOurs(fs.readFileSync(f, 'utf8')); } catch { return false; } });
      try {
        const raw = fs.readFileSync(h.file(home, dir), 'utf8');
        let commands = null;
        try { commands = ourCommands(JSON.parse(raw)); } catch { /* judged by the text */ }
        installed = commands ? commands.some(startsSession) : mentionsOurs(raw);
        for (const c of commands || []) {
          const t = hookTarget(c);
          // A hook that points at a file that has since moved fails silently inside the harness: the script, or
          // (as earlier versions wrote it) the Node binary named first, which a Node upgrade removes.
          const gone = t.files.find((f) => !fs.existsSync(f));
          if (gone) { broken = broken || gone; continue; }
          // Out of date means an older harnessmem, or a shape no version writes any more. A different way of
          // running the same version (a copy kept for npx, a global install) is not: neither rewrites the other.
          if (t.legacy || (t.version && VERSION && compareVersions(t.version, VERSION) < 0)) outdated = true;
          version = version || t.version;
        }
        if (broken) outdated = false;
      } catch { /* no config file yet */ }
      if (!installed && other) { installed = true; where = other; }
      return { harness: name, key, format: format[name], where, declared: !!other && where === other, runsClaudes: name === 'grok' && h.alsoIn(home).length > 0 && !fs.existsSync(h.file(home)), label: dir ? `${h.label} (${path.basename(dir)})` : h.label, installed, broken, outdated, version, ...(dir ? { dir } : {}) };
    });
}

/**
 * Rewrite hooks that are installed but were set up by an older harnessmem or point at something gone.
 * Returns their labels. A file that cannot be read is left for `hooks install` to report.
 */
export function refreshHooks(home, dirs = [], cmd = command()) {
  return hookStatus(home, dirs).filter((h) => h.installed && !h.declared && (h.outdated || h.broken)).filter((h) => {
    const spec = HARNESS_HOOKS[h.harness];
    return !writeHook(spec, spec.file(home, h.dir), cmd).problem;
  }).map((h) => h.label);
}

/** Record that a hook ran, so "did it fire, and what did it see?" has an answer. Kept on this machine only. */
export function logHook(root, entry) {
  try {
    // Appended, never rewritten in place: hooks of several sessions starting together each add their line.
    appendLine(path.join(root, 'local', 'hooks.log'), JSON.stringify({ at: new Date().toISOString(), ...entry }), LOG_LINES);
  } catch { /* logging must never break a hook */ }
}

export function readHookLog(root, n = 12) {
  try {
    // A line still being added by another process is left out rather than hiding all the others.
    const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
    return fs.readFileSync(path.join(root, 'local', 'hooks.log'), 'utf8').split('\n').map(parse).filter(Boolean).slice(-n);
  } catch {
    return [];
  }
}

/** What each harness hands a session-start hook on stdin, as far as its documentation says. */
const PAYLOAD = {
  claude: (cwd) => ({ session_id: 'harnessmem-check', cwd, hook_event_name: 'SessionStart', source: 'startup' }),
  codex: (cwd) => ({ session_id: 'harnessmem-check', cwd, hook_event_name: 'SessionStart', source: 'startup' }),
  cursor: (cwd) => ({ conversation_id: 'harnessmem-check', hook_event_name: 'sessionStart', workspace_roots: [cwd] }),
  grok: (cwd) => ({ hookEventName: 'session_start', sessionId: 'harnessmem-check', cwd, workspaceRoot: cwd, source: 'new' }),
  antigravity: (cwd) => ({ workspacePaths: [cwd] }),
};

/**
 * Run each installed hook the way its harness would: the command exactly as written in the harness's own
 * settings, a plain environment (an app started from the dock does not have your shell's PATH), and a
 * session-start payload on stdin. This shows that the entry works and that its output has the shape the
 * harness expects. It cannot show that the harness calls it; that is what `hooks status` reports, from
 * sessions the harness itself started.
 * Returns [{ label, key, ran, ok, ms, output, problem }].
 */
export function checkHooks(home, dirs = [], { cwd = process.cwd() } = {}) {
  const found = hookStatus(home, dirs).filter((h) => h.installed);
  return found.map((h) => {
    const base = { label: h.label, key: h.key, harness: h.harness };
    if (h.declared && h.runsClaudes) return { ...base, ran: false, ok: null, problem: 'it runs Claude Code\'s hook, which is checked on its own line' };
    if (h.declared) return { ...base, ran: false, ok: null, problem: `declared in ${h.where}, which harnessmem does not edit or run; start a session to see it fire` };
    let command = null;
    try {
      const data = JSON.parse(fs.readFileSync(HARNESS_HOOKS[h.harness].file(home, h.dir), 'utf8'));
      command = ourCommands(data).find(startsSession) || null;
    } catch { /* reported below */ }
    if (!command) return { ...base, ran: false, ok: false, problem: 'no session-start command was found in its settings file' };
    const t = Date.now();
    const r = spawnSync('sh', ['-c', command], {
      input: JSON.stringify(PAYLOAD[h.format](cwd)), encoding: 'utf8', timeout: START_TIMEOUT * 1000, cwd,
      env: { PATH: '/usr/bin:/bin', HOME: home, HARNESSMEM_CHECK: '1', ...(h.dir ? { [h.harness === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR']: h.dir } : {}) },
    });
    const ms = Date.now() - t;
    const output = r.stdout || '';
    let problem = null;
    if (r.error) problem = r.error.code === 'ETIMEDOUT' ? `no answer within ${START_TIMEOUT} seconds, which is how long the harness would wait` : r.error.message;
    else if (r.status !== 0) problem = `exited with status ${r.status}${(r.stderr || '').trim() ? `: ${(r.stderr || '').trim().split('\n')[0].slice(0, 160)}` : ''}`;
    else if (output && (h.format === 'cursor' || h.format === 'antigravity')) {
      try { JSON.parse(output); } catch { problem = 'it printed text that is not the JSON this harness expects'; }
    }
    return { ...base, ran: true, ok: !problem, ms, output, ...(problem ? { problem } : {}) };
  });
}
