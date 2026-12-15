#!/usr/bin/env python3
"""Re-time an existing narration to the gaps in script.json, keeping every spoken sentence exactly as it was read.

A voice that samples its output (Phonon) reads a sentence differently on every run, so changing a pause by running
the voice again changes the read. This instead cuts each sentence out of a finished narration.wav (between its start
and end in timing.json), and lays the same audio out again with script.json's lead, gaps and tail. `phrases` and
`words` move with their sentence.

  python film/regap.py --in <dir with narration.wav and timing.json> --out <dir> [--script film/script.json]
                       [--replace <id>=<dir>] ...

--replace takes sentence <id> (audio, phrases and words) from a second read in <dir> instead, for example one
sentence re-voiced alone after its wording changed (narrate.py --script with only that sentence). Every other
sentence stays sample-identical to the first read.
"""
import argparse, json, os
import numpy as np
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('--in', dest='src', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--replace', action='append', default=[], metavar='ID=DIR')
ap.add_argument('--script', default=os.path.join(os.path.dirname(os.path.abspath(__file__)), 'script.json'))
a = ap.parse_args()
script = json.load(open(a.script))
gaps = {s['id']: s['gap'] for s in script['sentences']}
timing = json.load(open(os.path.join(a.src, 'timing.json')))
src_wav = os.path.join(a.src, 'narration.wav')
subtype = sf.info(src_wav).subtype
wave, sr = sf.read(src_wav, dtype='float32', always_2d=False)

def load(d):
    f = os.path.join(d, 'narration.wav')
    w, r = sf.read(f, dtype='float32', always_2d=False)
    return json.load(open(os.path.join(d, 'timing.json'))), w, r

swap = {}
for spec in a.replace:
    sid, d = spec.split('=', 1)
    tm, w, r = load(d)
    if r != sr:
        raise SystemExit(f'{d}: {r} Hz, but the narration is {sr} Hz')
    s = next((x for x in tm['sentences'] if x['id'] == sid), tm['sentences'][0] if len(tm['sentences']) == 1 else None)
    if s is None:
        raise SystemExit(f'{d} has no sentence {sid}')
    swap[sid] = (s, w)

t = script['lead']
pieces = [np.zeros(int(round(sr * t)), dtype=wave.dtype)]
out = []
for s in timing['sentences']:
    src = wave
    if s['id'] in swap:
        s, src = swap[s['id']][0] | {'id': s['id']}, swap[s['id']][1]
    i0, i1 = int(round(s['start'] * sr)), int(round(s['end'] * sr))
    clip = src[i0:i1]
    shift = t - i0 / sr
    n = dict(s)
    n['start'] = round(t, 3)
    n['end'] = round(t + len(clip) / sr, 3)
    n['gap'] = gaps.get(s['id'], s.get('gap', 0))
    cap = next((x['caption'] for x in script['sentences'] if x['id'] == s['id']), None)
    if cap and cap != s.get('caption'):
        raise SystemExit(f"sentence {s['id']}: the read says {s.get('caption')!r}, script.json says {cap!r}: re-voice it and pass --replace")
    if 'phrases' in s: n['phrases'] = [round(x + shift, 3) for x in s['phrases']]
    if 'words' in s: n['words'] = [{**w, 'start': round(w['start'] + shift, 3), 'end': round(w['end'] + shift, 3)} for w in s['words']]
    out.append(n)
    pieces.append(clip)
    t += len(clip) / sr
    g = int(round(sr * n['gap']))
    pieces.append(np.zeros(g, dtype=wave.dtype))
    t += g / sr
pieces.append(np.zeros(int(round(sr * script['tail'])), dtype=wave.dtype))
t += script['tail']
os.makedirs(a.out, exist_ok=True)
sf.write(os.path.join(a.out, 'narration.wav'), np.concatenate(pieces), sr, subtype=subtype)
json.dump({**{k: v for k, v in timing.items() if k != 'sentences'}, 'total': round(t, 3), 'sentences': out},
          open(os.path.join(a.out, 'timing.json'), 'w'), indent=2)
print(f'{timing.get("voice", "")}: {timing["total"]:.2f} s -> {t:.2f} s')
for s in out: print(f'  {s["start"]:6.2f} - {s["end"]:6.2f}  {s["id"]}  (gap {s["gap"]})')
