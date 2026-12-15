// The command line: read the arguments, then hand the command to the module (src/cli-*.js) that runs it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { context, display } from './sync.js';
import { sessionSpace } from './accounts.js';
import { installT3, uninstallT3, settingsFile } from './t3.js';
import { keptBin, running } from './hooks.js';
import { failureReason } from './disk.js';
import { watchHints } from './firstrun.js';
import { HELP } from './cli-help.js';
import { COMMANDS, nearest, parseArgs, syncOpts, refuseDryRun } from './cli-args.js';
import { dim, yellow, sessionView, configProblem } from './cli-common.js';
import { status, brief } from './cli-output.js';
import { sync } from './cli-sync.js';
import { list, add, settle, pin, onDemand } from './cli-memories.js';
import { review, tidy } from './cli-review.js';
import { project, remote, cloud } from './cli-project.js';
import { accounts, account } from './cli-accounts.js';
import { hooks } from './cli-hooks.js';
import { hookEntry } from './cli-hook.js';
import { uninstallCommand } from './cli-uninstall.js';

export async function main(argv) {
  const { flags, rest, errors } = parseArgs(argv);
  const cmd = rest[0] || 'sync';
  // A hook's command line was written by harnessmem itself, and a session must start whatever it says.
  if (cmd === 'hook') return hookEntry(rest[1] || 'start', flags.format || 'claude');
  // Started through npx, the hints below name a command that is not installed (the MCP server's output is its protocol).
  const done = cmd === 'mcp' && !rest[1] ? null : watchHints();
  try {
    const code = await dispatch(cmd, flags, rest, errors);
    if (done) done();
    return code;
  } catch (err) {
    if (done) done(err);
    throw err;
  }
}

async function dispatch(cmd, flags, rest, errors) {
  if (errors.length) throw new Error(errors.join('\n'));
  if (flags.help || cmd === 'help') { console.log(HELP); return 0; }
  if (flags.version || cmd === 'version') {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
    console.log(pkg.version);
    return 0;
  }
  if (!COMMANDS.includes(cmd)) {
    const near = nearest(cmd, COMMANDS.filter((c) => c !== 'hook'));
    throw new Error(`unknown command "${cmd}".${near ? ` Did you mean \`harnessmem ${near}\`?` : ''} \`harnessmem --help\` lists every command.`);
  }
  const opts = syncOpts(flags);
  refuseDryRun(cmd, rest, flags);
  const ctx = context({});
  const problem = configProblem(ctx);
  if (problem) console.error(yellow(problem));
  try {
    return await run(cmd, ctx, flags, rest, opts);
  } catch (err) { throw storeTrouble(ctx, err); }
}

// Every command in COMMANDS has its case here. An unknown one never gets this far: dispatch refuses it, with a
// suggestion, before the store is read.
async function run(cmd, ctx, flags, rest, opts) {
  ctx.view = sessionView(ctx, flags);

  switch (cmd) {
    case 'sync': return sync(ctx, flags, opts, main);
    case 'status': return status(ctx, opts);
    case 'list': return list(ctx, flags, opts);
    case 'add': return add(ctx, flags, rest, opts);
    case 'forget': case 'keep': case 'approve': case 'keep-both': case 'rewrite': case 'only-here': case 'later': return settle(cmd, ctx, flags, rest, opts);
    case 'cloud': return cloud(ctx, rest, opts);
    case 'pin': case 'unpin': return pin(cmd, ctx, rest, opts);
    case 'on-demand': case 'load': return onDemand(cmd, ctx, flags, rest, opts);
    case 'tidy': return tidy(ctx, flags, opts);
    case 'review': return review(ctx, flags, opts);
    case 'brief': return brief(ctx, flags, opts);
    case 'project': return project(ctx, flags, rest, opts);
    case 'remote': return remote(ctx, flags, rest, opts);
    case 'accounts': return accounts(ctx, opts);
    case 'account': return account(ctx, flags, rest, opts);
    case 'hooks': return hooks(ctx, rest, opts);
    case 'uninstall': return uninstallCommand(ctx, flags);
    case 'mcp': {
      if (rest[1] === 'install' || rest[1] === 'uninstall') {
        if (rest[2] !== 't3') throw new Error('usage: harnessmem mcp install t3 | uninstall t3   (other harnesses: add `harnessmem mcp` as an MCP server in their own settings)');
        if (opts.dryRun) {
          console.log(`Would ${rest[1] === 'install' ? 'add harnessmem to' : 'remove harnessmem from'} T3 Code's MCP servers (${display(ctx, settingsFile(ctx.home, ctx.env))}).\n${dim('Dry run: nothing was saved or written.')}`);
          return 0;
        }
        if (rest[1] === 'install') {
          // Run through npx, T3 Code starts a copy kept on this machine, as the hooks do: npm may clear its cache.
          let bin = running();
          console.log(installT3(ctx.home, ctx.env, { bin: () => { try { bin = keptBin(ctx.root); } catch { /* the one running */ } return bin; } }));
          if (bin !== running()) console.log(dim(`T3 Code runs a copy of this harnessmem kept in ${display(ctx, path.join(ctx.root, 'local', 'app'))}, so it keeps working when npm clears its cache.`));
        } else { const file = uninstallT3(ctx.home, ctx.env); console.log(file ? `Removed harnessmem from T3 Code's MCP servers (${file}).` : 'harnessmem is not in T3 Code\'s MCP servers.'); }
        return 0;
      }
      // An agent signed in to one account only reaches that account's memories.
      ctx.space = sessionSpace(ctx.accounts, ctx.env);
      const { serve } = await import('./mcp.js');
      await serve(ctx);
      return 0;
    }
  }
}

/** The store folder could not be made or written: say which folder, and why, instead of the system's error. */
function storeTrouble(ctx, err) {
  const codes = ['ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOTDIR'];
  if (!err || !codes.includes(err.code) || typeof err.path !== 'string' || !(err.path === ctx.root || err.path.startsWith(ctx.root + path.sep))) return err;
  let dir = ctx.root;
  while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
  const shown = dir === ctx.home ? '~' : display(ctx, dir);
  let why = failureReason(err);
  try {
    if (!fs.statSync(dir).isDirectory()) why = `${shown} is a file, not a folder`;
    else fs.accessSync(dir, fs.constants.W_OK);
  } catch (e) { why = `${shown}: ${failureReason(e)}`; }
  return new Error(`the store folder ${display(ctx, ctx.root)} cannot be ${fs.existsSync(ctx.root) ? 'written to' : 'created'} (${why}). Nothing was saved. Set HARNESSMEM_STORE to a folder harnessmem can write to.`);
}
