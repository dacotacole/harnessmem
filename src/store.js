// The store: one Markdown file per memory, with its provenance in the frontmatter.
import fs from 'node:fs';
import path from 'node:path';
import { idOf, trimTail } from './parse.js';
import { lint, redactSecrets } from './lint.js';
import { writeFileAtomic } from './disk.js';

const FIELDS = [
  'id', 'status', 'created', 'confirmed', 'source', 'source_file', 'origin', 'section', 'title', 'kind',
  'personal', 'agents_own', 'pinned', 'on_demand', 'no_cloud', 'flags', 'approved', 'flag', 'flag_with', 'flag_note', 'flag_reason', 'snoozed', 'settled',
];
const LISTS = ['flags', 'settled'];
const BOOLS = ['personal', 'agents_own', 'pinned', 'on_demand', 'approved', 'no_cloud'];

/**
 * Notes a harness keeps for itself, or that a person or a cloud session added: the
 * things no shared file carries. What sits in a repository's committed guidance files
 * is left to those files, because their owner decided who reads what.
 */
export const isPrivateNote = (e) => e.personal || e.origin === KEPT || !e.source_file || e.source_file.startsWith('~/') ||
  ['harnessmem add', 'mcp', 'rewritten in review'].includes(e.source_file);

/**
 * The `origin` of a memory whose agent's folder was deleted, as when the agent is uninstalled (see leaving.js). No file says
 * it any more, so none can withdraw it: it stays until the person forgets it. A file that says it again takes it over.
 */
export const KEPT = 'kept';

/** The kind of a note about one past session of Codex's (see codex.js): history to look back at, never a rule. */
export const SESSION = 'session';

/**
 * Did an agent write this for itself, in files of its own (see codex.js and grok.js)? It is marked so when it is read, and the
 * mark stays whatever is done to the memory. harnessmem never writes such files; and what they say, which a person
 * never chose, stays out of anything a repository shares: its files, and its notes branch.
 */
export const isAgentsOwn = (e) => !!e.agents_own;
// The same, told by the file it was read from: a version before 0.10.0 on another machine does not know the mark, and drops it.
const AGENTS_FILE = /(^|\/)(\.grok\/(memory-v2\/|memory\/[^/]+\/)|\.codex[^/]*\/memories(_v2)?\/|memories(_v2)?\/(memory_summary\.md$|rollout_summaries\/))/;

export const clip = (s, n = 180) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Descriptions come from YAML frontmatter and may still be wrapped in quotes. */
const unquote = (s) => (/^".*"$/.test(s) ? s.slice(1, -1).replace(/\\"/g, '"') : /^'.*'$/.test(s) ? s.slice(1, -1) : s);
/** One line that names a memory: its own description if it has one, else its first line. */
export const titleOf = (e) => unquote(e.title || (e.personal && e.section) || (e.text.split('\n').find((l) => l.trim()) || '').replace(/^#+\s*/, ''));

/** The store folder's index: one line per memory in circulation, so an agent can find a note without opening them all. */
export function storeIndex(entries) {
  if (!entries.length) return '';
  return ['# Memories in this folder', '', 'One per file, named by id. Search this list for a topic, then read `<id>.md`.', '',
    ...entries.map((e) => `- [${e.id}] ${clip(titleOf(e).replace(/\s+/g, ' '), 100)}`), ''].join('\n');
}

function serialize(e) {
  const head = FIELDS
    .filter((k) => e[k] !== undefined && e[k] !== '' && e[k] !== false && !(Array.isArray(e[k]) && !e[k].length))
    .map((k) => `${k}: ${Array.isArray(e[k]) ? e[k].join(', ') : String(e[k]).replace(/\s+/g, ' ')}`);
  return `---\n${head.join('\n')}\n---\n${e.text}\n`;
}

function deserialize(raw) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const e = { text: trimTail(m[2], '\n') };
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(': ');
    if (i > 0) e[line.slice(0, i)] = line.slice(i + 2);
  }
  for (const k of LISTS) e[k] = e[k] ? e[k].split(', ') : [];
  for (const k of BOOLS) e[k] = e[k] === 'true';
  if (AGENTS_FILE.test(e.source_file || '')) Object.assign(e, { agents_own: true, personal: true });
  return e.id ? e : null;
}

/**
 * The checks every text goes through before it is stored, whether a file, an agent or a person supplied it:
 * credentials are replaced, and text that reads like an instruction aimed at an agent is held.
 * A credential alone does not hold a memory: once the value is gone the text is harmless, so it is shared
 * (flagged "secret", so the person can be told the original line still holds it).
 */
export function screen(text, hold = []) {
  const redacted = redactSecrets(text);
  const flags = [...new Set([...lint(redacted.text), ...hold])];
  const held = flags.length > 0;
  if (redacted.found) flags.push('secret');
  return { text: redacted.text, flags, held };
}

/** Does a heading or a title read like an instruction to an agent, by itself or in front of a text that does not? */
const misleads = (title, text = '') => { const own = text ? lint(text) : []; return lint(text ? `${title}\n${text}` : title).some((f) => !own.includes(f)); };

/** Held only because it contained a credential: nothing else is wrong with it. */
const secretOnly = (e) => (e.flags || []).length > 0 && e.flags.every((f) => f === 'secret');

/**
 * An entry stored before the redaction knew a credential's shape, or held only for a credential
 * under the earlier rule. Fixes it in place; returns true when something changed.
 */
function recheck(e) {
  let changed = false;
  for (const k of ['text', 'title', 'section']) {
    if (!e[k]) continue;
    const again = redactSecrets(e[k]);
    if (!again.found) continue;
    e[k] = again.text;
    changed = true;
    if (!(e.flags || []).includes('secret')) e.flags = [...(e.flags || []), 'secret'];
  }
  // A heading or a title stored before they were checked like the text is (see add).
  const odd = e.approved ? [] : ['section', 'title'].filter((k) => e[k] && misleads(e[k], k === 'section' ? e.text : ''));
  for (const k of odd) { e[k] = ''; changed = true; }
  if (e.status === 'quarantined' && !e.approved && secretOnly(e) && !lint(e.text).length) {
    e.status = 'active';
    changed = true;
  }
  return changed;
}

export class Store {
  /**
   * `hidden`: which entries whoever asks may not be shown (see storeFor in accounts.js). What is listed, found or asked
   * about leaves them out; `entries` holds all, so that a decision about one that is shown still knows the other side.
   */
  constructor(dir, { dryRun = false, hidden = () => false } = {}) {
    this.dir = dir;
    this.hidden = hidden;
    this.dryRun = dryRun;
    this.entries = new Map();
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort(); } catch { /* new store */ }
    // Entry files that cannot be read (a crash mid-write, a bad merge). Their ids are left alone
    // for this run: not re-imported, not delivered, not overwritten, so no decision is lost silently.
    this.broken = new Set();
    for (const name of names) {
      let e = null;
      try { e = deserialize(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { /* unreadable: handled below */ }
      if (e) this.entries.set(e.id, e);
      else if (/^[0-9a-f]{8}\.md$/.test(name)) this.broken.add(name.slice(0, 8));
    }
    // One reworded from a memory of an agent's own is known by what it replaced, should an older version have dropped its mark.
    for (const e of this.entries.values()) {
      const replaced = e.source_file === 'rewritten in review' ? e.settled.filter((k) => k.startsWith('replaced:')) : [];
      if (replaced.length && replaced.every((k) => isAgentsOwn(this.entries.get(k.slice(9)) || {}))) Object.assign(e, { agents_own: true, personal: true });
    }
    // Entries stored under older, narrower checks are brought up to the current ones.
    for (const e of this.entries.values()) {
      if (!recheck(e) || dryRun) continue;
      try { this.save(e); } catch { /* a read-only store is fixed in memory for this run */ }
    }
  }

  save(e) {
    this.entries.set(e.id, e);
    if (this.dryRun) return;
    fs.mkdirSync(this.dir, { recursive: true });
    // Written all at once, so an interrupted write never leaves half an entry.
    writeFileAtomic(path.join(this.dir, `${e.id}.md`), serialize(e));
  }

  /**
   * Add a memory if it is new. Injection-shaped text is held for review, and
   * anything credential-shaped is redacted before it is written anywhere.
   * `wish`: a person asked for this one (`harnessmem add`). A memory they add again is brought back if it was
   * dropped, and takes the pin or kind they gave; `changed` lists what that did. Files read by a sync never do this:
   * what a person forgot stays forgotten however often a file still says it.
   */
  add({ text, source, sourceFile = '', section = '', title = '', kind = '', personal = false, pinned = false, origin = '', agentsOwn = false, hold = [], now = new Date(), wish = false }) {
    const id = idOf(text); // of the original text, so a redacted memory is not imported twice
    if (this.broken.has(id)) return { entry: null, isNew: false, broken: true };
    const existing = this.entries.get(id);
    if (existing && wish) return this.wished(existing, { kind, pinned, now });
    if (existing) {
      // Withdrawn because its source dropped it, and now some source has it again: back into circulation.
      if (existing.status === 'retired') {
        Object.assign(existing, { status: 'active', source, source_file: sourceFile, origin, personal, agents_own: agentsOwn });
        this.save(existing);
        return { entry: existing, isNew: false, revived: true };
      }
      return { entry: existing, isNew: false };
    }
    const checked = screen(text, hold);
    // Titles and headings are shown in indexes and briefings too.
    title = redactSecrets(title).text;
    section = redactSecrets(section).text;
    // So a heading or a title is held to what the text is: one that reads like an instruction to an agent, by itself or
    // together with the text, is left off.
    if (section && misleads(section, text)) section = '';
    if (title && misleads(title)) title = '';
    const entry = {
      id,
      status: checked.held ? 'quarantined' : 'active',
      created: now.toISOString(),
      source,
      source_file: sourceFile,
      origin,
      section,
      title,
      kind,
      personal,
      agents_own: agentsOwn,
      pinned,
      flags: checked.flags,
      approved: false,
      settled: [],
      text: checked.text,
    };
    this.save(entry);
    return { entry, isNew: true };
  }

  /** What an agent had noted for itself is said by someone else too, and is theirs from here on: no longer one of its notes. */
  claim(e, from) {
    Object.assign(e, { agents_own: false, title: '', kind: e.kind === SESSION ? '' : e.kind, ...from });
    this.save(e);
  }

  /** A person added a memory that is already stored: apply what they asked for. Returns { entry, isNew, changed }. */
  wished(e, { kind = '', pinned = false, now = new Date() }) {
    const changed = [];
    if (e.status === 'forgotten' || e.status === 'retired') {
      // Text once held as a possible injection, and never approved by a person, goes back to being held.
      const held = [...new Set([...(e.flags || []).filter((f) => f !== 'secret'), ...lint(e.text)])];
      const hold = held.length > 0 && !e.approved;
      Object.assign(e, { status: hold ? 'quarantined' : 'active', flag: '', flag_with: '', flag_note: '', flag_reason: '', snoozed: '' });
      if (hold) e.flags = [...new Set([...held, ...(e.flags || [])])];
      changed.push('brought back');
    }
    if (pinned && !e.pinned) { e.pinned = true; e.on_demand = false; changed.push('pinned'); }
    // Said by the user too, it is theirs.
    if (isAgentsOwn(e)) { this.claim(e, { personal: false, source: 'you', source_file: 'harnessmem add', origin: '' }); changed.push('counted as yours'); }
    if (kind && e.kind !== kind) { e.kind = kind; changed.push(`marked as a ${kind}`); }
    if (changed.length) {
      e.confirmed = now.toISOString(); // a person's decision, newer than whatever dropped it on another machine
      this.save(e);
    }
    return { entry: e, isNew: false, changed };
  }

  /** Take over an entry another store held, keeping every decision made about it. */
  adopt(e, origin = '') {
    const copy = { ...e, origin: origin || e.origin };
    this.save(copy);
    return copy;
  }

  /** Delete an entry's file outright (used when it has moved to another store). */
  remove(id) {
    this.entries.delete(id);
    if (!this.dryRun) fs.rmSync(path.join(this.dir, `${id}.md`), { force: true });
  }

  /** Find by id prefix; null when nothing or more than one entry matches. */
  find(prefix) {
    if (!prefix) return null;
    const hits = this.visible().filter((e) => e.id.startsWith(prefix));
    return hits.length === 1 ? hits[0] : null;
  }

  /** Hold a memory back until a person reviews it. kind: conflict | stale | reported */
  flag(e, kind, { withId = '', note = '', reason = '' } = {}) {
    e.status = 'flagged';
    e.flag = kind;
    e.flag_with = withId;
    e.flag_note = note;
    e.flag_reason = reason; // what an agent said; shown to the person at a terminal, never fed back to agents
    this.save(e);
  }

  /** Put a memory (back) into circulation and remember the decision so it is not flagged again. */
  release(e, settle = '', now = new Date()) {
    if (settle && !e.settled.includes(settle)) e.settled.push(settle);
    if (e.status === 'quarantined') e.approved = true;
    e.status = 'active';
    e.flag = '';
    e.flag_with = '';
    e.flag_note = '';
    e.flag_reason = '';
    e.snoozed = '';
    e.confirmed = now.toISOString();
    this.save(e);
  }

  /**
   * Delete withdrawn memories nobody decided anything about once they are a month old. Their
   * source dropped them, so if a source says the same thing again it is simply imported anew.
   */
  prune(now = new Date(), days = 30) {
    let n = 0;
    for (const e of this.byStatus('retired')) {
      // Anything a person decided about is kept, however old.
      if (e.pinned || e.on_demand || e.no_cloud || e.approved || (e.settled || []).length) continue;
      const file = path.join(this.dir, `${e.id}.md`);
      try {
        if (now.getTime() - fs.statSync(file).mtimeMs < days * 24 * 3600 * 1000) continue;
        fs.rmSync(file);
        this.entries.delete(e.id);
        n++;
      } catch { /* leave it */ }
    }
    return n;
  }

  /**
   * Withdraw a memory because the file it came from no longer says it (the line was edited
   * or deleted, or the note file is gone). Unlike a forgotten memory, it returns by itself
   * if any source says it again.
   */
  retire(e) {
    e.status = 'retired';
    e.flag = '';
    e.flag_with = '';
    e.flag_note = '';
    e.snoozed = '';
    this.save(e);
  }

  forget(e) {
    e.status = 'forgotten';
    e.confirmed = new Date().toISOString(); // when it was decided, so another machine's older decision cannot undo it
    e.snoozed = '';
    e.flag = '';
    e.flag_with = '';
    e.flag_note = '';
    this.save(e);
  }

  /** Every entry that may be shown, whatever its status. */
  visible() {
    return [...this.entries.values()].filter((e) => !this.hidden(e));
  }

  byStatus(status) {
    return this.visible()
      .filter((e) => e.status === status)
      .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  }

  /** Items waiting for a person: each held memory, with a conflicting pair counted once. */
  reviewItems() {
    const items = this.byStatus('quarantined').map((e) => ({ kind: 'injection', entries: [e] }));
    const seen = new Set();
    for (const e of this.byStatus('flagged')) {
      if (seen.has(e.id)) continue;
      const other = e.flag === 'conflict' ? this.entries.get(e.flag_with) : null;
      // Nothing to ask about one side alone: the other may not be shown here, or is gone and the next sync sees to it.
      if (e.flag === 'conflict' && (!other || this.hidden(other))) continue;
      if (other && other.status === 'flagged') {
        seen.add(other.id);
        items.push({ kind: 'conflict', entries: [e, other] });
      } else {
        items.push({ kind: e.flag || 'reported', entries: [e] });
      }
    }
    return items;
  }
}
