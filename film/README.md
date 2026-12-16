# The launch film

A one-minute film about harnessmem, rendered from code. Nothing here ships in the npm package.

## What is real, staged and synthesised

- **Real:** the two terminal scenes. `capture.mjs` runs harnessmem in a throwaway home folder, at a terminal, where Claude Code's file says "Use pnpm for installs." and Codex's says "Use npm for installs.". It runs the first sync, then `harnessmem review`, answering `1` (keep pnpm) and `y` (delete the losing line from Codex's file). The film shows what the tool printed, with its colours. It shows the first sync up to its line about review, and leaves out what comes after that line: the note about a first sync, and the question about hooks. It shows the review whole. It never rewrites a line. A line too long for the window wraps between its choices.
- **Staged:** the app windows. Claude Code, Codex, Grok Build, Antigravity and T3 Code are drawn in the style of each app. They are not screenshots, and what the agents say in them is scripted. The film says so on screen. The file each window shows is the one harnessmem keeps for that agent, and the window titles use the names harnessmem gives the agents (`src/adapters.js`). The account question is the one harnessmem asks the agent to put to you (`src/cards.js`).
- **Synthesised:** the voice, "Harper" from Phonon 31M English by Gradium (Apache-2.0), a small speech model that runs on the CPU, at pace 0.1. Kokoro's `af_heart` is still there as an option (`--engine kokoro`).
- **Music:** "Fire Place" by HoliznaCC0, from the album Winter Lofi, released under CC0 1.0 (public domain). The track and its licence record are in `music/`. `music.py` remasters it, cuts it to the film's timing and mixes it under the voice; the finished mix is given to the renderer as it is.

## Build it

You need Node, Chromium with Playwright, `ffmpeg` (with its `rubberband` filter) and `script`. For the voice and the music you also need Python with `ptts`, `onnxruntime`, `torch`, `torchaudio`, `pyloudnorm`, `numpy`, `scipy` and `soundfile`, and the UTMOS22 model (`utmos22_strong.onnx`), which scores the takes. Phonon downloads itself from Hugging Face on first use.

```sh
OUT=/tmp/film-out TAKES=/tmp/film-takes CHOSEN=/tmp/film-chosen

# 1. The voice. Phonon samples its output, so every take is a different reading: speak twelve takes of every
#    sentence and keep them all (in $TAKES/takes/), then listen, and check each with a speech recogniser.
python film/narrate.py --out $TAKES --takes 12 --utmos /path/to/utmos22_strong.onnx

# 2. Copy the chosen take of each sentence to $CHOSEN/<id>.wav, and lay them out with script.json's pauses.
#    To change a pause later, change its gap and run this again: the read stays the same.
python film/narrate.py --use $CHOSEN --out $OUT --level -23

# 3. What harnessmem really prints
node film/capture.mjs $OUT

# 4. The music, fitted to the narration's timing, and the finished mix (-16 LUFS, true peak at most -1.5 dBTP)
python film/music.py --track film/music/holiznacc0-fire-place.mp3 --map film/music/fire-place.map.json \
  --narration $OUT/narration.wav --timing $OUT/timing.json --out $OUT/music

# 5. One frame to check, then the film: a 1080p draft, or 4K at 60 fps (H.264), a 10-bit HEVC master and a 1080p copy
node film/render.mjs --data $OUT --still 20 --out frame.png
node film/render.mjs --data $OUT --audio $OUT/music/mix-full.wav --scale 1 --fps 30 --out draft-1080p30.mp4
node film/render.mjs --data $OUT --audio $OUT/music/mix-full.wav --out launch-4k60.mp4 \
  --master launch-4k60-10bit.mp4 --hd launch-1080p60.mp4
```

The takes in this film are seeds 1 (monday), 7 (tuesday), 9 (silos), 9 (title), 4 (conflict), 7 (settle), 6 (fanout), 12 (known), 3 (accounts), 10 (plain) and 11 (close). Keep the chosen files themselves, not only the seeds: the same seed is not promised to read the same way on another machine or another version of Phonon. `--level -23` gives every sentence the same loudness, so no line sits above or below the others.

`timing.json` says when each sentence starts and ends, and when each of its words is spoken. The picture follows it: a window lights as its name is said, and each pill on the closing card appears with its words. `music.py` follows it too: the title, the keypress and the end card land on downbeats, and the music ducks under the voice. So after any change to the voice or a pause, run steps 4 and 5 again.

`--audio` takes a finished mix and uses it as it is. Without it the film carries the narration alone, or the narration with `--music <file>` mixed under it, normalised to -16 LUFS.

Every frame is a function of time (`window.seek(t)` in `film.js`), and each scene follows the real length of its sentence. `--verify` checks that every frame depends on its time alone; the renderer also checks this before it draws.

## Fonts

The film draws with Inter and JetBrains Mono, and with DejaVu Sans and DejaVu Sans Mono for the two signs those lack (❯ and ✻). They are in `fonts/` with their licences. On Linux, `render.mjs` shows Chromium those files and no others, so every Linux machine draws the same frames. On other systems, install the fonts in `fonts/` first; the text may still be drawn slightly differently there.

## How it is rendered

Chromium draws each frame at 3840×2160 (2 device pixels per CSS pixel) as a lossless PNG. Several workers draw one-second stretches. Each output is then one continuous encode from those frames. 4K is H.264 High at CRF 12, and the master is HEVC Main 10 at CRF 12. The 1080p copy is downscaled from the 4K frames. Colours are converted from sRGB to BT.709. The frames are kept in `--work`, about 23 GB at 4K, and a stopped render resumes where it left off. A full 4K render takes about an hour and a half on 4 cores: about 35 minutes to draw the frames, and the rest to encode.

## Files

| File | What it is |
|---|---|
| `script.json` | The narration: one entry per sentence, with the caption shown and the text spoken |
| `narrate.py` | Speaks each sentence and writes `narration.wav`, `timing.json` and each sentence's audio |
| `music.py` | Remasters the track, fits it to `timing.json` and mixes it under the voice |
| `music/` | The track ("Fire Place", CC0), its licence record, and the map of its bars |
| `capture.mjs` | Runs harnessmem and writes `transcript.json` |
| `index.html`, `film.js` | The scenes, the ambient light, the camera moves and the captions |
| `render.mjs` | Draws the frames and encodes the film |
| `fonts/` | The fonts the film draws with, and their licences |
