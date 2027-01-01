// What Codex remembers by itself. With its memories switched on (they are off by default), Codex writes
// what it learned to files under its home folder, and only Codex reads them. harnessmem reads them, and
// never writes them: Codex treats them as its own generated state and rewrites them as it likes.
//
// Codex has two layouts, and uses one at a time (https://learn.chatgpt.com/docs/customization/memories):
//   memories/      MEMORY.md, a handbook of task groups, each naming the folder it applies to
//   memories_v2/   rollout_summaries/, one note per past session, each naming the folder it ran in
// Both also hold memory_summary.md, whose "User preferences" apply everywhere.
//
// The shape of these files is taken from Codex's source (codex-rs/memories, December 2026), not from its
// documentation, so nothing is guessed at: what does not look as expected is left unread, and what was learned
// from it before stays as it was. A note is passed on only where it is certain which project it is about.
//
// These files are written by a model that reads whatever a session reads, and can hold lines of any length. Every
// pattern here runs on one line at a time and takes time in proportion to it.
import fs from 'node:fs';
import path from 'node:path';
import { parseItems, fencedLines } from './parse.js';
import { lint } from './lint.js';
import { SESSION } from './store.js';
import { tomlValues, settingsText } from './toml.js';
import { sleep, testPause } from './disk.js';

const FOLDER = { v1: 'memories', v2: 'memories_v2' };
const SUMMARY = 'memory_summary.md';
/** Where each layout keeps what Codex noted about projects, beside its summary. */
const NOTES = { v1: 'MEMORY.md', v2: 'rollout_summaries' };
/** A project's session notes are its history, not its rules: only the latest few are worth handing on. */
export const MAX_SESSIONS = 10;
/** What a handbook's task group says that is worth sharing. The rest (task lists, keywords) is Codex's own index. */
const SHARED_SECTIONS = ['user preferences', 'reusable knowledge', 'failures and how to do differently'];
const UNKNOWN = 'it is not in a layout of Codex\'s that harnessmem knows, so it is not read, and what was learned from it before is kept';
const PARTLY = 'part of it is not in a layout of Codex\'s that harnessmem knows, so that part is not read, and nothing that was learned from it before is withdrawn';

const exists = (p) => fs.existsSync(p);
const linesOf = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.dirname(p) === p ? p : path.join(real(path.dirname(p)), path.basename(p)); } };

/**
 * Is this path inside a folder Codex keeps its memories in? Codex works there itself, in sessions of its own that
 * tidy them up, so it is nobody's project; and nothing there is harnessmem's to change, whichever link leads to it.
 */
export function agentsMemory(p) {
  const inside = (full) => {
    const parts = full.split(path.sep);
    return parts.some((name, i) => {
      if (i === 0 || !Object.values(FOLDER).includes(name)) return false;
      const home = parts.slice(0, i).join(path.sep);
      return /^\.codex([._-]|$)/.test(parts[i - 1]) || (!!process.env.CODEX_HOME && real(home) === real(path.resolve(process.env.CODEX_HOME))) ||
        (exists(path.join(home, 'sessions')) && exists(path.join(home, 'auth.json')));
    });
  };
  const full = path.resolve(p);
  return inside(full) || inside(real(full));
}

/**
 * What Codex's settings say about its memories: { on, version }, or null when they cannot be read just now. They are
 * off unless switched on (`memories` under `[features]`, or its older name), for everything or in a profile; switching
 * them off again in Codex takes that line out. `use_memories = false` keeps Codex itself from using them.
 */
function settings(dir) {
  const file = path.join(dir, 'config.toml');
  const text = settingsText(file);
  if (text === null || (!text.trim() && unsteady([file]).size)) return null;
  const all = tomlValues(text);
  const says = (name) => (all.find(([k]) => k === name) || [])[1];
  const on = all.some(([k, v]) => v === 'true' && /^(profiles\.[^.]+\.)?features\.(memories|memory_tool)$/.test(k)) && says('memories.use_memories') !== 'false';
  return { on, version: says('memories.version') };
}

/**
 * What one Codex home folder has to read, as { v1, v2 }: for each layout 'used' or 'idle' (Codex does not use it here, so
 * what it taught is withdrawn), or why nothing can be told about it, in which case what it taught stays.
 * Codex uses one layout at a time, by its own rule: the one its settings name, else the first where it is already there,
 * else the second. Where that one holds nothing yet and the other does, it is the other.
 */
function layouts(dir) {
  const both = (x) => ({ v1: x, v2: x });
  let names;
  try { names = fs.readdirSync(dir); } catch { return both(true); }
  const set = settings(dir);
  if (!set) return both(true);
  if (!set.on) return both('idle');
  const filled = (folder) => { try { return fs.readdirSync(path.join(dir, folder)).some((n) => !n.startsWith('.')); } catch { return false; } };
  // A later layout than these: they may be gone, or left behind.
  if (names.some((n) => /^memories_v\d+$/.test(n) && n !== FOLDER.v2 && filled(n))) return both(UNKNOWN);
  const use = Object.hasOwn(FOLDER, set.version) ? set.version : names.includes(FOLDER.v1) ? 'v1' : 'v2';
  const other = use === 'v1' ? 'v2' : 'v1';
  const now = !filled(FOLDER[use]) && filled(FOLDER[other]) ? other : use;
  return { [now]: 'used', [now === 'v1' ? 'v2' : 'v1']: 'idle' };
}

/** One file or folder to read, as adapters.js describes them. */
function described(slot, v, state, name, more) {
  const at = path.join(slot.dir, FOLDER[v], name);
  // Codex's "reset memories" empties the whole folder. One of its two parts missing alone says nothing: Codex may not
  // have written it yet, be writing it again, or keep it elsewhere now.
  const half = state === 'used' && !exists(at) && [SUMMARY, NOTES[v]].some((n) => exists(path.join(slot.dir, FOLDER[v], n)));
  const why = state === 'used' || state === 'idle' ? half : state;
  // Said once, not for each of the files.
  const said = typeof why === 'string' && !(v === 'v2' && name === SUMMARY) ? true : why;
  return { harness: 'codex', profile: slot.key, mode: 'read', personal: true, reader: readCodex, path: at, idle: state === 'idle', ...(said ? { unknown: said } : {}), ...more };
}

/**
 * What one Codex account noted about the user: true everywhere. `on` false when such notes are not to be shared.
 * With its whole folder gone Codex was uninstalled, not told to forget: what it taught stays, here and below.
 */
export function codexPreferences(slot, { on = true } = {}) {
  if (!exists(slot.dir)) return [];
  const state = on ? layouts(slot.dir) : { v1: 'idle', v2: 'idle' };
  return Object.keys(FOLDER).map((v) => described(slot, v, state[v], SUMMARY, { codex: 'preferences' }));
}

/** What one Codex account noted while working in projects. Each file covers all of them: readCodex picks this one's. */
export function codexProjectNotes(slot) {
  if (!exists(slot.dir)) return [];
  const state = layouts(slot.dir);
  return [
    described(slot, 'v1', state.v1, NOTES.v1, { codex: 'handbook', home: slot.dir }),
    described(slot, 'v2', state.v2, NOTES.v2, { codex: 'sessions', whole: true, home: slot.dir }),
  ];
}

/**
 * Which sessions are really Claude Code's: chats its user imported into Codex, which Codex then remembers as if
 * they were its own. Codex lists them in a ledger. One that was carried on in Codex afterwards has Codex's work
 * in it too, so it counts as Codex's. Returns (thread id, when it last changed) => boolean.
 */
function importedChats(dir) {
  const at = new Map();
  try {
    for (const r of JSON.parse(fs.readFileSync(path.join(dir, 'external_agent_session_imports.json'), 'utf8')).records) {
      if (r && typeof r.imported_thread_id === 'string') at.set(r.imported_thread_id, Number(r.imported_at) * 1000);
    }
  } catch { /* nothing was imported */ }
  const SETTLING = 5 * 60 * 1000; // the import itself may touch the chat a moment after it is listed
  return (thread, changed) => at.has(thread) && !(Date.parse(changed) > at.get(thread) + SETTLING);
}

/** Lines cut at each "## …" heading: [{ name, lines }], what stands before the first one under ''. Not in a code example. */
function sections(lines) {
  const code = fencedLines(lines);
  const out = [{ name: '', lines: [] }];
  lines.forEach((l, i) => {
    if (code[i] || !/^##\s/.test(l)) out[out.length - 1].lines.push(l);
    else out.push({ name: l.slice(2).trim(), lines: [] });
  });
  return out;
}

/** One line without what Codex adds at its end: references to its own tasks, and its mark on what it was asked to note. */
function unmarked(line) {
  let s = line.trimEnd();
  const dot = /\]\.$/.test(s);
  if (dot) s = s.slice(0, -1);
  let cut = false;
  while (s.endsWith(']')) {
    const from = s.lastIndexOf('[');
    if (from === -1 || s.length - from > 120 || !/^\[(?:Tasks? \d+(?:, ?(?:Task )?\d+)*|ad-hoc note)\]$/i.test(s.slice(from))) break;
    s = s.slice(0, from).trimEnd();
    cut = true;
  }
  return dot ? `${s}.` : cut ? s : line;
}

// "No stable preferences recorded yet." fills an empty section. It is not a memory.
const PLACEHOLDER = /^\(?(?:none(?: (?:yet|so far|recorded|known|captured|observed|noted|available).{0,40})?|n\/a|no (?:[\w-]{1,30} ){0,4}(?:preferences?|knowledge|failures?|memories|entries|evidence|signals?)(?:.{0,40}\b(?:yet|so far|recorded|known|captured|supported|observed|found|noted|available)\b.{0,40})?)[.)]{0,3}$/i;

/** The memories in some lines, without Codex's marks, each with the numbers of the tasks it refers to. */
function itemsOf(lines) {
  return parseItems(lines.join('\n')).map((it) => ({
    refs: [...it.text.matchAll(/\[(Tasks? \d{1,6}(?:, ?(?:Task )?\d{1,6}){0,40})\]/gi)].flatMap((m) => m[1].match(/\d+/g)),
    text: it.text.split('\n').map(unmarked).join('\n').trim(),
  })).filter((it) => it.text.length >= 4 && !(it.text.length <= 200 && PLACEHOLDER.test(it.text)));
}

/**
 * memory_summary.md: only its "User preferences". Its profile of the user and its tips for Codex itself stay there.
 * Another section follows that one, so a file that ends within it is not all there. A heading inside it is left out:
 * in a user-level file it would be read as a rule of its own.
 */
function preferences(text) {
  const lines = linesOf(text);
  if (lines[0].trimEnd() !== 'v1') return null;
  const parts = sections(lines.slice(1));
  const at = parts.findIndex((p) => p.name.toLowerCase() === 'user preferences');
  return at === -1 || at === parts.length - 1 ? null : itemsOf(parts[at].lines);
}

// A folder ("cwd=…") goes up to the next field Codex writes, whatever characters are in its name.
const AFTER_FOLDER = ['; reuse_rule=', ', rollout_path=', ', updated_at=', ', thread_id=', ', source='];

/** The folder a line names, without the quotes it may be written in, or ''. */
function folderIn(line) {
  const at = line.indexOf('cwd=');
  if (at === -1 || line.length > 8192) return '';
  let rest = line.slice(at + 4);
  const ends = AFTER_FOLDER.map((f) => rest.indexOf(f)).filter((i) => i !== -1);
  if (ends.length) rest = rest.slice(0, Math.min(...ends));
  else { rest = rest.trimEnd(); if (line.slice(0, at).endsWith('(') && rest.endsWith(')')) rest = rest.slice(0, -1); }
  rest = rest.trim();
  return /^([`"']).*\1$/.test(rest) ? rest.slice(1, -1) : rest;
}
const threadIn = (line) => (/\bthread_id=`?([0-9a-f-]{36})/i.exec(line) || [])[1] || '';
const changedIn = (line) => (/\bupdated_at=`?([^\s,;)`]{1,40})/.exec(line) || [])[1] || '';

/** The sessions and notes a task rests on, as Codex lists them under headings of their own. */
function evidenceOf(lines) {
  let listed = false;
  return lines.filter((l) => {
    if (l.startsWith('### ')) listed = /^### (rollout_summary_files|extension_resource_files)\s*$/.test(l);
    return listed && /^[ \t]{0,8}[-*] /.test(l);
  });
}

/**
 * MEMORY.md: what the task groups about this project say, except what rests on work elsewhere or only on Claude
 * Code's own notes and chats. Returns { items, sure }: not `sure` when part of it was not understood.
 */
function handbook(text, inProject, imported) {
  const lines = linesOf(text);
  const code = fencedLines(lines);
  const groups = [];
  let sure = true;
  let group = null;
  lines.forEach((l, i) => {
    if (!code[i] && /^#\s/.test(l)) { // a "#" in a code example is a comment
      group = null;
      if (l.startsWith('# Task Group:')) groups.push(group = []);
      else if (groups.length) sure = false; // before the first it is the file's title
    } else if (group) group.push(l);
  });
  if (!groups.length) return null;
  const items = [];
  let placed = false; // does any task in the file say where it ran?
  for (const part of groups) {
    const parts = sections(part);
    const applies = folderIn(parts[0].lines.find((l) => l.startsWith('applies_to:')) || '');
    const tasks = new Map(); // number -> { here, own }: did it all happen in this project, and is there work of Codex's in it
    for (const { name, lines: body } of parts) {
      if (!/^Task\b/i.test(name)) continue;
      const evidence = evidenceOf(body);
      placed = placed || evidence.some(folderIn);
      tasks.set((/^Task (\d{1,6})\b/.exec(name) || [0, name])[1], {
        here: evidence.length > 0 && evidence.every((l) => inProject(folderIn(l), Date.parse(changedIn(l)))),
        own: evidence.some((l) => !l.includes('external_agent_import') && !imported(threadIn(l), changedIn(l))),
      });
    }
    const shared = parts.filter((p) => SHARED_SECTIONS.includes(p.name.toLowerCase()));
    // A group that only lists its tasks has nothing to share. One with other headings instead is not understood.
    const other = parts.slice(1).some((p) => !/^Task\b/i.test(p.name) && !shared.includes(p));
    // Nor is one where what it has to share stands under another kind of heading: the rest of it still counts.
    if (part.some((l) => /^ {0,3}(#{3,6} |\*\*|__)/.test(l) && SHARED_SECTIONS.some((n) => l.toLowerCase().includes(n)))) sure = false;
    if (!applies || !tasks.size || (!shared.length && other)) { sure = false; continue; }
    // A group that names this project's folder is about it. One that describes its scope in words, or names a wider
    // folder, is this project's only when everything it rests on happened here.
    if (!inProject(applies) && ![...tasks.values()].every((t) => t.here)) continue;
    for (const { lines: body } of shared) {
      for (const it of itemsOf(body)) {
        // All of what it refers to (or, saying nothing of that, all there is) was done here.
        const behind = it.refs.length ? it.refs.map((n) => tasks.get(n)) : [...tasks.values()];
        if (behind.every((t) => t && t.here) && behind.some((t) => t.own)) items.push({ text: it.text });
      }
    }
  }
  return { items, sure: sure && placed };
}

/** The start of a file: enough for a session note's header, without reading hundreds of notes whole. */
function headOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8192);
    return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
  } finally { fs.closeSync(fd); }
}

/** A session note's header ("thread_id: …", "cwd: …" and so on, up to a blank line) and where its text starts, or null. */
function header(text) {
  const lines = text.split('\n');
  const h = {};
  let length = 0;
  for (const raw of lines) {
    length += raw.length + 1;
    const l = raw.replace(/\r$/, '').replace(/^\uFEFF/, '');
    if (l === '') return h.thread_id && h.cwd && !Number.isNaN(Date.parse(h.updated_at)) ? { ...h, length } : null;
    const at = l.indexOf(': ');
    const key = l.slice(0, at);
    if (at < 1 || !/^[a-z_]{1,40}$/.test(key) || Object.hasOwn(h, key)) return null;
    h[key] = l.slice(at + 2).trim();
  }
  return null;
}

/** What Codex's summary says each session note is about: file name -> one sentence. */
function saidAbout(summary) {
  const out = new Map();
  let text = '';
  try { text = fs.readFileSync(summary, 'utf8'); } catch { return out; }
  for (const l of linesOf(text)) {
    const at = l.indexOf('rollout_summaries/');
    if (at === -1 || at > 16 || l.length > 8192) continue;
    const m = /^([\w.-]{1,200}\.md)`? {1,4}(?:—|–|--?|:) (.+)$/.exec(l.slice(at + 18));
    if (!m || out.has(m[1])) continue;
    const thread = m[2].lastIndexOf('thread_id=');
    out.set(m[1], (thread === -1 ? m[2] : m[2].slice(0, thread)).trim().replace(/;$/, '').trim());
  }
  return out;
}

/**
 * Which session a note in rollout_summaries/ is about. Codex names it <time>-<4 characters>-<a few words>.md and may
 * choose other words when the session goes on.
 */
export const sessionOf = (file) => String(file || '').replace(/(T\d\d-\d\d-\d\d-\w{4})(?:-[^/]*)?\.md$/, '$1');

/** rollout_summaries/: this project's latest session notes, oldest first, each one memory with a title. */
function sessionNotes(f, out, inProject, imported, read) {
  let entries = [];
  try { entries = fs.readdirSync(f.path, { withFileTypes: true }).filter((d) => !d.name.startsWith('.')); } catch { return; }
  const names = entries.filter((d) => d.isFile() && d.name.endsWith('.md')).map((d) => d.name);
  let known = 0;
  const mine = [];
  for (const name of names) {
    const file = path.join(f.path, name);
    let head = null;
    try { head = header(headOf(file)); } catch { /* being replaced: next time */ }
    if (!head) continue;
    known++;
    if (!inProject(head.cwd, Date.parse(head.updated_at))) continue;
    out.files.push(file); // looked at: one that is no longer among the latest is withdrawn
    if (!imported(head.thread_id, head.updated_at)) mine.push({ file, name, when: Date.parse(head.updated_at) });
  }
  // A note that is gone was dropped by Codex, unless the folder holds something not understood: then it may be there
  // under another name, and what it taught stays.
  if (known === entries.length) out.dirs.push(f.path);
  else if (!known) out.skipped.push({ path: f.path, error: UNKNOWN });
  const titles = saidAbout(path.join(path.dirname(f.path), SUMMARY));
  const latest = mine.sort((a, b) => b.when - a.when || b.name.localeCompare(a.name)).slice(0, MAX_SESSIONS).reverse();
  const changing = unsteady(latest.map((n) => n.file));
  for (const { file, name, when } of latest) {
    const raw = changing.has(file) ? null : read(file);
    const head = raw === null ? null : header(raw);
    const text = head ? raw.slice(head.length).trim() : '';
    if (text.length < 4) { out.files.splice(out.files.indexOf(file), 1); continue; } // not all there yet: left as it was
    const first = linesOf(text).find((l) => /^#{1,3} +\S/.test(l));
    const title = titles.get(name) || (first ? first.replace(/^#+/, '').trim() : name.replace(/^[\dT-]+-\w{4}-?|\.md$/g, '').replace(/_/g, ' '));
    // Text that reads like an instruction to an agent is not handed on. A rule like that is held for the user to
    // decide about; a page of history is not worth a question, so it is left with Codex.
    if (lint(`${title}\n${text}`).length) continue;
    out.push({ text, section: '', title, file, kind: SESSION, when });
  }
}

const STEADY_MS = 250;

/** Which of these files are being written to right now? Codex does not write them all at once. Waits only for one written in the last second. */
function unsteady(files) {
  const look = (file) => { try { const s = fs.statSync(file); return { at: s.mtimeMs, is: `${s.mtimeMs} ${s.size}` }; } catch { return { at: 0, is: '' }; } };
  const recent = files.map((file) => [file, look(file)]).filter(([, seen]) => Math.abs(Date.now() - seen.at) < 1000);
  if (!recent.length) return new Set();
  sleep(STEADY_MS);
  testPause('codex-steady');
  return new Set(recent.filter(([file, seen]) => look(file).is !== seen.is).map(([file]) => file));
}

/**
 * The memories in one of Codex's own files, in the shape readMemories (sync.js) returns.
 *   inProject  (folder) => did this happen in the project being synced?
 *   read       (file) => its text, or null; it throws when the text cannot be used
 */
export function readCodex(f, { inProject = () => false, read }) {
  const out = Object.assign([], { files: [], dirs: [], stale: [], superseded: [], skipped: [] });
  const attempt = (file) => { try { return read(file); } catch (err) { out.skipped.push({ path: file, error: err.message }); return null; } };
  if (f.codex === 'sessions') { sessionNotes(f, out, inProject, importedChats(f.home), attempt); return out; }
  if (unsteady([f.path]).size) return out; // what it taught before is kept, and it is read next time
  const text = attempt(f.path);
  if (text === null) return out;
  if (!text.trim()) { out.files.push(f.path); return out; } // emptied
  const found = f.codex === 'preferences' ? { items: preferences(text), sure: true } : handbook(text, inProject, importedChats(f.home)) || { items: null };
  // Not understood, or only in part: nothing learned from it before is withdrawn on the strength of that.
  if (found.items && found.sure) out.files.push(f.path);
  else if (linesOf(text).some((l) => l.trim() && !l.startsWith('#') && l.trim() !== 'v1')) out.skipped.push({ path: f.path, error: found.items ? PARTLY : UNKNOWN });
  for (const it of found.items || []) out.push({ text: it.text, section: '', file: f.path });
  return out;
}
