// What a session hook runs (`harnessmem hook start|end`): it never fails, and stays quiet unless there is something to say.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { context, syncAll } from './sync.js';
import { currentSlot } from './accounts.js';
import { startCheckupClock, noteModels } from './tidy.js';
import { readLocal, writeLocal } from './config.js';
import * as git from './git.js';
import { startOutput, command, logHook, hasOwnHook } from './hooks.js';
import { unseen } from './brief.js';
import { startText } from './start.js';
import { configProblem } from './cli-common.js';
import { agentsMemory } from './agents.js';

/**
 * What a harness pipes to a hook on stdin, if anything. Done as soon as a whole JSON payload is in (or stdin
 * closes), so a payload that comes late is still read; a harness that leaves stdin open and sends nothing
 * costs at most `ms`.
 */
function readStdin(ms = 1000) {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((done) => {
    let data = '';
    let over = false;
    const finish = () => { if (over) return; over = true; clearTimeout(timer); process.stdin.pause(); done(data); };
    const timer = setTimeout(finish, ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
      // Only a chunk that could end the payload is worth trying (a large payload arrives in many chunks).
      if (/[}\]]\s*$/.test(chunk)) { try { JSON.parse(data); finish(); } catch { /* more to come */ } }
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

/**
 * Which harness is speaking, from what it hands a hook, as a hook format, or '' when it cannot be told. An end hook
 * prints nothing, so its command never named one; and it stays that way, since Codex asks its user to approve a
 * hook again whenever its command changes.
 */
function speaker(input) {
  if (process.env.GROK_HOOK_EVENT && input.hookEventName === process.env.GROK_HOOK_EVENT) return 'grok';
  // Claude Code and Codex name the event "SessionStart" where the Grok Build app says "sessionStart": one of them started
  // from the app inherits its environment, and is still itself.
  if ('workspace_roots' in input || (process.env.CURSOR_PROJECT_DIR && /^session/.test(input.hook_event_name))) return 'cursor';
  if (!('transcript_path' in input)) return '';
  // Codex names each session's file rollout-<date>-<id>.jsonl, and says null for a session it keeps no file of.
  if (input.transcript_path === null) return process.env.CLAUDE_PROJECT_DIR ? '' : 'codex';
  return /^rollout-\d{4}-\d\d-\d\dT/.test(String(input.transcript_path).split(/[\\/]/).pop()) ? 'codex' : '';
}

/** The project folder a hook is running for (harnesses say so in different places), and what it was handed. */
async function hookInput() {
  let dir = process.env.CLAUDE_PROJECT_DIR || process.env.CURSOR_PROJECT_DIR;
  let keys = [];
  let source = '';
  let from = '';
  try {
    const input = JSON.parse(await readStdin() || '{}');
    // Session details come as an object; anything else (a list, a number) is not a harness speaking.
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('not an object');
    keys = Object.keys(input);
    source = typeof input.source === 'string' ? input.source : '';
    from = speaker(input);
    dir = dir || input.cwd || (input.workspace_roots || [])[0] || (input.workspacePaths || [])[0] ||
      (input.workspaceFolders || [])[0] || input.workspace_root || input.workspaceRoot || input.workspace || input.projectDir || input.project_dir;
  } catch { /* no usable input */ }
  return { dir: typeof dir === 'string' && fs.existsSync(dir) ? dir : null, keys, real: keys.length > 0, source, from };
}

// How long a session start goes without fetching after the store's remote did not answer in time.
const HUNG_SKIP_MS = 10 * 60 * 1000;
const HUNG = /did not answer within/; // git.pull's words for a fetch that timed out

/** Run from a session hook: never fail, stay quiet unless there is something to say. */
function runHook(ctx, event, format, seen) {
  const record = { event, format, cwd: process.cwd(), project: ctx.project || null, stdin_keys: seen.keys };
  try {
    // The account this session runs as decides what it may be told: an undecided one gets one question and nothing else.
    const here = currentSlot(ctx.accounts, format, ctx.env);
    if (here) record.account = here.key;
    if (event === 'end') {
      // Harnesses give an end hook between one and three seconds, so do the work in the background.
      spawn(process.execPath, [fs.realpathSync(process.argv[1]), 'hook', 'end-run', '--format', format], { detached: true, stdio: 'ignore', cwd: ctx.project || process.cwd() }).unref();
      logHook(ctx.root, record);
      return 0;
    }
    // A session should start promptly: the notes branch is published by the end hook and by manual syncs.
    // Another sync may be running (sessions often start together). A session start waits only a moment, then
    // briefs from the store and the files as they are, writing nothing; a background end-of-session sync can wait.
    // A store remote that hung recently is not asked again at a session start for a while: it would cost the
    // full fetch timeout at every start. Syncs at the end of a session and by hand still try it each time.
    const hung = readLocal(ctx.root, 'remote_hung');
    const skipFetch = event === 'start' && !!hung.at && Date.now() - Date.parse(hung.at) < HUNG_SKIP_MS;
    if (skipFetch) record.fetch_skipped = true;
    let reports;
    try { reports = syncAll(ctx, { quick: event === 'start', wait: event === 'start' ? 400 : 30000, ...(skipFetch ? { offline: true } : {}) }); }
    catch (err) {
      if (err.code !== 'SYNC_BUSY') throw err;
      record.busy = true;
      if (event !== 'start') { logHook(ctx.root, record); return 0; }
      reports = syncAll(ctx, { dryRun: true, offline: true });
    }
    // What the store's remote said, whichever hook ran: a failure at the end of a session must not be lost.
    if ((reports.notes || []).length) record.remote = reports.notes.join(' ');
    if (!skipFetch && !record.busy) {
      try {
        if ((reports.notes || []).some((n) => HUNG.test(n))) writeLocal(ctx.root, 'remote_hung', { at: new Date().toISOString() });
        else if (hung.at) writeLocal(ctx.root, 'remote_hung', {});
      } catch { /* remembered next time */ }
    }
    if (event !== 'start') {
      // Upkeep nobody should have to think about, done where no one is waiting.
      try {
        // Where the store is shared through git, a deletion here could collide with another machine's edit of the same file.
        if (!git.remoteUrl(ctx.root)) for (const r of reports) r.store.prune();
        git.tidy(ctx.root);
      } catch { /* next time */ }
      // A harness's model seen for the first time (a change is left for a person to hear about), and the checkup clock.
      try { noteModels(ctx); startCheckupClock(ctx); } catch { /* next time */ }
    }
    if (event === 'start') {
      // A start hook's output is added to the conversation: questions for the user first,
      // then what the user's other agents have learned about this project.
      let cmd = 'harnessmem';
      try { cmd = command(); } catch { /* keep the plain name */ }
      // A check run by `harnessmem hooks check` shows what a session would be told, and marks nothing as asked.
      const checking = !!process.env.HARNESSMEM_CHECK;
      // Grok's terminal throws away what a start hook prints: nothing is put to the user there, so nothing counts as asked.
      const unheard = format === 'grok';
      const { text: brief, card, review, checkup, added, space } = unheard ? { text: '' } : startText(ctx, reports, format, { resumed: seen.source === 'resume', preview: checking, cmd });
      // Settings that could not be used are said once, first, so the session can offer to fix them.
      const text = unheard ? '' : [configProblem(ctx), brief].filter(Boolean).join('\n\n');
      if (text) console.log(startOutput(format, text));
      Object.assign(record, { ...(checking ? { check: true } : {}), notes: unseen(reports, format, ctx.project, space).length, ...(added ? { added } : {}), review: !!review, ...(card ? { card: true } : {}), ...(checkup ? { checkup: true } : {}), output_chars: text.length });
    }
    logHook(ctx.root, record);
  } catch (err) {
    logHook(ctx.root, { ...record, error: String(err && err.message) }); // a hook must never get in the way of the session
  }
  return 0;
}

/**
 * A session hook: whatever goes wrong, even in reading the settings, is logged and the session starts as usual.
 * `named` is the format its command gives, if any.
 */
export async function hookEntry(event, named) {
  let seen = null;
  let format = named || 'claude';
  try {
    // Hooks do not always run in the project folder; harnesses name it in the environment or on stdin.
    seen = await hookInput();
    // Codex runs sessions of its own to tidy up its memories, in the folder it keeps them in. Nobody is there to be told
    // or asked anything.
    if (agentsMemory(seen.dir || process.cwd())) { process.stdin.destroy(); return 0; }
    if (!named && event === 'end' && seen.from) format = seen.from;
    // The Grok Build terminal and app also run the hooks in Claude Code's settings (and the terminal may run the app's).
    // Such a run is theirs, whatever the command says; and where they have harnessmem's own hook, that one does the work.
    // The end of a session goes on in a run of its own, which was told whose it is and is never looked at again.
    if (event !== 'end-run' && ['grok', 'cursor'].includes(seen.from) && seen.from !== named && (!named || named === 'claude' || named === 'cursor')) {
      format = seen.from;
      if (hasOwnHook(process.env.HARNESSMEM_HOME_DIR || os.homedir(), format, event)) { process.stdin.destroy(); return 0; }
    }
    let ctx = context(seen.dir ? { cwd: seen.dir } : {});
    // A session started in a parent folder may have moved into a project since: fall back to where the hook is running.
    if (seen.dir && !ctx.project) { const here = context({}); if (here.project) ctx = here; }
    runHook(ctx, event, format, seen);
  } catch (err) {
    const home = process.env.HARNESSMEM_HOME_DIR || os.homedir();
    logHook(process.env.HARNESSMEM_STORE || path.join(home, '.harnessmem'), { event, format, cwd: process.cwd(), project: null, ...(seen ? { stdin_keys: seen.keys } : {}), error: String(err && err.message) });
  }
  process.stdin.destroy();
  return 0;
}
