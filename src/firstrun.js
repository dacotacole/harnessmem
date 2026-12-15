// What a command tells whoever runs it when that is likely someone new, or an agent working for its user:
// what the first sync did, that session hooks have not been set up, and how to type the commands it names
// when harnessmem was started through npx. A session hook says none of this: its output is the session's.
import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import { QUESTION_TOOL, askedBefore, noteAsked } from './review.js';
import { writeLocal } from './config.js';
import { HARNESSES } from './adapters.js';
import { START, END } from './parse.js';
import { running, viaNpx, PACKAGE } from './hooks.js';
import { COMMANDS } from './cli-args.js';

const DAY = 24 * 3600 * 1000;

/**
 * The hook format of the harness whose agent is running this command, or '' when it cannot be told.
 * Claude Code sets CLAUDECODE in the shell its agent runs commands in; Codex sets CODEX_SANDBOX or
 * CODEX_SANDBOX_NETWORK_DISABLED in its sandboxed shell.
 */
export function harnessRunning(env = process.env) {
  if (env.CLAUDECODE) return 'claude';
  if (env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED) return 'codex';
  return '';
}

/**
 * Said to an agent that ran sync or status with no session hook installed: harnessmem only keeps the agents in step
 * when it runs, and the user decides whether hooks run it. At most once a day, and never once the user has said no
 * (`hooks decline`) or was asked at a terminal: both are recorded as `hooks_offer`, the terminal question's own key.
 * `missing` is hookStatus's list of harnesses without a hook. '' when there is nothing to say.
 */
export function hooksOffer(ctx, missing, display, { dryRun = false, now = new Date(), env = process.env } = {}) {
  if (dryRun || !missing.length) return '';
  // Only where it can be remembered as said: status on a machine with no store yet writes nothing.
  if (!fs.existsSync(ctx.root)) return '';
  const asked = askedBefore(ctx.root);
  if (asked.hooks_offer) return '';
  if (asked.hooks_agent && now.getTime() - Date.parse(asked.hooks_agent) < DAY) return '';
  noteAsked(ctx.root, asked, ['hooks_agent'], now);
  const tool = QUESTION_TOOL[harnessRunning(env)];
  const names = missing.map((h) => h.label);
  const files = [...new Set(missing.map((h) => display(ctx, h.where)))];
  return [
    `For the agent running this: harnessmem keeps the user's coding agents in step only when it runs. A session hook runs it as each session starts and ends, so nobody has to remember to; ${list(names)} ${names.length === 1 ? 'has' : 'have'} none yet.`,
    `Installing edits ${list(files)}, so ask the user first, in your harness's own question prompt${tool ? ` (here that is the \`${tool}\` tool)` : ''}, and do not choose for them.`,
    '  Yes: harnessmem hooks install',
    '  No: harnessmem hooks decline (records the answer, so this is not suggested again)',
    '  Not now: run nothing; this is said at most once a day.',
  ].join('\n');
}

/** The user does not want session hooks: never suggested again, the same as answering no at a terminal. */
export function declineHooks(root, now = new Date()) {
  writeLocal(root, 'asked', { ...askedBefore(root), hooks_offer: now.toISOString() });
}

/**
 * What the first sync on a machine did, said once: it is the sync that creates the store. Written so that an agent
 * can tell its user exactly what changed on their machine, and how to take it back.
 */
export function firstSyncText(ctx, reports, display) {
  // A write that failed is listed among the writes as well; the lines above have already named it as skipped.
  const skipped = new Set(reports.flatMap((r) => (r.skipped || []).map((k) => k.file.path)));
  const writes = reports.flatMap((r) => r.writes.filter((w) => w.changed && !skipped.has(w.file.path)));
  const files = [...new Set(writes.map((w) => `${display(ctx, w.file.path)}${w.created ? ' (a new file)' : ''}`))];
  // The user's own notes are what reaches every agent's file; a project's stay with that project.
  const from = new Map();
  let held = 0; // found, but held back for review: given to nobody until the user decides
  for (const r of reports.filter((x) => x.scope === 'user')) for (const e of r.imported) {
    if (e.status !== 'active') { held++; continue; }
    from.set(e.source, (from.get(e.source) || 0) + 1);
  }
  const found = [...from.values()].reduce((a, b) => a + b, 0);
  const sources = list([...from.keys()].map((h) => HARNESSES[h] || h));
  const heldNote = held ? ` ${held === 1 ? 'One more is' : `${held} more are`} held back from every agent until the user decides (\`harnessmem review\`).` : '';
  const marked = `the part between the \`${START}\` and \`${END}\` lines`;
  const wrote = files.length
    ? `It wrote a block into ${list(files)}${skipped.size ? ' (the files named above as skipped were left as they were)' : ''}. Only ${marked} is harnessmem's; the rest of ${files.length === 1 ? 'the file' : 'each file'} was left as it was.`
    : skipped.size
      ? `It could not write the files named above as skipped, and left them as they were. When it does write, only ${marked} is harnessmem's.`
      : `It wrote into none of the agents' files, since none was missing anything yet. When it does, only ${marked} is harnessmem's.`;
  return [
    'This was harnessmem\'s first sync on this machine. What it changed:',
    `  - ${wrote}`,
    '  - Guidance files a repository commits were read, not changed. `harnessmem project on`, run inside that repository, lets harnessmem write to them.',
    found
      ? `  - What one agent had noted about the user is now given to the others: ${found === 1 ? 'one note' : `${found} notes`} from ${sources}.${heldNote} \`harnessmem list\` shows everything that is shared.`
      : held
        ? `  - Nothing is given from one agent to another yet: ${held === 1 ? 'the one note found is' : `the ${held} notes found are`} held back from every agent until the user decides. \`harnessmem review\` shows why.`
        : '  - No notes about the user were found to share yet. `harnessmem list` shows everything that is shared.',
    `  - \`harnessmem uninstall\` takes all of this out of the agents' files again; the memories stay in ${display(ctx, ctx.root)}.`,
  ].join('\n');
}

const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Is there a `harnessmem` on PATH that runs an install (not npx's own folder, which is on PATH only while npx runs it)? */
function onPath(env) {
  const names = process.platform === 'win32' ? ['harnessmem.cmd', 'harnessmem.exe', 'harnessmem'] : ['harnessmem'];
  return String(env.PATH || '').split(path.delimiter).filter((d) => d && !viaNpx(d + path.sep)).some((d) => names.some((n) => {
    try { fs.accessSync(path.join(d, n), fs.constants.X_OK); return fs.statSync(path.join(d, n)).isFile(); } catch { return false; }
  }));
}

// A hint that names a command: `harnessmem review`, "run harnessmem again". Not a path (~/.harnessmem), "npx harnessmem",
// or a sentence about harnessmem ("Added harnessmem to T3 Code's MCP servers"): the word after it must be a command.
const NAMES_COMMAND = new RegExp(`(?:^|[^\\w./@-])(?<!npx )harnessmem(?: (?:(?:${COMMANDS.join('|')})(?![\\w-])|--?[a-z]|<|")|\`| again)`, 'm');
const ANSI = /\x1b\[[0-9;]*m/g;

export const NPX_LINE = `The commands shown are written as \`harnessmem …\`; run through npx, as here, they are \`npx ${PACKAGE} …\`. \`npm install -g ${PACKAGE}\` installs it, so that \`harnessmem\` works on its own.`;

let watching = false;

/**
 * Started through npx with no installed harnessmem on PATH, every hint that says "run harnessmem …" names a command
 * that is not found. Rather than rewrite each hint, watch what the command prints and end it with one line that says
 * how to type them. Returns null when there is nothing to watch, or a function to call once the command is over,
 * with the error it failed with, if any: the caller prints that error after this, so the line goes on its message.
 */
export function watchHints(env = process.env) {
  if (watching) return null; // a command that runs another (a question answered yes) is still one command
  let bin = '';
  try { bin = running(); } catch { return null; }
  if (!viaNpx(bin) || onPath(env)) return null;
  watching = true;
  let seen = false;
  const names = (text) => NAMES_COMMAND.test(String(text).replace(ANSI, ''));
  const { log, error } = console;
  console.log = (...args) => { seen = seen || names(format(...args)); log.apply(console, args); };
  console.error = (...args) => { seen = seen || names(format(...args)); error.apply(console, args); };
  return (err = null) => {
    console.log = log;
    console.error = error;
    watching = false;
    if (err && err.message !== undefined) { if (seen || names(err.message)) err.message += `\n${NPX_LINE}`; }
    else if (seen) console.log(`\n${NPX_LINE}`);
  };
}
