// `harnessmem uninstall`: take out everything harnessmem put into harness files.
import fs from 'node:fs';
import path from 'node:path';
import { context, display, hidePath } from './sync.js';
import { Store } from './store.js';
import { claudeFiles, codexAccountFile, singleFiles } from './adapters.js';
import { uninstallT3, settingsFile } from './t3.js';
import { readLocal } from './config.js';
import { applyBlock, idOf } from './parse.js';
import { uninstallHooks, uninstallPlan, pruneCopies, hookFiles } from './hooks.js';
import { spawnGit } from './run.js';
import { writeFileAtomic } from './disk.js';
import { dim, yellow, plural, hookDirs } from './cli-common.js';

/** The project folders Claude Code and Codex keep a record of (in .claude.json and config.toml), for every account folder. */
function agentProjects(ctx) {
  const found = [];
  const claude = [path.join(ctx.home, '.claude.json'), ...ctx.accounts.slots.filter((s) => s.harness === 'claude-code').map((s) => path.join(s.dir, '.claude.json'))];
  for (const file of claude) {
    try { found.push(...Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).projects || {})); } catch { /* not there, or not readable */ }
  }
  const codex = [path.join(ctx.home, '.codex'), ...ctx.accounts.slots.filter((s) => s.harness === 'codex').map((s) => s.dir)];
  for (const dir of codex) {
    try {
      const text = fs.readFileSync(path.join(dir, 'config.toml'), 'utf8');
      for (const m of text.matchAll(/^\s*\[projects\.(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\]/gm)) found.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]);
    } catch { /* not there */ }
  }
  return [...new Set(found)].filter((p) => typeof p === 'string' && path.isAbsolute(p));
}

/** Take out everything harnessmem put into harness files. The store itself is left where it is. */
function uninstall(ctx, dryRun) {
  const done = [];
  // The hooks the removal takes out, decided as it decides them, so the dry run lists the same ones.
  const plan = uninstallPlan(ctx.home, hookDirs(ctx, true));
  const removed = plan.filter((r) => !r.error);
  if (removed.length) done.push(`session hooks: ${[...new Set(removed.map((r) => r.label))].join(', ')}`);
  const results = dryRun || !plan.length ? plan : uninstallHooks(ctx.home, hookDirs(ctx, true));
  for (const r of results) if (r.error) done.push(`${display(ctx, r.file)}: hooks could not be removed (${r.error})`);
  // Every project this machine has synced, as well as the user-level files: the checkouts it recorded, their linked
  // worktrees (each has guidance files of its own and none is recorded), and any store folder marked with a path.
  const recorded = readLocal(ctx.root, 'projects'); // main checkout -> store folder
  // The agents' own lists of projects too: they still name them when the store has been deleted first.
  const mains = [...new Set([...Object.keys(recorded), ...agentProjects(ctx)])].filter((p) => fs.existsSync(p));
  const worktrees = mains.flatMap((m) => {
    const r = spawnGit(['-C', m, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)) : [];
  });
  const stores = (() => { try { return fs.readdirSync(path.join(ctx.root, 'projects')); } catch { return []; } })();
  const marked = [];
  const unchecked = [];
  const folders = new Set(Object.values(recorded));
  for (const key of stores) {
    let origin = '';
    try { origin = fs.readFileSync(path.join(ctx.root, 'projects', key, '.origin'), 'utf8').trim(); } catch { /* an older store folder has no marker */ }
    if (origin.startsWith('path:') && fs.existsSync(origin.slice(5))) marked.push(origin.slice(5));
    else if (!folders.has(key)) unchecked.push(key);
  }
  const projects = [...new Set([...mains, ...worktrees, ...marked])].filter((p) => fs.existsSync(p));
  done.unchecked = unchecked;
  const candidates = new Map(); // real path -> a path that names it
  const linked = new Set();     // real paths some guidance file reaches through a symlink
  for (const cwd of [ctx.home, ...projects, ...(ctx.project ? [ctx.project] : [])]) {
    let c;
    try { c = context({ cwd, env: ctx.env }); } catch { continue; }
    // Accounts nobody has decided about, or that were left alone, may still carry a block from before.
    const unlisted = c.accounts.slots.flatMap((a) => (a.harness === 'claude-code' ? claudeFiles(a).guidance : a.harness === 'codex' ? [codexAccountFile(a)] : singleFiles(c.home).filter((f) => f.harness === a.harness)));
    for (const [scope, f] of [...c.scopes.flatMap((s) => s.files.map((f) => [s, f])), ...unlisted.map((f) => [c.scopes[0], f])]) {
      if (f.mode === 'read' || !fs.existsSync(f.path)) continue;
      let real;
      let self; // the same file reached through its folder's real path: it differs only when the file itself is a link
      try { real = fs.realpathSync(f.path); self = path.join(fs.realpathSync(path.dirname(f.path)), path.basename(f.path)); } catch { continue; }
      // A link to the file, not a linked folder above it (macOS reaches /tmp and its temporary folders through one).
      if (real !== self) linked.add(real);
      // What the store delivered to this file, as a sync knows it: a block that lost its end marker goes with its memories.
      const here = hidePath(display(c, f.path));
      let store = null;
      const known = (text) => { store = store || new Store(scope.storeDir, { dryRun: true }); const e = store.entries.get(idOf(text)); return !!e && e.source_file !== here; };
      if (!candidates.has(real)) candidates.set(real, { f, known });
    }
  }
  for (const [real, { f, known }] of candidates) {
    try {
      if (f.mode === 'owned') { done.push(`${display(ctx, f.path)} (deleted)`); if (!dryRun) fs.rmSync(real, { force: true }); continue; }
      const before = fs.readFileSync(real, 'utf8');
      const after = applyBlock(before, '', { known });
      if (after === before) continue;
      // A file that is only the block goes, unless a symlink points at it: then it is emptied, so no link dangles.
      const empty = !after.trim() && !linked.has(real);
      done.push(`${display(ctx, f.path)} (harnessmem's block removed${empty ? ', file now empty and deleted' : ''})`);
      if (dryRun) continue;
      if (empty) fs.rmSync(real, { force: true });
      else writeFileAtomic(real, after);
    } catch (err) { done.push(`${display(ctx, f.path)}: could not be changed (${err.message})`); }
  }
  let t3 = '';
  try {
    t3 = uninstallT3(ctx.home, ctx.env, { dryRun });
    if (t3) done.push(`${display(ctx, t3)} (harnessmem removed from T3 Code's MCP servers)`);
  } catch { /* T3 Code's file is its own business */ }
  // The copies of harnessmem kept for hooks and T3 Code installed through npx: with those taken out, nothing runs them.
  // One that a settings file still names (one that could not be changed) stays. A dry run reads the files it would leave.
  const settings = [...hookFiles(ctx.home, hookDirs(ctx, true)), settingsFile(ctx.home, ctx.env)];
  const changing = new Set([...removed.map((r) => r.file), t3].filter(Boolean));
  for (const version of pruneCopies(ctx.root, dryRun ? settings.filter((f) => !changing.has(f)) : settings, { all: true, dryRun })) {
    done.push(`${display(ctx, path.join(ctx.root, 'local', 'app', version))} (the copy of harnessmem kept for hooks and T3 Code installed through npx)`);
  }
  return done;
}

/** `harnessmem uninstall`. */
export function uninstallCommand(ctx, flags) {
  const dry = !!flags['dry-run'];
  const done = uninstall(ctx, dry);
  if (!done.length) console.log(done.unchecked.length ? 'Nothing found in the places harnessmem knows to look.' : 'harnessmem has nothing in your agents\' files or hook settings.');
  else console.log(`${dry ? 'Would remove' : 'Removed'}:\n${done.map((l) => `  ${l}`).join('\n')}`);
  // Notes kept before harnessmem recorded where each project lives: those projects' files cannot be found from here.
  if (done.unchecked.length) console.log(yellow(`Not checked: ${plural(done.unchecked.length, 'project')} (${done.unchecked.slice(0, 5).join(', ')}${done.unchecked.length > 5 ? ', …' : ''}) were synced before harnessmem recorded where each is checked out. Run \`harnessmem uninstall\` inside each one to take the block out of its guidance files.`));
  if (fs.existsSync(ctx.root)) console.log(dim(`Your memories stay in ${display(ctx, ctx.root)}; delete that folder to remove them too. Notes branches published for cloud sessions stay on their repositories until you delete them.`));
  else console.log(dim(`There is no store at ${display(ctx, ctx.root)}, so projects were found through Claude Code's and Codex's own records. A project neither of them knows may still hold harnessmem's block: run \`harnessmem uninstall\` inside it. Notes branches published for cloud sessions stay on their repositories until you delete them.`));
  return 0;
}
