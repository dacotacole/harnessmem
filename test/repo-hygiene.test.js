// What must never be in this repository, or in the package npm publishes from it: env files, keys, tokens, and the
// maintainer's own synced notes. `npm publish` runs the tests first (prepublishOnly), so a failure here stops a release.
//
// A made-up credential in a test is written in two pieces ('sk_' + 'live_…'), so that nothing in the repository is
// shaped like a real one: then anything this file finds is worth a look, and so is anything a scanner finds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' });
const git = (...args) => run('git', args);

// Only in a git checkout of this repository: a source archive has no index to ask.
const top = git('rev-parse', '--show-toplevel');
const checkout = top.status === 0 && fs.realpathSync(top.stdout.trim()) === ROOT;
const skip = !checkout && 'needs a git checkout of this repository';
const list = (...args) => git('ls-files', '-z', ...args).stdout.split('\0').filter(Boolean);
/** Every file git tracks, and every file it would start tracking on `git add -A` (untracked and not ignored). */
const wouldCommit = () => (checkout ? [...new Set([...list('--cached'), ...list('--others', '--exclude-standard')])].filter((f) => fs.existsSync(path.join(ROOT, f))) : []);

// File names that are secrets, or a machine's own state, whatever they contain.
const FORBIDDEN_NAMES = [
  [/^\.env(\..+)?$/, 'an env file'], [/\.env$/, 'an env file'], [/^\.dev\.vars$/, 'an env file'],
  [/\.(pem|key|p12|pfx|jks|keystore|kdbx)$/, 'a key or certificate store'],
  [/^id_(rsa|dsa|ecdsa|ed25519)/, 'an SSH key'],
  [/^(\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials\.json)$/, 'a file that holds logins'],
  [/^settings\.local\.json$/, "a coding agent's machine-local settings"],
  [/^\.DS_Store$/, 'a Finder file'],
];
const ALLOWED_NAMES = new Set(['.env.example']);
const FORBIDDEN_FOLDERS = [[/(^|\/)\.harnessmem\//, 'a harnessmem memory store'], [/(^|\/)\.(ssh|aws|gnupg)\//, 'a folder of keys']];

function nameTrouble(file) {
  const base = path.posix.basename(file);
  if (!ALLOWED_NAMES.has(base)) for (const [re, what] of FORBIDDEN_NAMES) if (re.test(base)) return what;
  for (const [re, what] of FORBIDDEN_FOLDERS) if (re.test(file)) return what;
  return '';
}

// Text shaped like a real credential. Each pattern needs the whole shape, so the pattern's own source does not match.
const CREDENTIALS = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['an AWS access key id', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,})/],
  ['a GitLab token', /\bglpat-[0-9A-Za-z_-]{16,}/],
  ['an Anthropic key', /\bsk-ant-[0-9A-Za-z_-]{16,}/],
  ['an OpenAI key', /\bsk-(proj-[0-9A-Za-z_-]{16,}|[0-9A-Za-z]{32,})/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['a Stripe key', /\b(sk|rk)_(live|test)_[0-9A-Za-z]{8,}|\bwhsec_[0-9A-Za-z]{8,}/],
  ['a Slack token', /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ['an Azure client secret', /\b\dQ~[0-9A-Za-z_~.-]{30,}/],
  ['a Slack webhook address', /hooks\.slack\.com\/services\/[A-Za-z0-9/]{10,}/],
  ['an npm token', /\bnpm_[0-9A-Za-z]{30,}|_authToken\s*=\s*\S+/],
  ['a signed web token', /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{5,}/],
  ['a bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/],
  ['an address with a password in it', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:[^\s/@'"`]+@/],
];

/** A file's text, or null for one that is not text (a font, an image). */
function textOf(file) {
  const buf = fs.readFileSync(path.join(ROOT, file));
  return buf.subarray(0, 8000).includes(0) ? null : buf.toString('utf8');
}

test('no env file, key or login file is tracked, or would be on the next `git add`', { skip }, () => {
  const found = wouldCommit().map((f) => [f, nameTrouble(f)]).filter(([, what]) => what);
  assert.deepEqual(found.map(([f, what]) => `${f} (${what})`), [], 'These must not be committed. Delete them, or move them out of the repository; if one was ever pushed, treat what it held as leaked.');
});

test('nothing tracked is shaped like a real credential', { skip }, () => {
  const found = [];
  for (const file of wouldCommit()) {
    const text = textOf(file);
    if (text === null) continue;
    text.split('\n').forEach((line, n) => {
      for (const [what, re] of CREDENTIALS) if (re.test(line)) found.push(`${file}:${n + 1} (${what})`);
    });
  }
  assert.deepEqual(found, [], 'If one of these is real, revoke it now: deleting the line does not un-publish it. If it is a made-up value for a test, write it in two pieces (\'sk_\' + \'live_…\') so it is not shaped like a real one.');
});

test("the repository's own agent files hold no synced notes", { skip }, () => {
  // harnessmem writes a person's memories into files like these. In its own repository that would publish the
  // maintainer's notes, so the block may appear only where it is an example: the docs, the source and the tests.
  const example = (f) => /^(src|test|docs|film|scripts)\//.test(f) || f === 'README.md' || f === 'CHANGELOG.md';
  const found = wouldCommit().filter((f) => !example(f) && (textOf(f) || '').includes('<!-- harnessmem:start'));
  assert.deepEqual(found, [], 'These files carry a harnessmem block, which is somebody\'s own memory. Run `harnessmem uninstall` in this checkout, or delete the block, before committing.');
});

test('.gitignore keeps env files, keys and login files out', { skip }, () => {
  const ignored = (name) => git('check-ignore', '-q', '--no-index', name).status === 0;
  for (const name of ['.env', '.env.local', 'film/.env.production', 'prod.env', '.dev.vars', 'server.pem', 'private.key', 'id_rsa', 'id_ed25519.pub', '.npmrc', '.netrc', '.git-credentials', '.claude/settings.local.json', '.harnessmem/user/1234abcd.md', '.DS_Store', 'harnessmem-0.0.0.tgz']) {
    assert.ok(ignored(name), `${name} should be ignored by .gitignore`);
  }
  for (const name of ['.env.example', 'src/sync.js', '.claude/settings.json', 'docs/SECURITY.md']) assert.ok(!ignored(name), `${name} should not be ignored`);
});

test('the npm package holds only committed files from the folders it lists', { skip }, () => {
  // npm packs what is on disk, not what is committed: a stray file in src/ or docs/ would be published.
  const packed = run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts']);
  if (packed.error || packed.status !== 0) return; // no npm here: nothing is being published from this machine either
  const files = JSON.parse(packed.stdout)[0].files.map((f) => f.path);
  const tracked = new Set(list('--cached'));
  const expected = (f) => ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE'].includes(f) || /^(bin|src|docs)\//.test(f);
  assert.deepEqual(files.filter((f) => !expected(f)), [], 'files outside bin/, src/, docs/ and the four top-level files would be published');
  assert.deepEqual(files.filter((f) => !tracked.has(f)), [], 'files that are not committed would be published');
  assert.deepEqual(files.filter((f) => nameTrouble(f) || path.posix.basename(f).startsWith('.')), [], 'a hidden or secret file would be published');
  assert.ok(files.length > 20, 'the package should hold the tool');
});
