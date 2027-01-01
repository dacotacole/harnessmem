// This project's settings (`harnessmem project`), its notes branch (`cloud`), and the store's git remote (`remote`).
import fs from 'node:fs';
import path from 'node:path';
import { isAgentsOwn } from './store.js';
import { context, syncAll, display } from './sync.js';
import { originUrl } from './adapters.js';
import { updateConfig, writesProject } from './config.js';
import * as git from './git.js';
import { cloudBranch, isPointerBlock, pointer, repoVisibility, codeBranch, notesBranchState } from './cloud.js';
import { applyBlock, START, END } from './parse.js';
import { writeFileAtomic } from './disk.js';
import { dim, yellow, plural, shownText, findEntry, settingsWritable } from './cli-common.js';
import { printSync, resync } from './cli-output.js';

/** `harnessmem project`. */
export function project(ctx, flags, rest, opts) {
  const scope = ctx.scopes.find((x) => x.name === 'project');
  if (!scope) throw new Error('not inside a project (no git repository or agent files here)');
  const name = path.basename(ctx.project);
  const setting = () => ({ ...((ctx.config.projects || {})[scope.key] || {}) });
  const set = (change) => updateConfig(ctx.root, (cfg) => { cfg.projects = { ...(cfg.projects || {}), [scope.key]: { ...setting(), ...change } }; });
  const switching = ['on', 'off'].includes(rest[1]) || (['sync', 'cloud'].includes(rest[1]) && ['on', 'off'].includes(rest[2]));
  if (switching) settingsWritable(ctx);
  if (switching && opts.dryRun) {
    const on = (rest[1] === 'on' || rest[2] === 'on');
    const what = rest[1] === 'sync' ? `notes about ${name} ${on ? 'travel to your other machines' : 'stay on this machine'}`
      : rest[1] === 'cloud' ? `${on ? 'publish' : 'stop publishing'} ${name}'s private notes ${on ? 'to' : 'on'} the \`${cloudBranch(ctx.config)}\` branch of its repository${on ? ', and sync' : ''}`
        : `${on ? 'let harnessmem write into' : 'only read'} ${name}'s committed guidance files`;
    console.log(`Would ${rest[1] === 'cloud' ? what : `set: ${what}`}.\n${dim('Dry run: nothing was saved or written.')}`);
    return 0;
  }
  if (rest[1] === 'on' || rest[1] === 'off') {
    set({ write: rest[1] === 'on' });
    console.log(rest[1] === 'on'
      ? `harnessmem may now write its block into ${name}'s committed guidance files (AGENTS.md, CLAUDE.md and so on). Run \`harnessmem --dry-run\` to see what it would add.`
      : `harnessmem will read ${name}'s committed guidance files but not write to them. Blocks it already wrote stay until you remove them.`);
  } else if (rest[1] === 'sync' && (rest[2] === 'on' || rest[2] === 'off')) {
    // Without a remote, a project is known by its folder's path, user name included, and no other machine's checkout matches it.
    if (rest[2] === 'on' && !originUrl(ctx.project)) throw new Error(`${name} has no \`origin\` remote, so its notes cannot travel: another machine recognises a project by its remote's address, and this one would only carry its folder's path (with your user name in it). Add an origin remote, then run this again.`);
    set({ sync: rest[2] === 'on' });
    ctx.config.projects = { ...(ctx.config.projects || {}), [scope.key]: { ...setting(), sync: rest[2] === 'on' } };
    console.log(rest[2] === 'on'
      ? `Notes about ${name} will now travel to your other machines through the store's git remote.`
      : `Notes about ${name} will stay on this machine. Your other machines keep the copies they have; what was already pushed remains in the remote's history.`);
    if (git.remoteUrl(ctx.root)) printSync(ctx, syncAll(ctx, opts), { ...opts, quiet: true });
    else console.log(dim('No remote is set yet: `harnessmem remote <git-url>`.'));
  } else if (rest[1] === 'cloud' && (rest[2] === 'on' || rest[2] === 'off')) {
    const on = rest[2] === 'on';
    const branch = cloudBranch(ctx.config);
    // The owner's general preferences go to cloud sessions only when asked for, and never onto a public repository.
    let prefs = on && !!flags['with-preferences'];
    let visibility = 'unknown';
    if (prefs) {
      visibility = repoVisibility(ctx.project);
      // A repository that cannot be told apart from a public one is treated as public.
      if (visibility !== 'private' && !flags['even-if-public']) {
        prefs = false;
        console.log(yellow(visibility === 'public'
          ? `${name}'s repository can be read by anyone, so your general preferences will not be published to it. Project notes still are. (--even-if-public overrides this.)`
          : `harnessmem could not tell whether ${name}'s repository is private, so it treats it as public: your general preferences will not be published to it. Project notes still are. (--even-if-public overrides this.)`));
      }
    }
    // The owner chose to publish them whatever the repository is: later syncs do not hold them back.
    const override = prefs && visibility !== 'private';
    set({ cloud: on, ...(on ? { cloud_preferences: prefs, cloud_preferences_public: override } : {}) });
    ctx.config.projects = { ...(ctx.config.projects || {}), [scope.key]: { ...setting(), cloud: on, cloud_preferences: prefs, cloud_preferences_public: override } };
    if (on) {
      const remote = !!originUrl(ctx.project);
      if (!remote) console.log(`Cloud notes are switched on for ${name}, but it has no \`origin\` remote, so there is nowhere to publish them yet. They are published by the first sync after it has one.`);
      else if (prefs) {
        console.log(`Your general preferences go with the notes${visibility === 'private' ? ' (the repository is not publicly readable)' : visibility === 'unknown' ? yellow(' (harnessmem could not tell whether the repository is public: you asked for them anyway)') : yellow(' (it is public: you asked for that)')}.`);
      } else if (!flags['with-preferences']) console.log(dim('Your general preferences are not included: add `--with-preferences` to give cloud sessions how you like to work, too. They are never sent to a repository that may be public.'));
      // What each guidance file says before and after, so the message describes what this run did.
      const guidance = scope.files.filter((f) => f.mode === 'block');
      const read = () => new Map(guidance.map((f) => [f.path, fs.existsSync(f.path) ? fs.readFileSync(f.path, 'utf8') : null]));
      const before = read();
      const report = syncAll(ctx, opts);
      printSync(ctx, report, opts);
      const after = read();
      const cloud = (report.find((r) => r.scope === 'project') || {}).cloud || {};
      if (remote) {
        if (cloud.live) console.log(`\nPrivate notes about ${name} are on the \`${branch}\` branch of its repository, where cloud sessions can read them. ${dim('Anyone with access to the repository can read that branch. Keep a note off it with `harnessmem cloud hide <id>`.')}`);
        else if (opts.offline) console.log(`\nNothing was published, since this run was offline: the next \`harnessmem sync\` publishes the notes to the \`${branch}\` branch.`);
        else console.log(`\nNothing was published to the \`${branch}\` branch: see above.`);
      }
      const pointing = guidance.filter((f) => after.get(f.path) && after.get(f.path).includes(pointer(branch)));
      const added = pointing.filter((f) => after.get(f.path) !== before.get(f.path));
      if (added.length) console.log(`The pointer line was added to ${added.map((f) => display(ctx, f.path)).join(' and ')} (inside the harnessmem block). Commit that change the way you normally do, so cloud sessions see it.`);
      else if (pointing.length) console.log(`${pointing.map((f) => display(ctx, f.path)).join(' and ')} already ${pointing.length === 1 ? 'carries' : 'carry'} the pointer line; once it is committed, cloud sessions see it.`);
      else if (remote && !guidance.some((f) => after.get(f.path) !== null) && !codeBranch(ctx.project, branch)) {
        console.log(yellow(`${name} has no AGENTS.md or CLAUDE.md, so no pointer was written and cloud sessions will not know the notes exist. Create one (a line about the project is enough), then run \`harnessmem sync\`: the pointer goes into it. Commit it as usual.`));
      }
    } else {
      // Take the pointer back out of guidance files that hold nothing else of harnessmem's.
      for (const f of scope.files.filter((f) => f.mode === 'block' && fs.existsSync(f.path))) {
        const text = fs.readFileSync(f.path, 'utf8');
        const a = text.indexOf(START), b = text.indexOf(END, a);
        if (a === -1 || b === -1 || !isPointerBlock(text.slice(a, b))) continue;
        const write = writesProject(ctx.config, scope.key);
        if (!write) { writeFileAtomic(f.path, applyBlock(text, ''), { within: f.path.startsWith(ctx.project + path.sep) ? ctx.project : null }); console.log(`Removed the pointer from ${display(ctx, f.path)}.`); }
      }
      if (writesProject(ctx.config, scope.key)) printSync(ctx, syncAll(ctx, opts), { ...opts, quiet: true });
      // Only a branch that was really published is worth deleting, and never one that holds code.
      const there = codeBranch(ctx.project, branch) ? 'no' : notesBranchState(ctx.project, branch, { offline: opts.offline });
      console.log(`Notes about ${name} are no longer published.${there === 'yes'
        ? ` The \`${branch}\` branch still exists on the remote; delete it with \`git push origin --delete ${branch}\` if you want it gone.`
        : there === 'unknown' ? ` If the \`${branch}\` branch was published, it stays on the remote until you delete it (\`git push origin --delete ${branch}\`).` : ''}`);
    }
  } else {
    const cur = setting();
    const write = writesProject(ctx.config, scope.key);
    // Without an origin remote a project is known by its folder's path, which never leaves this machine.
    const remote = !!originUrl(ctx.project);
    const travels = remote && (ctx.config.sync_projects || !!cur.sync);
    console.log(`${name}`);
    console.log(`  committed guidance files: ${write ? 'written' : 'read only'}   ${dim('harnessmem project on | off')}`);
    console.log(`  notes about this project: ${travels ? 'sync to your other machines' : `stay on this machine${remote ? '' : ' (it has no origin remote)'}`}   ${dim('harnessmem project sync on | off')}`);
    console.log(`  cloud sessions: ${cur.cloud ? `private notes published to the \`${cloudBranch(ctx.config)}\` branch${cur.cloud_preferences ? ', with your general preferences' : ', without your general preferences'}` : 'cannot see your private notes'}   ${dim('harnessmem project cloud on | off [--with-preferences]')}`);
  }
  return 0;
}

/** `harnessmem cloud hide` and `show`. */
export function cloud(ctx, rest, opts) {
  if (rest[1] !== 'hide' && rest[1] !== 'show') throw new Error('usage: harnessmem cloud hide <id> | show <id>   (to switch a project on: harnessmem project cloud on)');
  const { scope, store, entry } = findEntry(ctx, rest[2], opts.scope);
  if (opts.dryRun) { console.log(`Would ${rest[1] === 'hide' ? 'keep off' : 'allow on'} the notes branch: ${shownText(entry, 70)}\n${dim('Dry run: nothing was saved or written.')}`); return 0; }
  if (rest[1] === 'show' && isAgentsOwn(entry)) throw new Error(`${entry.id} comes from an agent's own memories, which are never published. To publish it, add it in words of your own: harnessmem add --project "..."`);
  entry.no_cloud = rest[1] === 'hide';
  store.save(entry);
  console.log(`${rest[1] === 'hide' ? 'Kept off' : 'Allowed on'} the notes branch: ${shownText(entry, 70)}`);
  resync(ctx, opts, scope);
  if (rest[1] === 'hide') console.log(dim('It is removed from the branch\'s current files; earlier versions remain in that branch\'s history.'));
  return 0;
}

/** `harnessmem remote`. */
export function remote(ctx, flags, rest, opts) {
  const url = rest[1];
  if (!url) {
    const current = git.remoteUrl(ctx.root);
    console.log(current ? `The store syncs with ${current}` : 'No remote set. Usage: harnessmem remote <git-url>  (use a PRIVATE repository)');
    return 0;
  }
  // Which notes may be pushed is decided by settings, so they must be readable before anything is sent.
  settingsWritable(ctx);
  if (opts.dryRun) {
    const current = git.remoteUrl(ctx.root);
    console.log(`Would connect the store at ${display(ctx, ctx.root)} to ${url}${current ? ` (in place of ${current})` : ''}, check what that repository holds, then sync with it.\n${dim('Dry run: nothing was saved, written or sent; the remote was not contacted.')}`);
    return 0;
  }
  // A repository that already holds something else is refused here, before anything is sent or taken.
  const why = git.connect(ctx.root, url, ctx.config, { offline: !!flags.offline }).unreachable;
  console.log(`The store at ${display(ctx, ctx.root)} now syncs with ${url}.`);
  if (why) {
    console.log(yellow(`That remote could not be reached from here (${why}). The address is saved; check it, and that this machine can sign in to it. Until then nothing leaves this machine.`));
    return 0;
  }
  console.log(dim('Keep that repository private: it holds everything your agents remember about you and your projects.'));
  // The store now has a remote: a machine that has not synced before is new to it, and waits to be asked.
  ctx = context({ cwd: ctx.project || process.cwd(), env: ctx.env });
  printSync(ctx, syncAll(ctx, opts), opts);
  if (ctx.accounts.pending.length) console.log(dim(`\n${plural(ctx.accounts.pending.length, 'account or harness is', 'accounts and harnesses are')} waiting for you to decide what it shares: harnessmem accounts`));
  return 0;
}
