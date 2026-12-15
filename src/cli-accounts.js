// `harnessmem accounts` and `harnessmem account`: deciding how each account on this machine is treated.
import readline from 'node:readline/promises';
import { context, syncAll, display } from './sync.js';
import { decide, bring, bringable, addDirectory, findSlots } from './accounts.js';
import { bold, dim, yellow, oneLine, plural, showsHeld, isPerson, pendingHere, settingsWritable } from './cli-common.js';
import { printSync, printAccounts } from './cli-output.js';

/** Ask, one account at a time, how each undecided one should be treated. Returns true when something was decided. */
export async function settleAccounts(ctx, rl) {
  let decided = false;
  for (const s of pendingHere(ctx)) {
    const single = s.kind === 'single';
    console.log(`\n${bold(s.label)} ${dim(display(ctx, s.dir))} ${s.reason === 'changed' ? 'now has a different account signed in.' : single ? 'was found for the first time.' : 'is new to harnessmem.'}`);
    console.log(dim('  Nothing from your other accounts is applied to it, and nothing is read from it, until you decide.'));
    const answer = single
      ? (await rl.question('  [y] share everything with it   [i] leave it alone   [n] not now: ')).trim().toLowerCase()
      : (await rl.question('  [s] keep it separate (a work account)   [y] same person, share everything   [c] separate, and choose what to bring over   [n] not now: ')).trim().toLowerCase();
    try {
      if (answer === 'y') { console.log(decide(ctx, s.key, 'share')); decided = true; }
      else if (answer === 'i' && single) { console.log(decide(ctx, s.key, 'ignore')); decided = true; }
      else if (answer === 's' && !single) { console.log(decide(ctx, s.key, 'separate')); decided = true; }
      else if (answer === 'c' && !single) { console.log(decide(ctx, s.key, 'separate')); decided = true; await bringChoice(ctx, rl, s.key); }
      else console.log(dim('  Left for later.'));
    } catch (err) { console.log(yellow(`  ${err.message}`)); }
  }
  return decided;
}

/** Show the user's shared preferences and copy the ones they pick into a separate account. A person's terminal only. */
async function bringChoice(ctx, rl, ref) {
  const items = bringable(ctx);
  if (!items.length) { console.log('  You have no shared preferences yet, so there is nothing to bring over.'); return; }
  console.log('\nYour shared preferences:');
  items.forEach((e, i) => console.log(`  ${String(i + 1).padStart(3)}. ${oneLine(e.text, 92)}`));
  const answer = (await rl.question("\nWhich should this account get? Numbers separated by spaces, 'all', or Enter for none: ")).trim().toLowerCase();
  const ids = answer === 'all' ? items.map((e) => e.id)
    : answer.split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= items.length).map((n) => items[n - 1].id);
  if (!ids.length) { console.log(dim('  Nothing brought over; it starts empty.')); return; }
  const { slot, copied } = bring(ctx, ref, ids);
  console.log(`Brought ${plural(copied.length, 'preference')} over to ${slot.label}. It learns the rest on its own.`);
}

/** `harnessmem accounts`. */
export async function accounts(ctx, opts) {
  printAccounts(ctx);
  if (isPerson() && !opts.dryRun && !ctx.config.unreadable && pendingHere(ctx).length) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const decided = await settleAccounts(ctx, rl);
    rl.close();
    if (decided) { const next = context({ cwd: ctx.project || process.cwd(), env: ctx.env }); printSync(next, syncAll(next, { offline: true }), { quiet: true }); }
  }
  return 0;
}

/** `harnessmem account`. */
export async function account(ctx, flags, rest, opts) {
  const sub = rest[1];
  // A decision to share or separate is kept in config.json, for your other machines; one to leave an account alone
  // waits too, since what was decided about that account elsewhere is in the same file and cannot be read now.
  if (['separate', 'share', 'ignore'].includes(sub)) settingsWritable(ctx, 'This command records a decision about an account, which goes with the decisions kept in it');
  if (sub === 'add' && !rest[2]) throw new Error('account add needs the folder of the account to add.\nusage: harnessmem account add <folder>   (--codex for a Codex account folder)');
  if (opts.dryRun) {
    if (sub === 'add') console.log(`Would add ${rest[2]} as ${flags.codex ? 'a Codex' : 'a Claude Code'} account folder.`);
    else if (sub === 'bring') {
      const slot = findSlots(ctx.accounts, rest[2])[0];
      const picked = flags.all ? bringable(ctx) : rest.slice(3).map((id) => bringable(ctx).find((e) => e.id.startsWith(id)) || { id, text: '(no shared memory has this id)' });
      console.log(`Would bring ${plural(picked.length, 'preference')} over to ${slot.label}:\n${picked.map((e) => `  ${e.id}  ${oneLine(e.text, 70)}`).join('\n')}`);
    } else if (['separate', 'share', 'ignore'].includes(sub)) {
      const label = findSlots(ctx.accounts, rest[2]).map((x) => x.label).join(' and ');
      console.log(sub === 'separate' ? `Would keep ${label} separate${flags.name ? `, as "${flags.name}"` : ''}: it would start empty.` : sub === 'share' ? `Would share everything with ${label}.` : `Would leave ${label} alone.`);
    } else throw new Error('usage: harnessmem account separate|share|bring|ignore <account> | add <folder>   (accounts are listed by `harnessmem accounts`)');
    console.log(dim('Dry run: nothing was saved or written.'));
    return 0;
  }
  if (sub === 'add') {
    const dir = addDirectory(ctx, rest[2], flags.codex ? 'codex' : 'claude-code');
    console.log(`Added ${display(ctx, dir)}. \`harnessmem accounts\` shows what it will do; nothing is shared with it until you decide.`);
    return 0;
  }
  if (sub === 'bring') {
    const ids = rest.slice(3);
    findSlots(ctx.accounts, rest[2]); // an unknown account is named before anything is listed
    if (flags.all || ids.length) {
      const picked = flags.all ? bringable(ctx).map((e) => e.id) : ids;
      const { slot, copied } = bring(ctx, rest[2], picked);
      console.log(`Brought ${plural(copied.length, 'preference')} over to ${slot.label}.`);
    } else {
      // Listing the user's preferences prints them, so it is for a person at a terminal, not an agent's conversation.
      if (!showsHeld()) throw new Error('run this in a terminal yourself: it lists your saved preferences, which should not be printed into a conversation with an agent');
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try { await bringChoice(ctx, rl, rest[2]); } finally { rl.close(); }
    }
  } else if (['separate', 'share', 'ignore'].includes(sub)) {
    console.log(decide(ctx, rest[2], sub, { name: flags.name }));
  } else {
    throw new Error('usage: harnessmem account separate|share|bring|ignore <account> | add <folder>   (accounts are listed by `harnessmem accounts`)');
  }
  // The decision changes which files get what: bring them up to date now.
  const next = context({ cwd: ctx.project || process.cwd(), env: ctx.env });
  printSync(next, syncAll(next, { offline: true }), { quiet: true });
  return 0;
}
