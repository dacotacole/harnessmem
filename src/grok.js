// What the Grok Build terminal remembers by itself. With its memory switched on (it is off by default), Grok
// keeps Markdown files under its home folder, and harnessmem reads them.
//
// There are two layouts (https://github.com/xai-org/grok-build: user guide chapter 13, and xai-grok-memory; read
// in December 2026 and checked against Grok Build 1.0.122):
//   memory/      MEMORY.md for every project, and <project>/MEMORY.md for one
//   memory-v2/   global/topics/*.md and workspaces/<project>/topics/*.md, one file per subject
// The rest is Grok's own: generated indexes, session logs, and notes it has not sorted into topics yet.
import fs from 'node:fs';
import path from 'node:path';
import { parseItems, trimTail, fencedLines } from './parse.js';
import { blake3 } from './blake3.js';
import { tomlValues, settingsText } from './toml.js';
import { unsteady } from './disk.js';

const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/** "org/repo" from a git remote's address, by Grok's own rule (the host is left out), or '' when it has no such part. */
export function repoName(url) {
  const colon = url.indexOf(':');
  if (colon === -1) return '';
  const before = url.slice(0, colon);
  const after = before.includes('@') && !before.includes('/') ? url.slice(colon + 1) : (url.split('//')[1] || '').split('/').slice(1).join('/');
  const name = after.replace(/(?:\.git)+$/, '').replace(/\/+$/, '').replace(/^\/+/, '');
  return name.includes('/') ? name : '';
}

/** The name of the folder Grok keeps a project's memory in: a readable part and a hash of its remote, or else of its path. */
export function grokFolder(identity) {
  const readable = [...path.basename(identity).toLowerCase().replace(/[^a-z0-9]+/g, '-')].slice(0, 40).join('').replace(/^-+|-+$/g, '');
  const hash = blake3(identity);
  return hash && `${readable || 'workspace'}-${hash.slice(0, 8)}`;
}

const changed = (file) => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };

/** The topic files in a folder. A link, or anything else that is no plain file, is not one. Throws when it cannot be looked at. */
const topicFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.md')).map((d) => path.join(dir, d.name)).sort();

/** When the latest topic in a folder that says anything was written: 0 when none does, null when it may not be looked at, or one is being written. */
function latestTopic(dir) {
  let files;
  try { files = topicFiles(dir); } catch (err) { return ['ENOENT', 'ENOTDIR'].includes(err.code) ? 0 : null; }
  if (unsteady(files).size) return null;
  const says = (file) => { try { return topic(new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file))).body.length >= 4; } catch { return false; } };
  return Math.max(0, ...files.filter(says).map(changed));
}

/**
 * One scope's memory, in either layout. Grok uses the second where its settings say so (`[memory_v2] enabled`). Where
 * they say nothing that is decided elsewhere, so it is the one Grok wrote to last. It copies what the first held into the
 * second, so only one is read. The other is listed as `idle`: what it taught is withdrawn, and a memory both hold stays.
 * With Grok's memory switched off altogether, both are idle; where nothing can be told, both are left alone (`unknown`).
 */
function scope(home, first, second, { project = false } = {}) {
  const grok = path.join(home, '.grok');
  const notes = path.join(grok, 'memory', first, 'MEMORY.md');
  const topics = path.join(grok, 'memory-v2', second, 'topics');
  const text = settingsText(path.join(grok, 'config.toml'));
  const all = tomlValues(text || '');
  const on = (table) => (all.find(([k]) => k === `${table}.enabled`) || [])[1];
  const off = on('memory') === 'false' && on('memory_v2') !== 'true';
  const latest = latestTopic(topics);
  const unknown = text === null || latest === null;
  const v2 = latest > 0 && on('memory_v2') !== 'false' && (on('memory_v2') === 'true' || latest >= changed(notes));
  const base = { harness: 'grok', agentDir: grok, mode: 'read', reader: readGrok, ...(unknown ? { unknown: true } : {}) };
  return [
    // For every project, this one holds what the user dictated with /remember; for one project, what Grok noted there.
    { ...base, path: notes, grok: 'notes', ...(project ? { personal: true, own: true } : {}), idle: off || v2 },
    { ...base, path: topics, grok: project ? 'topic' : 'rules', personal: true, own: true, whole: project, idle: off || !v2 },
  ];
}

/** What Grok noted for every project. */
export const grokPreferences = (home) => scope(home, '', 'global');

/**
 * What Grok noted about one project. `remote` is its origin as written in git's settings, `folders` its checkouts. Grok
 * goes by the remote where there is one. A folder named after the checkout's path is not read then: another project may
 * have been at that path before. What was learned from it while this one had no remote stays as it was.
 */
export function grokProjectNotes(home, remote, folders) {
  if (!fs.existsSync(path.join(home, '.grok'))) return []; // uninstalled, not told to forget: what it taught stays
  const repo = repoName(remote);
  const names = [...new Set((repo ? [repo] : folders.map(real)).map(grokFolder).filter(Boolean))];
  return names.flatMap((name) => scope(home, name, path.join('workspaces', name), { project: true }));
}

/** Where a MEMORY.md begins to say something: after the title and the quoted line on how the file is kept that Grok starts it with. */
function preambleEnd(lines) {
  let titled = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    const title = !titled && l.startsWith('# ');
    if (l && !l.startsWith('>') && !title) return i;
    titled = titled || title;
  }
  return lines.length;
}

const HEADING = /^(#{1,6})\s+(\S.*)$/;
// Headings Grok files notes under. Empty, they hold no note.
const SHELVES = /^(preferences|project context|debugging( notes)?|conventions|decisions|key decisions|architecture|patterns|workflows?|notes|general notes|open questions)$/i;

/**
 * MEMORY.md, one memory per bullet or paragraph, each with the lines it stands on. `/remember` with a single line writes
 * that line as a heading with nothing under it, so such a heading is the memory.
 */
export function grokNotes(raw) {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const start = preambleEnd(lines);
  const items = parseItems([...lines.slice(0, start).map(() => ''), ...lines.slice(start)].join('\n'));
  const code = fencedLines(lines);
  let below = null; // the next line that is not blank
  for (let i = lines.length - 1; i >= start; i--) {
    const head = !code[i] && HEADING.exec(lines[i]);
    const under = below !== null && HEADING.exec(below);
    if (head && (below === null || (under && under[1].length <= head[1].length))) { // nothing is written under it
      const said = trimTail(head[2].trimEnd(), '#').trim();
      if (/\s/.test(said) && !SHELVES.test(said)) items.push({ text: said, section: '', start: i, end: i });
    }
    if (lines[i].trim()) below = lines[i];
  }
  return items.sort((x, y) => x.start - y.start);
}

/** A topic file: its title, and what it says. Grok may put the first sentence on a line of its own as a summary. */
function topic(raw) {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/);
  const title = /^# +\S/.test(lines[0]) ? lines.shift().slice(1).trim() : '';
  const body = lines.join('\n').trim();
  const gap = lines.slice(lines.findIndex((l) => l.trim())).findIndex((l) => !l.trim());
  if (gap > 0) {
    const said = body.split('\n');
    const [first, rest] = [said.slice(0, gap).join('\n').trim(), said.slice(gap).join('\n').trim()];
    if (rest && rest.replace(/^[-*]\s+/, '').startsWith(first)) return { title, body: rest };
  }
  return { title, body };
}

/** The memories in one of Grok's files or folders, in the shape readMemories (sync.js) returns. */
export function readGrok(f, { read }) {
  const out = Object.assign([], { files: [], dirs: [], stale: [], superseded: [], skipped: [] });
  const attempt = (file) => { try { return read(file); } catch (err) { out.skipped.push({ path: file, error: err.message }); return null; } };
  if (f.grok === 'notes') {
    if (unsteady([f.path]).size) return out; // what it taught before is kept, and it is read next time
    const text = attempt(f.path);
    if (text === null) return out;
    out.files.push(f.path);
    for (const it of grokNotes(text)) out.push({ text: it.text, section: it.section, file: f.path });
    return out;
  }
  let files = [];
  try { files = topicFiles(f.path); } catch { return out; }
  out.dirs.push(f.path);
  const changing = unsteady(files);
  for (const file of files) {
    const text = changing.has(file) ? null : attempt(file);
    if (text === null) continue;
    out.files.push(file);
    const { title, body } = topic(text);
    if (body.length < 4) continue;
    if (f.grok === 'topic') out.push({ text: body, section: '', title, file });
    else for (const it of parseItems(body)) out.push({ text: it.text, section: it.section || title, file });
  }
  return out;
}
