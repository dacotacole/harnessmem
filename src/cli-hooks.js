// `harnessmem hooks`: installing, removing, checking and showing the session hooks.
import fs from 'node:fs';
import path from 'node:path';
import { display } from './sync.js';
import { settingsFile } from './t3.js';
import { readLocal } from './config.js';
import { installHooks, uninstallHooks, uninstallPlan, checkHooks, hookCommand, canInstall, hookStatus, readHookLog, pruneCopies, hookFiles, HOOK_HARNESSES } from './hooks.js';
import { declineHooks } from './firstrun.js';
import { hookNames } from './cli-args.js';
import { dim, green, yellow, oneLine, hookDirs } from './cli-common.js';

/** Does a hook command run a copy of harnessmem kept in the store for npx installs (see hookCommand)? */
const keptCopy = (cmd) => /[\\/]local[\\/]app[\\/][^\\/]+[\\/]bin[\\/]harnessmem\.js/.test(cmd);

/** Once the hooks run this version's kept copy, the copies of other versions that nothing runs any more go. */
export function pruneKept(ctx, cmd) {
  if (!keptCopy(cmd)) return;
  try { pruneCopies(ctx.root, [...hookFiles(ctx.home, hookDirs(ctx, true)), settingsFile(ctx.home, ctx.env)]); } catch { /* left for next time */ }
}

/** `harnessmem hooks`. */
export function hooks(ctx, rest, opts) {
  if (rest[1] === 'install') {
    const names = hookNames(rest.slice(2));
    if (opts.dryRun) {
      // What installHooks would touch: the named harnesses, or every one found, and each other account's folder.
      const found = hookStatus(ctx.home, hookDirs(ctx)).filter((h) => !names.length || names.includes(h.harness));
      const named = names.filter((n) => !found.some((h) => h.harness === n && !h.dir));
      if (!found.length && !named.length) console.log(`None of ${HOOK_HARNESSES.join(', ')} were found on this machine, so nothing would be installed.`);
      const claude = hookStatus(ctx.home).some((h) => h.harness === 'claude-code' && (h.installed || (found.some((x) => x.harness === 'claude-code') && canInstall(h.harness, h.where))));
      for (const h of found) console.log(h.runsClaudes && claude ? `${h.label} runs Claude Code's hook, so it would get none of its own` : `Would ${h.installed ? 'refresh' : 'install'} ${h.label}'s session hook ${dim(`(${display(ctx, h.where)})`)}`);
      for (const n of named) console.log(`Would not install the ${n} session hook: it is not on this machine`);
      console.log(dim('Dry run: nothing was saved or written.'));
      return 0;
    }
    const cmd = hookCommand(ctx.root);
    const results = installHooks(ctx.home, names, cmd, hookDirs(ctx));
    if (!results.length) console.log(`None of ${HOOK_HARNESSES.join(', ')} were found on this machine.`);
    for (const r of results) {
      if (r.covered) console.log(`${green('✓')} ${r.label} runs Claude Code's hook, so it needs none of its own`);
      else if (r.skipped) console.log(`${yellow('!')} ${r.label}: not installed, because ${r.skipped}.`);
      else console.log(`${green('✓')} ${r.label} will sync when a session starts${r.harness === 'antigravity' ? '' : ' and ends'} ${dim(`(${display(ctx, r.file)})`)}${r.note ? `\n  ${r.note}` : ''}${ctx.accounts.pending.some((a) => a.key === r.key) ? `\n  ${dim('This account is undecided: its first session will ask how it should be treated.')}` : ''}`);
    }
    // Run through npx, the hooks run a copy of this version kept on this machine (see hookCommand).
    const copy = keptCopy(cmd);
    if (copy) pruneKept(ctx, cmd);
    if (copy && results.some((r) => !r.skipped)) console.log(dim(`The hooks run a copy of this harnessmem kept in ${display(ctx, path.join(ctx.root, 'local', 'app'))}, so a session start does not wait on npm, works offline, and stays on this version until you install the hooks again.`));
    // A settings file left alone because it could not be read needs a person to look at it.
    if (results.some((r) => r.unreadable)) return 1;
  } else if (rest[1] === 'uninstall') {
    if (opts.dryRun) {
      // The same decision the real uninstall makes, file by file, and said the way it says it.
      const plan = uninstallPlan(ctx.home, hookDirs(ctx, true));
      if (!plan.length) console.log('No hooks are installed.');
      for (const r of plan) {
        if (r.error) console.log(`${yellow('!')} ${display(ctx, r.file)}: would not be changed, because ${r.error}.`);
        else console.log(`Would remove harnessmem's hooks from ${display(ctx, r.file)}${r.deleted ? ', and the file, which harnessmem had created and which would hold nothing else' : ''}.`);
      }
      console.log(dim('Dry run: nothing was saved or written.'));
      return 0;
    }
    const removed = uninstallHooks(ctx.home, hookDirs(ctx, true));
    // Taking the hooks out is an answer too: they are not suggested again.
    try { if (!readLocal(ctx.root, 'asked').hooks_offer && fs.existsSync(ctx.root)) declineHooks(ctx.root); } catch { /* suggested again, at most daily */ }
    if (!removed.length) console.log('No hooks were installed.');
    for (const r of removed) {
      if (r.error) console.log(`${yellow('!')} ${display(ctx, r.file)}: not changed, because ${r.error}. Fix the file, then run this again.`);
      else console.log(`Removed harnessmem's hooks from ${display(ctx, r.file)}${r.deleted ? ', and the file, which harnessmem had created and which held nothing else' : ''}.`);
    }
    if (removed.some((r) => r.error)) return 1;
  } else if (rest[1] === 'decline') {
    // The user said no to session hooks (asked by an agent): recorded as the terminal question records it.
    if (opts.dryRun) {
      console.log('Would note that the user does not want session hooks, so that harnessmem stops suggesting them.');
      console.log(dim('Dry run: nothing was saved or written.'));
      return 0;
    }
    declineHooks(ctx.root);
    console.log('Noted: harnessmem will not suggest session hooks again on this machine. `harnessmem hooks install` sets them up if the user changes their mind.');
  } else if (rest[1] === 'status') {
    // "Installed" only means the config file is written. Whether the harness runs it shows in the log:
    // a run started by the harness itself is handed session details on stdin; one typed by hand is not.
    const all = readHookLog(ctx.root, 200);
    for (const h of hookStatus(ctx.home, hookDirs(ctx))) {
      const last = [...all].reverse().find((l) => l.format === h.format && l.event === 'start' && !l.check && (l.stdin_keys || []).length &&
        (h.dir ? l.account === h.key : !l.account || l.account === h.key));
      const ran = last ? green(`last started by ${h.label} at ${last.at.replace('T', ' ').slice(0, 16)} UTC`) : yellow(`never run by ${h.label} itself yet`);
      console.log(`${h.installed ? (last && !h.broken ? green('✓') : yellow('?')) : yellow('!')} ${h.label}: ${h.installed ? `hook installed${h.declared ? ` in ${display(ctx, h.where)}` : ''}, ${ran}` : 'not installed'}`);
      if (h.broken) console.log(yellow(`  It points at ${h.broken}, which no longer exists, so it does nothing. Run \`harnessmem hooks install\` to repair it.`));
    }
    const unseenHooks = hookStatus(ctx.home, hookDirs(ctx)).filter((h) => h.installed && !all.some((l) => l.format === h.format && l.event === 'start' && !l.check && (l.stdin_keys || []).length));
    if (unseenHooks.length) console.log(dim(`\nA hook is only proven when the app itself runs it. Start a new session in ${unseenHooks.map((h) => h.label).join(' and ')}, then run this again. \`harnessmem hooks check\` shows meanwhile that each entry works.`));
    const log = readHookLog(ctx.root);
    if (!log.length) console.log(dim('\nNo hook has run yet on this machine.'));
    else {
      console.log('\nMost recent hook runs (times in UTC):');
      // Each run's folder in full (not "." for the one this is run from), and a check marked as one.
      const folder = (p) => display({ ...ctx, project: null }, p);
      for (const l of log) {
        const what = l.error ? yellow(`error: ${l.error}`)
          : l.event === 'start' && l.format === 'grok' ? 'synced (this app gives a session nothing a hook prints)'
          : l.event === 'start' ? (l.project ? `${l.notes} notes, ${l.output_chars} characters passed` : yellow('no project found, so nothing about a project was passed'))
            : l.event === 'end-run' ? (l.remote ? yellow(`synced, but: ${oneLine(l.remote, 90)}`) : 'synced')
              : 'sync started in the background';
        console.log(`  ${l.at.replace('T', ' ').slice(0, 19)}  ${l.event.padEnd(7)} ${String(l.format).padEnd(11)} ${l.project ? folder(l.project) : dim(folder(l.cwd))}  ${what}${l.check ? dim(' (hooks check)') : ''}${l.fetch_skipped ? dim(' (remote skipped: it hung recently)') : ''}`);
        if (l.event === 'start' && !l.project) console.log(dim(`      it was handed: ${(l.stdin_keys || []).join(', ') || 'nothing'}`));
      }
    }
  } else if (rest[1] === 'check') {
    const results = checkHooks(ctx.home, hookDirs(ctx), { cwd: ctx.project || process.cwd() });
    if (!results.length) console.log('No hook is installed: harnessmem hooks install');
    for (const r of results) {
      if (!r.ran) console.log(`${r.ok === false ? yellow('✗') : yellow('?')} ${r.label}: ${r.problem}`);
      else if (r.ok) console.log(`${green('✓')} ${r.label}: the hook ran in a plain environment in ${(r.ms / 1000).toFixed(1)}s and ${r.output ? `handed over ${r.output.length} characters` : 'had nothing to add'}`);
      else console.log(`${yellow('✗')} ${r.label}: ${r.problem}`);
    }
    if (results.length) console.log(dim('\nThis runs each hook command as written, with a session-start payload, and does a normal quick sync. Whether the app itself runs it shows in `harnessmem hooks status`, from sessions it started.'));
    if (results.some((r) => r.ok === false)) return 1;
  } else {
    throw new Error(`usage: harnessmem hooks install [${HOOK_HARNESSES.join('|')}] | uninstall | status | check | decline`);
  }
  return 0;
}
