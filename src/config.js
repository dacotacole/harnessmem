// Settings live in <store>/config.json and travel with the store.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic, createOnce } from './disk.js';

export const DEFAULTS = {
  // Lines of shared memory loaded into every conversation, per harness file.
  // Memories beyond this stay in the store and are read on demand. Kept small on purpose:
  // models get better at looking things up, so what has to ride along every time shrinks.
  budget_lines: 40,
  // Every this many days harnessmem asks you to go through what may no longer earn its place: pins,
  // memories no agent loads or looks up, and general advice (`harnessmem tidy`). 0 switches the reminder off.
  checkup_days: 90,
  // The checkup also comes early when the store has grown a lot since the last one: this many new memories,
  // or pinned memories taking more than this percent of budget_lines. 0 switches either off.
  checkup_new_memories: 25,
  checkup_pinned_percent: 25,
  // A memory that stays loaded can quietly stop being true, so harnessmem asks "still true?": first this
  // many days after a memory was learned, then, each time it is confirmed, after as long again as it has
  // already lasted (30, 60, 120 ... up to a year).
  checkup_still_true_days: 30,
  // At most this many of those questions are asked in any checkup_still_true_days, the most overdue first,
  // so that they never arrive in a pile. 0 switches the question off.
  checkup_still_true: 3,
  // Extra read-only folders or files of Markdown memories (for example the
  // memory/ folder of a "brain" repository). Each file in a folder is one memory.
  extra_sources: [],
  // Guidance files committed to a repository (AGENTS.md, CLAUDE.md, ...) are usually
  // curated and shared with a team, so harnessmem reads them but does not write to them
  // unless the project is switched on (`harnessmem project on`), or this is true for all.
  write_project_files: false,
  // With a git remote, your own preferences travel to every machine, but notes about a
  // project stay on the machine that learned them unless that project is switched on
  // (`harnessmem project sync on`), or this is true for all. Keeps one employer's
  // project notes off another machine.
  sync_projects: false,
  // Per project (keyed as in the store): { write, sync, cloud, cloud_preferences }.
  // The branch of a project's own repository that carries its private notes for cloud sessions.
  cloud_branch: 'harnessmem-notes',
  // Extra files to put on that branch, as { "path": "content" } (also settable per project).
  // Use it to stop a deploy or CI service building the branch, where harnessmem does not already.
  cloud_files: {},
  projects: {},
  // What Claude Code notes about you (its "user" notes) while in one project is shared as a
  // preference in every project. false keeps such notes with the project they were written in.
  // What Codex's own memories say about you is shared the same way, and stays in Codex with false.
  promote_user_notes: true,
  // What was decided about each signed-in account (see `harnessmem accounts`), so another machine reaches
  // the same decision: { "<account id>": { space } }. Written by harnessmem; the id is a hash, never an email address.
  accounts: {},
  // Settings per space (an account kept apart from the rest): { "<name>": { sync } }. A space's memories stay on
  // this machine unless its sync is true, then they travel with the store like everything else.
  spaces: {},
  // ai-memory keeps a cross-project profile as Markdown under its data directory.
  // "auto" reads it when found; a path points at another data directory; false turns it off.
  ai_memory: 'auto',
};

/**
 * May harnessmem write the files this project commits to its repository? The project's own setting
 * (`harnessmem project on | off`) when it has one, else write_project_files.
 */
export function writesProject(config, key) {
  const setting = (config.projects || {})[key] || {};
  return typeof setting.write === 'boolean' ? setting.write : !!config.write_project_files;
}

/** The project folders in the store that may be pushed to the remote. null means all of them. */
export function syncedProjects(config) {
  if (config.sync_projects) return null;
  return Object.entries(config.projects || {}).filter(([, v]) => v && v.sync).map(([k]) => k);
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** What each setting must be, said the way a person editing the file needs to hear it. null when the value fits. */
const EXPECT = {
  budget_lines: (v) => (isCount(v) ? null : 'a number of lines, such as 40'),
  checkup_days: (v) => (isCount(v) ? null : 'a number of days, such as 90 (0 switches the checkup off)'),
  checkup_still_true: (v) => (isCount(v) ? null : 'a number of memories, such as 3 (0 switches the question off)'),
  checkup_still_true_days: (v) => (isCount(v) ? null : 'a number of days, such as 30'),
  extra_sources: (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? null : 'a list of paths, such as ["~/brain/memory"]'),
  write_project_files: (v) => (typeof v === 'boolean' ? null : 'true or false'),
  sync_projects: (v) => (typeof v === 'boolean' ? null : 'true or false'),
  promote_user_notes: (v) => (typeof v === 'boolean' ? null : 'true or false'),
  cloud_branch: (v) => (typeof v === 'string' && v.trim() ? null : 'a branch name, such as "harnessmem-notes"'),
  cloud_files: (v) => (isObject(v) && Object.values(v).every((x) => typeof x === 'string') ? null : 'an object of "path": "content" pairs'),
  projects: (v) => (isObject(v) && Object.values(v).every(isObject) ? null : 'an object with one object per project'),
  accounts: (v) => (isObject(v) ? null : 'an object, written by harnessmem'),
  spaces: (v) => (isObject(v) && Object.values(v).every(isObject) ? null : 'an object with one object per account kept separate'),
  ai_memory: (v) => (v === false || typeof v === 'string' ? null : '"auto", a folder, or false'),
};

/** The line a JSON.parse error points at, when its message gives a position. */
function lineOf(text, err) {
  const m = /line (\d+)/.exec(err.message);
  if (m) return Number(m[1]);
  const at = /position (\d+)/.exec(err.message);
  return at ? text.slice(0, Number(at[1])).split('\n').length : 0;
}

/**
 * Read config.json, why it cannot be used, and which settings were set aside. A file that does not parse is
 * never guessed at: every setting falls back to its default and `unreadable` says where the file is wrong,
 * so commands that would write it can refuse. A setting of the wrong type is ignored on its own.
 */
function readConfig(root) {
  const file = path.join(root, 'config.json');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    return { config: { ...DEFAULTS }, file, unreadable: ['ENOENT', 'ENOTDIR'].includes(err.code) ? '' : `it cannot be read (${err.code || err.message})`, ignored: [] };
  }
  let raw;
  try { raw = JSON.parse(text); } catch (err) {
    const line = text.trim() ? lineOf(text, err) : 0;
    return { config: { ...DEFAULTS }, file, unreadable: text.trim() ? `it is not valid JSON${line ? ` (line ${line})` : ''}` : 'it is empty', ignored: [] };
  }
  if (!isObject(raw)) return { config: { ...DEFAULTS }, file, unreadable: 'it does not hold a JSON object ({ ... })', ignored: [] };
  const config = { ...DEFAULTS, ...raw };
  const ignored = [];
  for (const [key, expect] of Object.entries(EXPECT)) {
    const why = key in raw ? expect(raw[key]) : null;
    if (why) { ignored.push(`"${key}" should be ${why}`); config[key] = DEFAULTS[key]; }
  }
  return { config, file, unreadable: '', ignored };
}

/**
 * The settings to run with. What was wrong with the file rides along, not enumerable so it is never copied
 * into anything written: `unreadable` (why the whole file was set aside; it blocks writing the file) and
 * `ignored` (one line per setting of the wrong type).
 */
export function loadConfig(root) {
  const { config, unreadable, ignored } = readConfig(root);
  Object.defineProperty(config, 'unreadable', { value: unreadable, enumerable: false, writable: true });
  Object.defineProperty(config, 'ignored', { value: ignored, enumerable: false, writable: true });
  return config;
}

/** Small machine-local JSON files (usage counts, review statistics). Not synced. */
export function readLocal(root, name) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'local', `${name}.json`), 'utf8')); } catch { return {}; }
}

export function writeLocal(root, name, data) {
  writeFileAtomic(path.join(root, 'local', `${name}.json`), JSON.stringify(data, null, 2) + '\n');
}

/** Change settings on disk, keeping whatever else the file holds. */
export function updateConfig(root, change) {
  const { file, unreadable } = readConfig(root);
  // A file that cannot be read is someone's settings with a mistake in them: writing over it would lose them all.
  if (unreadable) throw new Error(`${file} cannot be used: ${unreadable}. Fix it (or delete it) first; harnessmem will not write over it.`);
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  change(raw);
  writeFileAtomic(file, JSON.stringify(raw, null, 2) + '\n');
}

/** A random id for this machine, kept in the store's local folder and never synced. */
export function machineId(root, { save = true } = {}) {
  const saved = readLocal(root, 'machine');
  if (saved.id) return saved.id;
  const id = Math.random().toString(16).slice(2, 10) + Date.now().toString(16);
  if (!save) return id;
  // Two first runs at once must agree: only one id is ever written, and the other run reads it back.
  try { if (!createOnce(path.join(root, 'local', 'machine.json'), JSON.stringify({ id }, null, 2) + '\n')) return readLocal(root, 'machine').id || id; }
  catch { /* read-only store: still usable for this run */ }
  return id;
}
