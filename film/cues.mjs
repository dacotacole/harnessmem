#!/usr/bin/env node
// Writes cues.json: the moments the sound has to hit, as { id, t } in seconds, computed by the same code the scenes
// use (js/timeline.js) from timing.json and transcript.json. Rerun it whenever either changes.
//   node film/cues.mjs <data-dir>        reads <data-dir>/timing.json and transcript.json, writes <data-dir>/cues.json
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(process.argv[2] || '.');
const mod = { exports: {} };
new Function('module', 'exports', readFileSync(join(here, 'js', 'timeline.js'), 'utf8'))(mod, mod.exports);
const timing = JSON.parse(readFileSync(join(dir, 'timing.json'), 'utf8'));
const transcript = JSON.parse(readFileSync(join(dir, 'transcript.json'), 'utf8'));
const tl = mod.exports.build(timing, transcript);
const shots = Object.entries(tl.shot).map(([n, s]) => ({ shot: Number(n), start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000 }));
writeFileSync(join(dir, 'cues.json'), `${JSON.stringify({ total: tl.total, voice: timing.voice, shots, cues: tl.cues }, null, 1)}\n`);
console.log(`wrote ${join(dir, 'cues.json')}: ${tl.cues.length} cues over ${tl.total} s`);
if (process.argv.includes('--print')) for (const c of tl.cues) console.log(`${c.t.toFixed(3).padStart(7)}  ${c.id}`);
