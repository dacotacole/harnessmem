// `harnessmem sync`, and what it asks a person at a terminal afterwards.
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { syncAll, display } from './sync.js';
import { checkupItems, checkupState, checkupCounts, startCheckupClock, modelChanges, noteModels, tidyNotice } from './tidy.js';
import { readLocal, writeLocal } from './config.js';
import { refreshHooks, hookCommand, hookStatus } from './hooks.js';
import { firstSyncText } from './firstrun.js';
import { dim, plural, hookDirs, showsHeld, isPerson, pendingHere, inView, noAgents } from './cli-common.js';
import { printSync, agentHooksOffer } from './cli-output.js';
import { settleAccounts } from './cli-accounts.js';
import { pruneKept } from './cli-hooks.js';

/** `harnessmem sync`. `main` runs the command line again, after a question is answered. */
export async function sync(ctx, flags, opts, main) {
  if (opts.scope === 'project' && !ctx.project) throw new Error('not inside a project (no git repository or agent files here)');
  const first = !opts.dryRun && !fs.existsSync(ctx.root); // this sync makes the store: the first on this machine
  // A store that cannot be written is said first, not after "Everything is already in sync."
  if (!opts.dryRun) { fs.mkdirSync(ctx.root, { recursive: true }); fs.accessSync(ctx.root, fs.constants.W_OK); }
  const reports = syncAll(ctx, opts);
  printSync(ctx, reports, opts);
  if (!opts.dryRun) {
    // A harness now set to a different model: some general advice may go without saying. Told to a person, once.
    // And when the checkup is due, a person is told so (it is asked only through `harnessmem tidy`).
    const changes = isPerson() ? modelChanges(ctx) : [];
    const items = isPerson() ? checkupItems(ctx, { reports }) : [];
    const state = checkupState(ctx, items);
    const line = changes.length ? tidyNotice(changes, items.filter((i) => i.kind === 'general').length) : '';
    if (line) console.log(dim(`\n${line}`));
    if (state.due) console.log(dim(`${line ? '' : '\n'}The memory checkup is due (${state.reason}): ${checkupCounts(items)}. Run harnessmem tidy to go through them.`));
    noteModels(ctx, { seen: changes.length > 0 });
    startCheckupClock(ctx);
  }
  // What the first sync changed, said once (the store exists from now on), so that whoever asked for it can be told.
  if (first && fs.existsSync(ctx.root) && !noAgents(ctx)) console.log(`\n${firstSyncText(ctx, reports.filter((r) => inView(ctx, r.scope, r.space)), display)}`);
  // An account or harness nobody has decided about: asked here, where a person is, and never guessed.
  // In a separate account's session, only that account is asked about, or counted.
  if (!opts.dryRun && pendingHere(ctx).length) {
    if (isPerson() && !ctx.config.unreadable) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const decided = await settleAccounts(ctx, rl);
      rl.close();
      if (decided) return main(['sync', ...(flags.offline ? ['--offline'] : [])]);
    } else {
      console.log(dim(`\n${plural(pendingHere(ctx).length, 'account or harness is', 'accounts and harnesses are')} waiting for you to decide what it shares: harnessmem accounts`));
    }
  }
  // Hooks written by an older version, or pointing at something that has gone, are rewritten (only ones already installed).
  if (!opts.dryRun && isPerson()) {
    try {
      const cmd = hookCommand(ctx.root);
      const fixed = refreshHooks(ctx.home, hookDirs(ctx), cmd);
      if (fixed.length) console.log(dim(`Refreshed the session hook for ${fixed.join(', ')}.`));
      pruneKept(ctx, cmd);
    } catch { /* shown by status */ }
  }
  // Asked once, ever, and only of a person at a terminal: without hooks every sync is a thing to remember.
  // An agent running this is told instead, and asks the user (see hooksOffer).
  if (!opts.dryRun && !showsHeld()) agentHooksOffer(ctx, opts);
  if (!opts.dryRun && isPerson()) {
    const asked = readLocal(ctx.root, 'asked');
    const missing = hookStatus(ctx.home, hookDirs(ctx)).filter((h) => !h.installed);
    if (!asked.hooks_offer && missing.length) {
      writeLocal(ctx.root, 'asked', { ...asked, hooks_offer: new Date().toISOString() });
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question(`\nSync automatically whenever a session starts and ends in ${missing.map((h) => h.label).join(', ')}? [Y/n] `)).trim().toLowerCase();
      rl.close();
      if (answer === '' || answer === 'y' || answer === 'yes') return main(['hooks', 'install']);
      console.log(dim('Left as it is. `harnessmem hooks install` does it later.'));
    }
  }
  return 0;
}
