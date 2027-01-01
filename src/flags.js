// When to hold a memory back for review. The bar is deliberately high: a flag
// must be something a person can settle in one decision, and when unsure the
// tool stays silent. Only three things raise a flag:
//   conflict  two memories that cannot both be true
//   stale     a project memory that points at a path which no longer exists
//   reported  an agent said, with a reason, that a memory is wrong
import fs from 'node:fs';
import path from 'node:path';
import { spawnGit } from './run.js';
import { isSpecific } from './specific.js';
import { bulletOf } from './parse.js';
import { SESSION } from './store.js';

const STOP = new Set(('a an the and or but of to in on at for with from by as is are be it this that these those ' +
  'i we you my our your me us please always never not no dont do does must should shall will can use using used ' +
  'when if then so than instead rather over without avoid stop prefer only all any every each').split(' '));
const NEGATION = new Set(['never', 'not', 'no', 'dont', 'avoid', 'stop', 'without', 'instead', 'than', 'over']);
const HARD_NEGATION = new Set(['never', 'not', 'no', 'dont', 'avoid', 'stop']);

// Things that are alternatives to each other: preferring one contradicts preferring another.
const GROUPS = [
  ['npm', 'pnpm', 'yarn', 'bun'],
  ['pip', 'poetry', 'uv', 'conda', 'pipenv'],
  ['tabs', 'spaces'],
  ['jest', 'vitest', 'mocha'],
  ['pytest', 'unittest'],
  ['eslint', 'biome'],
  ['webpack', 'vite', 'rollup', 'esbuild'],
];
const GROUP_OF = new Map(GROUPS.flatMap((g, i) => g.map((t) => [t, i])));

const words = (text) => text.toLowerCase().replace(/n't\b/g, 'nt').replace(/[`*_"'()[\],:;!?]/g, ' ')
  .split(/\s+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, '')).filter(Boolean);

const stem = (w) => {
  for (const suf of ['ation', 'ing', 'ed', 'es', 's']) {
    if (w.endsWith(suf) && w.length - suf.length >= 4) return w.slice(0, -suf.length);
  }
  return w;
};

/** What a short memory says, reduced to what the conflict check compares. */
function analyze(text) {
  if (text.includes('\n') || text.length > 200) return null; // only short, single statements
  const content = new Set(); // what it is about, without the alternatives themselves
  const numbers = new Set(); // quantities it names ("2 spaces", "Python 3.11")
  const prefers = new Set(); // alternatives it chooses
  const rejects = new Set(); // alternatives it rules out
  let negated = false;
  let window = 0; // words still under a preceding negation
  const all = words(text);
  all.forEach((t, i) => {
    if (GROUP_OF.has(t)) {
      (window ? rejects : prefers).add(t);
    } else {
      // A number counts as a quantity when it names what it counts ("2 spaces") or ends the statement
      // ("Python 3.12"); "Note number 2: about …" is a label.
      if (/^\d+(?:\.\d+)*$/.test(t) && (i === all.length - 1 || !STOP.has(all[i + 1]))) numbers.add(t);
      if (!STOP.has(t)) content.add(stem(t));
      if (HARD_NEGATION.has(t)) negated = true;
    }
    window = NEGATION.has(t) ? 3 : Math.max(0, window - 1);
  });
  // "pnpm, never npm" rules out an alternative; it is not a negative statement.
  const negative = negated && !prefers.size && !rejects.size;
  return { content, prefers, rejects, negative, numbers };
}

const overlap = (a, b) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};
const jaccard = (a, b) => (a.size || b.size ? overlap(a, b) / (a.size + b.size - overlap(a, b)) : 1);
/** About the same thing: one is contained in the other, give or take a word. */
const sameSubject = (a, b) => {
  const small = Math.min(a.size, b.size);
  return Math.abs(a.size - b.size) <= 1 && (small === 0 || overlap(a, b) / small >= 0.5);
};

/**
 * Do two memories contradict each other? Returns a short topic, or null.
 * numbers: also count the same statement with a different number ("Indent with 2 spaces" and "with 4 spaces").
 * Only worth asking across two files: one file's numbered list ("Step 1 …", "Step 2 …") says the same thing on purpose.
 */
export function conflictTopic(a, b, { numbers = false } = {}) {
  const A = typeof a === 'string' ? analyze(a) : a;
  const B = typeof b === 'string' ? analyze(b) : b;
  if (!A || !B) return null;
  if (sameSubject(A.content, B.content)) {
    for (const [X, Y] of [[A, B], [B, A]]) {
      for (const t of X.prefers) {
        // One chooses what the other rules out.
        if (Y.rejects.has(t) && !Y.prefers.has(t)) return t;
        // Both choose, from the same set of alternatives, and differently.
        if (Y.prefers.has(t)) continue;
        const rival = [...Y.prefers].find((u) => GROUP_OF.get(u) === GROUP_OF.get(t));
        if (rival && ![...X.prefers].some((u) => u !== t && Y.prefers.has(u))) return `${t} or ${rival}`;
      }
    }
  }
  // The same statement with a different number: "Indent with 2 spaces" and "Indent with 4 spaces".
  // Everything else must match exactly, so "under 50 lines" for functions and "under 500" for files do not.
  if (numbers && A.numbers.size === 1 && B.numbers.size === 1 && A.negative === B.negative) {
    const [m] = A.numbers;
    const [n] = B.numbers;
    const words = (X) => [...X.content].filter((w) => !X.numbers.has(w));
    const same = (x, y) => x.size === y.size && [...x].every((t) => y.has(t));
    const a = words(A);
    const b = new Set(words(B));
    if (m !== n && a.length && a.length === b.size && a.every((w) => b.has(w)) && same(A.prefers, B.prefers) && same(A.rejects, B.rejects)) {
      return `${a.slice(0, 2).join(' ')} ${m} or ${n}`;
    }
  }
  // The same statement, one affirmed and one negated.
  if (A.negative !== B.negative && A.content.size >= 2 && jaccard(A.content, B.content) >= 0.8) {
    return [...A.content].slice(0, 3).join(' ');
  }
  return null;
}

const tracked = new Map(); // project -> list of git-tracked paths (null when git cannot say)
const existed = new Map(); // project + path -> did the repository's history ever contain it

/** Forget what git said about the repositories: a long-running process (the memory server) asks again after this. */
export function lookAgain() {
  tracked.clear();
  existed.clear();
}

/** Every path git tracks here: in this checkout, and on the default branch as far as this clone knows it. */
export function trackedPaths(project) {
  if (!tracked.has(project)) {
    const git = (...args) => spawnGit(['-C', project, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const lines = (r) => r.stdout.split('\n').filter(Boolean);
    const r = git('ls-files');
    let files = r.status === 0 ? lines(r) : null;
    if (files) {
      // A checkout on an old branch lacks files that were added since. They are not gone:
      // count what the default branch holds as well, as far as this clone knows it.
      const head = git('symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD');
      const refs = [head.status === 0 ? head.stdout.trim() : '', 'origin/main', 'origin/master', 'main', 'master'].filter(Boolean);
      for (const ref of refs) {
        const t = git('ls-tree', '-r', '--name-only', ref);
        if (t.status !== 0) continue;
        files = files.concat(lines(t));
        break;
      }
    }
    tracked.set(project, files);
  }
  return tracked.get(project);
}

/** A path that is not on disk: was it once in the repository, and is it nowhere in it now? Asks git. */
function goneFromHistory(project, ref) {
  // Out of date means it used to be here: the repository's history must contain that path.
  // "client/server", "input/output" or a folder not created yet never were, so they stay silent.
  if (!onceExisted(project, ref)) return false;
  // It may be written relative to a subfolder ("tests/conftest.py" for backend/tests/conftest.py).
  const files = trackedPaths(project);
  return !(files && files.some((f) => f === ref || f.startsWith(`${ref}/`) || f.endsWith(`/${ref}`) || f.includes(`/${ref}/`)));
}

function onceExisted(project, ref) {
  const key = `${project}\0${ref}`;
  if (!existed.has(key)) {
    const r = spawnGit(['-C', project, 'rev-list', '-1', 'HEAD', '--', ref], { encoding: 'utf8' });
    existed.set(key, r.status === 0 && r.stdout.trim() !== '');
  }
  return existed.get(key);
}

/**
 * A repo path the memory mentions that is gone, or null. Silence is the default:
 * a reference is only reported when the repository's history shows that path once
 * existed and it can no longer be found anywhere, including relative to a subfolder
 * or on the default branch. Outside a git repository nothing is ever reported.
 * verdicts: { path: gone? } already worked out for this commit (see applyFlags); filled in as it goes.
 * until: after this time git is asked nothing more, and a path not known yet is left for the next run.
 */
export function missingPath(text, project, verdicts = null, until = Infinity) {
  const found = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) found.push({ ref: m[1], at: m.index });
  for (const m of text.replace(/`[^`\n]+`/g, (t) => ' '.repeat(t.length)).matchAll(/(?:^|[\s(])((?:\.\/)?[\w.-]+(?:\/[\w.-]+)+\/?)/g)) {
    found.push({ ref: m[1], at: m.index });
  }
  for (const { ref: raw, at } of found) {
    const ref = raw.replace(/^\.\//, '').replace(/[.,;:]+$/, '').replace(/\/$/, '');
    if (!ref.includes('/') || /[\s*<>{}$|@~]|:\/\/|^\/|\.\./.test(ref)) continue;
    if (/YYYY|XXXX|NNNN|\bMM\b|\bDD\b/.test(ref)) continue; // a pattern, not a path
    if (/\bbranch(es)?\b[^.\n]{0,30}$/i.test(text.slice(Math.max(0, at - 40), at))) continue; // a branch name
    if (fs.existsSync(path.join(project, ref))) continue;
    if (verdicts && ref in verdicts) { if (verdicts[ref]) return ref; continue; }
    if (Date.now() > until) continue;
    const gone = goneFromHistory(project, ref);
    if (verdicts) verdicts[ref] = gone;
    if (gone) return ref;
  }
  return null;
}

/** A few words saying what a held memory is about, for the "ask before assuming" line. */
export function topicOf(entry) {
  if (entry.flag_note && entry.flag === 'conflict') return entry.flag_note;
  if (entry.flag === 'stale' && entry.flag_note) return entry.flag_note;
  const a = analyze(entry.text.split('\n')[0].slice(0, 200));
  return a ? [...a.content].slice(0, 3).join(' ') : '';
}

/**
 * Run the checks over a store. `fresh` are the memories that just arrived; they are
 * compared with everything (and everything with everything while the store is small).
 * `verdicts`: what is known about the paths memories mention, for this commit (see missingPath);
 * with it, an unchanged checkout asks git nothing. `quick`: a session is waiting for this. Returns the list of newly flagged entries.
 */
export function applyFlags(store, { fresh = [], project = null, verdicts = null, quick = false } = {}) {
  const flagged = [];
  // Each path not met before costs a look through the repository's history. A store that names hundreds of them is
  // worked through over several runs, so that none holds a session up.
  const until = Date.now() + (quick ? 1000 : 5000);
  // What was done in a past session contradicts no rule.
  const active = store.byStatus('active').filter((e) => e.kind !== SESSION || e.pinned);
  const analyzed = new Map(active.map((e) => [e.id, analyze(e.text)]));

  // Flags that no longer apply lift themselves.
  for (const e of store.byStatus('flagged')) {
    if (e.flag === 'stale' && project && !missingPath(e.text, project, verdicts, until) && Date.now() <= until) store.release(e);
    if (e.flag === 'conflict') {
      const other = store.entries.get(e.flag_with);
      if (!other || other.status === 'forgotten') store.release(e, `conflict:${e.flag_with}`);
      // Its source stopped saying it, which nobody decided: should it say it again, the question is open again.
      else if (other.status === 'retired') { const { confirmed } = e; store.release(e); e.confirmed = confirmed; store.save(e); }
    }
  }

  // Each pair is looked at once. On a large store only what just arrived is compared with the rest.
  const full = active.length <= 400;
  const fresher = new Set(fresh.map((e) => e.id));
  // Which pairs can conflict at all (see conflictTopic): two that each name an alternative (pnpm, tabs, jest),
  // one negative statement and one that is not, or two that each name one quantity. Only those are compared,
  // in the same order as comparing every pair, so a store of plain rules costs next to nothing.
  const named = [];
  const negatives = [];
  const counted = [];
  const byWord = new Map(); // a negative statement is only the opposite of one that shares its words
  active.forEach((e, i) => {
    const A = analyzed.get(e.id);
    if (!A) return;
    for (const w of A.content) (byWord.get(w) || byWord.set(w, []).get(w)).push(i);
    if (A.prefers.size || A.rejects.size) named.push(i);
    if (A.negative) negatives.push(i);
    if (A.numbers.size === 1) counted.push(i);
  });
  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    const A = analyzed.get(a.id);
    if (a.status !== 'active' || !A) continue;
    const near = new Set();
    if (A.prefers.size || A.rejects.size) for (const j of named) near.add(j);
    if (A.numbers.size === 1) for (const j of counted) near.add(j);
    if (A.negative) { for (const w of A.content) for (const j of byWord.get(w)) if (!analyzed.get(active[j].id).negative) near.add(j); }
    else for (const j of negatives) near.add(j);
    for (const j of [...near].filter((n) => n > i).sort((x, y) => x - y)) {
      const b = active[j];
      if (b.status !== 'active' || !analyzed.get(b.id)) continue;
      if (!full && !fresher.has(a.id) && !fresher.has(b.id)) continue;
      if (a.settled.includes(`conflict:${b.id}`) || b.settled.includes(`conflict:${a.id}`)) continue;
      const topic = conflictTopic(A, analyzed.get(b.id), { numbers: !!a.source_file && !!b.source_file && a.source_file !== b.source_file });
      if (!topic) continue;
      store.flag(a, 'conflict', { withId: b.id, note: topic });
      store.flag(b, 'conflict', { withId: a.id, note: topic });
      flagged.push(a, b);
      break;
    }
  }

  if (project) {
    for (const e of store.byStatus('active')) {
      if (e.kind === SESSION) continue; // a past session may well have worked on a file that is gone since
      const ref = missingPath(e.text, project, verdicts, until);
      if (!ref || e.settled.includes(`stale:${ref}`)) continue;
      store.flag(e, 'stale', { note: ref });
      flagged.push(e);
    }
  }
  return flagged;
}

/**
 * Choose what is loaded into every conversation; the rest stays on demand. Pinned memories
 * first, then corrections, then memories that name something only you would know (a tool, a
 * path, a branch), then general advice a model may follow anyway. Within each, the most looked
 * up and then the most recently confirmed go first. A memory set to on demand is never loaded.
 */
export function selectForBudget(entries, budget, usage = {}) {
  // What the memory costs is the lines it is written as, its section's name included. A "line" of budget is
  // about 120 characters, so one very long line cannot ride in as a single line.
  const cost = (e) => bulletOf(e).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 120)), 0);
  const specific = new Map(entries.map((e) => [e.id, isSpecific(e.text)]));
  const rank = (e) => [
    e.pinned ? 0 : 1,
    e.on_demand ? 1 : 0,
    e.kind === 'correction' ? 0 : 1,
    e.agents_own ? 1 : 0, // what an agent concluded by itself never crowds out what the user wrote
    specific.get(e.id) ? 0 : 1,
    -(usage[e.id] || 0),
    -(Date.parse(e.confirmed || e.created) || 0),
  ];
  const ordered = [...entries].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return a.id.localeCompare(b.id);
  });
  const loaded = new Set();
  let used = 0;
  for (const e of ordered) {
    const n = cost(e);
    if (e.pinned || (!e.on_demand && used + n <= budget)) { loaded.add(e.id); used += n; }
  }
  const kept = entries.filter((e) => loaded.has(e.id)); // keep the store's stable order
  return {
    loaded: kept,
    onDemand: entries.filter((e) => !loaded.has(e.id)),
    lines: used,
    chars: kept.reduce((n, e) => n + e.text.length, 0),
    ranked: ordered,
  };
}
