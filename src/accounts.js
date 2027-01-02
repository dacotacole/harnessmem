// Which accounts and harnesses harnessmem may touch, and which memories each may see.
//
// A coding agent can be signed in to more than one account on the same machine (a personal
// one and a work one, each with its own config directory), and the preferences you built up
// for one should not quietly become rules in the other. So every account is a "slot", and a
// slot is in one of three states:
//
//   accepted  harnessmem reads it and writes it memories, from the "space" it belongs to
//   pending   found, but not yet decided: harnessmem neither reads nor writes it
//   ignored   the user said to leave it alone
//
// A space is a separate set of memories. Everything shared lives in "main"; a space of its
// own (say "work") keeps its memories in <store>/spaces/<name>, never mixed with main's and
// never sent to the store's git remote unless asked.
//
// Where an account lives:
//   Claude Code   its config directory (~/.claude, or whatever CLAUDE_CONFIG_DIR names)
//   Codex         its home directory (~/.codex, or whatever CODEX_HOME names)
// The account signed in to a Claude Code directory is told apart by a short fingerprint of the
// account id in <dir>/.claude.json. That file's layout is not documented by Anthropic, so when it
// cannot be read an account is simply its directory. Only a hash is kept, and only on this machine
// (and, once decided, in config.json so another machine reaches the same decision): never an
// email address or a name.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readLocal, writeLocal, updateConfig } from './config.js';
import { remoteUrl } from './git.js';
import { Store, isAgentsOwn } from './store.js';
import { t3Folders } from './t3.js';

export const MAIN = 'main';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = (...p) => fs.existsSync(path.join(...p));
const realish = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const sha8 = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 8);
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069]', 'g');
const tidy = (s, n = 40) => String(s).replace(CONTROL, '').trim().slice(0, n);

/** The agents that can hold more than one account on a machine, and how to recognise a directory of each. */
export const FAMILIES = {
  'claude-code': {
    label: 'Claude Code', base: '.claude', env: 'CLAUDE_CONFIG_DIR', format: 'claude',
    looksLike: (d) => exists(d, '.claude.json') || exists(d, '.credentials.json') || isDir(path.join(d, 'projects')),
  },
  codex: {
    label: 'Codex', base: '.codex', env: 'CODEX_HOME', format: 'codex',
    looksLike: (d) => exists(d, 'auth.json') || exists(d, 'config.toml') || isDir(path.join(d, 'sessions')),
  },
};

/** Harnesses that keep one set of user-level files; found when their folder exists. */
const SINGLES = {
  opencode: { label: 'opencode', where: (h) => [h('.config', 'opencode')] },
  gemini: { label: 'Gemini CLI / Antigravity', where: (h) => [h('.gemini')], format: 'antigravity' },
  copilot: { label: 'GitHub Copilot', where: (h) => [h('.copilot')] },
  windsurf: { label: 'Windsurf / Devin Desktop', where: (h) => [h('.devin'), h('.codeium', 'windsurf')] },
  grok: { label: 'Grok Build terminal', where: (h) => [h('.grok')] },
};

/**
 * Apps that run other agents and keep no memory files of their own. Their threads use the
 * agents' own files, so the accounts above already cover them.
 */
const APPS = {
  't3-code': {
    label: 'T3 Code',
    where: (home, env) => [env.T3CODE_HOME, path.join(home, '.t3')].filter(Boolean),
    note: 'It keeps no memory files of its own: the agents it runs read their own, so each Claude Code or Codex account it uses is covered above.',
  },
};

export function foundApps(home, env = process.env) {
  return Object.entries(APPS).filter(([, a]) => a.where(home, env).some(isDir)).map(([id, a]) => ({ id, label: a.label, note: a.note }));
}

/**
 * A name a person can tell an account by. A personal account's organisation is named after its owner
 * ("jane@example.com's Organization"), so a name with an address in it, or of that shape, is not used.
 */
const orgLabel = (name) => (typeof name === 'string' && !/@|['\u2019]s organi[sz]ation\b/i.test(name) ? tidy(name) : '');

/** The account signed in to a Claude Code directory: a hash of its id, and the organisation's name to tell it apart on screen. */
function claudeIdentity(home, dir, isDefault) {
  const files = isDefault ? [path.join(home, '.claude.json'), path.join(dir, '.claude.json')] : [path.join(dir, '.claude.json')];
  for (const file of files) {
    try {
      if (fs.statSync(file).size > 32 * 1024 * 1024) continue;
      const account = (JSON.parse(fs.readFileSync(file, 'utf8')) || {}).oauthAccount;
      if (account && typeof account.accountUuid === 'string' && account.accountUuid) {
        return { fp: sha8(account.accountUuid), org: orgLabel(account.organizationName) };
      }
    } catch { /* not signed in, or not readable: the directory has to do */ }
  }
  return { fp: '', org: '' };
}

const nameOf = (dir) => tidy(path.basename(dir).replace(/^\.+/, '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-'), 30) || 'account';

/**
 * Every account directory on this machine: the default, the one the environment names, the ones
 * added by hand, and siblings in the home folder that look like another copy (~/.claude_work).
 * Returns [{ key, harness, dir, isDefault, kind, label, fp, id }] for the multi-account agents and
 * [{ key, harness, dir, isDefault, kind: 'single', label, id }] for the others that were found.
 */
export function discoverSlots(home, env = process.env, added = []) {
  const h = (...p) => path.join(home, ...p);
  const slots = [];
  const used = new Set();
  for (const [harness, fam] of Object.entries(FAMILIES)) {
    const base = h(fam.base);
    const found = new Map(); // real path -> kind
    if (isDir(base)) found.set(realish(base), 'default');
    const add = (dir, kind) => {
      if (!dir || !isDir(dir)) return;
      const real = realish(dir);
      if (!found.has(real)) found.set(real, kind);
    };
    if (env[fam.env]) add(path.resolve(String(env[fam.env]).replace(/^~(?=\/|$)/, home)), 'env');
    for (const a of added) if (a && a.harness === harness) add(a.dir, 'added');
    // Folders T3 Code points its Claude Code and Codex instances at, wherever they are kept.
    for (const a of t3Folders(home, env)) if (a.harness === harness) add(a.dir, 'found');
    let names = [];
    try { names = fs.readdirSync(home); } catch { /* unreadable home */ }
    const sibling = new RegExp(`^${fam.base.replace('.', '\\.')}[_-][A-Za-z0-9._-]+$`);
    for (const n of names.sort()) if (sibling.test(n) && fam.looksLike(h(n))) add(h(n), 'found');
    for (const [real, kind] of found) {
      const isDefault = kind === 'default';
      let key = isDefault ? harness : `${harness}@${nameOf(real)}`;
      if (used.has(key)) key = `${key}-${sha8(real).slice(0, 4)}`;
      used.add(key);
      const dir = isDefault ? base : real;
      const who = harness === 'claude-code' ? claudeIdentity(home, dir, isDefault) : { fp: '', org: '' };
      slots.push({
        key, harness, dir, isDefault, kind, fp: who.fp,
        id: who.fp ? `${harness}:${who.fp}` : key,
        label: who.org || (isDefault ? fam.label : `${fam.label} in ~/${path.relative(home, dir) || dir}`),
      });
    }
  }
  for (const [harness, single] of Object.entries(SINGLES)) {
    const dir = single.where(h).find(isDir);
    if (dir) slots.push({ key: harness, harness, dir, isDefault: true, kind: 'single', fp: '', id: harness, label: single.label });
  }
  return slots;
}

/** "work" from ~/.claude_work, or from ~/.codex-work: the same name for the same set of memories. */
export function deriveSpace(slot) {
  const base = path.basename(slot.dir).toLowerCase().replace(/^\.+/, '').replace(/^(claude|codex)[_-]?/, '');
  const name = base.replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 24);
  return name && name !== MAIN ? name : `account-${(slot.fp || sha8(slot.dir)).slice(0, 4)}`;
}

const validSpace = (name) => /^[a-z0-9][a-z0-9_-]{0,23}$/.test(name) && name !== MAIN;

/**
 * Work out each slot's state from what was decided before. Writes the registry (machine-local)
 * when something new was seen. Returns { slots, byKey, spaces, legacy } where slots carry
 * { state, space, reason } and `legacy` names the multi-account agents whose default directory
 * does not exist (their files are still named, so `--only codex` keeps working).
 */
export function loadAccounts({ home, root, env = process.env, config = {}, storeFilled = true }) {
  const reg = readLocal(root, 'accounts');
  const prev = reg.slots || {};
  const known = { ...(reg.known || {}) };
  let dirty = false;
  // A label written by an earlier version may hold the personal account's address: it goes.
  for (const [id, rec] of Object.entries(known)) {
    if (rec && typeof rec.label === 'string' && rec.label !== orgLabel(rec.label)) { known[id] = { ...rec, label: '' }; dirty = true; }
  }
  const slots = discoverSlots(home, env, reg.added || []);
  // The first time anything is recorded on this machine, the agents already here are not asked about,
  // unless the machine is new to a store that already holds someone's memories: then nothing is
  // assumed. Another account directory is always asked about, since it may belong to someone else's employer.
  const firstRecord = Object.keys(prev).length === 0;
  // The machine is new to a store kept in a git remote: until the store has been fetched (`storeFilled`
  // says whether it holds memories), assume it does, and hold everything back rather than hand it out.
  let contact = false;
  if (firstRecord && !fs.existsSync(path.join(root, 'local', 'machine.json'))) { try { contact = !!remoteUrl(root); } catch { /* no git */ } }
  const fresh = contact && storeFilled;
  const policy = config.accounts && typeof config.accounts === 'object' ? config.accounts : {};
  const now = new Date().toISOString();
  for (const s of slots) {
    const was = prev[s.key];
    // Signed out, or the file cannot be read right now: still the account that was here.
    if (!s.fp && s.harness === 'claude-code' && was && /:/.test(was.id)) s.id = was.id;
    let rec = known[s.id];
    // A directory that only now shows who is signed in keeps what was decided for it as a directory.
    if (!rec && s.fp && was && was.id === s.key && known[s.key]) { rec = known[s.id] = { ...known[s.key] }; dirty = true; }
    // Another machine already decided about this very account.
    if (!rec && s.fp && policy[s.id] && typeof policy[s.id].space === 'string') {
      const space = policy[s.id].space;
      rec = known[s.id] = { state: 'accepted', space: space === MAIN || validSpace(space) ? space : MAIN, first_seen: now, via: 'store' };
      dirty = true;
    }
    if (!rec) {
      const grandfathered = firstRecord && !fresh && s.isDefault;
      rec = known[s.id] = grandfathered
        ? { state: 'accepted', space: MAIN, first_seen: now, via: 'existing' }
        : { state: 'pending', first_seen: now, reason: was && was.id !== s.id ? 'changed' : 'new' };
      dirty = true;
    }
    if (rec.label !== s.label) { rec.label = s.label; dirty = true; }
    if (!was || was.id !== s.id || was.dir !== s.dir) { prev[s.key] = { id: s.id, dir: s.dir }; dirty = true; }
    s.state = rec.state;
    s.space = rec.state === 'accepted' ? (rec.space || MAIN) : null;
    s.reason = rec.reason || '';
  }
  // Nothing is written until something that changes things runs (a dry run, or just looking, leaves no trace).
  const commit = () => {
    if (!dirty) return;
    try { writeLocal(root, 'accounts', { ...readLocal(root, 'accounts'), slots: prev, known: { ...(readLocal(root, 'accounts').known || {}), ...known } }); dirty = false; } catch { /* read-only: asked again next time */ }
  };
  const detected = new Set(slots.filter((s) => s.isDefault).map((s) => s.harness));
  return {
    commit,
    contact,
    slots,
    byKey: new Map(slots.map((s) => [s.key, s])),
    spaces: [...new Set(slots.filter((s) => s.state === 'accepted' && s.space !== MAIN).map((s) => s.space))].sort(),
    legacy: Object.keys(FAMILIES).filter((f) => !detected.has(f)),
    // Harnesses with files harnessmem must leave alone for now.
    held: new Set(slots.filter((s) => s.state !== 'accepted' && s.kind === 'single').map((s) => s.harness)),
    pending: slots.filter((s) => s.state === 'pending'),
  };
}

// The account of a harness that is not one of several, by hook format. Antigravity's is the Gemini CLI's folder.
export const ACCOUNT_OF = { claude: 'claude-code', codex: 'codex', antigravity: 'gemini' };

/** Did this line of the hook log come from the harness `h` (see hookStatus): its one account, or the folder `h` names? */
export const ranBy = (h, line) => line.format === h.format && (h.dir ? line.account === h.key : !line.account || line.account === (ACCOUNT_OF[h.format] || h.key));

/** The slot a session is running as. `format` is the hook format; environment variables name another account's directory. */
export function currentSlot(accounts, format, env = process.env) {
  const harness = ACCOUNT_OF[format];
  if (!harness) return null;
  const fam = FAMILIES[harness];
  if (fam && env[fam.env]) {
    const dir = realish(String(env[fam.env]));
    const hit = accounts.slots.find((s) => s.harness === harness && realish(s.dir) === dir);
    if (hit) return hit;
  }
  return accounts.byKey.get(harness) || null;
}

/** The account the environment says a command runs as (CLAUDE_CONFIG_DIR, CODEX_HOME), or null when it names none. */
export function sessionSlot(accounts, env = process.env, format = '') {
  if (format) return currentSlot(accounts, format, env);
  if (env.CLAUDE_CONFIG_DIR) return currentSlot(accounts, 'claude', env);
  if (env.CODEX_HOME) return currentSlot(accounts, 'codex', env);
  return null;
}

/**
 * A scope's store as a session of one account may see it. A project's notes are the project's, whichever account asks,
 * with one exception: what an agent wrote for itself (isAgentsOwn). Of a project that is only ever read from the accounts
 * in main (see buildScopes), and a session kept separate does not find it there. `spaces`: those the session belongs to,
 * as a Set; none named means every account may be shown.
 */
export function storeFor(scope, spaces = null, opts = {}) {
  return new Store(scope.storeDir, { ...opts, hidden: scope.name === 'project' && spaces && !spaces.has(MAIN) ? isAgentsOwn : undefined });
}

/** The space a session may see: its account's, main when it is unknown, null while its account is undecided. */
export function sessionSpace(accounts, env = process.env, format = '') {
  const slot = sessionSlot(accounts, env, format);
  if (!slot) return MAIN;
  return slot.state === 'accepted' ? slot.space : null;
}

/**
 * The slots a name refers to: one by its key, or by part of it when that is unambiguous (`work` for
 * `claude-code@claude_work`). A part that fits a Claude Code and a Codex folder of the same name
 * (~/.claude_work and ~/.codex_work) means both: they are one space.
 */
export function findSlots(accounts, ref) {
  if (!ref) throw new Error('name the account (see `harnessmem accounts`)');
  const r = String(ref).toLowerCase();
  const exact = accounts.slots.find((s) => s.key === r || s.id === r);
  if (exact) return [exact];
  const part = accounts.slots.filter((s) => s.key.includes(r) || path.basename(s.dir).toLowerCase().includes(r));
  if (part.length === 1) return part;
  if (part.length > 1 && part.every((s) => FAMILIES[s.harness] && !s.isDefault) && new Set(part.map(deriveSpace)).size === 1 &&
    new Set(part.map((s) => s.harness)).size === part.length) return part;
  throw new Error(part.length ? `"${ref}" fits more than one account: ${part.map((s) => s.key).join(', ')}` : `no account matches "${ref}" (see \`harnessmem accounts\`)`);
}

function record(ctx, slot, change) {
  ctx.accounts.commit(); // what was seen so far is written before a decision is added to it
  const root = ctx.root;
  const reg = readLocal(root, 'accounts');
  const known = { ...(reg.known || {}) };
  known[slot.id] = { ...(known[slot.id] || {}), ...change, decided: new Date().toISOString() };
  writeLocal(root, 'accounts', { ...reg, known });
}

/** Another machine reaches the same decision about the same account (only for accounts told apart by a fingerprint). */
function publish(root, slot, space) {
  if (!slot.fp) return;
  updateConfig(root, (cfg) => { cfg.accounts = { ...(cfg.accounts || {}), [slot.id]: { space } }; });
}

/**
 * Settle a pending account. choice: 'share' (everything is shared), 'separate' (its own space, empty)
 * or 'ignore'. Returns what happened, in a sentence.
 */
export function decide(ctx, ref, choice, { name } = {}) {
  const slots = findSlots(ctx.accounts, ref);
  const label = slots.map((s) => s.label).join(' and ');
  const one = slots.length === 1;
  if (choice === 'ignore') {
    for (const slot of slots) record(ctx, slot, { state: 'ignored', space: null, reason: '' });
    return `${label} will be left alone.`;
  }
  if (choice === 'share') {
    const was = [...new Set(slots.map((s) => s.space).filter((x) => x && x !== MAIN))];
    for (const slot of slots) { record(ctx, slot, { state: 'accepted', space: MAIN, reason: '' }); publish(ctx.root, slot, MAIN); }
    return `${label} ${one ? 'shares' : 'share'} your preferences with everything else.${was.length ? ` What ${one ? 'it' : 'they'} learned on ${one ? 'its' : 'their'} own (${was.join(', ')}) is kept there until you merge it.` : ''}`;
  }
  if (choice === 'separate') {
    // Folders of the same name are one space: one already kept apart under a name of its own keeps it.
    const space = name || slots.map((s) => s.space).find((x) => x && x !== MAIN) || deriveSpace(slots[0]);
    if (!validSpace(space)) throw new Error(`"${space}" is not a usable name: letters, digits, - and _, up to 24, and not "${MAIN}"`);
    for (const slot of slots) { record(ctx, slot, { state: 'accepted', space, reason: '' }); publish(ctx.root, slot, space); }
    return `${label} ${one ? 'is' : 'are'} kept separate, as "${space}": it starts empty and only learns from itself. Nothing in it reaches your other accounts.`;
  }
  throw new Error(`unknown choice: ${choice}`);
}

/** Remember an account directory that is not in a place harnessmem looks (a T3 Code provider, say). */
export function addDirectory(ctx, dir, harness = 'claude-code') {
  const full = path.resolve(String(dir).replace(/^~(?=\/|$)/, ctx.home));
  if (!isDir(full)) throw new Error(`${dir} is not a folder`);
  if (!FAMILIES[harness]) throw new Error(`accounts are kept for ${Object.keys(FAMILIES).join(' and ')}`);
  const reg = readLocal(ctx.root, 'accounts');
  const added = (reg.added || []).filter((a) => !(a.harness === harness && a.dir === full));
  writeLocal(ctx.root, 'accounts', { ...reg, added: [...added, { harness, dir: full }] });
  return full;
}

/** The memories of the main space that could be brought into a separate account, oldest first. */
export function bringable(ctx) {
  return new Store(path.join(ctx.root, 'user')).byStatus('active').sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

/**
 * Copy memories from the main space into a separate account's space. The copies belong to that
 * account from then on: forgetting one in main still forgets it everywhere (`forget` looks in every
 * space), but the account's own files are not read back into main. `ids` are ids or id prefixes.
 */
export function bring(ctx, ref, ids) {
  const found = findSlots(ctx.accounts, ref);
  const slot = found.find((s) => s.state === 'accepted' && s.space !== MAIN) || found[0];
  if (slot.state !== 'accepted' || slot.space === MAIN) throw new Error(`${slot.label} is not kept separate, so there is nothing to bring over (harnessmem account separate ${slot.key})`);
  const from = new Store(path.join(ctx.root, 'user'));
  const to = new Store(path.join(ctx.root, 'spaces', slot.space));
  const copied = [];
  for (const wanted of ids) {
    const hits = [...from.entries.values()].filter((e) => e.status === 'active' && e.id.startsWith(String(wanted)));
    if (hits.length !== 1) throw new Error(hits.length ? `"${wanted}" matches ${hits.length} memories; give more of the id` : `no shared memory matches "${wanted}"`);
    const e = hits[0];
    if (to.entries.has(e.id) && to.entries.get(e.id).status === 'active') continue;
    // Decisions made about the original (a pin, a hold) are its own; the copy starts clean.
    to.save({ ...e, status: 'active', source: 'you', source_file: 'brought over', origin: '', flags: [], approved: false, settled: [], no_cloud: false, flag: '', flag_with: '', flag_note: '', flag_reason: '', snoozed: '' });
    copied.push(e);
  }
  return { slot, copied };
}
