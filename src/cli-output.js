// What a sync, `status` and `brief` print.
import fs from 'node:fs';
import path from 'node:path';
import { syncAll, display, projectTravels, forgottenElsewhere } from './sync.js';
import { Store, isAgentsOwn } from './store.js';
import { HARNESSES } from './adapters.js';
import { MAIN, foundApps } from './accounts.js';
import { heldWhy, origin } from './review.js';
import { checkupItems, checkupState, checkupCounts, modelChanges, tidyNotice } from './tidy.js';
import { readOnlyAt, shownSource } from './source.js';
import * as git from './git.js';
import { hookStatus, readHookLog } from './hooks.js';
import { unseen, BRIEF, BRIEF_NAMES, briefFormat } from './brief.js';
import { startText } from './start.js';
import { hooksOffer } from './firstrun.js';
import { hooklessWhy } from './cli-args.js';
import { bold, dim, green, yellow, cyan, oneLine, plural, unloaded, title, hookDirs, showsHeld, shownText, pendingHere, inView, undecidedHere, noAgents, noAgentsLine } from './cli-common.js';

/**
 * A sync's reports as this session may hear them. In a separate account's, what was done for your other accounts is theirs
 * to hear about, not this one's; and so is what an agent of theirs wrote for itself about the project (see storeFor).
 */
function reportFor(ctx, all) {
  if (!ctx.view) return all;
  const mine = (e) => !isAgentsOwn(e);
  return all.filter((r) => inView(ctx, r.scope, r.space)).map((r) => {
    if (r.scope !== 'project') return r;
    r.store.hidden = isAgentsOwn;
    const flagged = r.flagged.filter((e) => mine(e) && !(e.flag_with && isAgentsOwn(r.store.entries.get(e.flag_with) || {})));
    return { ...r, ...r.apart, imported: r.imported.filter(mine), quarantined: r.quarantined.filter(mine), retired: (r.retired || []).filter(mine), kept: (r.kept || []).filter((k) => mine(k.entry)), flagged };
  });
}

export function printSync(ctx, all, { dryRun, quiet = false }) {
  const reports = reportFor(ctx, all);
  reports.notes = all.notes;
  const out = [];
  const notes = []; // warnings: always shown
  const hints = []; // reminders: shown when something changed, never on a run that did nothing
  // Output that is not going to a terminal may be going to an agent, which must not read held text.
  const person = showsHeld();
  for (const r of reports) {
    const lines = [];
    const bySource = new Map();
    for (const e of r.imported) bySource.set(e.source, (bySource.get(e.source) || 0) + 1);
    if (!quiet) {
      for (const [h, n] of bySource) {
        lines.push(`  ${green('+')} ${n} new from ${HARNESSES[h] || h}`);
        // A dry run saves nothing, so show what was found: this is the only chance to see it before it is shared.
        if (dryRun) for (const e of r.imported.filter((e) => e.source === h)) lines.push(`      ${dim(e.id)}  ${oneLine(e.text, 96)}${e.personal ? dim('  (personal)') : ''}`);
      }
    }
    if (r.retired && r.retired.length && !quiet) lines.push(`  ${dim('-')} ${r.retired.length} withdrawn ${dim('(edited or removed in the file ' + (r.retired.length === 1 ? 'it' : 'they') + ' came from)')}`);
    if (r.kept && r.kept.length && !quiet) {
      const gone = new Map();
      for (const { entry, dir } of r.kept) gone.set(entry.source, { n: (gone.get(entry.source) || { n: 0 }).n + 1, dir });
      for (const [h, { n, dir }] of gone) lines.push(`  ${green('✓')} ${n} kept from ${HARNESSES[h] || h} ${dim(`(${goneFolder(ctx, dir)} was deleted; your other agents still have ${n === 1 ? 'it' : 'them'})`)}`);
    }
    if (r.moved && r.moved.length) lines.push(`  ${dim('→')} ${plural(r.moved.length, 'note')} Claude Code kept about you moved from this project to your general preferences`);
    for (const e of r.quarantined) {
      lines.push(`  ${yellow('!')} held for review ${dim(e.id)} (${heldWhy(e)})${person ? `: ${oneLine(e.text, 60)}` : ''}`);
    }
    // The value is gone from what harnessmem stores and shares, but not from the file it was read from.
    const secrets = new Map();
    for (const e of [...r.imported, ...r.quarantined].filter((x) => (x.flags || []).includes('secret') && x.source_file)) { const file = shownSource(ctx, e.source_file); secrets.set(file, [...(secrets.get(file) || []), e.id]); }
    for (const [file, ids] of secrets) {
      notes.push(`  ${yellow('!')} ${ids.length === 1 ? 'a credential was' : 'credentials were'} removed from ${ids.join(', ')} before ${ids.length === 1 ? 'it was' : 'they were'} stored, but ${file} still contains ${ids.length === 1 ? 'it' : 'them'}: move ${ids.length === 1 ? 'it' : 'them'} out of that file (to an environment variable or a password manager)`);
    }
    const seen = new Set();
    for (const e of r.flagged) {
      if (seen.has(e.id) || e.status !== 'flagged') continue;
      seen.add(e.id).add(e.flag_with);
      lines.push(e.flag === 'conflict'
        ? `  ${yellow('!')} conflict held for review (${e.flag_note}): ${dim(e.id)} and ${dim(e.flag_with)}`
        : `  ${yellow('!')} held for review ${dim(e.id)}: \`${e.flag_note}\` was not found`);
    }
    for (const w of r.writes.filter((w) => w.changed)) {
      const verb = dryRun ? (w.created ? 'would create' : 'would update') : w.created ? 'created' : 'updated';
      const detail = `${w.pointer ? 'pointer to the notes branch' : w.count ? `${w.count} shared` : r.review ? 'review notice only' : 'notice removed'}${unloaded(w)}${namesFile(w.file) ? '' : `, ${HARNESSES[w.file.harness]}`}`;
      lines.push(`  ${cyan('→')} ${verb} ${display(ctx, w.file.path)} ${dim(`(${detail})`)}`);
    }
    if (r.scope === 'project' && !quiet) {
      // What was learned in one harness and cannot go into another's files still reaches it when a session starts.
      const hooks = hookStatus(ctx.home, hookDirs(ctx)).map((h) => ({ ...h, n: unseen(reports, h.format).length })).filter((h) => h.n);
      const on = hooks.filter((h) => h.installed);
      const off = hooks.filter((h) => !h.installed);
      if (on.length) hints.push(`  ${green('✓')} private notes passed on at session start: ${on.map((h) => `${h.label} ${h.n}`).join(', ')} ${dim('(see them: harnessmem brief --for ' + on[0].format + ')')}`);
      if (off.length) hints.push(`  ${yellow('!')} ${off.map((h) => `${h.label} (${h.n})`).join(', ')} would be given your other agents' private notes about this project, once you run ${bold('harnessmem hooks install')}`);
    }
    if (r.cloud) {
      if (r.cloud.changed) lines.push(`  ${cyan('→')} ${dryRun ? 'would publish' : 'published'} ${plural(r.cloud.published, 'note')} to the \`${r.cloud.branch}\` branch ${dim('(for cloud sessions)')}`);
      else if (!quiet && !dryRun && r.cloud.live && !r.cloud.warnings.length) hints.push(`  ${green('✓')} ${plural(r.cloud.published, 'note')} on the \`${r.cloud.branch}\` branch for cloud sessions`);
      for (const w of r.cloud.warnings) notes.push(`  ${yellow(w)}`);
    }
    if (r.scope === 'project' && !quiet && projectTravels(ctx) === false && r.store.byStatus('active').length) {
      // Without an origin remote, `project sync on` refuses: another machine could not tell it is the same project.
      const byPath = ctx.scopes.some((s) => s.name === 'project' && s.identity.startsWith('path:'));
      hints.push(`  ${dim(byPath
        ? 'Notes about this project stay on this machine: it has no `origin` remote, and your other machines recognise a project by its remote\'s address. Once it has one, `harnessmem project sync on` carries them there.'
        : 'Notes about this project stay on this machine. `harnessmem project sync on` carries them to your other machines.')}`);
    }
    for (const k of r.skipped || []) notes.push(`  ${yellow('!')} skipped ${display(ctx, k.file.path)}: ${k.error}`);
    if (r.store.broken && r.store.broken.size && !quiet) notes.push(`  ${yellow('!')} ${plural(r.store.broken.size, 'store file')} could not be read and ${r.store.broken.size === 1 ? 'was' : 'were'} left alone: ${[...r.store.broken].map((id) => `${id}.md`).join(', ')} in ${display(ctx, r.store.dir)}`);
    if (r.stale && r.stale.length && !quiet) {
      hints.push(`  ${dim(`${[...new Set(r.stale)].join(', ')}: out of date in this checkout, so read from the main branch instead.`)}`);
    }
    if (r.untouched.length && !quiet) {
      const there = [...new Set(r.untouched.filter((f) => fs.existsSync(f.path)).map((f) => display(ctx, f.path)))];
      const absent = [...new Set(r.untouched.map((f) => display(ctx, f.path)))];
      hints.push(`  ${dim(there.length
        ? `${there.join(', ')}: shared through this repository, so ${r.cloud ? 'only the pointer to the notes branch is written there' : 'left untouched'}. \`harnessmem project on\` lets harnessmem write ${r.cloud ? 'memories ' : ''}here.`
        : `${absent.join(', ')}: not created, since ${absent.length === 1 ? 'it' : 'they'} would be shared through this repository. \`harnessmem project on\` lets harnessmem create ${absent.length === 1 ? 'it' : 'them'}.`)}`);
    }
    if (r.withheld && (lines.length || !quiet)) {
      hints.push(`  ${dim(`${plural(r.withheld, 'personal memory', 'personal memories')} kept out of git-tracked files (use --share to include)`)}`);
    }
    if (lines.length) out.push(title(ctx, r.scope, r.space), ...lines);
  }
  const changed = out.length > 0;
  // Not "in sync" when the remote could not be reached: the lines below say so instead.
  if (!changed && !quiet && ctx.view && ctx.view.space === null) out.push(undecidedHere);
  else if (!changed && !quiet && noAgents(ctx)) out.push(noAgentsLine());
  else if (!changed && !quiet && !(reports.notes || []).length) out.push(dryRun ? 'Nothing would change.' : 'Everything is already in sync.');
  if (changed || dryRun) out.push(...hints);
  if (changed && dryRun && !quiet) notes.push(dim('Dry run: nothing was saved or written. Run without --dry-run to apply; `harnessmem forget <id>` afterwards drops a memory from every harness.'));
  // --only named a harness that is not on this machine: nothing was written for it, and that is said.
  const found = new Set(reports.flatMap((r) => r.onlyFound || []));
  for (const h of new Set(reports.flatMap((r) => r.onlyMissing || []))) {
    if (!found.has(h)) notes.push(`  ${yellow('!')} --only ${h}: ${HARNESSES[h] || h} is not on this machine, so nothing ${dryRun ? 'would be' : 'was'} written for it`);
  }
  out.push(...notes, ...(reports.notes || []).map((n) => yellow(n)));
  if (out.length) console.log(out.join('\n'));
  const waiting = reports.reduce((n, r) => n + (r.due || 0), 0);
  if (waiting && !quiet) console.log(`\n${plural(waiting, 'memory needs', 'memories need')} your review: run ${bold('harnessmem review')}.`);
}

/** An agent's folder that was deleted, as a person knows it: Claude Code's for a project has a long name that says little. */
const goneFolder = (ctx, dir) => (path.basename(path.dirname(dir)) === 'projects' ? 'its folder for this project' : display(ctx, dir));

/** Is a harness's name just the name of this file of its (AGENTS.md)? Then saying both says the same thing twice. */
const namesFile = (f) => HARNESSES[f.harness] === path.basename(f.path);

/** Sync one scope after a change, quietly. */
export const resync = (ctx, opts, scope) => printSync(ctx, syncAll(ctx, { ...opts, scope }), { ...opts, quiet: true });

/** The few things only the user can fix, each with the command that fixes it. Empty when all is well. */
function attention(ctx, reports) {
  const out = [];
  const held = reports.reduce((n, r) => n + (r.due || 0), 0);
  if (held) out.push(`${plural(held, 'decision is', 'decisions are')} waiting on you, and the memories involved are held back until then: harnessmem review`);
  for (const s of pendingHere(ctx)) out.push(`${s.label} (${display(ctx, s.dir)}) ${s.reason === 'changed' ? 'now has a different account signed in' : 'is new'}, so nothing is shared with it until you decide: harnessmem accounts`);
  const hooks = hookStatus(ctx.home, hookDirs(ctx));
  for (const h of hooks.filter((h) => h.broken)) out.push(`${h.label}'s hook points at ${h.broken}, which is gone: harnessmem hooks install`);
  for (const h of hooks.filter((h) => h.outdated)) out.push(`${h.label}'s hook was set up by an older harnessmem and may stop working: harnessmem hooks install`);
  const missing = hooks.filter((h) => !h.installed);
  if (missing.length) out.push(`${missing.map((h) => h.label).join(', ')}: no session hook, so syncing depends on you running it: harnessmem hooks install`);
  for (const w of forgottenElsewhere(ctx, reports)) {
    const said = `${w.entry.id} was forgotten on another machine, but it is still written in ${shownSource(ctx, w.file)} here, so ${HARNESSES[w.harness] || w.harness} still reads it`;
    // --clean leaves a file this repository commits alone while the project is read only: offer what will work there.
    out.push(readOnlyAt(ctx, w.file)
      ? `${said}. That file is committed to this repository, which harnessmem only reads: remove the line yourself and commit the change, or let harnessmem do it: harnessmem project on, then harnessmem forget ${w.entry.id} --clean`
      : `${said}: harnessmem forget ${w.entry.id} --clean`);
  }
  const behind = git.unpushed(ctx.root);
  if (behind) out.push(`${plural(behind, 'saved sync has', 'saved syncs have')} not reached the memory remote yet: harnessmem sync tries again, and says why if it cannot`);
  const log = readHookLog(ctx.root, 200);
  const last = log[log.length - 1];
  if (last && last.error) out.push(`the last session hook failed (${oneLine(last.error, 80)}): harnessmem hooks status`);
  const remote = [...log].reverse().find((l) => l.event !== 'end');
  if (remote && remote.remote) out.push(`${oneLine(remote.remote, 110)}`);
  for (const r of reports) if (r.store.broken && r.store.broken.size) out.push(`${plural(r.store.broken.size, 'store file')} in ${display(ctx, r.store.dir)} cannot be read: ${[...r.store.broken].map((id) => `${id}.md`).join(', ')}`);
  return out;
}

/** No session hook yet, and the output is going to an agent: it is told to ask the user (at most once a day). */
export function agentHooksOffer(ctx, opts) {
  const offer = hooksOffer(ctx, hookStatus(ctx.home, hookDirs(ctx)).filter((h) => !h.installed), display, opts);
  if (offer) console.log(`\n${offer}`);
}

export function printEntry(ctx, e) {
  const mark = e.status === 'active' ? (e.pinned ? green('*') : ' ') : e.status === 'forgotten' ? dim('x') : yellow('!');
  const tags = [e.personal && 'personal', e.pinned && 'pinned', e.on_demand && 'on demand', e.kind, e.status !== 'active' && e.status].filter(Boolean);
  console.log(`${mark} ${cyan(e.id)}  ${shownText(e)}\n            ${dim([origin(e, ctx), ...tags].join(', '))}`);
}

function accountState(ctx, s) {
  if (s.state === 'pending') return yellow(s.reason === 'changed' ? 'a different account is signed in: waiting for you' : 'new: waiting for you');
  if (s.state === 'ignored') return dim('left alone');
  if (s.space === MAIN) return s.kind === 'single' ? 'shares everything' : 'shares everything with your other accounts';
  const n = new Store(path.join(ctx.root, 'spaces', s.space)).byStatus('active').length;
  const travels = !!((ctx.config.spaces || {})[s.space] || {}).sync && !!git.remoteUrl(ctx.root);
  return `kept separate as "${s.space}" ${dim(`(${plural(n, 'memory', 'memories')}, ${travels ? 'synced to your other machines through the store\'s git remote' : 'kept on this machine'})`)}`;
}

/** Accounts are only worth a section once there is something to tell: another account, an undecided one, or an app that runs them. */
const accountsWorthShowing = (ctx) => ctx.accounts.slots.some((s) => (s.kind !== 'single' && !s.isDefault) || s.state !== 'accepted') ||
  ctx.accounts.spaces.length > 0 || foundApps(ctx.home, ctx.env).length > 0;

export function printAccounts(ctx) {
  console.log(bold('Accounts'));
  const slots = ctx.view ? [ctx.view.slot] : ctx.accounts.slots;
  for (const s of slots) {
    const mark = s.state === 'accepted' ? green('✓') : s.state === 'pending' ? yellow('!') : dim('-');
    const by = s.harness === 'claude-code' ? dim(s.fp ? '  (recognised by its sign-in)' : '  (recognised by its folder)') : '';
    console.log(`  ${mark} ${s.label.padEnd(30)} ${dim(display(ctx, s.dir)).padEnd(34)} ${accountState(ctx, s)}${by}`);
  }
  if (!slots.length) console.log(dim('  None of Claude Code, Codex or the other harnesses were found on this machine.'));
  for (const app of ctx.view ? [] : foundApps(ctx.home, ctx.env)) console.log(`  ${green('✓')} ${app.label.padEnd(30)} ${dim(app.note)}`);
  const open = pendingHere(ctx);
  if (open.length) console.log(`\n${plural(open.length, 'account is', 'accounts are')} waiting for you: nothing from your other accounts is applied to ${open.length === 1 ? 'it' : 'them'}, and nothing is read from ${open.length === 1 ? 'it' : 'them'}, until you decide.`);
}

/** `harnessmem status`. */
export function status(ctx, opts) {
  // Looking must not reach out to the network (or run anything a remote's settings name).
  const reports = reportFor(ctx, syncAll(ctx, { ...opts, dryRun: true, offline: true }));
  if (ctx.view && ctx.view.space === null) console.log(undecidedHere);
  for (const r of reports) {
    const scope = ctx.scopes.find((s) => s.name === r.scope && (s.space || MAIN) === r.space);
    console.log(title(ctx, r.scope, r.space));
    console.log(`  ${plural(r.store.byStatus('active').length, 'shared memory', 'shared memories')}` +
      (r.review ? `, ${yellow(`${r.review} held for review`)}` : '') +
      dim(`  (budget: ${ctx.config.budget_lines} lines per harness)`));
    for (const f of scope.files.filter((f) => f.mode !== 'read')) {
      const w = r.writes.find((w) => w.file === f);
      const present = fs.existsSync(f.path);
      if (!w && !present) continue;
      const load = w ? `${plural(w.lines, 'line')} loaded${unloaded(w)}` : '';
      const state = !w ? 'nothing to add, file left as it is' : w.changed ? yellow(`${load}, not yet synced`) : green(load);
      // AGENTS.md is a file several harnesses read, not one harness: its name is not said twice.
      console.log(`  ${(namesFile(f) ? 'Several agents' : HARNESSES[f.harness]).padEnd(26)} ${display(ctx, f.path).padEnd(40)} ${state}`);
    }
  }
  if (noAgents(ctx)) console.log(`\n${noAgentsLine()}`);
  if (ctx.view || accountsWorthShowing(ctx)) { console.log(''); printAccounts(ctx); }
  const url = git.remoteUrl(ctx.root);
  // The remote's address names your own repository, which a separate account's session has no need to see.
  const synced = ctx.view ? ', synced through its git remote' : `, synced with ${url}`;
  console.log(dim(`\nStore: ${display(ctx, ctx.root)}${url ? synced : ' (this machine only; `harnessmem remote <git-url>` to sync between machines)'}`));
  if (!ctx.project) console.log(dim('Not inside a project, so only your user-level memory is shown.'));
  const items = checkupItems(ctx, { reports, spaces: ctx.view ? new Set([ctx.view.space]) : null });
  const checkup = checkupState(ctx, items);
  const tidy = checkup.due ? '' : tidyNotice(modelChanges(ctx), items.filter((i) => i.kind === 'general').length);
  if (tidy) console.log(dim(tidy));
  // Said quietly, and only when the checkup's own line does not already count them.
  const confirm = checkup.due ? 0 : items.filter((i) => i.kind === 'unconfirmed').length;
  if (confirm) console.log(dim(`${confirm === 1 ? '1 memory has' : `${confirm} memories have`} gone a while without being confirmed as still true: harnessmem tidy`));
  const todo = attention(ctx, reports);
  if (checkup.due) todo.push(`the memory checkup is due (${checkup.reason}): ${checkupCounts(items)}: harnessmem tidy`);
  if (todo.length) console.log(`\n${bold('Needs attention')}\n${todo.map((l) => `  ${yellow('!')} ${l}`).join('\n')}`);
  if (!opts.dryRun && !showsHeld()) agentHooksOffer(ctx, opts);
  return 0;
}

/** `harnessmem brief`. */
export function brief(ctx, flags, opts) {
  if (!ctx.project) throw new Error('not inside a project (no git repository or agent files here)');
  const format = flags.for ? briefFormat(flags.for) : 'codex';
  if (!format) throw new Error(`${hooklessWhy(flags.for)}--for takes: ${BRIEF_NAMES.join(', ')}`);
  const { text, card, review, here } = startText(ctx, syncAll(ctx, { ...opts, dryRun: true }), format, { preview: true });
  console.log(dim(`What ${BRIEF[format].label} is told when a session starts in ${path.basename(ctx.project)}:\n`));
  if (text) console.log(text);
  else console.log(`Nothing: no other agent keeps private notes about this project that ${BRIEF[format].label} lacks, and nothing is waiting on you.`);
  if (here && here.state !== 'accepted') console.log(dim(`\nThis ${BRIEF[format].label} account is ${here.state === 'pending' ? 'undecided' : 'left alone'}, so nothing of yours is applied to it${card ? ' beyond the question above' : ''}.`));
  else if (review) console.log(dim('\nThe questions above are asked once a day at most, and only in a session; looking here marks nothing as asked.'));
  return 0;
}
