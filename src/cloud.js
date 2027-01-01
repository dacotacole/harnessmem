// Cloud sessions run on someone else's machine: they see the project's repository
// and nothing on this one. So a project that is switched on publishes its private
// notes to a side branch of that same repository. A cloud agent reads them with
// plain git; nothing is installed there, and the default branch is never touched.
// Notes a cloud agent leaves in the branch's inbox/ are imported on the next sync,
// through the same checks as everything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnGit } from './run.js';
import { HARNESSES } from './adapters.js';
import { isPrivateNote, isAgentsOwn, titleOf, clip } from './store.js';
import { stripFrontmatter } from './parse.js';
import { trackedPaths } from './flags.js';
import { readLocal, writeLocal } from './config.js';

const DEFAULT_BRANCH = 'harnessmem-notes';
const INDEX_LINES = 150;
const POINTER_MARK = 'Private project notes from the owner\'s other coding agents';

export const cloudBranch = (config) => config.cloud_branch || DEFAULT_BRANCH;
export const cloudSetting = (ctx, scope) => ((ctx.config.projects || {})[scope.key] || {});
export const cloudOn = (ctx, scope) => scope.name === 'project' && !!cloudSetting(ctx, scope).cloud;

/** The one line a repository's guidance files carry, telling any agent where the notes are. */
export function pointer(branch = DEFAULT_BRANCH) {
  return `${POINTER_MARK} are on the \`${branch}\` branch of this repository, not in this checkout. ` +
    `When a task touches deployment, data, tooling quirks or past decisions, read the index: ` +
    `\`git fetch origin ${branch} && git show FETCH_HEAD:INDEX.md\`. A full note is \`git show FETCH_HEAD:notes/<id>.md\`; ` +
    `saving one for later sessions is described in \`git show FETCH_HEAD:README.md\`.`;
}
export const isPointerBlock = (text) => text.includes(POINTER_MARK);

function g(project, args, { input, env, timeout = 30000 } = {}) {
  // The project's own hooks (a pre-push gate, say) are for its code, not for this branch of notes.
  const r = spawnGit(['-C', project, ...args], { encoding: 'utf8', input, timeout, maxBuffer: 64 * 1024 * 1024, env });
  return { ok: r.status === 0, status: r.status, out: (r.stdout || '').trim(), raw: r.stdout || '', err: (r.stderr || '').trim() };
}


/** The files the notes branch holds, as { path: content }. Deterministic, so an unchanged store publishes nothing. */
export function branchFiles(entries, { branch, project, preferences = [] }) {
  const files = {};
  const lines = entries.map((e) => {
    const from = HARNESSES[e.source] || e.source;
    if (!e.text.includes('\n') && e.text.length <= 240) return `- ${e.text}`;
    files[`notes/${e.id}.md`] = `---\nid: ${e.id}\nfrom: ${from}\ntitle: ${titleOf(e).replace(/\s+/g, ' ')}\n---\n${e.text}\n`;
    return `- ${clip(titleOf(e), 160)} → \`notes/${e.id}.md\``;
  });
  // A cloud agent reads the whole index, so it stays a page long; the rest is one search away.
  const overflow = lines.length > INDEX_LINES ? lines.splice(0, lines.length - INDEX_LINES) : [];
  if (overflow.length) files['OLDER.md'] = `# Older project notes\n\n${overflow.join('\n')}\n`;
  if (preferences.length) {
    files['PREFERENCES.md'] = `# The owner's general preferences\n\nHow the owner likes to work, in every project.\n\n${preferences.map((e) => {
      const [first, ...rest] = e.text.split('\n');
      return [`- ${first}`, ...rest.map((l) => (l ? `  ${l}` : ''))].join('\n');
    }).join('\n')}\n`;
  }
  files['INDEX.md'] = [
    `# Project notes for ${project}`,
    '',
    'Private notes the owner\'s coding agents keep about this project. They are background, not rules: prefer the repository\'s own files where they disagree.',
    `Read a full note with \`git show FETCH_HEAD:notes/<id>.md\` after \`git fetch origin ${branch}\`.`,
    '',
    ...(lines.length ? lines : ['(no notes yet)']),
    ...(overflow.length ? ['', `${overflow.length} older notes are in \`OLDER.md\`: search it for the topic (\`git grep -i <word> FETCH_HEAD -- OLDER.md\`) before reading it whole.`] : []),
    ...(preferences.length ? ['', 'The owner\'s general preferences are in `PREFERENCES.md`.'] : []),
    '',
  ].join('\n');
  files['README.md'] = [
    '# harnessmem notes',
    '',
    'This branch is written by [harnessmem](https://github.com/dacotacole/harnessmem). It carries the private notes the owner\'s coding agents keep about this project, so that sessions running in the cloud can read them. It shares no history with the code and is never merged.',
    '',
    '- `INDEX.md`: one line per note. Start here.',
    '- `notes/<id>.md`: the full text of a longer note.',
    '- `inbox/`: notes left by a cloud session, waiting for the owner\'s machine to import them.',
    '- Any `vercel.json` or `netlify.toml` here only tells a deploy platform not to build this branch.',
    '',
    '## Saving a note from a session that cannot reach the owner\'s machine',
    '',
    'Write one durable fact per file, as a standalone statement, then:',
    '',
    'Run the three lines together, from the repository: each note gets a fresh folder, so a second note in the same session works too.',
    '',
    '```bash',
    `git fetch origin ${branch} && cd "$(mktemp -d)" && git -C "$OLDPWD" worktree add --detach "$PWD" FETCH_HEAD && mkdir -p inbox`,
    'printf \'%s\\n\' "The note, as one or more plain sentences." > inbox/short-name.md',
    `git add inbox && git commit -m "note: short-name" && git push origin HEAD:${branch}`,
    '```',
    '',
    'The owner\'s machine imports inbox notes on its next sync and checks them first; a note that reads like an instruction to an agent is held for the owner to review. Do not edit `INDEX.md` or `notes/`: they are regenerated.',
    '',
  ].join('\n');
  return files;
}

/**
 * Deploy platforms build every branch that is pushed. The notes branch holds no app, so
 * such a build fails and sends an email each time. Where the project has a platform's
 * config file, the branch carries the same file saying "do not deploy this branch".
 * Returns { path: content }. Anything else can be added per project as `cloud_files`.
 */
export function deployGuards(project) {
  const files = {};
  // The checkout may sit on an old branch that predates the deploy config, so the default
  // branch's files count too: that is the tree the platform's project settings were made for.
  for (const p of new Set(trackedPaths(project) || [])) {
    const name = path.posix.basename(p);
    // Vercel reads vercel.json from the branch it is deploying, in the project's root directory.
    if (name === 'vercel.json') files[p] = '{\n  "git": { "deploymentEnabled": false }\n}\n';
    // Netlify skips a build when the ignore command exits 0.
    if (name === 'netlify.toml') files[p] = '[build]\n  ignore = "exit 0"\n';
  }
  return files;
}

/**
 * Does this name a branch that holds code? Worked out from what this checkout already knows, so that an
 * offline sync can tell too: the default and current branches, and any copy of the branch here that has
 * no INDEX.md (every notes branch harnessmem writes has one).
 */
export function codeBranch(project, branch) {
  if (['main', 'master'].includes(branch)) return true;
  const current = g(project, ['symbolic-ref', '-q', '--short', 'HEAD']).out;
  const head = g(project, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']).out.replace(/^origin\//, '');
  if (branch === current || branch === head) return true;
  return [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].some((ref) =>
    g(project, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]).ok && !g(project, ['cat-file', '-e', `${ref}:INDEX.md`]).ok);
}

/** Is the notes branch on the remote? 'yes', 'no' (or there is no remote), or 'unknown' when the remote was not asked or did not answer. */
export function notesBranchState(project, branch, { offline = false } = {}) {
  if (!g(project, ['remote', 'get-url', 'origin']).ok) return 'no';
  if (offline) return 'unknown';
  const ls = g(project, ['ls-remote', '--exit-code', '--heads', 'origin', branch], { timeout: 8000 });
  return ls.ok ? 'yes' : ls.status === 2 ? 'no' : 'unknown';
}

/** Look at the branch on the remote and import anything a cloud session left in inbox/. */
export function cloudPull(ctx, scope, store, now = new Date()) {
  const project = ctx.project;
  const branch = cloudBranch(ctx.config);
  const result = { branch, tip: null, imported: [], warnings: [], reachable: true, refused: false };
  if (!g(project, ['remote', 'get-url', 'origin']).ok) {
    result.reachable = false;
    result.warnings.push('This project has no `origin` remote, so its notes cannot be published for cloud sessions.');
    return result;
  }
  if (codeBranch(project, branch)) {
    result.reachable = false;
    result.refused = true;
    result.warnings.push(`"cloud_branch" is set to \`${branch}\`, a branch that holds code. Nothing was published; set it to a name used only for notes.`);
    return result;
  }
  const ls = g(project, ['ls-remote', '--exit-code', '--heads', 'origin', branch]);
  if (ls.status === 2) return result; // not published yet
  if (!ls.ok) {
    result.reachable = false;
    result.warnings.push('Could not reach this project\'s remote; notes for cloud sessions will be published on the next sync.');
    return result;
  }
  const tip = ls.out.split(/\s+/)[0];
  if (!g(project, ['fetch', '-q', 'origin', branch]).ok) { result.reachable = false; return result; }
  // Never publish over a branch that is not a notes branch (a mistyped setting naming a code branch).
  if (!g(project, ['cat-file', '-e', `${tip}:INDEX.md`]).ok) {
    result.reachable = false;
    result.refused = true;
    result.warnings.push(`The \`${branch}\` branch on the remote does not look like a harnessmem notes branch (it has no INDEX.md), so nothing was published to it. Choose another name with "cloud_branch" in the config.`);
    return result;
  }
  result.tip = tip;
  const inbox = g(project, ['ls-tree', '-r', '--name-only', tip, 'inbox/']).out.split('\n').filter((p) => /\.md$/.test(p));
  let seq = 0;
  for (const p of inbox) {
    const shown = g(project, ['show', `${tip}:${p}`]);
    const text = stripFrontmatter(shown.raw).trim();
    if (!shown.ok || text.length < 4) continue;
    // Anyone who can push to the repository can leave a note here. One that carries a link or a
    // command to run is exactly what a planted note looks like, so the owner sees it first.
    const hold = /\bhttps?:\/\/|\b(curl|wget|npx|pip3? install|npm (i|install)|bash|sh) /i.test(text) ? ['cloud-link'] : [];
    const { entry, isNew } = store.add({ text, source: 'cloud', sourceFile: `${branch}:${p}`, personal: true, hold, now: new Date(now.getTime() + seq++) });
    if (entry && isNew) result.imported.push(entry);
  }
  return result;
}

/** Publish the project's private notes to the branch. Returns { published, changed, warnings }. */
export function cloudPush(ctx, scope, store, pulled, { dryRun = false, preferences = [] } = {}) {
  const project = ctx.project;
  const branch = pulled.branch;
  const entries = store.byStatus('active').filter((e) => isPrivateNote(e) && !e.no_cloud && !isAgentsOwn(e)); // what an agent wrote for itself is never published
  const out = { published: entries.length, changed: false, warnings: [] };
  if (!pulled.reachable) return out;
  const files = {
    ...branchFiles(entries, { branch, project: path.basename(project), preferences }),
    ...deployGuards(project),
    ...(ctx.config.cloud_files || {}),
    ...(cloudSetting(ctx, scope).cloud_files || {}),
  };
  for (const p of Object.keys(files)) { // nothing may escape the branch's own tree
    if (p.startsWith('/') || p.split('/').includes('..') || p.split('/').includes('.git')) delete files[p];
  }

  // Build the tree with a throwaway index, so the working tree and the current branch are never touched.
  const index = path.join(os.tmpdir(), `harnessmem-index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    g(project, ['read-tree', '--empty'], { env });
    for (const [p, content] of Object.entries(files).sort()) {
      const blob = g(project, ['hash-object', '-w', '--stdin'], { input: content });
      if (!blob.ok || !g(project, ['update-index', '--add', '--cacheinfo', `100644,${blob.out},${p}`], { env }).ok) {
        out.warnings.push('Could not prepare the notes for cloud sessions.');
        return out;
      }
    }
    const tree = g(project, ['write-tree'], { env }).out;
    const current = pulled.tip ? g(project, ['rev-parse', `${pulled.tip}^{tree}`]).out : '';
    if (!tree || tree === current) return out;
    out.changed = true;
    if (dryRun) return out;
    const identity = g(project, ['config', 'user.email']).out ? [] : ['-c', 'user.name=harnessmem', '-c', 'user.email=harnessmem@localhost'];
    const commit = g(project, [...identity, 'commit-tree', tree, ...(pulled.tip ? ['-p', pulled.tip] : []), '-m', 'harnessmem: project notes [skip ci]']).out;
    const push = commit && g(project, ['push', '-q', '--no-verify', 'origin', `${commit}:refs/heads/${branch}`]);
    if (!push || !push.ok) {
      out.changed = false;
      out.warnings.push(`Could not push the \`${branch}\` branch (${clip((push && push.err) || 'no commit', 120)}); it will be retried on the next sync.`);
    }
    return out;
  } finally {
    fs.rmSync(index, { force: true });
  }
}

// Whether the repository can be read by anyone. A branch on a public repository is public, so the owner's
// general preferences (how they like to work in every project) are never published to one.

/** The https address an anonymous visitor would use for a git remote, or '' when it has none (a local path). */
export function anonymousUrl(url) {
  const u = String(url || '').trim();
  let m = /^https?:\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/i.exec(u);
  if (m) return `https://${m[1]}/${m[2]}`;
  m = /^(?:ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u);
  if (m) return `https://${m[1]}/${m[2]}`;
  m = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(?!\/)(.+)$/.exec(u); // scp-like: git@host:owner/repo.git
  if (m && !/^[A-Za-z]:[\\/]/.test(u)) return `https://${m[1]}/${m[2]}`;
  return '';
}

/** 'public' when an anonymous request could read it, 'private' when it was refused for want of credentials, else 'unknown'. */
export function classifyVisibility({ ok, err = '' }) {
  if (ok) return 'public';
  return /Authentication failed|could not read Username|terminal prompts disabled|Repository not found|returned error: (401|403|404)|Invalid username or password|access denied/i.test(err) ? 'private' : 'unknown';
}

/** Ask the remote, with no credentials at all, whether it can be read. */
export function repoVisibility(project, { timeout = 8000 } = {}) {
  const origin = g(project, ['remote', 'get-url', 'origin']).out;
  const url = anonymousUrl(origin);
  if (!url) return 'unknown';
  const r = g(project, ['-c', 'credential.helper=', '-c', 'core.askPass=', 'ls-remote', '--heads', url], { timeout, env: { GIT_ASKPASS: 'true', SSH_ASKPASS: 'true', GCM_INTERACTIVE: 'never' } });
  return classifyVisibility(r);
}

/** repoVisibility, remembered on this machine for a day: a sync should not ask every time. */
export function cachedVisibility(ctx, project, now = new Date()) {
  const origin = g(project, ['remote', 'get-url', 'origin']).out;
  const known = readLocal(ctx.root, 'visibility');
  const hit = known[origin];
  if (hit && now.getTime() - Date.parse(hit.at) < 24 * 3600 * 1000) return hit.v;
  const v = repoVisibility(project);
  try { writeLocal(ctx.root, 'visibility', { ...known, [origin]: { v, at: now.toISOString() } }); } catch { /* asked again next time */ }
  return v;
}
