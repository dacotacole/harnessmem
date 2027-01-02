// What a session is told when it starts: one function, so that a real session start and the
// `harnessmem brief` preview cannot drift apart.
import path from 'node:path';
import { accountPrompt } from './cards.js';
import { reviewPrompt, quote } from './review.js';
import { checkupPrompt } from './tidy.js';
import { briefing, preferences, justWritten } from './brief.js';
import { currentSlot, storeFor, MAIN } from './accounts.js';
import { forgottenElsewhere } from './sync.js';
import { HARNESSES } from './adapters.js';
import { Store } from './store.js';
import { readOnlyAt } from './source.js';

/**
 * What the user decided applies to this project only, in place of a general preference (`only-here`). The
 * general one is still loaded from the user's own files, so this is said as a rule to follow here, not as
 * background: '' when there is none.
 */
export function projectRules(ctx, spaces = null) {
  const project = ctx.scopes.find((s) => s.name === 'project');
  if (!project) return '';
  const rules = storeFor(project, spaces).byStatus('active').filter((e) => (e.settled || []).some((k) => k.startsWith('only-here:')));
  if (!rules.length) return '';
  const general = ctx.scopes.filter((s) => s.name !== 'project' && (!spaces || spaces.has(s.space || MAIN))).map((s) => new Store(s.storeDir));
  const instead = (e) => {
    const ids = e.settled.filter((k) => k.startsWith('only-here:')).map((k) => k.slice(10)).filter(Boolean);
    const other = general.flatMap((st) => ids.map((id) => st.entries.get(id))).find((x) => x && x.status === 'active');
    return other ? ` (instead of their general preference ${quote(other)})` : '';
  };
  return [
    `harnessmem: the user decided that ${rules.length === 1 ? 'this rule applies' : 'these rules apply'} in this project (${path.basename(ctx.project)}). Follow ${rules.length === 1 ? 'it' : 'them'} here, even where the user's general instructions, which you may also have been given, say otherwise:`,
    ...rules.map((e) => `- ${e.text.split('\n').join('\n  ')}${instead(e)}`),
  ].join('\n');
}

/**
 * The questions for the user (an account nobody has decided about, memories held for review), a reminder when
 * the memory checkup is due, what was just written into the agent's own files, then what the user's other agents
 * have learned about this project. `preview` leaves no trace: nothing is marked as asked.
 * A resumed session still has what it was told when it began, so only what is new to its files is added; an
 * account that is undecided or left alone is given nothing of the user's.
 */
export function startText(ctx, reports, format, { resumed = false, preview = false, now = new Date(), cmd = 'harnessmem' } = {}) {
  const here = currentSlot(ctx.accounts, format, ctx.env);
  const quiet = resumed || (here && here.state !== 'accepted');
  const space = here && here.state === 'accepted' ? here.space : MAIN;
  const spaces = new Set([space]);
  const oncePerDay = !preview;
  const card = resumed ? '' : accountPrompt(ctx, format, cmd, { now, oncePerDay });
  const review = quiet ? '' : reviewPrompt(ctx, cmd, now, format, { oncePerDay, spaces });
  const checkup = quiet ? '' : checkupPrompt(ctx, reports, cmd, { now, preview, spaces, format });
  const added = here && here.state !== 'accepted' ? { text: '', count: 0 } : justWritten(ctx, reports, format, { space, account: here && here.key });
  const rules = quiet ? '' : projectRules(ctx, spaces);
  const wants = quiet ? '' : preferences(ctx, reports, format);
  const notes = quiet ? '' : briefing(ctx, reports, format, space);
  // A forget made on another machine cannot reach a line in this machine's own files; only the user can remove it.
  const forgotten = quiet ? '' : forgottenElsewhere(ctx, reports).map((w) =>
    `harnessmem: the user's memory ${w.entry.id} was forgotten on another machine, but it is still written in ${w.file} here, so ${HARNESSES[w.harness] || w.harness} still reads it. Tell the user; ${readOnlyAt(ctx, w.file)
      ? 'that file is committed to this repository, which harnessmem only reads, so they remove the line themselves (or run `harnessmem project on` first).'
      : `\`${cmd} forget ${w.entry.id} --clean\` removes it from that file.`}`).join('\n');
  return { text: [card, forgotten, review, checkup, added.text, wants, rules, notes].filter(Boolean).join('\n\n'), card, review, checkup, added: added.count, rules, notes, here, space };
}
