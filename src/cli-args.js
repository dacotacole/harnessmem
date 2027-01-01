// Reading the command line: the options harnessmem knows, "did you mean", and the harness names options take.
import { HARNESSES, HARNESS_ALIASES, WRITTEN, harnessId } from './adapters.js';
import { BRIEF, BRIEF_NAMES, briefFormat } from './brief.js';

// Every option harnessmem knows. Anything else is refused, so a typo never runs a real sync in place of a dry run.
const VALUE_FLAGS = { only: 'a list of harnesses, such as --only claude-code,codex', format: 'a hook format, such as --format claude', for: 'a harness, such as --for claude', name: 'a name, such as --name work', space: 'an account kept separate, such as --space work' };
const SWITCHES = ['dry-run', 'user', 'project', 'share', 'offline', 'all', 'all-accounts', 'pin', 'correction', 'clean', 'instead', 'done', 'list', 'with-preferences', 'even-if-public', 'codex', 'help', 'version'];
export const COMMANDS = ['sync', 'status', 'list', 'add', 'forget', 'pin', 'unpin', 'on-demand', 'load', 'tidy', 'brief', 'review', 'keep', 'approve', 'keep-both', 'rewrite',
  'only-here', 'later', 'accounts', 'account', 'hooks', 'project', 'cloud', 'remote', 'mcp', 'uninstall', 'help', 'version', 'hook'];

/** Edit distance, for "did you mean". */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const here = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = here;
    }
  }
  return row[b.length];
}
/** The closest of `names` to a mistyped word, when it is close enough to be what was meant. */
export function nearest(word, names) {
  const w = word.toLowerCase();
  const best = names.map((n) => ({ n, d: n.startsWith(w) || w.startsWith(n) ? 1 : distance(w, n) })).sort((a, b) => a.d - b.d)[0];
  return best && best.d <= Math.max(2, Math.floor(w.length / 3)) ? best.n : '';
}

/** Returns { flags, rest, errors }: an error is a sentence naming the option, with the nearest real one. */
export function parseArgs(argv) {
  const flags = {};
  const rest = [];
  const errors = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; } // what follows is text, even if it starts with --
    if (a === '-h') { flags.help = true; continue; }
    if (a === '-v') { flags.version = true; continue; }
    if (!a.startsWith('--')) { rest.push(a); continue; }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (VALUE_FLAGS[name]) {
      const value = eq === -1 ? argv[i + 1] : a.slice(eq + 1);
      if (eq === -1 && (value === undefined || value.startsWith('--'))) { errors.push(`--${name} needs a value: ${VALUE_FLAGS[name]}`); continue; }
      if (eq === -1) i++;
      if (!value.trim()) { errors.push(`--${name} needs a value: ${VALUE_FLAGS[name]}`); continue; }
      flags[name] = name === 'only' ? value.split(',').map((x) => x.trim()).filter(Boolean) : value;
    } else if (SWITCHES.includes(name) && eq === -1) flags[name] = true;
    else if (SWITCHES.includes(name)) errors.push(`--${name} takes no value`);
    else {
      const near = nearest(name, [...SWITCHES, ...Object.keys(VALUE_FLAGS)]);
      errors.push(`unknown option --${name}${near ? ` (did you mean --${near}?)` : ''}. \`harnessmem --help\` lists them all.`);
    }
  }
  return { flags, rest, errors };
}

/** The names --only takes, with the other names each answers to. */
const writtenNames = () => WRITTEN.map((h) => {
  const also = Object.keys(HARNESS_ALIASES).filter((a) => HARNESS_ALIASES[a] === h);
  return also.length ? `${h} (${also.join(', ')})` : h;
}).join(', ');

/** --only's names, read through the one alias table. A name it cannot write to is refused, not ignored. */
function onlyHarnesses(names) {
  if (!names.length) throw new Error(`--only needs a value: a list of harnesses, such as --only claude-code,codex`);
  return [...new Set(names.map((n) => {
    const id = harnessId(n);
    if (id && WRITTEN.includes(id)) return id;
    if (id) throw new Error(`harnessmem only reads ${HARNESSES[id]}, so --only ${n} would write nothing. It writes to: ${writtenNames()}`);
    const near = nearest(n, [...WRITTEN, ...Object.keys(HARNESS_ALIASES)]);
    throw new Error(`unknown harness "${n}"${near ? ` (did you mean ${near}?)` : ''}. --only takes: ${writtenNames()}`);
  }))];
}

export function syncOpts(flags) {
  return {
    dryRun: !!flags['dry-run'],
    share: !!flags.share,
    offline: !!flags.offline,
    only: flags.only ? onlyHarnesses(flags.only) : null,
    scope: flags.user ? 'user' : flags.project ? 'project' : null,
  };
}

/** Why a name given for a harness's session hook is not one: unknown, or a harness without a hook. Ends with a space. */
export function hooklessWhy(name) {
  const id = harnessId(name);
  if (!id) {
    const near = nearest(String(name), [...BRIEF_NAMES, ...Object.keys(BRIEF), ...WRITTEN, ...Object.keys(HARNESS_ALIASES)]);
    return `unknown harness "${name}"${near ? ` (did you mean ${near}?)` : ''}. `;
  }
  if (id === 'grok') return 'Grok Build terminal gives a session nothing a hook prints, so it is told nothing at its start (the Grok Build app is grok-build). ';
  return `${HARNESSES[id]} has no session hook. `;
}

/** The hook names `hooks install` takes, read through the same names as everywhere else. */
const HOOK_OF = { claude: 'claude-code', codex: 'codex', cursor: 'cursor', antigravity: 'antigravity' };
export function hookNames(names) {
  return names.map((n) => {
    const hook = harnessId(n) === 'grok' ? 'grok' : HOOK_OF[briefFormat(n)];
    if (!hook) throw new Error(`${hooklessWhy(n)}hooks install takes: ${[...BRIEF_NAMES, 'grok'].join(', ')}`);
    return hook;
  });
}

// Where a dry run means nothing (a server, a check that runs the hooks for real, a walk that asks as it goes), it is refused, never ignored.
export function refuseDryRun(cmd, rest, flags) {
  if (!flags['dry-run']) return;
  const sub = rest[1];
  const why = cmd === 'mcp' && !sub ? 'the MCP server answers agents live, so it has nothing to preview'
    : cmd === 'hooks' && sub === 'check' ? 'hooks check runs each hook for real; `harnessmem hooks status` only looks'
      : cmd === 'account' && sub === 'bring' && !flags.all && rest.length < 4 ? 'choosing what to bring asks as it goes; name the ids (or --all) to see what would be brought' : '';
  if (why) throw new Error(`--dry-run does not apply here: ${why}.`);
}
