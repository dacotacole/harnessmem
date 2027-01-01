// The checkup. Memories pile up: agents keep learning, a pin is loaded whatever the budget, and what
// was set aside on demand is kept in case. Models also keep getting better at what once had to be
// said ("write clean code", "handle errors"). So every so often (90 days by default) harnessmem asks a
// person to go through what may no longer earn its place, one answer each:
//   pinned   loaded into every conversation whatever the budget, and not confirmed for a while;
//   general  loaded, but reads like general advice a current model may already follow;
//   unused   loaded by no agent (on demand, or beyond every harness's budget) and not looked up for a while.
// A memory that names something specific stays loaded, and none of the above asks about it again. It can
// still stop being true (the database was renamed, the migration finished), so harnessmem also asks
//   unconfirmed   "still true?" about loaded memories nobody has decided about for a while.
// That question keeps its own, shorter rhythm and is spread thin on purpose. A memory is first asked about
// 30 days after it was learned (checkup_still_true_days); each time it is confirmed it waits as long again
// as it has already lasted, up to a year, so what keeps proving true is asked about less and less. And at
// most checkup_still_true (3) are asked in any 30 days, the most overdue first, so memories learned on the
// same day do not come due in a pile.
// Nothing here decides on its own and nothing is held back: it only asks. While a checkup is due, a
// session's agent is given a few of the questions to put to the user in its own question prompt (each
// at most every two weeks), and `harnessmem tidy` asks the rest: in a terminal one answer each, or
// through an agent the same way as at session start.
import fs from 'node:fs';
import path from 'node:path';
import { SESSION } from './store.js';
import { storeFor } from './accounts.js';
import { isSpecific, datedSigns } from './specific.js';
import { HARNESSES } from './adapters.js';
import { DEFAULTS, readLocal, writeLocal } from './config.js';
import { resolve, offerToDelete, origin, quote, QUESTION_TOOL } from './review.js';
import { findSource, describeSource } from './source.js';

const DAY = 24 * 3600 * 1000;
/** A memory that a search returned this recently is in use, however general it reads. */
const LOOKED_UP_DAYS = 30;
/** A memory put to the user through an agent at session start is not put again from there for this long. */
export const REMIND_DAYS = 14;
/** However long a memory has proved true, it is asked about again after this many days at the latest. */
const MAX_CONFIRM_DAYS = 360;
/** The kinds of question, in the order they are asked. */
export const KINDS = ['pinned', 'general', 'unused', 'unconfirmed'];
// Sources that are not agents: what only they hold is loaded by no one.
const NOT_AN_AGENT = new Set(['extra', 'ai-memory', 'cloud']);

/** Days between checkups, from the settings; 0 when the reminder is switched off. */
function checkupDays(ctx) {
  const raw = ctx.config ? ctx.config.checkup_days : undefined;
  if (raw === undefined) return DEFAULTS.checkup_days;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
/** How long a decision stands, and how long unused means unused: one checkup period, even with the reminder off. */
export const period = (ctx) => checkupDays(ctx) || DEFAULTS.checkup_days;

/** A growth threshold from the settings (checkup_new_memories, checkup_pinned_percent); 0 when switched off. */
function threshold(ctx, key) {
  const raw = ctx.config ? ctx.config[key] : undefined;
  if (raw === undefined) return DEFAULTS[key];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Days before a loaded memory is first asked "still true?", and the length of one round of that question.
 * The switch for the question is checkup_still_true, so a 0 here is read as the default.
 */
export const stillTrueDays = (ctx) => threshold(ctx, 'checkup_still_true_days') || DEFAULTS.checkup_still_true_days;

/**
 * How many days a memory goes before it is asked about again: as long as it had lasted when a person last
 * decided about it, and never less than the base or more than a year. Learned today and never confirmed,
 * that is 30 days; confirmed at 30 days old, 30 more; confirmed again at 60, 60 more; then 120, 240, 360.
 * It needs nothing stored beyond the two times every memory already has.
 */
export function confirmWait(ctx, created, decided) {
  return Math.min(MAX_CONFIRM_DAYS, Math.max(stillTrueDays(ctx), Math.floor((decided - created) / DAY)));
}

/** Which accounts a list was made for, as a key: '' when it covers everything (a person running `tidy`). */
const viewOf = (spaces) => (spaces ? [...spaces].sort().join('+') : '');

/**
 * The round of "still true?" questions that is open now: { at, ids: { id: view } }, or null once it is a base
 * period old, when the next may begin. The few put to someone in one round are all that round asks, so an
 * answered one is not replaced by the next in line; each account's sessions have their own few.
 */
function openRound(ctx, saved, now) {
  const r = saved.truth;
  if (!r || !r.at || !r.ids || typeof r.ids !== 'object' || Array.isArray(r.ids)) return null;
  return now.getTime() - Date.parse(r.at) < stillTrueDays(ctx) * DAY ? r : null;
}

/**
 * May a new round begin? One base period after the last began, or after the clock started. Cheap enough for
 * every session start: it reads no memory.
 */
function roundDue(ctx, saved, now) {
  if (!threshold(ctx, 'checkup_still_true')) return false;
  const from = saved.truth && saved.truth.at ? saved.truth.at : saved.last;
  return !!from && now.getTime() - Date.parse(from) >= stillTrueDays(ctx) * DAY;
}

/**
 * Record that these "still true?" questions were put to someone, with the means to answer, in the round that
 * is open, or in a new one that begins now. `begin` starts a round even with nothing to ask, so that the
 * next look at the store comes a period later and not at every session start.
 */
export function noteOffered(ctx, items, spaces = null, now = new Date(), { begin = false } = {}) {
  const ids = items.filter((i) => i.kind === 'unconfirmed').map((i) => i.id);
  const saved = readLocal(ctx.root, 'checkup');
  const open = openRound(ctx, saved, now);
  const was = open ? open.ids : {};
  const fresh = ids.filter((id) => !(id in was));
  if (!fresh.length && (open || !begin)) return;
  const view = viewOf(spaces);
  writeLocal(ctx.root, 'checkup', { ...saved, truth: { at: open ? open.at : now.toISOString(), ids: { ...was, ...Object.fromEntries(fresh.map((id) => [id, view])) } } });
}

// A "line" of budget is about 120 characters, as the loading order counts it (selectForBudget).
const lineCost = (e) => Math.max(e.text.split('\n').length, Math.ceil(e.text.length / 120));

/**
 * Has the store grown enough since the last checkup to bring the next one forward? Many new memories, or
 * pins taking a large share of the lines loaded into every conversation. Reads the stores; checks no wording.
 * Returns the reason in words, or ''.
 */
function grown(ctx, last, spaces) {
  const most = threshold(ctx, 'checkup_new_memories');
  const share = threshold(ctx, 'checkup_pinned_percent');
  if (!most && !share) return '';
  const budget = Number(ctx.config && ctx.config.budget_lines) > 0 ? Number(ctx.config.budget_lines) : DEFAULTS.budget_lines;
  const fresh = new Set();
  let pinned = 0;
  for (const s of ctx.scopes.filter((x) => !spaces || x.name === 'project' || spaces.has(x.space || 'main'))) {
    const active = storeFor(s, spaces).byStatus('active').filter((e) => e.kind !== SESSION);
    for (const e of active) if (Date.parse(e.created) > Date.parse(last)) fresh.add(e.id);
    // Each scope fills its own files, so the share is the largest any one of them gives to pins.
    pinned = Math.max(pinned, active.filter((e) => e.pinned).reduce((n, e) => n + lineCost(e), 0));
  }
  if (most && fresh.size >= most) return `${fresh.size} new memories since the last checkup`;
  if (share && pinned * 100 > budget * share) return `pinned memories take ${pinned} of the ${budget} lines loaded into every conversation`;
  return '';
}

/**
 * Is a checkup due, before looking at what it would ask: { due, since, last, reason }. Due once checkup_days have
 * passed, or earlier when the store has grown a lot since the last one. Never while switched off, or before the
 * clock has started. Cheap enough for every session start: no memory's wording is examined.
 */
function checkupDue(ctx, now = new Date(), spaces = null) {
  const every = checkupDays(ctx);
  const { last } = readLocal(ctx.root, 'checkup');
  const since = last ? Math.floor((now.getTime() - Date.parse(last)) / DAY) : 0;
  if (!every || !last) return { due: false, since, last, reason: '' };
  if (since >= every) return { due: true, since, last, reason: `the last was ${since} days ago` };
  const reason = grown(ctx, last, spaces);
  return { due: !!reason, since, last, reason };
}

/** Every memory id some agent loads, from its own files or from harnessmem's block in them. */
function loadedIds(reports) {
  const ids = new Set();
  for (const r of reports) {
    for (const map of [r.known, r.delivered]) {
      for (const [harness, set] of map || []) if (!NOT_AN_AGENT.has(harness)) for (const id of set) ids.add(id);
    }
  }
  return ids;
}

/**
 * What the checkup asks about, pinned first, then general advice, then unused; oldest first within each:
 * [{ kind, id, entry, copies: [{ scope, space, store, entry }] }]. The same memory stored for you and for a
 * project is one item. `reports` (from a sync just run) says what is loaded where; without them only a
 * memory set to on demand counts as loaded by no one. `spaces` limits it to what one account may see.
 * Last come a few "still true?" questions (unconfirmed), each with `idle`, the days since anyone decided
 * about it: those worded as temporary first, then the most overdue, and no more than checkup_still_true in
 * one round (see openRound), answered or not.
 */
export function checkupItems(ctx, { now = new Date(), reports = null, spaces = null } = {}) {
  const days = period(ctx);
  const lookups = readLocal(ctx.root, 'lookups');
  const within = (iso, d) => !!iso && now.getTime() - Date.parse(iso) < d * DAY;
  const loaded = reports ? loadedIds(reports) : null;
  const most = threshold(ctx, 'checkup_still_true');
  const aging = [];
  const byId = new Map();
  for (const s of ctx.scopes.filter((x) => !spaces || x.name === 'project' || spaces.has(x.space || 'main'))) {
    const store = storeFor(s, spaces);
    for (const entry of store.byStatus('active')) {
      if (entry.kind === SESSION && !entry.pinned) continue; // what happened in a session stays true, and newer ones replace it
      const copy = { scope: s.name, space: s.space || 'main', store, entry };
      if (byId.has(entry.id)) byId.get(entry.id).copies.push(copy);
      else byId.set(entry.id, { id: entry.id, entry, copies: [copy] });
    }
  }
  const items = [];
  for (const item of byId.values()) {
    const all = item.copies.map((c) => c.entry);
    const confirmed = all.some((e) => within(e.confirmed, days));
    const recent = confirmed || all.some((e) => within(e.created, days)); // decided about, or new, this period
    const lookedUp = (d) => within(lookups[item.id], d);
    if (all.some((e) => e.pinned)) {
      if (!recent) items.push({ kind: 'pinned', ...item });
      continue;
    }
    const inUse = loaded ? loaded.has(item.id) : all.some((e) => !e.on_demand);
    if (!inUse) {
      if (!recent && !lookedUp(days)) items.push({ kind: 'unused', ...item });
      continue;
    }
    if (all.some((e) => e.on_demand)) continue;
    if (!all.some((e) => e.kind === 'correction') && !isSpecific(item.entry.text)) {
      if (!recent && !lookedUp(LOOKED_UP_DAYS)) items.push({ kind: 'general', ...item });
      continue;
    }
    // Specific, or a correction: it stays loaded, and what can still go wrong is that it stopped being true.
    const decided = Math.max(...all.map((e) => Date.parse(e.confirmed || e.created) || 0));
    const created = Math.min(...all.map((e) => Date.parse(e.created) || decided));
    const idle = Math.floor((now.getTime() - decided) / DAY);
    const overdue = idle - confirmWait(ctx, created, decided);
    if (overdue >= 0) aging.push({ kind: 'unconfirmed', ...item, idle, overdue, dated: datedSigns(item.entry.text).length > 0 });
  }
  const order = { pinned: 0, general: 1, unused: 2 };
  items.sort((a, b) => order[a.kind] - order[b.kind] || a.entry.created.localeCompare(b.entry.created) || a.id.localeCompare(b.id));
  if (!most) return items;
  aging.sort((a, b) => Number(b.dated) - Number(a.dated) || b.overdue - a.overdue || a.id.localeCompare(b.id));
  // Those already put to someone in this round and still unanswered, then new ones while the round has room.
  const open = openRound(ctx, readLocal(ctx.root, 'checkup'), now);
  const offered = open ? open.ids : {};
  const view = viewOf(spaces);
  const used = Object.values(offered).filter((v) => !view || !v || v === view).length;
  const few = [...aging.filter((i) => i.id in offered), ...aging.filter((i) => !(i.id in offered)).slice(0, Math.max(0, most - used))];
  return [...items, ...few.map(({ overdue, dated, ...item }) => item)];
}

/** What each kind of item is, for a heading (plural) or an item (singular). */
export function kindLabel(kind, days, { plural = false, onDemand = false, idle = 0 } = {}) {
  if (kind === 'pinned') return `Pinned, so loaded into every conversation whatever the budget`;
  if (kind === 'general') return `${plural ? 'Read' : 'Reads'} like general advice a current model may already follow`;
  if (kind === 'unconfirmed') return `Still loaded, and not confirmed in ${plural || !idle ? 'a while' : `${idle} days`}`;
  return `${onDemand ? 'Kept on demand' : 'Loaded by none of your agents'}, and not looked up in ${days} days`;
}

/** "2 pinned, 4 general advice, 3 unused, 3 to confirm", leaving out what is not there. */
export function checkupCounts(items) {
  const n = (k) => items.filter((i) => i.kind === k).length;
  return [n('pinned') && `${n('pinned')} pinned`, n('general') && `${n('general')} general advice`, n('unused') && `${n('unused')} unused`,
    n('unconfirmed') && `${n('unconfirmed')} to confirm`].filter(Boolean).join(', ');
}

const where = (ctx, c) => (c.scope === 'user' ? (c.space === 'main' ? 'all projects' : `the ${c.space} account`) : path.basename(ctx.project));
export const tidyWhere = (ctx, item) => [...new Set(item.copies.map((c) => where(ctx, c)))].join(' and ');

/** When the last checkup was, why the next is due, and whether it is: only with something to ask (see checkupDue). */
export function checkupState(ctx, items, now = new Date(), spaces = null) {
  const when = checkupDue(ctx, now, spaces);
  return { ...when, due: when.due && items.length > 0 };
}

/** A person went through the checkup (or chose not to, which is their answer too): the next is one period away. */
export function markCheckup(ctx, now = new Date()) {
  writeLocal(ctx.root, 'checkup', { ...readLocal(ctx.root, 'checkup'), last: now.toISOString() });
}

/** Start the clock the first time harnessmem runs, so the first checkup comes one period later, not at once. */
export function startCheckupClock(ctx, now = new Date()) {
  const state = readLocal(ctx.root, 'checkup');
  if (!state.last) writeLocal(ctx.root, 'checkup', { ...state, last: now.toISOString() });
}

/**
 * Each item as a question an agent can put to the user, with the command that records each answer
 * (run as `<cmd> <action> <id>`). A line still written in a harness's own file is deleted only when
 * the answer says so, in its own words.
 */
export function checkupQuestions(ctx, items, { days = period(ctx), first = 1 } = {}) {
  const out = [];
  items.forEach((item, i) => {
    const e = item.entry;
    const onDemand = item.copies.every((c) => c.entry.on_demand);
    const found = findSource(ctx, e);
    // A repository's committed file is not edited while the project is read only: say it stays, offer no --clean.
    const hit = found && !found.readOnly ? found : null;
    const line = hit && hit.kind !== 'file' ? hit : null; // a harness's own note file is not deleted to set a memory aside
    const stays = found && found.readOnly ? ` (it stays written in ${describeSource(e, found)}, which this repository commits)` : '';
    const also = (h) => (h ? `, and delete it from ${describeSource(e, h)}` : stays);
    const flag = (h) => (h ? ' --clean' : '');
    out.push(`${first + i}. ${kindLabel(item.kind, days, { onDemand, idle: item.idle })}${item.kind === 'general' ? ', and loaded every time' : ''}: ${quote(e)} (from ${origin(e, ctx)}, ${tidyWhere(ctx, item)})`);
    if (item.kind === 'pinned') {
      out.push(`   Keep it pinned: keep ${e.id}`, `   Unpin it, so it is loaded only when it fits the budget: unpin ${e.id}`,
        `   Load it only on demand${also(line)}: on-demand ${e.id}${flag(line)}`);
    } else if (item.kind === 'general') {
      out.push(`   Keep loading it: keep ${e.id}`, `   Load it only on demand${also(line)}: on-demand ${e.id}${flag(line)}`);
    } else if (item.kind === 'unconfirmed') {
      // The old wording goes from its file with the new one's arrival, or the agent that reads that file is told both.
      out.push(`   Still true: keep ${e.id}`, `   It changed (ask them for the new wording)${also(hit)}: rewrite ${e.id} "<their wording>"${flag(hit)}`);
    } else {
      out.push(`   Keep it${onDemand ? ' on demand' : ''}: keep ${e.id}`, ...(onDemand ? [`   Load it every time again: load ${e.id}`] : []));
    }
    out.push(`   ${item.kind === 'unconfirmed' ? 'No longer true: forget it' : 'Forget it'}${also(hit)}: forget ${e.id}${flag(hit)}`);
  });
  return out;
}

/**
 * What a session is told while a checkup is due: a few of its questions, for the agent to put to the user
 * in the harness's own question prompt, with the command that records each answer. A model change in a
 * harness's settings makes it due early, once. Each memory is asked about at most once every REMIND_DAYS
 * from here, and when nothing is left to ask the checkup counts as done. '' when there is nothing to say.
 * Between checkups, a round of "still true?" questions is put the same way when one is due, on its own and
 * once (see openRound). `preview` (harnessmem brief) shows what would be asked and records nothing.
 */
export function checkupPrompt(ctx, reports, cmd = 'harnessmem', { now = new Date(), preview = false, spaces = null, format = '' } = {}) {
  if (!checkupDays(ctx)) return '';
  const saved = readLocal(ctx.root, 'checkup');
  if (!saved.last) {
    if (!preview) try { startCheckupClock(ctx, now); } catch { /* next time */ }
    return '';
  }
  const when = checkupDue(ctx, now, spaces);
  const changes = modelChanges(ctx);
  const round = roundDue(ctx, saved, now); // a new round of "still true?" may begin
  // Nothing due: no memory is looked at, so a session start stays quick however large the store is.
  if (!when.due && !changes.length && !round) return '';
  // "Still true?" keeps its own rhythm: it is asked when its round or the checkup is due, and a change of
  // model does not bring it forward. A round on its own asks nothing else.
  const onlyRound = !when.due && !changes.length;
  const items = checkupItems(ctx, { now, reports, spaces })
    .filter((i) => (i.kind === 'unconfirmed' ? when.due || round : !onlyRound));
  if (!items.length) {
    // Everything was answered (or nothing was left to ask): that was the checkup, and the next is a period away.
    // Brought forward only by growth, it is left as it was, so the regular one still comes on time.
    if (!preview && when.since >= checkupDays(ctx)) try { markCheckup(ctx, now); } catch { /* next time */ }
    // No memory is waiting to be confirmed: the round begins empty, and the store is looked at again a period on.
    if (!preview && round) try { noteOffered(ctx, [], spaces, now, { begin: true }); } catch { /* next time */ }
    return '';
  }
  const asked = preview ? {} : (saved.asked || {});
  const recent = (id) => asked[id] && now.getTime() - Date.parse(asked[id]) < REMIND_DAYS * DAY;
  // A "still true?" question is put from here once in its round, answered or not; the rest at most every fortnight.
  const open = preview ? null : openRound(ctx, saved, now);
  const fresh = items.filter((i) => !recent(i.id) && !(i.kind === 'unconfirmed' && open && i.id in open.ids));
  if (!fresh.length) return '';
  const shown = fresh.slice(0, 4);
  if (!preview) {
    try {
      const keep = Object.fromEntries(Object.entries(asked).filter(([id]) => recent(id)));
      for (const i of shown) keep[i.id] = now.toISOString();
      writeLocal(ctx.root, 'checkup', { ...saved, asked: keep });
      noteOffered(ctx, shown, spaces, now);
      if (changes.length) noteModels(ctx, { seen: true }); // told once; the user is asked through the agent below
    } catch { /* a read-only store only means it may be asked again */ }
  }
  const tool = QUESTION_TOOL[format];
  const why = changes.length && !when.due
    ? `${changes.map((c) => `${HARNESSES[c.harness] || c.harness} now uses ${c.to} (it was ${c.from})`).join('; ')}, so some of what the user's agents are told may now go without saying`
    : `the user's memory checkup is due (${when.reason})`;
  const one = items.length === 1;
  return [
    onlyRound
      ? `harnessmem: ${one ? 'one of the memories the user\'s agents are given has' : `${items.length} of the memories the user's agents are given have`} gone a while without being confirmed, and may no longer be true.`
      : `harnessmem: ${why}. ${items.length} ${one ? 'memory' : 'memories'} may no longer earn ${one ? 'its' : 'their'} place (${checkupCounts(items)}).`,
    `At a natural pause, put each one below to the user in your harness's own question prompt${tool ? ` (here that is the \`${tool}\` tool)` : ' (the tool that shows the user a multiple-choice question)'}: one question per memory, quoting it, with the options listed as its choices. Do not paste or summarize this notice in the chat, and do not choose for them. If they would rather not now, run nothing: it is asked again in ${onlyRound ? stillTrueDays(ctx) : REMIND_DAYS} days.`,
    `Record each answer by running: ${cmd} <action> <id>`,
    '',
    ...checkupQuestions(ctx, shown),
    // Those put to the user in an earlier session and not yet answered are not counted again.
    ...(fresh.length > shown.length ? [`${fresh.length - shown.length} more can wait. If the user wants to go on, run \`${cmd} tidy\` for the next questions; if they want no more until the next checkup, run \`${cmd} tidy --done\`.`] : []),
  ].join('\n');
}

const KEYS = {
  pinned: '[k] keep it pinned  [u] unpin it  [o] on demand only  [f] forget it  [s] skip  [q] quit',
  general: '[k] keep loading it  [o] on demand only  [f] forget it  [p] pin it  [s] skip  [q] quit',
  unused: '[k] keep it  [f] forget it  [p] pin it  [s] skip  [q] quit',
  unusedOnDemand: '[k] keep it on demand  [l] load it every time  [f] forget it  [p] pin it  [s] skip  [q] quit',
  unconfirmed: '[k] still true  [e] it changed  [f] no longer true, forget it  [s] skip  [q] quit',
};

/**
 * Walk through the checkup a few at a time, one answer each, and record that it was done.
 * io: { ask(question) -> Promise<string>, print(line) }
 * Returns { kept, onDemand, pinned, unpinned, loaded, reworded, forgotten, scopes } (scopes: the scope names that changed).
 */
export async function walkTidy(ctx, io, now = new Date(), { batch = 5, reports = null } = {}) {
  const days = period(ctx);
  const items = checkupItems(ctx, { now, reports });
  const done = { kept: 0, onDemand: 0, pinned: 0, unpinned: 0, loaded: 0, reworded: 0, forgotten: 0, scopes: new Set() };
  if (!items.length) { markCheckup(ctx, now); return done; }
  try { noteOffered(ctx, items, null, now); } catch { /* a store that cannot be written: a few more may be asked about */ }
  io.print(`Memory checkup: ${items.length === 1 ? 'one memory' : `${items.length} memories`} may no longer earn ${items.length === 1 ? 'its' : 'their'} place.`);
  for (const kind of KINDS) {
    const n = items.filter((i) => i.kind === kind).length;
    if (n) io.print(`  ${n}  ${kindLabel(kind, days, { plural: true }).replace(/^./, (c) => c.toLowerCase())}`);
  }
  const set = (item, fields) => { for (const c of item.copies) { Object.assign(c.entry, fields); c.store.save(c.entry); } };
  const stamp = now.toISOString();
  for (let n = 0; n < items.length; n++) {
    if (n && n % batch === 0) {
      const more = (await io.ask(`\n${items.length - n} more. Keep going? [Y/n] `)).trim().toLowerCase();
      if (more !== '' && more !== 'y' && more !== 'yes') break;
    }
    const item = items[n];
    const a = item.entry;
    const onDemand = item.copies.every((c) => c.entry.on_demand);
    const keys = item.kind === 'unused' && onDemand ? KEYS.unusedOnDemand : KEYS[item.kind];
    const answers = new Set(['', ...[...keys.matchAll(/\[(\w)\]/g)].map((m) => m[1])]);
    io.print('');
    io.print(`${n + 1} of ${items.length}. ${kindLabel(item.kind, days, { onDemand, idle: item.idle })}, ${tidyWhere(ctx, item)}:`);
    io.print(`   ${a.text.split('\n').join('\n   ')}\n   (${origin(a, ctx)})`);
    let key;
    do { key = (await io.ask(`   ${keys}\n   > `)).trim().toLowerCase(); } while (!answers.has(key));
    if (key === 'q') break;
    if (key === 's' || key === '') continue;
    let wording = '';
    if (key === 'e') {
      wording = (await io.ask('   New wording: ')).trim();
      if (!wording) { io.print('   Left as it is.'); continue; }
    }
    for (const c of item.copies) done.scopes.add(c.scope);
    if (key === 'k') {
      for (const c of item.copies) c.store.release(c.entry, '', now);
      done.kept++;
      const wait = confirmWait(ctx, Math.min(...item.copies.map((c) => Date.parse(c.entry.created) || now.getTime())), now.getTime());
      io.print(item.kind === 'unconfirmed' ? `   Confirmed. It is not asked about again for ${wait} days.` : `   Kept. It is not asked about again for ${days} days.`);
    } else if (key === 'e') {
      const results = item.copies.map((c) => resolve(ctx.root, c.store, c.entry, 'rewrite', { text: wording, now }));
      done.reworded++;
      io.print(`   ${results[0].said}`);
      const old = results.flatMap((r) => r.forgotten).filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i);
      for (const e of old) await offerToDelete(ctx, io, e, { why: 'Agents that read that file are still told the old wording.' });
    } else if (key === 'p') {
      set(item, { pinned: true, on_demand: false, confirmed: stamp });
      done.pinned++;
      io.print('   Pinned: loaded into every conversation.');
    } else if (key === 'u') {
      set(item, { pinned: false, confirmed: stamp });
      done.unpinned++;
      io.print('   Unpinned: it is loaded when it fits the budget, with the most useful first.');
    } else if (key === 'l') {
      set(item, { on_demand: false, confirmed: stamp });
      done.loaded++;
      io.print('   Loaded again when it fits the budget.');
    } else if (key === 'o') {
      set(item, { on_demand: true, pinned: false, confirmed: stamp });
      done.onDemand++;
      io.print('   On demand: no longer loaded every time. Agents find it by searching.');
      // Its own harness still reads it from the file it came from. A line can go; a harness's own note file is left alone.
      await offerToDelete(ctx, io, a, { why: 'Agents that read that file still load it every session.', linesOnly: true });
    } else {
      const forgotten = item.copies.flatMap((c) => resolve(ctx.root, c.store, c.entry, 'forget', { now }).forgotten);
      done.forgotten++;
      io.print(`   Forgot ${a.id}.`);
      for (const e of forgotten.filter((e, i, all) => all.findIndex((x) => x.id === e.id) === i)) await offerToDelete(ctx, io, e);
    }
  }
  markCheckup(ctx, now);
  return done;
}

/**
 * The model each harness's own settings name, where they name one: { harness: model }.
 * A harness that leaves the choice to its default names none, and a change there is not seen.
 */
export function harnessModels(ctx) {
  const env = ctx.env || {};
  const out = {};
  const json = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  const name = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const claude = json(path.join(env.CLAUDE_CONFIG_DIR || path.join(ctx.home, '.claude'), 'settings.json'));
  if (claude && name(claude.model)) out['claude-code'] = name(claude.model);
  try {
    const toml = fs.readFileSync(path.join(env.CODEX_HOME || path.join(ctx.home, '.codex'), 'config.toml'), 'utf8');
    const top = toml.split(/^\s*\[/m)[0]; // keys before the first [table] are the ones Codex uses by default
    const m = top.match(/^\s*model\s*=\s*["']([^"'\n]+)["']/m);
    if (m && name(m[1])) out.codex = name(m[1]);
  } catch { /* no Codex settings */ }
  const gemini = json(path.join(ctx.home, '.gemini', 'settings.json'));
  const g = gemini && (name(gemini.model) || (gemini.model && name(gemini.model.name)));
  if (g) out.gemini = g;
  return out;
}

/** Harnesses whose model changed since a person last saw it: [{ harness, from, to }]. Reads only. */
export function modelChanges(ctx) {
  const seen = readLocal(ctx.root, 'models');
  return Object.entries(harnessModels(ctx)).filter(([h, m]) => seen[h] && seen[h] !== m)
    .map(([harness, to]) => ({ harness, from: seen[harness], to }));
}

/**
 * Record the models as they are now. When a person has seen the change (it was shown, or they ran a
 * checkup) everything is recorded; otherwise only a harness seen for the first time, so that a
 * change waits until a person is there to read about it.
 */
export function noteModels(ctx, { seen = false } = {}) {
  const was = readLocal(ctx.root, 'models');
  const now = harnessModels(ctx);
  const next = seen ? { ...was, ...now } : { ...now, ...was };
  if (JSON.stringify(next) !== JSON.stringify(was)) writeLocal(ctx.root, 'models', next);
}

/** One line for a person, or '' when no memory reads like general advice. Names a model change when there was one. */
export function tidyNotice(changes, count) {
  if (!count) return '';
  const what = `${count} ${count === 1 ? 'memory looks' : 'memories look'} like general advice a current model may already follow: harnessmem tidy`;
  if (!changes.length) return what;
  return `${changes.map((c) => `${HARNESSES[c.harness] || c.harness} now uses ${c.to} (it was ${c.from})`).join('; ')}. ${what}`;
}
