#!/usr/bin/env node
// Proof that the film reads: for every shot, one still at the moment it is held, at 1920x1080 and shrunk to 390 wide
// (a phone in a feed), a contact sheet of each, and a contact sheet of 24 evenly spaced frames.
//   node film/stills.mjs --data <dir> --out <dir> [--at 12.5,20]      (--at: only those times, as at-<t>.png)
//   node film/stills.mjs --data <dir> --out <dir> --strips            (motion: 8 consecutive frames at 30 fps, in a row)
//   node film/stills.mjs --data <dir> --fonts [--step 0.1]            (every 0.1 s, the font Chromium really drew each
//        text with; fails unless every one is a bundled face, Inter Display or JetBrains Mono, from film/fonts/)
// Needs Playwright's Chromium and ffmpeg.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const dataDir = resolve(arg('data', '.'));
const out = resolve(arg('out', 'stills'));
mkdirSync(out, { recursive: true });
const timing = JSON.parse(readFileSync(join(dataDir, 'timing.json'), 'utf8'));
const transcript = JSON.parse(readFileSync(join(dataDir, 'transcript.json'), 'utf8'));

const browser = await chromium.launch({ args: ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => { console.error('page error:', e.message); process.exitCode = 1; });
await page.addInitScript((d) => { window.__DATA__ = d; }, { timing, transcript });
await page.goto(pathToFileURL(join(here, 'index.html')).href);
await page.waitForFunction('window.__ready === true');
const shot = async (t, file) => { await page.evaluate((x) => window.seek(x), t); writeFileSync(file, await page.screenshot({ type: 'png' })); };
const small = (src, dst) => spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-vf', 'scale=390:-1:flags=area', dst]);
const sheet = (files, cols, dst, w) => {
  const inputs = files.flatMap((f) => ['-i', f]);
  const rows = Math.ceil(files.length / cols);
  const layout = files.map((_, i) => `${(i % cols) ? Array.from({ length: i % cols }, (_, k) => `w${k}`).join('+') : '0'}_${Math.floor(i / cols) ? Array.from({ length: Math.floor(i / cols) }, (_, k) => `h${k}`).join('+') : '0'}`).join('|');
  const scaled = files.map((_, i) => `[${i}:v]scale=${w}:-1:flags=area,pad=iw+8:ih+8:4:4:color=0x777777[v${i}]`).join(';');
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', `${scaled};${files.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${files.length}:layout=${layout}:fill=0x777777`, dst]);
  return rows;
};

const at = arg('at', null);
if (process.argv.includes('--fonts')) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const step = Number(arg('step', 0.1));
  const total = await page.evaluate(() => window.FILM.tl.total);
  const ok = (f) => f.isCustomFont && /^(Inter Display|JetBrains Mono)/.test(f.familyName);
  const bad = new Map(); const used = new Map(); let checked = 0;
  for (let t = 0; t <= total + 1e-9; t += step) {
    await page.evaluate((x) => window.seek(x), t);
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '#frame *' });
    for (const nodeId of nodeIds) {
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      for (const f of fonts) {
        checked++;
        const key = `${f.familyName}${f.isCustomFont ? '' : ' (system)'}`;
        used.set(key, (used.get(key) || 0) + f.glyphCount);
        if (!ok(f)) {
          const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId });
          if (!bad.has(key)) bad.set(key, []);
          if (bad.get(key).length < 5) bad.get(key).push(`${t.toFixed(1)} s: ${outerHTML.replace(/\s+/g, ' ').slice(0, 160)}`);
        }
      }
    }
  }
  console.log(`fonts drawn, every ${step} s over ${total.toFixed(1)} s (${checked} text runs): ${[...used].map(([k, n]) => `${k} ${n} glyphs`).join('; ')}`);
  if (bad.size) { for (const [k, v] of bad) console.error(`NOT BUNDLED: ${k}\n  ${v.join('\n  ')}`); process.exitCode = 1; } else console.log('every glyph was drawn with a bundled face');
} else if (process.argv.includes('--strips')) {
  // Eight consecutive frames at 30 fps, 480 px wide each, in one row: the opening, and each moment as it happens.
  const c = await page.evaluate(() => Object.fromEntries(window.FILM.tl.cues.map((x) => [x.id, x.t])));
  const strips = { '1-opening': 0, '2-catch': c.catch - 1 / 30, '3-stamp': c.stamp - 2 / 30, '4-key': c.key_1 - 2 / 30, '5-flood': c.settle - 1 / 30, '6-rows': c.row_1 - 2 / 30, '7-wordmark': c.wipe - 1 / 30 };
  for (const [name, t0] of Object.entries(strips)) {
    const files = [];
    for (let i = 0; i < 8; i++) { const f = join(out, `strip-${name}-${i}.png`); await shot(Math.max(0, t0 + i / 30), f); files.push(f); }
    const inputs = files.flatMap((f) => ['-i', f]);
    const scaled = files.map((_, i) => `[${i}:v]scale=480:-1:flags=area,pad=iw+6:ih:0:0:color=0x777777[v${i}]`).join(';');
    spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', `${scaled};${files.map((_, i) => `[v${i}]`).join('')}hstack=inputs=8`, join(out, `strip-${name}.png`)]);
    for (const f of files) spawnSync('rm', [f]);
    console.log(`strip ${name}: from ${t0.toFixed(3)} s`);
  }
} else if (at) {
  for (const t of at.split(',').map(Number)) { const f = join(out, `at-${t}.png`); await shot(t, f); small(f, join(out, `at-${t}-390.png`)); console.log(f); }
} else {
  const { tl } = await page.evaluate(() => ({ tl: { shot: window.FILM.tl.shot, total: window.FILM.tl.total } }));
  // The moment each shot is held: after its last arrival, before it cuts away.
  const held = {
    1: 1.5, 2: tl.shot[2].lockfile + 0.25, 3: tl.shot[3].boxes[4] + 0.3, 4: tl.shot[4].title + 0.6,
    5: Math.max(...tl.shot[5].lines) + 0.25, 6: tl.shot[6].written + 0.6, 7: tl.shot[7].deleted + 0.15,
    8: tl.shot[8].rows[4] + 0.5, 9: tl.shot[9].ticks[2] + 0.3, 10: tl.shot[10].words[2] + 0.3, 11: tl.total - 0.5,
  };
  // and the three moments: the catch, the giant 1, the flood
  const extra = { '05a-catch': tl.shot[5].catchAt + 0.2, '07a-pick': tl.shot[7].key - 0.15, '07b-one': tl.shot[7].key + 0.2, '07c-flood': (tl.shot[7].settle + tl.shot[7].floodEnd) / 2, '10a-server': tl.shot[10].words[0] + 0.2, '10b-account': tl.shot[10].words[1] + 0.2 };
  const big = [], phone = [];
  for (const [n, t] of [...Object.entries(held).map(([n, t]) => [String(n).padStart(2, '0'), t]), ...Object.entries(extra).map(([n, t]) => [n.padStart(3, '0'), t])].sort()) {
    const f = join(out, `shot${n}.png`), p = join(out, `shot${n}-390.png`);
    await shot(t, f); small(f, p); big.push(f); phone.push(p);
    console.log(`shot ${n} at ${t.toFixed(2)} s`);
  }
  sheet(big, 4, join(out, 'sheet-shots-1080.png'), 480);
  sheet(phone, 4, join(out, 'sheet-shots-390.png'), 390);
  const even = [];
  for (let i = 0; i < 24; i++) { const t = (tl.total * (i + 0.5)) / 24; const f = join(out, `even-${String(i).padStart(2, '0')}.png`); await shot(t, f); even.push(f); }
  sheet(even, 6, join(out, 'sheet-24.png'), 320);
  console.log(`wrote ${out}/sheet-shots-1080.png, sheet-shots-390.png, sheet-24.png`);
}
await browser.close();
