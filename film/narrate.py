#!/usr/bin/env python3
"""Synthesize the narration, one sentence at a time, and lay it out on a timeline.

Same interface and output as film/narrate.py: reads script.json, speaks each sentence's `say`
text, and writes <out>/narration.wav and <out>/timing.json (start and end of every sentence).

Engines (pick with --engine; the voice with --voice):
  phonon  (default) Gradium Phonon 31M English, Apache-2.0, CPU.  pip install ptts
          voices: Harper (default), Hadley, Preston, Trevor, ... (`ptts -l en --list-voices`)
          The model downloads itself from Hugging Face on first use (hf://gradium/phonon-31m-en),
          or pass --models <local dir> holding config.json and the weights.
  kokoro  Kokoro 82M (the voice of film v1).  pip install kokoro-onnx soundfile
          --models <dir with kokoro.onnx (or model_fp32.onnx) and <voice>.bin files>, voice af_heart.

  python narrate.py --out /tmp/film-out                                   # Phonon, Harper
  python narrate.py --out /tmp/film-out --voice Hadley
  python narrate.py --out /tmp/film-out --engine kokoro --models /path/to/kokoro --voice af_heart
  python narrate.py --out /tmp/film-out --takes 4 --utmos /path/utmos22_strong.onnx   # best of 4 per sentence

Phonon samples its output, so a given seed gives one particular reading. --takes N renders N
seeds per sentence and keeps the one the UTMOS naturalness predictor scores highest (needs
onnxruntime and the UTMOS22 ONNX file). Without --takes, seed = --seed for every sentence;
"seeds": {"<sentence id>": n} in script.json, if present, overrides it per sentence.

timing.json also carries, per sentence:
  phrases  pause-detected phrase starts (absolute seconds), as the film's own narrate.py writes them
  words    one entry per whitespace-separated word of the CAPTION, {"text", "start", "end"} in absolute
           seconds: a forced alignment of the audio against the spoken text (torchaudio's MMS_FA
           wav2vec2 CTC aligner, 20 ms frames), mapped back to caption words ("pnpm" spoken
           "P N P M" is one entry). Needs torch + torchaudio; --no-words skips it.
"""
import argparse, glob, json, os, sys
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('--out', required=True)
ap.add_argument('--script', help='script.json (default: the one next to this file, else film/script.json)')
ap.add_argument('--engine', default='phonon', choices=['phonon', 'kokoro'])
ap.add_argument('--voice', help='voice name (default: Harper for phonon, the script voice for kokoro)')
ap.add_argument('--models', help='kokoro: model dir (required); phonon: optional local model dir or hf:// repo')
ap.add_argument('--pace', type=float, default=0.25, help='phonon duration_delta: 0 is its natural, brisk pace; '
                '0.25 is about 150 wpm; larger is slower (default 0.25)')
ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--takes', type=int, default=1, help='render N takes per sentence and keep the best (phonon)')
ap.add_argument('--utmos', help='path to utmos22_strong.onnx, used to choose among --takes')
ap.add_argument('--no-words', action='store_true', help='skip the per-word alignment')
args = ap.parse_args()

here = os.path.dirname(os.path.abspath(__file__))
script_path = args.script or next((p for p in (os.path.join(here, 'script.json'),) if os.path.exists(p)), None)
if not script_path:
    sys.exit('no script.json: pass --script')
script = json.load(open(script_path))
SR = 24000


def fade(a):
    f = int(SR * 0.012)
    a = a.astype(np.float32)
    a[:f] *= np.linspace(0, 1, f); a[-f:] *= np.linspace(1, 0, f)
    return a


def trim(a, thresh=0.004, pad=0.06):
    """Cut leading/trailing near-silence so `gap` in script.json is the real pause."""
    idx = np.flatnonzero(np.abs(a) > thresh)
    if not len(idx):
        return a
    p = int(SR * pad)
    return a[max(0, idx[0] - p): idx[-1] + p]


if args.engine == 'phonon':
    import ptts
    voice = args.voice or 'Harper'
    model = args.models or 'hf://gradium/phonon-31m-en'
    tts = ptts.TTS(model, lang='en', quant='f32', conditions={'duration_delta': args.pace})
    assert tts.sample_rate == SR, tts.sample_rate
    scorer = None
    if args.takes > 1:
        if not args.utmos:
            sys.exit('--takes needs --utmos <utmos22_strong.onnx>')
        import onnxruntime as ort
        sess = ort.InferenceSession(args.utmos, providers=['CPUExecutionProvider'])

        def scorer(a):
            # 24 kHz -> 16 kHz by linear interpolation; ample for ranking takes of one voice
            t16 = np.arange(int(len(a) * 16000 / SR)) * (SR / 16000)
            x = np.interp(t16, np.arange(len(a)), a).astype(np.float32)
            x /= max(1e-6, np.sqrt((x ** 2).mean())) / 0.05
            return float(sess.run(None, {'wave': x[None]})[0][0])
    seeds = script.get('seeds', {})

    def speak(s):
        if scorer is None:
            return trim(np.asarray(tts.synth(s['say'], voice=voice, seed=int(seeds.get(s['id'], args.seed)))))
        best = None
        for k in range(args.takes):
            a = trim(np.asarray(tts.synth(s['say'], voice=voice, seed=args.seed + k)))
            sc = scorer(a)
            print(f'    {s["id"]} seed {args.seed + k}: UTMOS {sc:.3f}', file=sys.stderr)
            if best is None or sc > best[0]:
                best = (sc, a)
        return best[1]
    label = f'phonon:{voice}'
else:
    from kokoro_onnx import Kokoro
    if not args.models:
        sys.exit('--engine kokoro needs --models <dir>')
    voice = args.voice or script.get('voice_kokoro', 'af_heart')
    bundle = os.path.join(args.models, 'voices.npz')
    if not os.path.exists(bundle):  # one .bin per voice -> the bundle kokoro-onnx reads
        np.savez(bundle, **{os.path.basename(f)[:-4]: np.fromfile(f, dtype=np.float32).reshape(-1, 1, 256)
                            for f in glob.glob(os.path.join(args.models, '*.bin'))})
    onnx = next(p for p in (os.path.join(args.models, n) for n in ('model_fp32.onnx', 'kokoro.onnx', 'model_q8.onnx')) if os.path.exists(p))
    k = Kokoro(onnx, bundle)

    def speak(s):
        a, sr = k.create(s['say'], voice=voice, speed=script['speed'], lang='en-us')
        assert sr == SR
        return a
    label = f'kokoro:{voice}'

def phrase_starts(audio, min_pause=0.11):
    """(Copied from the film's narrate.py.) Where each spoken phrase begins, in seconds from the start of the
    sentence: the first is 0, and each later one is the end of a pause of at least `min_pause` inside the sentence."""
    hop = int(SR * 0.01)
    rms = np.sqrt(np.convolve(audio.astype(np.float64) ** 2, np.ones(hop) / hop, mode='same'))[::hop]
    quiet = rms < max(rms.max() * 0.02, 1e-4)
    starts, run = [0.0], 0
    voiced = False
    for i, q in enumerate(quiet):
        if not q:
            if voiced and run * 0.01 >= min_pause: starts.append(round(i * 0.01, 3))
            voiced, run = True, 0
        else:
            run += 1
    return starts


LETTER = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'ay bee see dee ee ef gee aitch eye jay kay el em en oh pee cue ar ess tee you vee doubleyou ex why zee'.split()))
_aligner = None


def _letters(w):
    import re
    return re.sub(r"[^a-z]", '', w.lower())


def caption_groups(caption, say):
    """For each caption word, the indices of the spoken words that say it ('pnpm' <- 'P','N','P','M';
    'harnessmem.' <- 'harness','mem.')."""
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
    words = say.split()
    spoken = []
    for w in words:  # a lone capital letter is said by its name: P -> "pee"
        core = w.strip('.,:;?!"')
        spoken.append(LETTER[core] if len(core) == 1 and core.isupper() else _letters(w))
    x = torch.from_numpy(np.asarray(audio, dtype=np.float32))[None]
    x = torchaudio.functional.resample(x, SR, 16000)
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


CTC_LAG = 0.035  # measured: the aligner's word starts trail the acoustic onset by 31-40 ms on Phonon (24 ms on Kokoro)


def snap_to_pauses(words, audio):
    """CTC puts sentence-initial starts late and pre-pause ends early. Where the voice actually pauses,
    the pause itself is the exact boundary: snap the sentence's first start and last end to the energy
    onset/offset, and each pause to the caption-word boundary it falls in."""
    runs = voiced_runs(audio)
    if not runs or not words:
        return words
    for w in words:
        w['start'] = max(0.0, w['start'] - CTC_LAG)
    words[0]['start'] = runs[0][0]; words[-1]['end'] = runs[-1][1]
    pauses = [(runs[i][1], runs[i + 1][0]) for i in range(len(runs) - 1)]
    best = {}
    for ps, pe in pauses:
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


t = script['lead']
pieces, timing = [np.zeros(int(SR * t), dtype=np.float32)], []
for s in script['sentences']:
    audio = fade(np.asarray(speak(s), dtype=np.float32))
    dur = len(audio) / SR
    entry = {'id': s['id'], 'caption': s['caption'], 'start': round(t, 3), 'end': round(t + dur, 3), 'gap': s['gap'],
             'phrases': [round(t + x, 3) for x in phrase_starts(audio)]}
    if not args.no_words:
        sw = align_words(audio, s['say'])
        words = [{'text': c, 'start': sw[g[0]][0], 'end': sw[g[-1]][1]}
                 for c, g in zip(s['caption'].split(), caption_groups(s['caption'], s['say']))]
        words = snap_to_pauses(words, audio)
        for w in words:
            w['start'], w['end'] = round(t + w['start'], 3), round(t + w['end'], 3)
        assert len(words) == len(s['caption'].split()), (s['id'], words)
        entry['words'] = words
    timing.append(entry)
    pieces.append(audio)
    pieces.append(np.zeros(int(SR * s['gap']), dtype=np.float32))
    t += dur + s['gap']
total = t + script['tail']
pieces.append(np.zeros(int(SR * script['tail']), dtype=np.float32))
wave = np.concatenate(pieces)
peak = np.abs(wave).max()
if peak > 0.98:  # never clip; the film's mix normalises loudness afterwards
    wave *= 0.98 / peak
os.makedirs(args.out, exist_ok=True)
sf.write(os.path.join(args.out, 'narration.wav'), wave, SR)
json.dump({'voice': label, 'total': round(total, 3), 'sentences': timing}, open(os.path.join(args.out, 'timing.json'), 'w'), indent=2)
print(f'{label}: {total:.1f}s total, speech {sum(x["end"] - x["start"] for x in timing):.1f}s')
for x in timing:
    print(f'  {x["start"]:6.2f} - {x["end"]:6.2f}  {x["id"]}')
