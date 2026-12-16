// Render the film in two stages.
//   1. Frames: Chromium draws every frame (seek(t) is exact) at full device resolution, and several workers save
//      them as lossless PNG, each taking the next unclaimed stretch. A stopped render resumes frame by frame.
//   2. Encodes, each straight from those frames: native 4K as 8-bit H.264 (the most widely supported), with --master a
//      10-bit HEVC master (smoother dark gradients than any 8-bit file can hold), and with --hd a 1080p copy
//      downscaled from the 4K frames. Each output is one continuous encode, so there are no joins.
//
//   node film/render.mjs --data <dir> --audio <mix.wav> --out film-4k60.mp4 --master film-4k60-10bit.mp4 --hd film-1080p60.mp4
//   node film/render.mjs --data <dir> --music <bed.wav> --out film-4k60.mp4      (narration and a bed, mixed and normalised here)
//   node film/render.mjs --data <dir> --still 12.5 --out frame.png            (one frame, for checking the design)
//   node film/render.mjs --data <dir> --verify                                (check every frame depends on its time alone)
//   node film/render.mjs --data <dir> --work <dir> --check                    (check saved frames where stretches join)
//
// <dir> holds timing.json, transcript.json and narration.wav (see film/README.md).
// Sound: --audio <file> is a finished mix (voice and music), used as it is: no mixing and no second normalisation.
//        Without it, the narration is used, with --music <file> mixed under it, and normalised to -16 LUFS here.
// Fonts: on Linux, Chromium is shown only the fonts in film/fonts (through its own fontconfig file), so every
//        machine draws the film with the same files. Elsewhere, install the fonts in film/fonts first.
// Options: --scale 2 (device pixels per CSS pixel: 2 = 3840x2160, 1 = 1920x1080)  --fps 60  --workers 3
//          --crf 12 (H.264)  --crf10 12 (HEVC)  --preset slow  --from <s> --to <s>
//          --work <dir>: where the frames (lossless, about 6 MB each at 4K: 23 GB for the film) and the audio are kept
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const dataDir = resolve(arg('data', '/tmp/film-out'));
const out = resolve(arg('out', 'film.mp4'));
const hd = arg('hd', null) && resolve(arg('hd'));
const master = arg('master', null) && resolve(arg('master'));
const scale = Number(arg('scale', 2));
const fps = Number(arg('fps', 60));
const workers = Number(arg('workers', 3));
const crf = String(arg('crf', 12));
const crf10 = String(arg('crf10', 12));
const preset = arg('preset', 'slow');
const still = arg('still', null);
const music = arg('music', null) && resolve(arg('music'));
const finished = arg('audio', null) && resolve(arg('audio'));
if (finished && music) throw new Error('--audio is a finished mix: give it alone, without --music');
if (finished && !existsSync(finished)) throw new Error(`${finished} does not exist`);
const timing = JSON.parse(readFileSync(join(dataDir, 'timing.json'), 'utf8'));
const transcript = JSON.parse(readFileSync(join(dataDir, 'transcript.json'), 'utf8'));
const from = Number(arg('from', 0));
const to = Number(arg('to', timing.total));
const work = resolve(arg('work', `${out}.work`));
const W = 1920 * scale, H = 1080 * scale;
const min = (ms) => `${(ms / 60000).toFixed(1)} min`;

const ffmpeg = (args, opts = {}) => new Promise((res, rej) => {
  const p = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: [opts.stdin ? 'pipe' : 'ignore', 'inherit', 'inherit'] });
  p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}: ${args.slice(-1)[0]}`))));
  if (opts.stdin) opts.stdin(p);
});

// The fonts the film draws with are files in film/fonts: Inter and JetBrains Mono, and DejaVu Sans and DejaVu Sans Mono
// for the two signs those lack (❯ and ✻). On Linux, Chromium gets a fontconfig file that lists that folder and nothing
// else, so the frames are the same on any machine, and a missing font fails loudly instead of being swapped for another.
const fontsDir = join(here, 'fonts');
const fontFiles = readdirSync(fontsDir).filter((f) => /\.(otf|ttf)$/.test(f)).sort();
let browserEnv = process.env;
if (process.platform === 'linux') {
  const fc = mkdtempSync(join(tmpdir(), 'film-fonts-'));
  writeFileSync(join(fc, 'fonts.conf'), `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">\n<fontconfig>\n  <dir>${fontsDir.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</dir>\n  <cachedir>${join(fc, 'cache')}</cachedir>\n</fontconfig>\n`);
  browserEnv = { ...process.env, FONTCONFIG_FILE: join(fc, 'fonts.conf') };
  process.on('exit', () => rmSync(fc, { recursive: true, force: true }));
} else console.error(`not Linux: Chromium uses the fonts installed here, so install the ones in ${fontsDir} first`);

/** A browser page showing the film at full device resolution, with a capture() that returns lossless PNG.
 *  --disable-partial-raster: redrawing only the changed part of a tile can round a few edge pixels differently from
 *  drawing it whole, which made a 1080p frame depend on the frame drawn before it; whole tiles are always drawn. */
async function open() {
  const browser = await chromium.launch({ env: browserEnv, args: ['--font-render-hinting=none', '--disable-lcd-text', '--force-color-profile=srgb', '--hide-scrollbars', '--disable-partial-raster'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: scale });
  page.on('pageerror', (e) => { console.error('page error:', e.message); process.exitCode = 1; });
  page.on('console', (m) => { if (m.type() === 'error') console.error('console:', m.text()); });
  await page.addInitScript((d) => { window.__DATA__ = d; }, { timing, transcript });
  const cdp = await page.context().newCDPSession(page);
  // Captures through this session follow its own device metrics, so set the pixel density here too.
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: scale, mobile: false });
  await page.goto(pathToFileURL(join(here, 'index.html')).href);
  await page.waitForFunction('window.__ready === true');
  await page.evaluate(() => document.fonts.ready);
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  if (dpr !== scale) throw new Error(`page renders at ${dpr}x, wanted ${scale}x`);
  const capture = async (t) => {
    await page.evaluate((x) => window.seek(x), t);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, captureBeyondViewport: false });
    return Buffer.from(data, 'base64');
  };
  return { browser, capture };
}

/** A page that survives a failed capture (a busy or killed browser): it reopens and draws the frame again. Every
 *  frame depends on its time alone, so drawing it again in a fresh page gives the same pixels. */
async function sturdy() {
  let page = await open();
  return {
    async capture(t) {
      for (let attempt = 1; ; attempt++) {
        try { return await page.capture(t); } catch (e) {
          if (attempt >= 4) throw e;
          console.error(`capture at ${t.toFixed(3)}s failed (${String(e.message).split('\n')[0]}); reopening the browser, attempt ${attempt + 1}`);
          try { await page.browser.close(); } catch { /* already gone */ }
          page = await open();
        }
      }
    },
    close: () => page.browser.close().catch(() => {}),
  };
}

/** Every frame must depend on t alone: the workers draw stretches of the film out of order. Draw each given time
 *  twice, once straight after the frame before it and once after a frame from far away, and insist on identical pixels. */
async function verifyPure(capture, times) {
  for (const t of times) {
    await capture(Math.max(from, t - 1 / fps)); const a = await capture(t);
    await capture(t < (from + to) / 2 ? to - 0.5 : from + 0.5); const b = await capture(t);
    if (!a.equals(b)) throw new Error(`the frame at ${t.toFixed(3)}s changes with the frame drawn before it; seek(t) must depend on t alone`);
  }
}
const spread = (n) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 0.5)) / n);

// Frames are numbered from --from, and a saved frame is reused as it is. So a work folder only ever holds frames of
// one design, browser build, size, rate and start: anything else would mix two films without a visible error.
const frames = join(work, 'frames');
const frameFile = (i) => join(frames, `f${String(i).padStart(5, '0')}.png`);
const total = Math.round((to - from) * fps);
const CHUNK = fps; // a worker takes one second at a time; neighbouring frames are drawn in order within it
const design = createHash('sha256');
for (const f of [join(here, 'film.js'), join(here, 'index.html'), ...fontFiles.map((f) => join(fontsDir, f)), join(dataDir, 'timing.json'), join(dataDir, 'transcript.json')]) design.update(readFileSync(f));
const stamp = `${JSON.stringify({ design: design.digest('hex').slice(0, 16), browser: chromium.executablePath(), scale, fps, from }, null, 2)}\n`;
const stampFile = join(work, 'stamp.json');
const ours = () => (existsSync(stampFile) ? readFileSync(stampFile, 'utf8') === stamp : !existsSync(frames) || !readdirSync(frames).some((f) => f.endsWith('.png')));
const notOurs = () => new Error(`${frames} holds frames of a different render (another design, browser, size, rate or start); use a new --work folder, or empty this one`);

if (process.argv.includes('--check')) {
  // The saved frames, checked where a dependence on the frame drawn before would show: a worker draws the first frame
  // of each one-second stretch straight after a jump from elsewhere in the film. Draw each again after its true
  // predecessor, in a fresh browser, and insist on the same bytes.
  if (!existsSync(stampFile) || !ours()) throw notOurs();
  const p = await sturdy();
  const starts = [], differ = [];
  for (let k = CHUNK; k < total; k += CHUNK) if (existsSync(frameFile(k))) starts.push(k);
  for (const k of starts) {
    await p.capture(from + (k - 1) / fps);
    if (!(await p.capture(from + k / fps)).equals(readFileSync(frameFile(k)))) differ.push(k);
  }
  await p.close();
  console.log(`${starts.length - differ.length} of ${starts.length} stretch starts are identical when drawn after their true predecessor${differ.length ? `; different: ${differ.join(' ')}` : ''}`);
  process.exit(differ.length ? 1 : process.exitCode || 0);
}

if (process.argv.includes('--verify')) {
  const p = await sturdy();
  const times = spread(12);
  await verifyPure(p.capture, times);
  await p.close();
  console.log(`every frame checked depends on its time alone (${times.length} times, each drawn after a near and a far frame)`);
  process.exit(process.exitCode || 0);
}

if (still !== null) {
  const p = await sturdy();
  writeFileSync(out, await p.capture(Number(still)));
  await p.close();
  console.log(`wrote ${out} (${W}x${H})`);
  process.exit(process.exitCode || 0);
}

// ---- 1. frames ----
if (!ours()) throw notOurs();
mkdirSync(frames, { recursive: true });
writeFileSync(stampFile, stamp);
const missing = Array.from({ length: total }, (_, i) => i).filter((i) => !existsSync(frameFile(i)));
const queue = [];
for (let k = 0; k < missing.length; k += CHUNK) queue.push(missing.slice(k, k + CHUNK));
console.log(`${W}x${H} at ${fps} fps: ${total} frames, ${total - missing.length} already drawn, ${workers} workers`);

const started = Date.now();
if (missing.length) {
  { // before spending an hour: drawing out of order is only safe if no frame depends on the one drawn before it
    const p = await sturdy();
    await verifyPure(p.capture, spread(12));
    await p.close();
    console.log('checked: frames depend on their time alone (12 times across the film, each after a near and a far frame)');
  }
  let drawn = 0;
  const worker = async () => {
    const p = await sturdy();
    for (let chunk; (chunk = queue.shift());) {
      for (const i of chunk) {
        const png = await p.capture(from + i / fps);
        writeFileSync(`${frameFile(i)}.tmp`, png);
        renameSync(`${frameFile(i)}.tmp`, frameFile(i));
        drawn++;
      }
      if (drawn % (fps * 5) < CHUNK) {
        const el = Date.now() - started;
        console.log(`frames: ${drawn}/${missing.length} drawn, ${min(el)}, ~${min((el / drawn) * (missing.length - drawn))} left`);
      }
    }
    await p.close();
  };
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, worker));
  console.log(`frames: all ${total} drawn in ${min(Date.now() - started)}`);
}
for (let i = 0; i < total; i++) if (!existsSync(frameFile(i))) throw new Error(`frame ${i} is missing`);

// ---- audio ----
// A finished mix (--audio) is used as it is: only cut to the stretch being rendered, with no mixing and no second
// normalisation. Otherwise: the narration (centred) plus --music, normalised to -16 LUFS with a -1.5 dBTP ceiling (two passes).
let audio = join(work, 'audio.wav');
if (finished) {
  audio = join(work, 'audio-finished.wav');
  await ffmpeg(['-i', finished, '-ss', String(from), '-t', String(to - from), '-c:a', 'pcm_f32le', audio]);
} else {
  const mix = join(work, 'mix.wav');
  const mixArgs = music
    ? ['-i', join(dataDir, 'narration.wav'), '-i', music, '-filter_complex', '[0:a]aresample=48000,aformat=channel_layouts=stereo[v];[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.5[m];[v][m]amix=inputs=2:duration=first:normalize=0[a]', '-map', '[a]']
    : ['-i', join(dataDir, 'narration.wav'), '-af', 'aresample=48000,aformat=channel_layouts=stereo'];
  await ffmpeg([...mixArgs, '-ss', String(from), '-t', String(to - from), '-c:a', 'pcm_f32le', mix]);
  const meas = spawnSync('ffmpeg', ['-hide_banner', '-i', mix, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = JSON.parse(meas.slice(meas.lastIndexOf('{'), meas.lastIndexOf('}') + 1));
  await ffmpeg(['-i', mix, '-af', `loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`, '-ar', '48000', '-c:a', 'pcm_s24le', audio]);
}

// ---- 2. encodes ----
// The numbers behind these settings (measured against lossless 4K frames of this film) are in film/README.md.
const TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
const AVC = (level) => ['-c:v', 'libx264', '-preset', preset, '-crf', crf, '-tune', 'film', '-profile:v', 'high', '-level:v', level,
  '-x264-params', 'aq-mode=3', '-pix_fmt', 'yuv420p', ...TAGS];
const HEVC10 = ['-c:v', 'libx265', '-preset', preset, '-crf', crf10, '-profile:v', 'main10', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le',
  '-x265-params', 'log-level=error:aq-mode=3:colorprim=bt709:transfer=bt709:colormatrix=bt709:range=limited', ...TAGS];
// Chromium draws sRGB; HD and 4K players expect BT.709 YUV. Convert with the right matrix and full-quality chroma.
// A size, when given, is applied by the same scaler, so the picture is rounded to whole values once, not twice.
const TO709 = (fmt, size = '') => `scale=${size}out_color_matrix=bt709:out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=${fmt}`;
const AUDIO = ['-c:a', 'aac', '-b:a', '320k'];
const encode = async (vf, codec, file) => {
  const t0 = Date.now();
  await ffmpeg(['-framerate', String(fps), '-i', join(frames, 'f%05d.png'), '-i', audio, '-map', '0:v', '-map', '1:a',
    '-vf', vf, ...codec, ...AUDIO, '-t', String(to - from), '-movflags', '+faststart', file]);
  console.log(`wrote ${file} (${min(Date.now() - t0)})`);
};
// Each encode is its own process reading the frames, so none waits on or buffers for another. The 1080p copy is
// downscaled from the lossless 4K frames, so it is supersampled (cleaner edges than a native 1080p render) and
// loses quality once, not twice as it would going through a 4K encode first.
await Promise.all([
  encode(TO709('yuv420p'), AVC(scale >= 2 ? '5.2' : '4.2'), out)
    .then(() => hd && scale > 1 && encode(TO709('yuv420p', '1920:1080:'), AVC('4.2'), hd)),
  master && encode(TO709('yuv420p10le'), HEVC10, master),
]);
console.log(`done in ${min(Date.now() - started)}; the lossless frames are kept in ${frames}`);
