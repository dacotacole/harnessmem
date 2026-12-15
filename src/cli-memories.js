// Commands on stored memories: list, add, forget and the review decisions, pin, on demand.
import readline from 'node:readline/promises';
import { Store } from './store.js';
import { HARNESSES } from './adapters.js';
import { MAIN, sessionSpace } from './accounts.js';
import { resolve, heldWhy } from './review.js';
import { period } from './tidy.js';
import { findSource, describeSource, removeSource, shownSource, READ_ONLY_NOTE } from './source.js';
import { readLocal, writeLocal } from './config.js';
import { dim, oneLine, title, shownText, isPerson, undecidedHere, stores, findEntries, scoped, findEntry } from './cli-common.js';
import { resync, printEntry } from './cli-output.js';

/** `harnessmem list`. */
export function list(ctx, flags, opts) {
  if (ctx.view && ctx.view.space === null) { console.log(undecidedHere); return 0; }
  if (opts.scope === 'project' && !ctx.project) throw new Error('not inside a project (no git repository or agent files here)');
  let n = 0;
  for (const { scope, space, store } of stores(ctx).filter((x) => !opts.scope || x.scope === opts.scope)) {
    const entries = [...store.entries.values()]
      .filter((e) => flags.all || e.status === 'active')
      .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    if (!entries.length) continue;
    console.log(title(ctx, scope, space));
    entries.forEach((e) => printEntry(ctx, e));
    n += entries.length;
  }
  if (!n) console.log('No memories yet. Run `harnessmem sync` to collect them from your agents.');
  return 0;
}

/** `harnessmem add`. */
export function add(ctx, flags, rest, opts) {
  const text = rest.slice(1).join(' ').trim();
  if (!text) throw new Error('usage: harnessmem add "<text>"');
  const scope = flags.project ? 'project' : 'user';
  // The account this runs as decides where it goes, as it does for the memory server: a work session adds to work.
  const here = sessionSpace(ctx.accounts, ctx.env);
  if (here === null) throw new Error(undecidedHere);
  if (flags.space && here !== MAIN && flags.space !== here) throw new Error(`this runs as the "${here}" account, so it adds only to that account's memories`);
  const space = flags.space || here;
  const s = ctx.scopes.find((x) => x.name === scope && (scope === 'project' || (x.space || MAIN) === space));
  if (!s) throw new Error(scope === 'project' ? 'not inside a project' : `no account is kept separate as "${space}" on this machine (harnessmem accounts)`);
  const dry = opts.dryRun;
  // A dry run works on the store in memory only: it says what would happen, and saves nothing.
  const { entry, isNew, changed = [] } = new Store(s.storeDir, { dryRun: dry }).add({
    text, source: 'you', sourceFile: 'harnessmem add', pinned: !!flags.pin, kind: flags.correction ? 'correction' : '', wish: true,
  });
  if (!entry) throw new Error('that memory\'s file in the store cannot be read; fix or delete it first');
  const held = entry.status === 'quarantined' ? ` It is held for review (${heldWhy(entry)}): run \`harnessmem review\`.`
    : entry.status === 'flagged' ? ' It is held for review: run `harnessmem review`.' : '';
  if (!isNew && !changed.length) console.log(`Already known as ${entry.id}; nothing to change.${held}`);
  else if (changed.includes('brought back')) {
    const also = changed.filter((c) => c !== 'brought back');
    console.log(`${dry ? 'Would bring back' : 'Brought back'} ${entry.id}, which had been dropped${also.length ? `, and ${dry ? 'would be' : 'is now'} ${also.join(' and ')}` : ''}.${held}`);
  } else if (!isNew) console.log(`Already known as ${entry.id}: ${dry ? 'would be' : 'now'} ${changed.join(' and ')}.${held}`);
  else if (entry.status === 'quarantined') console.log(`${dry ? 'Would be held' : 'Held'} for review as ${entry.id} (${heldWhy(entry)}). Run \`harnessmem review\`.`);
  else console.log(`${dry ? 'Would add' : 'Added'} ${entry.id}${entry.flags.includes('secret') ? ', with a credential removed from it' : ''}.`);
  if (dry) { console.log(dim('Dry run: nothing was saved or written.')); return 0; }
  resync(ctx, opts, scope);
  return 0;
}

/** `harnessmem forget`, and the decisions on a held memory: keep (approve), keep-both, rewrite, only-here, later. */
export async function settle(cmd, ctx, flags, rest, opts) {
  const { scope, store, entry } = findEntry(ctx, rest[1], opts.scope);
  const action = cmd === 'approve' ? 'keep' : cmd;
  if (opts.dryRun) {
    const verb = { forget: 'forgotten', keep: 'kept', 'keep-both': 'kept, with the memory it conflicts with', rewrite: 'replaced', 'only-here': 'kept for this project only', later: 'left for a week' }[action];
    const wording = rest.slice(2).join(' ').trim();
    if (action === 'rewrite' && !wording) throw new Error('usage: harnessmem rewrite <id> "<new wording>"');
    console.log(`${entry.id} would be ${verb}: ${shownText(entry, 70)}${action === 'rewrite' ? `\n  with: ${oneLine(wording, 70)}` : ''}`);
    if (action === 'forget') {
      for (const h of findEntries(ctx, entry.id).filter((h) => h.store.dir !== store.dir && h.entry.status !== 'forgotten')) console.log(`Would also forget it for ${h.scope === 'user' ? 'all projects' : 'this project'}.`);
      const hit = findSource(ctx, entry);
      if (hit) console.log(flags.clean ? `Would delete ${describeSource(entry, hit)}.` : dim(`It is still written in ${describeSource(entry, hit)}; --clean would delete that too.`));
    }
    console.log(dim('Dry run: nothing was saved or written.'));
    return 0;
  }
  if (entry.status === 'quarantined' && action !== 'forget' && action !== 'later') {
    // Text held as possible prompt injection is released by a person, not by an agent running commands.
    if (!isPerson()) {
      throw new Error(`${entry.id} is held as possible prompt injection. Only a person at a terminal can release it: run \`harnessmem review\` yourself.`);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`${entry.text}\n\nShare this with every agent? Type yes to confirm: `);
    rl.close();
    if (answer.trim().toLowerCase() !== 'yes') { console.log('Left as it is.'); return 0; }
  }
  const project = ctx.scopes.find((x) => x.name === 'project');
  const { said, forgotten } = resolve(ctx.root, store, entry, action, {
    text: rest.slice(2).join(' '),
    projectStore: project ? new Store(project.storeDir) : null,
    instead: !!flags.instead,
  });
  console.log(said);
  // The same memory may also be stored for the other scope; forgetting means everywhere.
  const others = action === 'forget' ? findEntries(ctx, entry.id).filter((h) => h.store.dir !== store.dir && h.entry.status !== 'forgotten') : [];
  for (const h of others) {
    resolve(ctx.root, h.store, h.entry, 'forget');
    console.log(`Also forgot it for ${h.scope === 'user' ? 'all projects' : 'this project'}.`);
    resync(ctx, opts, h.scope);
  }
  // Remembered on this machine, so its status and sessions do not report the forget as made elsewhere.
  if (forgotten.length || others.length) writeLocal(ctx.root, 'forgotten', { ...readLocal(ctx.root, 'forgotten'), ...Object.fromEntries([...forgotten, ...others.map((h) => h.entry)].map((e) => [e.id, new Date().toISOString()])) });
  for (const e of forgotten) {
    const hit = findSource(ctx, e);
    if (!hit) continue;
    const where = describeSource(e, hit);
    if (hit.readOnly) console.log(`It is still written in ${where}, so agents that read that file keep reading it there. ${READ_ONLY_NOTE}`);
    else if (flags.clean) console.log(removeSource(ctx, e) ? `Deleted ${where}.` : `Could not delete it from ${shownSource(ctx, e.source_file)}.`);
    // Running the same command again with --clean would not reach a line it has already set aside (a replaced or losing one).
    else console.log(dim(`It is still written in ${where}, so ${HARNESSES[e.source] || e.source} keeps reading it there. ${action === 'forget' ? 'Add --clean to delete that too.' : `To delete it there too: harnessmem forget ${e.id} --clean`}`));
  }
  if (action === 'only-here') resync(ctx, opts, 'project');
  resync(ctx, opts, scope);
  return 0;
}

/** `harnessmem pin` and `unpin`. */
export function pin(cmd, ctx, rest, opts) {
  // Every copy still in play, unless --user or --project names one, as on-demand and load do.
  const hits = scoped(ctx, rest[1], opts.scope).filter((h) => h.entry.status !== 'forgotten');
  if (!hits.length) throw new Error(`${rest[1]} is forgotten, so it is not loaded at all`);
  const e = hits[0].entry;
  if (opts.dryRun) { console.log(`Would ${cmd} ${e.id}: ${shownText(e, 70)}\n${dim('Dry run: nothing was saved or written.')}`); return 0; }
  for (const h of hits) {
    h.entry.pinned = cmd === 'pin';
    if (h.entry.pinned) h.entry.on_demand = false;
    h.entry.confirmed = new Date().toISOString(); // a person decided: the checkup does not ask again for a while
    h.store.save(h.entry);
  }
  console.log(`${cmd === 'pin' ? 'Pinned' : 'Unpinned'} ${e.id}: ${shownText(e, 70)}`);
  for (const scope of new Set(hits.map((h) => h.scope))) resync(ctx, opts, scope);
  return 0;
}

/** `harnessmem on-demand` and `load`. */
export function onDemand(cmd, ctx, flags, rest, opts) {
  // Every copy still in play, unless --user or --project names one: general advice is general wherever it is kept.
  const hits = scoped(ctx, rest[1], opts.scope).filter((h) => h.entry.status !== 'forgotten');
  if (!hits.length) throw new Error(`${rest[1]} is forgotten, so it is not loaded or searched at all`);
  const e = hits[0].entry;
  const was = e.on_demand;
  if (opts.dryRun) {
    console.log(cmd === 'load' ? `Would ${was ? 'load it again when it fits the budget' : 'keep it loaded, and stop the checkup asking about it'}: ${shownText(e, 70)}` : `Would stop loading it every time; agents would find it by searching: ${shownText(e, 70)}`);
    const hit = cmd === 'on-demand' && flags.clean ? findSource(ctx, e) : null;
    if (hit && hit.kind !== 'file') console.log(`Would delete ${describeSource(e, hit)}.`);
    console.log(dim('Dry run: nothing was saved or written.'));
    return 0;
  }
  for (const h of hits) {
    Object.assign(h.entry, { on_demand: cmd === 'on-demand', confirmed: new Date().toISOString() }, cmd === 'on-demand' ? { pinned: false } : {});
    h.store.save(h.entry);
  }
  if (cmd === 'load') console.log(`${was ? 'Loaded again when it fits the budget' : `Kept; the checkup does not ask about it for ${period(ctx)} days`}: ${shownText(e, 70)}`);
  else {
    console.log(`On demand: ${shownText(e, 70)}\nIt is no longer loaded every time; agents find it by searching.`);
    // The harness it came from still reads it in its own file. A single line may go; a harness's own note file stays.
    const hit = findSource(ctx, e);
    if (hit && hit.kind !== 'file') {
      const where = describeSource(e, hit);
      if (hit.readOnly) console.log(`It is still written in ${where}, so agents that read that file load it every session. ${READ_ONLY_NOTE}`);
      else if (flags.clean) console.log(removeSource(ctx, e) ? `Deleted ${where}.` : `Could not delete it from ${shownSource(ctx, e.source_file)}.`);
      else console.log(dim(`It is still written in ${where}, so agents that read that file load it every session. Add --clean to delete it there; it stays findable on demand.`));
    }
  }
  for (const scope of new Set(hits.map((h) => h.scope))) resync(ctx, opts, scope);
  return 0;
}
