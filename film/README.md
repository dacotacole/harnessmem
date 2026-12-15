# The launch film

A 44-second launch film, rendered from code. Nothing here ships in the npm package.

What is real and what is drawn:

- **Real:** every line of harnessmem output, and every file's contents, in the film. `capture.mjs` runs the actual tool in a throwaway home, in a terminal, answers its prompts, and records what it printed (with its colours) and what it wrote into each agent's file. The scenes replay contiguous runs of those lines: they crop, and never reword.
- **Drawn:** the Monday/Tuesday cards, the `npm install zod` line and lockfile chip, and the three agent sessions in shot 9. They are drawn for illustration, not screenshots, and the film says so on screen.
- **Synthesised:** the voice (Phonon, below) and the music and effects (`sound.py`, below).

## The voice

The narration is **Phonon 31M English by Gradium, voice "Harper"**, at pace 0.1 (a little slower than its natural read). The model and its voices are under the Apache License 2.0: free to use in this film, with no attribution required. It runs on the CPU, and downloads itself from Hugging Face (`hf://gradium/phonon-31m-en`) on first use.

`narrate.py` speaks each sentence of `script.json` and writes `narration.wav` and `timing.json`: the start and end of every sentence, the start of each phrase (`phrases`, from the pauses), and the start and end of every word of the caption (`words`, by forced alignment). The film times itself from these.

```sh
pip install ptts soundfile numpy            # the Phonon engine
pip install torch torchaudio                # the per-word alignment (skip it with --no-words)
python film/narrate.py --out $D --voice Harper --pace 0.1
python film/narrate.py --out $D --engine kokoro --models /path/to/kokoro --voice af_heart   # the old film's voice (pip install kokoro-onnx)
```

Phonon samples its output, so each run (or each seed) is a slightly different read. To change only the pauses of a read you already like, edit the gaps in `script.json` and run `python film/regap.py --in <folder with that read> --out $D`: it lays the same sentences out again with the new gaps, and moves `phrases` and `words` with them. When one sentence's wording changes, voice that sentence alone (`narrate.py --script` with a script holding only it, `--takes 8 --utmos …` to keep the best of eight) and add `--replace <id>=<that folder>`: the other sentences stay sample-identical. Sentence 6 of this film was made that way.


## Make it

You need Node, Chromium with Playwright, `ffmpeg`, `script` (util-linux), and Python with the voice's packages (below).

```sh
D=/tmp/film-data
python film/narrate.py --out $D --voice Harper --pace 0.1            # narration.wav + timing.json (script.json is the script)
TMPDIR=/some/scratch node film/capture.mjs $D                       # transcript.json, from a real run in a throwaway home
node film/cues.mjs $D                                               # cues.json: the moments the sound hits
node film/stills.mjs --data $D --out stills                         # a held still of every shot, at 1080 and 390 wide, and contact sheets
node film/render.mjs --data $D --verify                             # every frame depends on its time alone
node film/stills.mjs --data $D --fonts                              # every glyph drawn with a bundled face
node film/render.mjs --data $D --scale 1 --fps 30 --out draft.mp4   # a quick 1080p30 draft
python3 film/sound.py --data $D --work /some/scratch/sound/work      # music, effects and the finished mixes, on the cues
node film/render.mjs --data $D --audio $D/mix-full.wav --out film-4k60.mp4 --master film-4k60-10bit.mp4 --hd film-1080p60.mp4
```

Or all of cues, sound and render in one command, whenever the voice or the capture changes:

```sh
node film/build.mjs --data $D --work /some/scratch --name draft      # 1080p30, with the full mix and with effects only
node film/build.mjs --data $D --work /some/scratch --master          # 4K60 H.264, 4K60 10-bit HEVC, 1080p60, and an effects-only copy
```

`--audio` takes a finished mix and uses it as it is (no mixing, no second normalisation); without it, `render.mjs` mixes the narration (and `--music`) and normalises as before. Cuts that are not tied to the voice (the five files in shot 3, the rows, the session cards and ticks) land on the music's beat grid, set by `BEAT` in `js/timeline.js`.

Every frame is a function of time (`window.seek(t)` in `js/film.js`). Every shot and cue is placed by `js/timeline.js` from `timing.json` (when each sentence is spoken, and where its phrases start) and `transcript.json`, so a new voice or a new capture re-times the whole film. The end card's install line is one setting in `js/settings.js`.

## How the picture is kept sharp

- **Flat, high-contrast design.** Flat fields of colour, no gradients, grain, glows or 3D: text stays vector-sharp, and a platform's re-encode has nothing to smear. Text arrives by hard cut or a hard-edged wipe; nothing fades or blurs.
- **Drawn at 4K, not upscaled.** Chromium draws each frame at 2 device pixels per CSS pixel (3840×2160), and frames leave the browser as lossless PNG.
- **Only the bundled fonts.** `node film/stills.mjs --data $D --fonts` asks Chromium, every 0.1 s of the film, which font it actually drew each piece of text with, and fails unless every one is a face from `fonts/`. Symbols the two faces lack (an app's run marker, the tick) are drawn as shapes.
- **Colour.** Frames are converted from sRGB to BT.709, what HD and 4K players expect, with full-precision chroma, and tagged as BT.709.
- **Lossless frames first, then the encodes.** Every frame is saved as a lossless PNG in `--work`. This design compresses well: one second at 4K60 measured 26 MB, and the 1080p30 draft's 1,329 frames take 194 MB, so the whole film at 4K60 is about 1 GB. Each output is then one continuous encode straight from those frames, so nothing is encoded twice and there are no joins.
- **4K: H.264 and a 10-bit HEVC master.** H.264 High (`slow`, CRF 12, level 5.2) is the most widely supported; HEVC Main 10 (`slow`, CRF 12, tagged `hvc1` for Apple players) avoids 8-bit rounding. The 1080p copies are downscaled from the lossless 4K frames by the same scaler that converts the colour, so they are supersampled and lose quality only once.
- **Every frame depends on its time alone.** Workers draw one-second stretches out of order. Before drawing, `render.mjs` draws 12 frames twice each, once after a near frame and once after a far one, and refuses to render unless the pixels are identical (`--verify` runs this check by itself). Afterwards, `--check` redraws the first frame of every stretch straight after the frame before it and compares the bytes.
- **One render per work folder.** `--work` records the design, browser build, size, frame rate and start time it was drawn with (`stamp.json`). The renderer refuses a folder that holds anything else, so a resumed render can never mix frames from two films. A stopped render resumes where it left off; with every frame in place, a rerun only encodes (which is how `build.mjs` makes the effects-only copy from the same frames).
- **Audio.** `sound.py` writes finished mixes, each normalised to -16 LUFS integrated with a true-peak ceiling (measured at about -1.9 dBTP); `render.mjs --audio` muxes one as it is. Without `--audio`, `render.mjs` mixes the narration (and `--music`) itself and normalises it to -16 LUFS, -1.5 dBTP.

Measured on a 4-core machine: the whole `build.mjs` draft (cues, sound, 1,329 frames at 1080p30, two encodes, the seam check) takes about 1.5 minutes; drawing one second at 4K60 took about 15 seconds with 3 workers. `--scale 1 --fps 30` gives a quick draft.

## The sound

`sound.py` synthesises the music (100 BPM: a beat is 0.6 s) and every effect from code, so there is nothing to license, and lays them on `cues.json`. `sound/synth.py` holds its instruments; `sound/measure.py` checks the result by measurement: loudness, peaks, whether each effect starts within a frame of its cue, the silence before the keypress, and intelligibility by transcription. Cuts that are not tied to the voice land on its beat grid (`BEAT` in `js/timeline.js`).

## Files

| File | What it is |
|---|---|
| `script.json` | The narration: one entry per shot, with the caption shown and the phonetic text spoken |
| `narrate.py` | Speaks each sentence (Phonon Harper by default, or Kokoro) and writes `narration.wav` and `timing.json`, with phrase and word times |
| `regap.py` | Re-times a finished read to the gaps in `script.json`, keeping every sentence as it was spoken |
| `capture.mjs` | Runs harnessmem for real in a throwaway home and writes `transcript.json`: each command's output and each agent's file |
| `cues.mjs` | Writes `cues.json` from `timing.json` and `transcript.json` |
| `index.html`, `css/system.css` | The page and the design system (colours, type, captions, the terminal) |
| `js/settings.js` | The install line and the disclosure line |
| `js/timeline.js` | When every shot starts and everything in it happens; shared with `cues.mjs` |
| `js/scenes/*.js` | One file per shot or pair of shots, each a function from time to HTML |
| `js/film.js`, `js/lib.js` | `window.seek(t)`, and helpers |
| `fonts/` | Inter Display and JetBrains Mono, SIL OFL 1.1 (`OFL-1.1.txt`). `LICENSE-Inter.txt` and `LICENSE-JetBrainsMono.txt` are the Debian packages' copyright files these were copied from; they list Apache-2.0 for some files (Debian's JetBrains Mono packaging names it as the licence), so its text is here too, as `LICENSE-Apache-2.0.txt`. Either licence allows this use with no attribution |
| `stills.mjs` | The proof stills and contact sheets |
| `build.mjs` | Cues, sound and render in one command |
| `sound.py` | The music, the effects and the finished mixes, from `timing.json`, `cues.json` and `narration.wav` |
| `sound/synth.py`, `sound/measure.py` | The instruments; and the measurements that check the sound |
| `render.mjs` | Draws every frame in Chromium as a lossless PNG, checks frames depend on time alone, then encodes |
