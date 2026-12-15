// A store remote that never answers: kept apart from the other machine tests because it waits out
// the whole timeout, so the rest of the suite runs alongside it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sandbox } from './helpers.js';

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function machine(files = {}) {
  const s = sandbox(files);
  made.push(s.home);
  return s;
}

test('a remote that never answers costs one timeout, one plain message and no leftover processes', () => {
  const s = machine({ '.claude/CLAUDE.md': '- A fact.\n' });
  // Unlike any other run's: the check below looks at every process on the machine, and suites run side by side.
  const marker = `41.${process.pid}`;
  s.write('hang-ssh.sh', `#!/bin/sh\nsleep ${marker}\n`);
  fs.chmodSync(path.join(s.home, 'hang-ssh.sh'), 0o755);
  assert.equal(s.run(['remote', 'ssh://git@example.invalid/store.git', '--offline']).status, 0);
  const t = Date.now();
  const out = s.run(['sync'], { vars: { GIT_SSH_COMMAND: path.join(s.home, 'hang-ssh.sh') } });
  const took = Date.now() - t;
  assert.equal(out.status, 0, out.stderr);
  assert.ok(took < 20000, `sync took ${took}ms`);
  assert.doesNotMatch(out.stdout, /Everything is already in sync/);
  assert.doesNotMatch(out.stdout, /Could not push/);
  assert.match(out.stdout, /Could not reach the memory remote: it did not answer within 15 seconds\. Working from the local copy; check the address with `harnessmem remote`/);
  const left = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.includes(`sleep ${marker}`));
  assert.deepEqual(left, [], 'no process is left behind');
});
