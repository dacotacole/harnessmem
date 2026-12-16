#!/usr/bin/env python3
"""Speak the narration, one sentence at a time, and lay it out on a timeline.

Reads script.json, speaks each sentence's `say` text, and writes into --out:
  narration.wav            the whole narration: lead, sentences with their gaps, tail
  timing.json              when each sentence starts and ends (and its words), which the film follows
  sentences/<id>.wav       each sentence's audio as it was laid out, so the same read can be laid out again

Engines (--engine, default from script.json):
  phonon  Gradium Phonon 31M English (Apache-2.0), on the CPU.  pip install ptts
          The voice is script.json's `voice` (Harper), at its `pace` (Phonon's duration_delta: 0 is its own
          brisk pace, larger is slower). The model downloads itself from Hugging Face on first use
          (hf://gradium/phonon-31m-en), or pass --models <local dir>.
  kokoro  Kokoro 82M, voice `voice_kokoro` (af_heart) at `speed`.  pip install kokoro-onnx
          --models <dir with kokoro.onnx and the voice .bin files>.

Phonon samples its output: each seed gives one particular reading. --takes N speaks every sentence with
seeds 1..N, writes every take to <out>/takes/<id>-seed<n>.wav with its UTMOS score (a naturalness
predictor; needs onnxruntime and utmos22_strong.onnx), and keeps the best-scoring one. "seeds" in
script.json ({"<id>": n}) picks a seed per sentence instead. Listen before you trust a score.

--use <dir> speaks nothing: it lays out the sentences in <dir>/<id>.wav (a folder of chosen takes, or the
sentences/ folder of an earlier run) with script.json's lead, gaps and tail. Use it to change a pause
without changing the read.

--level <LUFS> gives each sentence one gain, so that every sentence has the same loudness.

  python film/narrate.py --out $OUT --takes 8 --utmos utmos22_strong.onnx
  python film/narrate.py --out $OUT --use $OUT/sentences          # same read, new gaps
  python film/narrate.py --out $OUT --engine kokoro --models /path/to/kokoro

timing.json, per sentence: id, caption, start, end, gap, and
  words   one entry per word of the caption, {"text", "start", "end"} in seconds: a forced alignment of
          the audio against the spoken text (torchaudio's MMS_FA aligner), mapped back to caption words
          ("pnpm", spoken "P N P M", is one entry). Needs torch and torchaudio; --no-words skips it.
"""
import argparse, glob, json, os, re, sys
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('--out', required=True)
ap.add_argument('--script', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'script.json'))
ap.add_argument('--engine', choices=['phonon', 'kokoro'])
ap.add_argument('--voice')
ap.add_argument('--pace', type=float, help='phonon: duration_delta (default: script.json pace)')
ap.add_argument('--models', help='kokoro: model dir (required); phonon: a local model dir (optional)')
ap.add_argument('--takes', type=int, default=1, help='phonon: speak N takes per sentence and keep the best')
ap.add_argument('--utmos', help='utmos22_strong.onnx, which scores the takes')
ap.add_argument('--only', help='comma-separated sentence ids: speak only these (with --takes, to audition)')
ap.add_argument('--use', help='lay out <dir>/<id>.wav instead of speaking')
ap.add_argument('--level', type=float, help='bring every sentence to this loudness (LUFS), so no line stands out; needs pyloudnorm')
ap.add_argument('--no-words', action='store_true')
args = ap.parse_args()

script = json.load(open(args.script))
engine = args.engine or script.get('engine', 'kokoro')
SR = 24000


def fade(a):
    f = int(SR * 0.012)
    a = np.asarray(a, dtype=np.float32).copy()
    a[:f] *= np.linspace(0, 1, f); a[-f:] *= np.linspace(1, 0, f)
    return a


def trim(a, thresh=0.004, pad=0.06):
    """Cut the near-silence a voice leaves before and after a sentence, so `gap` is the real pause."""
    idx = np.flatnonzero(np.abs(a) > thresh)
    if not len(idx):
        return a
    p = int(SR * pad)
    return a[max(0, idx[0] - p): idx[-1] + p]


sentences = script['sentences']
if args.only:
    keep = args.only.split(',')
    sentences = [s for s in sentences if s['id'] in keep]

if args.use:
    voice = args.voice or script.get('voice')
    label = f'{engine}:{voice}:pace{script.get("pace")}' if engine == 'phonon' else f'{engine}:{voice}'

    def speak(s):
        a, sr = sf.read(os.path.join(args.use, f'{s["id"]}.wav'), dtype='float32')
        assert sr == SR, f'{s["id"]}.wav is {sr} Hz'
        return a
elif engine == 'phonon':
    import ptts
    voice = args.voice or script['voice']
    pace = script.get('pace', 0.1) if args.pace is None else args.pace
    tts = ptts.TTS(args.models or 'hf://gradium/phonon-31m-en', lang='en', quant='f32', conditions={'duration_delta': pace})
    assert tts.sample_rate == SR, tts.sample_rate
    label = f'phonon:{voice}:pace{pace}'
    seeds = script.get('seeds', {})
    scorer = None
    if args.takes > 1:
        if not args.utmos:
            sys.exit('--takes needs --utmos <utmos22_strong.onnx>')
        import onnxruntime as ort
        sess = ort.InferenceSession(args.utmos, providers=['CPUExecutionProvider'])

        def scorer(a):
            t16 = np.arange(int(len(a) * 16000 / SR)) * (SR / 16000)  # 24 -> 16 kHz; ample for ranking takes
            x = np.interp(t16, np.arange(len(a)), a).astype(np.float32)
            x /= max(1e-6, np.sqrt((x ** 2).mean())) / 0.05
            return float(sess.run(None, {'wave': x[None]})[0][0])
    scores = {}

    def speak(s):
        if scorer is None:
            return trim(np.asarray(tts.synth(s['say'], voice=voice, seed=int(seeds.get(s['id'], 1)))))
        tdir = os.path.join(args.out, 'takes'); os.makedirs(tdir, exist_ok=True)
        best = None
        for seed in range(1, args.takes + 1):
            a = trim(np.asarray(tts.synth(s['say'], voice=voice, seed=seed)))
            sc = scorer(a)
            sf.write(os.path.join(tdir, f'{s["id"]}-seed{seed}.wav'), a, SR, subtype='FLOAT')
            scores.setdefault(s['id'], {})[seed] = round(sc, 3)
            print(f'    {s["id"]} seed {seed}: UTMOS {sc:.3f}', file=sys.stderr)
            if best is None or sc > best[0]:
                best = (sc, a)
        json.dump(scores, open(os.path.join(tdir, 'utmos.json'), 'w'), indent=1)
        return best[1]
else:
    from kokoro_onnx import Kokoro
    if not args.models:
        sys.exit('--engine kokoro needs --models <dir>')
    voice = args.voice or script.get('voice_kokoro', 'af_heart')
    bundle = os.path.join(args.models, 'voices.npz')
    if not os.path.exists(bundle):  # one .bin per voice -> the bundle kokoro-onnx reads
        np.savez(bundle, **{os.path.basename(f)[:-4]: np.fromfile(f, dtype=np.float32).reshape(-1, 1, 256)
                            for f in glob.glob(os.path.join(args.models, '*.bin'))})
    k = Kokoro(os.path.join(args.models, 'kokoro.onnx'), bundle)
    label = f'kokoro:{voice}'

    def speak(s):
        a, sr = k.create(s['say'], voice=voice, speed=script.get('speed', 0.96), lang='en-us')
        assert sr == SR
        return a

def level(a, target):
    """One gain for the whole sentence, to bring its integrated loudness to `target` LUFS."""
    import pyloudnorm
    now = pyloudnorm.Meter(SR, block_size=0.2).integrated_loudness(a.astype(np.float64))
    return (a * 10 ** ((target - now) / 20)).astype(np.float32)


# ---------- word times ----------
LETTER = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ay bee see dee ee ef gee aitch eye jay kay el em en oh pee cue ar ess tee you vee doubleyou ex why zee'.split()))
NUMBER = {'0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine'}
_aligner = None


def _letters(w):
    return re.sub(r'[^a-z]', '', ''.join(NUMBER.get(c, c) for c in w.lower()))


def caption_groups(caption, say):
    """For each caption word, the spoken words that say it ('pnpm' <- 'P','N','P','M'; 'T3' <- 'T','three')."""
    cw, sw = caption.split(), say.split()
    groups, j = [], 0
    for c in cw:
        target, acc, g = _letters(c), '', []
        while j < len(sw):
            acc += _letters(sw[j]); g.append(j); j += 1
            if acc == target or len(acc) >= len(target) or not target:
                break
        groups.append(g)
    if j < len(sw) and groups:
        groups[-1] += list(range(j, len(sw)))
    return groups


def align_words(audio, say):
    """Start and end (seconds into `audio`) of each whitespace word of `say`, by CTC forced alignment."""
    global _aligner
    import torch, torchaudio
    import torchaudio.functional as F
    if _aligner is None:
        b = torchaudio.pipelines.MMS_FA
        _aligner = (b.get_model(with_star=False).eval(), b.get_dict(star=None))
    model, dic = _aligner
    spoken = []
    for w in say.split():  # a lone capital letter is said by its name: P -> "pee"
        core = w.strip('.,:;?!"')
        spoken.append(LETTER[core] if len(core) == 1 and core.isupper() else _letters(w))
    x = torchaudio.functional.resample(torch.from_numpy(np.asarray(audio, dtype=np.float32))[None], SR, 16000)
    with torch.inference_mode():
        em, _ = model(x)
    toks = [dic[c] for w in spoken for c in w if c in dic]
    al, sc = F.forced_align(em, torch.tensor([toks], dtype=torch.int32), blank=0)
    spans = F.merge_tokens(al[0], sc[0].exp())
    fr = x.shape[1] / em.shape[1] / 16000
    out, k = [], 0
    for w in spoken:
        n = len([c for c in w if c in dic])
        ws = spans[k:k + n]; k += n
        out.append((ws[0].start * fr, ws[-1].end * fr))
    return out


def voiced_runs(audio, min_pause=0.06):
    """Voiced stretches (seconds) by short-time energy, 5 ms hop, merging gaps shorter than min_pause."""
    hop = int(SR * 0.005)
    rms = np.sqrt(np.convolve(audio.astype(np.float64) ** 2, np.ones(2 * hop) / (2 * hop), mode='same'))[::hop]
    v = rms >= max(rms.max() * 0.02, 1e-4)
    runs, i = [], 0
    while i < len(v):
        if v[i]:
            j = i
            while j < len(v) and v[j]: j += 1
            if runs and (i - runs[-1][1]) * 0.005 < min_pause: runs[-1][1] = j
            else: runs.append([i, j])
            i = j
        else:
            i += 1
    return [(a * 0.005, b * 0.005) for a, b in runs]


CTC_LAG = 0.035  # the aligner's word starts trail the acoustic onset by about 35 ms


def snap_to_pauses(words, audio):
    """The aligner puts a sentence's first start late and the end before a pause early. Where the voice
    pauses, the pause is the exact boundary: snap to the energy onsets and offsets there."""
    runs = voiced_runs(audio)
    if not runs or not words:
        return words
    for w in words:
        w['start'] = max(0.0, w['start'] - CTC_LAG)
    words[0]['start'] = runs[0][0]; words[-1]['end'] = runs[-1][1]
    best = {}
    for ps, pe in [(runs[i][1], runs[i + 1][0]) for i in range(len(runs) - 1)]:
        mid = (ps + pe) / 2
        for k in range(len(words) - 1):
            a, b = words[k], words[k + 1]
            if (a['start'] + a['end']) / 2 < mid < (b['start'] + b['end']) / 2:
                dist = abs(mid - (a['end'] + b['start']) / 2)
                if dist < 0.25 and (k not in best or dist < best[k][0]):
                    best[k] = (dist, ps, pe)
    for k in range(len(words) - 1):  # no pause between two words: one ends where the next begins
        if k in best:
            words[k]['end'] = best[k][1]; words[k + 1]['start'] = best[k][2]
        else:
            words[k]['end'] = words[k + 1]['start']
    for w in words:
        w['start'], w['end'] = round(w['start'], 3), round(max(w['end'], w['start'] + 0.02), 3)
    return words


# ---------- lay it out ----------
os.makedirs(os.path.join(args.out, 'sentences'), exist_ok=True)
t = script['lead']
pieces, timing = [np.zeros(int(round(SR * t)), dtype=np.float32)], []
for s in sentences:
    audio = fade(speak(s))  # a short fade at each end keeps the joins clean (a second one changes nothing audible)
    audio = np.asarray(audio, dtype=np.float32)
    if args.level is not None:
        audio = level(audio, args.level)
    sf.write(os.path.join(args.out, 'sentences', f'{s["id"]}.wav'), audio, SR, subtype='FLOAT')
    dur = len(audio) / SR
    entry = {'id': s['id'], 'caption': s['caption'], 'start': round(t, 3), 'end': round(t + dur, 3), 'gap': s['gap']}
    if not args.no_words:
        sw = align_words(audio, s['say'])
        words = [{'text': c, 'start': sw[g[0]][0], 'end': sw[g[-1]][1]}
                 for c, g in zip(s['caption'].split(), caption_groups(s['caption'], s['say']))]
        words = snap_to_pauses(words, audio)
        for w in words:
            w['start'], w['end'] = round(t + w['start'], 3), round(t + w['end'], 3)
        entry['words'] = words
    timing.append(entry)
    pieces.append(audio)
    g = int(round(SR * s['gap']))
    pieces.append(np.zeros(g, dtype=np.float32))
    t += dur + g / SR
pieces.append(np.zeros(int(round(SR * script['tail'])), dtype=np.float32))
total = t + script['tail']
wave = np.concatenate(pieces)
peak = np.abs(wave).max()
if peak > 0.98:  # never clip; the mix sets the loudness afterwards
    wave *= 0.98 / peak
sf.write(os.path.join(args.out, 'narration.wav'), wave, SR)
json.dump({'voice': label, 'total': round(total, 3), 'sentences': timing}, open(os.path.join(args.out, 'timing.json'), 'w'), indent=2)
print(f'{label}: {total:.2f} s total, speech {sum(x["end"] - x["start"] for x in timing):.2f} s')
for x in timing:
    print(f'  {x["start"]:6.2f} - {x["end"]:6.2f}  {x["id"]}')
