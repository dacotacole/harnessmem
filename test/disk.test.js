import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, acquireLock, createOnce, failureReason, appendLine } from '../src/disk.js';
import { readHookLog } from '../src/hooks.js';

const DISK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'disk.js');

test('the hook log keeps its last lines, and a half-written line does not hide the rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-log-'));
  try {
    const file = path.join(dir, 'local', 'hooks.log');
    for (let i = 0; i < 450; i++) appendLine(file, JSON.stringify({ event: 'start', n: i }), 200);
    const kept = fs.readFileSync(file, 'utf8').trim().split('\n');
    assert.ok(kept.length <= 400 && kept.length >= 200, `${kept.length} lines`);
    assert.equal(JSON.parse(kept.at(-1)).n, 449);
    fs.appendFileSync(file, '{"event":"sta');
    assert.equal(readHookLog(dir, 3).length, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('failed writes are explained in plain words', () => {
  assert.match(failureReason({ code: 'EROFS' }), /read-only disk/);
  assert.match(failureReason({ code: 'EACCES' }), /read-only|permission/);
  assert.match(failureReason({ code: 'ENOSPC' }), /disk is full/);
});

test('writing a file keeps a symlink a link, keeps the file\'s permissions, and leaves no temporary file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-write-'));
  try {
    fs.mkdirSync(path.join(dir, 'dotfiles'));
    const real = path.join(dir, 'dotfiles', 'CLAUDE.md');
    fs.writeFileSync(real, 'old\n');
    fs.chmodSync(real, 0o640);
    const link = path.join(dir, 'CLAUDE.md');
    fs.symlinkSync('dotfiles/CLAUDE.md', link);
    writeFileAtomic(link, 'new\n');
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(real, 'utf8'), 'new\n');
    assert.equal(fs.statSync(real).mode & 0o777, 0o640);
    // A write that fails part way (here: a folder where the file should be) leaves nothing behind.
    fs.mkdirSync(path.join(dir, 'busy', 'x'), { recursive: true });
    assert.throws(() => writeFileAtomic(path.join(dir, 'busy'), 'text'));
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
    // A file only created once, however many try at the same moment.
    assert.equal(createOnce(path.join(dir, 'machine.json'), '{"id":"a"}'), true);
    assert.equal(createOnce(path.join(dir, 'machine.json'), '{"id":"b"}'), false);
    assert.equal(fs.readFileSync(path.join(dir, 'machine.json'), 'utf8'), '{"id":"a"}');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the sync lock: a second taker waits its turn, a dead owner\'s lock is taken over, and a quick taker gives up', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-lock-'));
  try {
    const lock = path.join(dir, 'sync.lock');
    // Held by another process for 300 ms: a taker willing to wait gets it once it is let go.
    const holder = spawn(process.execPath, ['--input-type=module', '-e', `
      import { acquireLock, sleep } from ${JSON.stringify(DISK)};
      const release = acquireLock(${JSON.stringify(lock)});
      process.stdout.write('held');
      sleep(300); release();`]);
    const ready = spawnSync(process.execPath, ['-e', `const fs=require('fs');const t=Date.now()+5000;while(!fs.existsSync(${JSON.stringify(lock)})&&Date.now()<t);`]);
    assert.equal(ready.status, 0);
    let t = Date.now();
    assert.equal(acquireLock(lock, { wait: 50 }), null, 'a quick taker gives up');
    assert.ok(Date.now() - t < 500);
    t = Date.now();
    const release = acquireLock(lock, { wait: 3000 });
    assert.ok(release, 'the patient taker got it');
    release();
    holder.kill();
    // A lock left by a process that has died is taken over at once.
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
    fs.writeFileSync(lock, JSON.stringify({ pid: Number(dead.stdout), host: os.hostname(), at: new Date().toISOString() }));
    t = Date.now();
    const again = acquireLock(lock, { wait: 0 });
    assert.ok(again, 'a dead owner\'s lock is taken over');
    assert.ok(Date.now() - t < 200);
    again();
    // So is one its owner never finished writing, once it is a few seconds old.
    fs.writeFileSync(lock, '');
    const old = new Date(Date.now() - 5000);
    fs.utimesSync(lock, old, old);
    const third = acquireLock(lock, { wait: 0 });
    assert.ok(third);
    third();
    assert.equal(fs.existsSync(lock), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('on a disk that cannot make hard links, the lock still lets only one taker in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnessmem-nolink-'));
  const link = fs.linkSync;
  // What link() answers on FAT and on some network shares.
  fs.linkSync = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); };
  try {
    assert.equal(createOnce(path.join(dir, 'machine.json'), '{"id":"a"}'), true);
    assert.equal(createOnce(path.join(dir, 'machine.json'), '{"id":"b"}'), false);
    assert.equal(fs.readFileSync(path.join(dir, 'machine.json'), 'utf8'), '{"id":"a"}');
    const lock = path.join(dir, 'sync.lock');
    const release = acquireLock(lock);
    assert.equal(typeof release, 'function');
    // Another process finds it taken (this one's pid is alive, so the lock is not stale).
    const other = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      fs.linkSync = () => { throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' }); };
      const { acquireLock } = await import(${JSON.stringify(DISK)});
      process.stdout.write(acquireLock(${JSON.stringify(lock)}, { wait: 100 }) ? 'taken' : 'refused');
    `], { encoding: 'utf8' });
    assert.equal(other.stdout, 'refused', other.stderr);
    release();
    assert.equal(fs.existsSync(lock), false);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
  } finally { fs.linkSync = link; fs.rmSync(dir, { recursive: true, force: true }); }
});
