import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { context } from '../src/sync.js';
import { decide } from '../src/accounts.js';

export const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'harnessmem.js');

// Everything this test process makes in the temporary folder goes under one folder of its own, removed when
// the process ends. os.tmpdir() reads these variables each time it is called, so a test that makes its own
// temporary folder lands there too, and so does every harnessmem the tests start.
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-test-')));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = TMP;
// Node writes a warning to stderr when NO_COLOR and FORCE_COLOR are both set, and the tests set NO_COLOR for
// every harnessmem they start. `node --test` run in a terminal sets FORCE_COLOR for each test file it starts
// (so does a shell or an agent that wants colour), and that must not change what a test sees.
delete process.env.FORCE_COLOR;
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* left for the system to clear */ } });

/** A throwaway home directory with the given files in it. */
export function sandbox(files = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-')));
  const write = (rel, text) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const read = (rel) => fs.readFileSync(path.join(home, rel), 'utf8');
  const has = (rel) => fs.existsSync(path.join(home, rel));
  const ctx = (cwd = '', writeProject = true) => {
    const c = context({ cwd: path.join(home, cwd), env: { HARNESSMEM_HOME_DIR: home } });
    if (writeProject) c.config.write_project_files = true;
    return c;
  };
  const env = { ...process.env, HARNESSMEM_HOME_DIR: home, NO_COLOR: '1' };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.CURSOR_PROJECT_DIR;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.T3CODE_HOME;
  delete env.FORCE_COLOR; // set again by a test since this file was loaded: see the note above
  // Which agent happens to be running the suite must not change what harnessmem prints.
  for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CODEX_SANDBOX')) delete env[k];
  /** Run the real command line. Returns { status, stdout, stderr }. */
  const run = (args, { cwd = '', input = '', person = false, vars = {} } = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...env, ...(person ? { HARNESSMEM_SHOW_HELD: '1' } : {}), ...vars }, cwd: path.join(home, cwd), input });
  const git = (cwd, ...args) => spawnSync('git', ['-C', path.join(home, cwd), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  return { home, write, read, has, ctx, run, git, env };
}

/** Answer "share everything" for every account and harness a context found but nobody has decided about yet. */
export function acceptAll(ctx) {
  for (const slot of ctx.accounts.pending) decide(ctx, slot.key, 'share');
}
