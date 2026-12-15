// Every git call goes through here. A repository is content someone else may have written:
// its hooks, its file-watcher command, its pager, its content filters and its transport
// programs must not run on the user's machine just because a memory sync looked at it.
import { spawnSync } from 'node:child_process';

const SAFE = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.pager=cat',
  '-c', 'commit.gpgsign=false',
  '-c', 'protocol.ext.allow=never',
];

/** Split off the subcommand: [index, name] of the first word that is not an option or an option's value. */
function subcommand(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-C' || args[i] === '-c') { i++; continue; }
    if (!args[i].startsWith('-')) return [i, args[i]];
  }
  return [-1, ''];
}

// Content filters named in a repository's own config (filter.<name>.clean and friends) run on
// `status` and `add`. Each one found is switched off for the call.
const filters = new Map();
function filterOverrides(dir) {
  if (!filters.has(dir)) {
    const r = spawnSync('git', ['-C', dir, 'config', '--local', '--includes', '--name-only', '--get-regexp', '^filter\\.'], { encoding: 'utf8' });
    const names = new Set();
    for (const line of (r.stdout || '').split('\n')) {
      const m = /^filter\.(.+)\.(?:clean|smudge|process|required)$/i.exec(line.trim());
      if (m) names.add(m[1]);
    }
    filters.set(dir, [...names].flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.smudge=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`]));
  }
  return filters.get(dir);
}

// A planted ssh command would run on every fetch or push over ssh. The user's own choice is kept.
let ssh = null;
function sshCommand() {
  if (ssh === null) {
    const r = spawnSync('git', ['config', '--global', 'core.sshCommand'], { encoding: 'utf8' });
    ssh = (r.stdout || '').trim() || process.env.GIT_SSH || 'ssh';
  }
  return ssh;
}

const NETWORK = new Set(['fetch', 'pull', 'push', 'ls-remote', 'clone']);

export function spawnGit(args, opts = {}) {
  const [at, name] = subcommand(args);
  let extra = [];
  let tail = [];
  if (args[0] === '-C' && args[1]) extra = filterOverrides(args[1]);
  if (NETWORK.has(name) && !process.env.GIT_SSH_COMMAND) extra = [...extra, '-c', `core.sshCommand=${sshCommand()}`];
  // Command-line options override a remote's configured upload-pack / receive-pack programs.
  if (name === 'fetch' || name === 'ls-remote' || name === 'pull') tail = ['--upload-pack=git-upload-pack'];
  else if (name === 'push') tail = ['--receive-pack=git-receive-pack'];
  const full = at === -1 ? args : [...args.slice(0, at + 1), ...tail, ...args.slice(at + 1)];
  return spawnSync('git', [...SAFE, ...extra, ...full], {
    ...opts,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(opts.env || {}) },
  });
}
