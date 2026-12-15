// The questions a session start puts to the user about accounts and harnesses it has not met before.
//
// What a session is shown is sent to that account's provider, so a card only ever concerns the
// account the session itself is running as (or a harness found on the machine, which names nothing
// private). It never lists the user's other accounts, and never quotes a remembered preference:
// choosing which preferences to bring over is done in a terminal.
import { QUESTION_TOOL, askedBefore, noteAsked } from './review.js';
import { currentSlot } from './accounts.js';

const DAY = 24 * 3600 * 1000;

/**
 * Text for the agent to put to the user, or '' when there is nothing to ask (or it was asked in the last day).
 * `cmd` is how to run harnessmem again; `format` is the hook format of the harness running the session.
 */
export function accountPrompt(ctx, format, cmd = 'harnessmem', { now = new Date(), oncePerDay = true } = {}) {
  const tool = QUESTION_TOOL[format];
  const here = currentSlot(ctx.accounts, format, ctx.env);
  const asked = oncePerDay ? askedBefore(ctx.root) : {};
  const key = (s) => `account:${s.key}`;
  const fresh = (s) => !(asked[key(s)] && now.getTime() - Date.parse(asked[key(s)]) < DAY);
  // A session that is itself undecided is only asked about itself.
  const items = here && here.state === 'pending'
    ? [here].filter(fresh)
    : (here && here.state === 'ignored' ? [] : ctx.accounts.pending.filter((s) => s.kind === 'single').filter(fresh).slice(0, 2));
  if (!items.length) return '';
  if (oncePerDay) noteAsked(ctx.root, asked, items.map(key), now);
  const how = `put each to the user in your harness's own question prompt${tool ? ` (here that is the \`${tool}\` tool)` : ' (the tool that shows the user a multiple-choice question)'}`;
  const out = [];
  for (const s of items) {
    if (s.kind === 'single') {
      out.push(
        `harnessmem: ${s.label} was found on this machine for the first time, and has not been given any of the user's saved preferences.`,
        `At a natural pause, ${how}: whether ${s.label} should get them. Do not paste or summarize this notice in the chat, and do not choose for the user.`,
        `  Yes, share everything with it: ${cmd} account share ${s.key}`,
        `  No, leave it alone: ${cmd} account ignore ${s.key}`,
        '  Not now: run nothing; this is asked again tomorrow.',
      );
    } else {
      const app = s.harness === 'codex' ? 'Codex' : 'Claude Code';
      const lead = s.reason === 'changed'
        ? `a different account is now signed in to this ${app} than the one harnessmem was set up for`
        : `this ${app} account is new to harnessmem`;
      out.push(
        `harnessmem: ${lead}, so none of the user's saved preferences have been applied to it, and nothing from it is being collected, until they say how it should be treated.`,
        `At a natural pause, ${how}: one question, "How should this account be treated?", with the choices below. Do not paste or summarize this notice in the chat. Do not choose for the user, and do not read their stored memories to decide.`,
        `  Keep it separate (right for a work or other organisation's account: it starts empty and only learns from itself): ${cmd} account separate ${s.key}`,
        `  Same person, same preferences (share everything with it): ${cmd} account share ${s.key}`,
        `  Bring over only some preferences: the user chooses these in a terminal, so none of their personal preferences are shown in this conversation. Tell them to run \`harnessmem account bring ${s.key}\`; run nothing yourself.`,
        '  Not now: run nothing; this is asked again tomorrow.',
      );
    }
    out.push('');
  }
  return out.join('\n').trim();
}
