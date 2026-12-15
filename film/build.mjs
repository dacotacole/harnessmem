#!/usr/bin/env node
// One command from a data folder to finished films: the cues, then the sound laid on them, then the picture with that
// sound. Run it again whenever timing.json (a new voice) or transcript.json (a new capture) changes.
//
//   node film/build.mjs --data <dir> --work <scratch> [--draft | --master] [--out <dir>] [--name harnessmem-launch]
//
// <dir> holds timing.json, narration.wav and transcript.json. Steps:
//   1. node film/cues.mjs <dir>                          -> cues.json
//   2. python3 film/sound.py --data <dir> --work <scratch>/sound/work  -> music.wav, sfx.wav, mix-full.wav, mix-sfx.wav, mix-voice.wav
//   3. node film/render.mjs --audio <dir>/mix-full.wav   -> the film; and the same frames with mix-sfx.wav (no music)
// --draft (default): 1920x1080 at 30 fps, <name>-1080p30.mp4 and <name>-sfx-1080p30.mp4.
// --master: 3840x2160 at 60 fps, H.264 4K, 10-bit HEVC 4K and a 1080p60 copy, each with the full mix, and a 1080p60
//           copy with the effects-only mix.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const data = resolve(arg('data', '.'));
const scratch = resolve(arg('work', join(data, 'build-work')));
const out = resolve(arg('out', data));
const name = arg('name', 'harnessmem-launch');
const master = process.argv.includes('--master');
mkdirSync(out, { recursive: true });

const run = (cmd, args) => {
  const t0 = Date.now();
  console.log(`\n$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.status !== 0) { console.error(`${cmd} failed (exit ${r.status})`); process.exit(r.status || 1); }
  console.log(`  (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
};

run('node', [join(here, 'cues.mjs'), data]);
run('python3', [join(here, 'sound.py'), '--data', data, '--work', join(scratch, 'sound', 'work')]);
const full = join(data, 'mix-full.wav'), sfx = join(data, 'mix-sfx.wav');
if (!master) {
  const work = join(scratch, 'frames-1080p30');
  const base = ['--data', data, '--scale', '1', '--fps', '30', '--preset', 'medium', '--work', work];
  run('node', [join(here, 'render.mjs'), ...base, '--audio', full, '--out', join(out, `${name}-1080p30.mp4`)]);
  run('node', [join(here, 'render.mjs'), ...base, '--audio', sfx, '--out', join(out, `${name}-sfx-1080p30.mp4`)]);
  run('node', [join(here, 'render.mjs'), ...base, '--check']);
} else {
  const work = join(scratch, 'frames-4k60');
  const base = ['--data', data, '--scale', '2', '--fps', '60', '--work', work];
  run('node', [join(here, 'render.mjs'), ...base, '--audio', full, '--out', join(out, `${name}-4k60.mp4`),
    '--master', join(out, `${name}-4k60-10bit.mp4`), '--hd', join(out, `${name}-1080p60.mp4`)]);
  run('node', [join(here, 'render.mjs'), ...base, '--audio', sfx, '--out', join(out, `${name}-sfx-4k60.mp4`), '--hd', join(out, `${name}-sfx-1080p60.mp4`)]);
  run('node', [join(here, 'render.mjs'), ...base, '--check']);
}
