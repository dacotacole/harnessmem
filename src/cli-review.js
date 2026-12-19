// `harnessmem review` and `harnessmem tidy`: going through what is held, and the memory checkup.
import path from 'node:path';
import readline from 'node:readline/promises';
import { syncAll } from './sync.js';
import { MAIN } from './accounts.js';
import { walkReview, waiting, heldWhy, origin } from './review.js';
import { checkupItems, checkupCounts, checkupQuestions, kindLabel, period, confirmDays, markCheckup, tidyWhere, walkTidy, noteModels, noteOffered, KINDS } from './tidy.js';
import { readLocal } from './config.js';
import { bold, dim, cyan, plural, showsHeld, shownText, isPerson, inView, stores } from './cli-common.js';
import { printSync } from './cli-output.js';

function printReview(ctx) {
  let n = 0;
  // Held text and an agent's stated reason are for a person to read, not for an agent that runs this command.
  const person = showsHeld();
  for (const { scope, space, store } of stores(ctx)) {
    for (const item of store.reviewItems()) {
      const [a, b] = item.entries;
      n++;
      const later = item.entries.some((e) => e.snoozed && Date.parse(e.snoozed) > Date.now());
      const where = dim((scope === 'user' ? (space === MAIN ? 'all projects' : `${space} account`) : path.basename(ctx.project)) + (later ? ', left for later' : ''));
      const show = (e) => console.log(`   ${cyan(e.id)}  ${e.text.split('\n').join('\n             ')}\n             ${dim(origin(e, ctx))}`);
      if (item.kind === 'conflict') {
        console.log(`${bold(`${n}. Conflict`)} ${dim('about')} ${a.flag_note}  ${where}`);
        show(a); show(b);
        console.log(`   ${dim('keep one:')} harnessmem keep ${a.id}  ${dim('or')}  harnessmem keep ${b.id}   ${dim('both true:')} harnessmem keep-both ${a.id}`);
        console.log(`   ${dim('one wording:')} harnessmem rewrite ${a.id} "…"   ${dim('one is for this project only:')} harnessmem only-here <id>   ${dim('not now:')} harnessmem later ${a.id}\n`);
      } else if (item.kind === 'stale') {
        console.log(`${bold(`${n}. Possibly out of date`)}: \`${a.flag_note}\` was not found  ${where}`);
        show(a);
        console.log(`   ${dim('still true:')} harnessmem keep ${a.id}   ${dim('drop it:')} harnessmem forget ${a.id}\n`);
      } else if (item.kind === 'injection') {
        console.log(`${bold(`${n}. Possible prompt injection`)} (${heldWhy(a)})  ${where}`);
        if (person) show(a);
        else console.log(`   ${cyan(a.id)}  ${dim(`(text shown only in a terminal; ${origin(a, ctx)})`)}`);
        // keep refuses without a terminal, so it is offered only to someone at one.
        console.log(`   ${dim('it is fine:')} ${person ? `harnessmem keep ${a.id}` : 'run harnessmem review in a terminal'}   ${dim('drop it:')} harnessmem forget ${a.id}   ${dim('not now:')} harnessmem later ${a.id}\n`);
      } else {
        console.log(`${bold(`${n}. Reported wrong`)} by ${a.flag_note}${a.flag_reason && person ? `: ${a.flag_reason}` : ''}  ${where}`);
        show(a);
        console.log(`   ${dim('still true:')} harnessmem keep ${a.id}   ${dim('drop it:')} harnessmem forget ${a.id}\n`);
      }
    }
  }
  if (!n) console.log('Nothing is waiting for review.');
  else console.log(dim('Held memories are withdrawn from every harness until you decide. Everything else keeps working.'));
  const stats = readLocal(ctx.root, 'stats');
  if (stats.resolved || stats.dismissed) {
    console.log(dim(`So far: ${plural(stats.resolved || 0, 'flag')} led to a change, ${stats.dismissed || 0} dismissed as wrong.`));
  }
}

/** `harnessmem review`. */
export async function review(ctx, flags, opts) {
  syncAll(ctx, { ...opts, offline: true }); // so the list reflects the files as they are now
  // In a separate account's session the walk, like the list, covers that account and this project only.
  const here = ctx.view ? { ...ctx, scopes: ctx.scopes.filter((s) => inView(ctx, s.name, s.space || MAIN)) } : ctx;
  // A dry run shows the list, since the walk records each answer as it is given.
  if (flags.list || opts.dryRun || !isPerson() || !waiting(here).some((i) => !i.snoozed)) { printReview(ctx); return 0; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const settled = await walkReview(here, { ask: (q) => rl.question(q), print: (line) => console.log(line) });
  rl.close();
  if (settled) printSync(ctx, syncAll(ctx, opts), { ...opts, quiet: true });
  const left = waiting(here).filter((i) => !i.snoozed).length;
  console.log(left ? `\n${plural(left, 'item')} still waiting.` : '\nNothing is waiting for review.');
  return 0;
}

/** `harnessmem tidy`. */
export async function tidy(ctx, flags, opts) {
  const days = period(ctx);
  if (flags.done) {
    if (opts.dryRun) { console.log(`Would end this checkup; the next one would be in ${days} days.\n${dim('Dry run: nothing was saved or written.')}`); return 0; }
    markCheckup(ctx);
    console.log(`Checkup done. The next one is in ${days} days.`);
    return 0;
  }
  // A dry run shows the list, since the walk records each answer as it is given.
  if (opts.dryRun) flags.list = true;
  const reports = syncAll(ctx, { ...opts, offline: true }); // so the list reflects the files as they are now
  if (isPerson() && !opts.dryRun) noteModels(ctx, { seen: true }); // a person looking at this has seen any model change
  const items = checkupItems(ctx, { reports });
  if (!items.length) {
    if (!opts.dryRun) markCheckup(ctx); // nothing left to ask: that is a finished checkup, whoever ran it
    console.log(`Nothing to look at: no pin or memory left unused has gone ${days} days without a decision, nothing loaded reads like general advice, and no loaded memory is waiting to be confirmed.`);
    return 0;
  }
  if (!flags.list && !isPerson()) {
    // An agent ran this because the user asked for the checkup: give it the questions to put to the user.
    const shown = items.slice(0, 10);
    try { noteOffered(ctx, shown); } catch { /* a store that cannot be written: a few more may be asked about */ }
    console.log(`Memory checkup: ${plural(items.length, 'memory', 'memories')} may no longer earn ${items.length === 1 ? 'its' : 'their'} place (${checkupCounts(items)}).`);
    console.log('Put each one below to the user in your harness\'s own question prompt (the tool that shows a multiple-choice question; in chat only if there is none): one question per memory, quoting it, with the options as its choices. Do not choose for them.');
    console.log('Record each answer by running: harnessmem <action> <id>\n');
    console.log(checkupQuestions(ctx, shown, { days }).join('\n'));
    console.log(`\n${items.length > shown.length ? `${items.length - shown.length} more: run \`harnessmem tidy\` again once these are answered. ` : ''}If the user wants to stop here until the next checkup: harnessmem tidy --done`);
    return 0;
  }
  if (flags.list) {
    // The list gives each id and the commands that answer for it, so these count as put to the user.
    if (!opts.dryRun) try { noteOffered(ctx, items); } catch { /* as above */ }
    for (const kind of KINDS) {
      const these = items.filter((i) => i.kind === kind);
      if (!these.length) continue;
      console.log(bold(kindLabel(kind, days, { plural: true })));
      for (const item of these) console.log(`${cyan(item.id)}  ${shownText(item.entry)}${item.copies.every((c) => c.entry.on_demand) ? dim('  (on demand)') : ''}\n            ${dim(`${tidyWhere(ctx, item)}; ${origin(item.entry, ctx)}`)}`);
      console.log('');
    }
    console.log(dim(`${plural(items.length, 'memory', 'memories')} may no longer earn ${items.length === 1 ? 'its' : 'their'} place (${checkupCounts(items)}).`));
    console.log(dim('Stop loading: harnessmem on-demand <id>   Unpin: harnessmem unpin <id>   Keep, and stop asking: harnessmem load <id>   Drop: harnessmem forget <id>'));
    if (items.some((i) => i.kind === 'unconfirmed')) console.log(dim(`Still true (not asked again for ${confirmDays(ctx)} days): harnessmem keep <id>   It changed: harnessmem rewrite <id> "<new wording>" --clean`));
    console.log(dim('Or go through them one by one: harnessmem tidy (in a terminal, or ask your agent to run it).'));
    return 0;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const done = await walkTidy(ctx, { ask: (q) => rl.question(q), print: (line) => console.log(line) }, new Date(), { reports });
  rl.close();
  const said = [done.kept && `kept ${done.kept}`, done.onDemand && `set ${done.onDemand} to on demand`, done.pinned && `pinned ${done.pinned}`,
    done.unpinned && `unpinned ${done.unpinned}`, done.loaded && `loaded ${done.loaded} again`, done.reworded && `reworded ${done.reworded}`, done.forgotten && `forgot ${done.forgotten}`].filter(Boolean);
  console.log(said.length ? `\n${said.join(', ').replace(/^./, (c) => c.toUpperCase())}.` : '\nNothing changed.');
  console.log(dim(`The next checkup is in ${days} days.`));
  if (done.scopes.size) printSync(ctx, syncAll(ctx, opts), { ...opts, quiet: true });
  return 0;
}
