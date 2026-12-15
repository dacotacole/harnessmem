#!/usr/bin/env python3
"""The film's music, effects and mixes, synthesised from code and laid on the picture's cues.

  python3 film/sound.py --data <dir> [--work <scratch dir>]

Reads, from <dir>:
  timing.json     when each sentence is spoken (written by narrate.py)
  narration.wav   the voice
  cues.json       [{ "id": ..., "t": seconds }, ...]: the moments the picture defines. If it is missing,
                  the cues are estimated from timing.json (and the estimate is written to <work>).
Writes, into <dir> (all 48 kHz stereo):
  music.wav, sfx.wav                    the two stems, at the level they sit in mix-full.wav
  mix-full.wav                          voice + music + effects
  mix-sfx.wav                           voice + effects (no music)
  mix-voice.wav                         voice alone
  sound-grid.json                       tempo, and where every beat and bar line falls
  sound-levels.json                     what was done: gains, levels, loudness passes, cue-to-sound map
Each mix is normalised to -16 LUFS integrated with a -1.5 dBTP ceiling: measured, then applied with ffmpeg's
loudnorm in linear mode (two passes, as film/render.mjs does). A gentle true-peak limiter runs first only if
the gain would otherwise push a peak over the ceiling (that would make loudnorm leave linear mode).

Needs numpy and ffmpeg, nothing else. Everything is a pure function of the three input files, so when the
voice or the cuts change, run this again. film/sound/measure.py checks the result (loudness, intelligibility,
cue sync, spectrogram).
"""
import argparse, json, os, re, subprocess, sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'sound'))
import synth as S  # noqa: E402

SR = S.SR

# ------------------------------------------------------------------ the musical grid
BPM = 100                 # one beat = 0.6 s = 36 frames at 60 fps; eighth = 18 frames; bar (4/4) = 2.4 s = 144 frames
BEAT = 60.0 / BPM
BAR = 4 * BEAT

# ------------------------------------------------------------------ levels (LU relative to the voice's integrated loudness)
MUSIC_UNDER_SPEECH = -14.0   # music's loudness while someone is speaking (after ducking)
DUCK_DB = 6.0                # how far the music dips under the voice; it comes back up in the gaps
ROW_BLOOM_DUCK_DB = 9.0      # the bloom's tail steps back under the five rows, so each row is heard
DRONE_REL = 0.30             # the held drone, relative to the pulse
ATTACK_ALIGN = 0.015         # an effect whose steepest rise comes later than this after its start is moved earlier,
                             # so the steepest rise lands on the cue (it may start a frame or two before the cut)
SILENCE_BEFORE_KEY = 0.9     # seconds of true silence (no music, no effects) before the keypress (the brief asks 0.85)
SWELL = 0.45                 # a soft swell into the flood, starting after the keypress
SFX_LEVEL = {                # loudest 100 ms of each effect, re the voice's integrated loudness
    'type': -15, 'line': -17, 'key': -13, 'box': -13, 'cut': -9, 'thud': -7, 'stamp': -12, 'title': -10,
    'big': -13, 'hero': -3, 'bloom': -6, 'row': -9, 'tick': -9, 'card': -8, 'endcard': -11,
}
CUE_KIND = [                 # cue id -> effect; first match wins; ids that match nothing make no sound (and are listed)
    (r'^key_1$', 'hero'),                                # the one clear keypress, after the silence
    (r'^(key_\w+|enter|return)$', 'key'),               # key_y, enter: soft key click, a little weightier
    (r'^(type|char|typed)_?\w*$', 'type'),              # typed characters: soft key click
    (r'^(out_line_\d+|options|kept|deleted|written|install)$', 'line'),  # terminal lines arriving
    (r'^(catch|held|neq)$', 'thud'),                     # the yellow band, the HELD bracket, the disc
    (r'^stamp$', 'stamp'),                               # the HELD stamp, just after the band
    (r'^(cut_cobalt|lockfile|cut_ink|cut_review)$', 'cut'),
    (r'^box_\d+$', 'box'),
    (r'^title$', 'title'),
    (r'^big_1$', 'big'),
    (r'^settle$', 'bloom'),                              # the flood to paper
    (r'^row_\d+$', 'row'),
    (r'^tick_\d+$', 'tick'),
    (r'^card_\d+$', 'box'),                             # session cards landing (shot 9)
    (r'^word_\d+$', 'card'),                            # the three word cards (shot 10)
    (r'^end_card$', 'endcard'),
    # silent by design: wipe and wipe_end (title sounds on the wipe), push, gather, cut_terminal (typing starts 80 ms later), big_1_end, settled, tagline,
    # end_rest, last_word, end
]
SILENT = {'wipe', 'wipe_end', 'push', 'gather', 'cut_terminal', 'big_1_end', 'settled', 'tagline', 'end_rest', 'last_word', 'end'}

# ------------------------------------------------------------------ harmony: few chords, all consonant
# (bass, arpeggio notes, pad notes) as MIDI numbers
MINOR = [  # before the catch: D minor, i - VI - III - VII
    (38, [62, 65, 69, 76], [50, 53, 57, 64]),   # Dm(add9)
    (46, [58, 62, 65, 69], [46, 50, 53, 57]),   # Bbmaj7
    (41, [60, 65, 69, 72], [53, 57, 60]),       # F
    (36, [60, 64, 67, 74], [48, 52, 55, 62]),   # C(add9)
]
MAJOR = [  # after the flood: D major, I - vi - IV - V from the flood; the bar before the end card is always V
    (38, [62, 66, 69, 76], [50, 54, 57, 64]),   # D(add9)
    (35, [59, 62, 66, 69], [47, 50, 54, 57]),   # Bm7
    (43, [55, 59, 62, 66], [55, 59, 62, 66]),   # Gmaj7
    (45, [57, 61, 64, 69], [57, 61, 64, 69]),   # A
]
ARP_A = ([0, 2, 1, 3, 0, 2, 1, 2], [1.0, .5, .72, .55, .85, .5, .72, .5])
ARP_B = ([0, 1, 2, 3, 0, 2, 1, 3], [1.0, .55, .75, .6, .9, .55, .75, .6])
ROW_NOTES = [74, 76, 78, 81, 83, 86, 88, 90]  # D major pentatonic, rising
TICK_NOTES = [86, 90, 93, 98, 102, 105]       # D6, F#6, A6, then the triad again an octave up
hz = S.midi_hz


# ------------------------------------------------------------------ io
def read_mono(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)


def write_wav(path, x, codec='pcm_s24le'):
    inter = np.ascontiguousarray(np.stack(x, axis=1).astype(np.float32))
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                    '-c:a', codec, path], input=inter.tobytes(), check=True)


def loudnorm(src, dst):
    """Two passes, as render.mjs does: measure, then apply in linear mode. Returns both passes' reports."""
    def run(af, out):
        err = subprocess.run(['ffmpeg', '-hide_banner', '-i', src, '-af', af] + out, capture_output=True, text=True).stderr
        return json.loads(err[err.rindex('{'):err.rindex('}') + 1])
    m = run('loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json', ['-f', 'null', '-'])
    # ffmpeg leaves linear mode if the measured range exceeds the LRA target. The target does nothing in linear
    # mode, and the range here is the film's own shape (the hush before the key, the ring-out), so raise it.
    lra = 11 if float(m['input_lra']) <= 11 else min(20, int(np.ceil(float(m['input_lra']))) + 1)
    base = f'loudnorm=I=-16:TP=-1.5:LRA={lra}'
    af = (f"{base}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
          f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true:print_format=json")
    r = run(af, ['-ar', str(SR), '-c:a', 'pcm_s24le', '-y', dst])
    # linear mode can land a little off target (the relative gate moves with the gain): measure the result and,
    # if it is more than 0.05 LU out, apply pass 2 once more with the measurement corrected by that error.
    out = subprocess.run(['ffmpeg', '-hide_banner', '-i', dst, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
                          '-f', 'null', '-'], capture_output=True, text=True).stderr
    o = json.loads(out[out.rindex('{'):out.rindex('}') + 1])
    err = float(o['input_i']) + 16.0
    r['trim_lu'] = 0.0
    if abs(err) > 0.05:
        mi = float(m['input_i']) + err
        r = run(af.replace(f"measured_I={m['input_i']}", f'measured_I={mi:.2f}'), ['-ar', str(SR), '-c:a', 'pcm_s24le', '-y', dst])
        r['trim_lu'] = round(-err, 2)
    r['lra_target'] = lra
    return m, r


def true_peak_db(x):
    """4x-oversampled peak, as a meter would see it."""
    pk = 0.0
    for c in x:
        n = len(c)
        m = 1 << int(np.ceil(np.log2(n)))
        up = np.fft.irfft(np.fft.rfft(c, m), 4 * m) * 4
        pk = max(pk, float(np.max(np.abs(up[:4 * n]))))
    return 20 * np.log10(max(pk, 1e-12))


def tp_limit(x, ceiling_db, look=0.005):
    """Lookahead peak limiter on the 4x-oversampled envelope. Touches only the few transients above the ceiling."""
    c = 10 ** (ceiling_db / 20)
    n = len(x[0])
    env = np.zeros(n)
    for ch in x:
        m = 1 << int(np.ceil(np.log2(n)))
        up = np.abs(np.fft.irfft(np.fft.rfft(ch, m), 4 * m)[:4 * n] * 4).reshape(n, 4).max(axis=1)
        env = np.maximum(env, up)
    g = np.minimum(1.0, c / np.maximum(env, 1e-12))
    w = int(look * SR)
    gmin = np.ones(n)
    for i in np.flatnonzero(g < 1.0):
        a, b = max(i - w, 0), min(i + w + 1, n)
        np.minimum(gmin[a:b], g[i], out=gmin[a:b])
    cs = np.concatenate([[0.0], np.cumsum(np.pad(gmin, (w, w), constant_values=1.0))])
    gs = (cs[2 * w + 1:] - cs[:-2 * w - 1]) / (2 * w + 1)
    return [ch * gs[:n] for ch in x], int(np.sum(g < 1.0))


def place(dst, src, t0, pan=0.0, gain=1.0):
    """Add a mono sound into a stereo bus at time t0 (sample-accurate), equal-power pan in [-1, 1]."""
    i = int(round(t0 * SR))
    j = max(0, -i)
    i = max(i, 0)
    n = min(len(src) - j, len(dst[0]) - i)
    if n <= 0:
        return
    th = (pan + 1) * np.pi / 4
    dst[0][i:i + n] += src[j:j + n] * gain * np.cos(th) * np.sqrt(2)
    dst[1][i:i + n] += src[j:j + n] * gain * np.sin(th) * np.sqrt(2)


def place2(dst, lr, t0, gain=1.0):
    i = int(round(t0 * SR))
    n = min(len(lr[0]), len(dst[0]) - i)
    if n <= 0:
        return
    dst[0][i:i + n] += lr[0][:n] * gain
    dst[1][i:i + n] += lr[1][:n] * gain


# ------------------------------------------------------------------ cues
def estimate_cues(timing):
    """What the picture will probably ask for, from the shot list in DIRECTION.md. Used only until cues.json exists."""
    s = timing['sentences']
    st = lambda i: s[i]['start']
    en = lambda i: s[i]['end']
    c = [('cut_cobalt', st(1)), ('neq', st(1) + 0.6)]
    c += [(f'box_{k + 1}', st(2) + 0.2 + BEAT * k) for k in range(5)]
    c += [('title', st(3))]
    c += [(f'type_{k + 1}', st(4) - 0.34 + 0.032 * k) for k in range(10)] + [('enter', st(4) + 0.07)]
    c += [(f'out_line_{k + 1}', st(4) + 0.25 + 0.18 * k) for k in range(6)]
    catch = min(st(4) + 1.6, en(4) - 0.1)
    c += [('catch', catch), ('held', st(5) + 0.2)]
    key1 = en(6) + 0.7
    settle = min(key1 + 1.5, st(7) - 0.25)
    c += [('key_1', key1), ('big_1', key1 + 0.05), ('settle', settle)]
    first = settle + BEAT * np.ceil((st(7) - settle) / BEAT)
    c += [(f'row_{k + 1}', first + BEAT * k) for k in range(5)]
    c += [(f'tick_{k + 1}', st(8) + 0.9 + BEAT * k) for k in range(3)]
    d = en(9) - st(9)
    c += [(f'card_{k + 1}', st(8) + 0.24 * k) for k in range(3)]
    c += [('word_1', st(9)), ('word_2', st(9) + 0.33 * d), ('word_3', st(9) + 0.62 * d)]
    c += [('end_card', st(10)), ('end', en(10) + 3.0)]
    return [{'id': i, 't': round(float(t), 4)} for i, t in c]


def kind_of(cid):
    for pat, kind in CUE_KIND:
        if re.match(pat, cid):
            return kind
    return None


# ------------------------------------------------------------------ music
def build_music(timing, cue, n):
    sent = timing['sentences']
    catch, key1, settle, end_card, end = cue['catch'], cue['key_1'], cue['settle'], cue['end_card'], cue['end']
    # layer changes follow the shots when the picture gives them, the sentences otherwise
    s3 = cue.get('cut_ink', sent[2]['start'])
    s5 = cue.get('cut_terminal', sent[4]['start'])
    s9 = cue.get('card_1', sent[8]['start'])
    z = lambda: [np.zeros(n), np.zeros(n)]
    wet_bus, dry_bus, free_bus = z(), z(), z()   # free: the drone and the swell, which ignore the main gate
    notes = {}

    def pl(m, dur=1.4, bright=0.9, decay=2.4):
        k = (m, dur, bright, decay)
        if k not in notes:
            notes[k] = S.pluck(hz(m), dur, bright, decay)
        return notes[k]

    def section_a(t):
        return 'A1' if t < s3 else ('A2' if t < s5 else 'A3')

    # Part A: from frame 0 to the catch. Grid anchored at t = 0.
    b = 0
    while b * BAR < catch:
        t0 = b * BAR
        bass_m, arp, padn = MINOR[b % 4]
        sec = section_a(t0)
        bass_gain = 0.8 if sec == 'A3' else 1.0
        place(dry_bus, S.bass(hz(bass_m), min(BAR, catch - t0) - 0.02), t0, gain=0.30 * bass_gain)
        if sec == 'A2' and t0 + BAR > s3:
            L, R = S.pad([hz(m) for m in padn], BAR - 0.1, attack=0.6, release=0.8)
            place2(wet_bus, (L, R), t0, gain=0.10)
        for e in range(8):
            t = t0 + e * BEAT / 2
            if t >= catch:
                break
            sec = section_a(t)
            idx, vel = ARP_A[0][e], ARP_A[1][e]
            g = {'A1': 0.55, 'A2': 0.55, 'A3': 0.40}[sec] * vel
            place(wet_bus, pl(arp[idx]), t, pan=0.18 if e % 2 else -0.18, gain=g)
            if sec == 'A2' and e in (3, 7):
                place(wet_bus, pl(arp[3] + 12, 1.0, 0.6, 3.0), t, pan=0.4 if e == 3 else -0.4, gain=0.16)
            if sec == 'A2' and e in (0, 4):
                place(dry_bus, S.kick(), t, gain=0.26)
        b += 1

    # The held drone: an open fifth, no third (undecided). Fades out before the silence.
    d0, d1 = catch + BEAT, key1 - SILENCE_BEFORE_KEY
    if d1 - d0 > 2.0:
        m = int((d1 - d0) * SR)
        t = np.arange(m) / SR
        x = sum(a * np.sin(2 * np.pi * hz(mm) * t) for mm, a in ((38, 1.0), (45, 0.7), (57, 0.35)))
        env = np.minimum(1.0, t / 1.2) * np.minimum(1.0, (d1 - d0 - t) / 1.2)
        env = 0.5 - 0.5 * np.cos(np.pi * np.clip(env, 0, 1))
        place(free_bus, x * env, d0, gain=DRONE_REL * 0.35)

    # A soft swell into the flood: after the keypress, never before it.
    sw0 = max(settle - SWELL, key1 + 0.25)
    if settle - sw0 > 0.15:
        m = int((settle - sw0) * SR)
        t = np.arange(m) / SR
        x = sum(np.sin(2 * np.pi * hz(mm) * t) for mm in (50, 57, 62, 66)) / 4
        place(free_bus, x * (t / t[-1]) ** 2.5, sw0, gain=0.22)

    # Part B: from the flood to the end card. Grid re-anchored at the flood.
    # the flood lands on D (I); the bar the end card arrives in (or the one before, if it arrives on a bar line) is A (V)
    bar_end = int(np.floor((end_card - settle - 1e-6) / BAR))
    b = 0
    chords_b = []
    rows = [v for k, v in cue.items() if re.match(r'^row_\d+$', k)]
    while settle + b * BAR < end_card:
        t0 = settle + b * BAR
        ci = 3 if (b == bar_end and b > 0) else b % 4
        chords_b.append(['D(add9)', 'Bm7', 'Gmaj7', 'A'][ci])
        bass_m, arp, padn = MAJOR[ci]
        place(dry_bus, S.bass(hz(bass_m), min(BAR, end_card - t0) - 0.02), t0, gain=0.30)
        L, R = S.pad([hz(m) for m in padn], min(BAR, end_card - t0) - 0.1, attack=0.5, release=0.8)
        place2(wet_bus, (L, R), t0, gain=0.10)
        for e in range(8):
            t = t0 + e * BEAT / 2
            if t >= end_card - 0.02:
                break
            idx, vel = ARP_B[0][e], ARP_B[1][e]
            if not any(abs(t - r) < 0.03 for r in rows):  # where a row lands, the row is the note
                place(wet_bus, pl(arp[idx], 1.4, 1.0, 2.2), t, pan=0.2 if e % 2 else -0.2, gain=0.55 * vel)
            if t >= s9 and e in (3, 7):
                place(wet_bus, pl(arp[3] + 12, 1.0, 0.6, 3.0), t, pan=0.4 if e == 3 else -0.4, gain=0.16)
            if e in (0, 4):
                place(dry_bus, S.kick(), t, gain=0.26)
        b += 1

    # The resolution on the end card: D(add9), a slow arpeggio up, and ring out by the end.
    hold = max(end - end_card - 0.3, 1.0)
    place(dry_bus, S.bass(hz(38), hold - 1.2, attack=0.02, release=1.2), end_card, gain=0.30)
    L, R = S.pad([hz(m) for m in (50, 54, 57, 64)], hold - 1.4, attack=0.12, release=1.4)
    place2(wet_bus, (L, R), end_card, gain=0.13)
    for k, m in enumerate((62, 66, 69, 76, 74)):
        place(wet_bus, pl(m, 3.0, 0.8, 1.1), end_card + k * BEAT / 2, pan=(-0.25, 0.2, -0.1, 0.25, 0.0)[k],
              gain=0.5 * (1.0 - 0.1 * k))

    # Room, then the gate: a dead stop on the catch, open again on the flood.
    ir = S.reverb_ir()
    wet = [wet_bus[c] * 0.82 + 0.30 * S.convolve(wet_bus[c], ir[c]) for c in range(2)]
    free = [free_bus[c] * 0.85 + 0.25 * S.convolve(free_bus[c], ir[c]) for c in range(2)]
    t = np.arange(n) / SR
    gate = np.ones(n)
    gate[(t >= catch) & (t < settle)] = 0.0
    i = int(round(catch * SR))
    r = int(0.008 * SR)
    gate[i:i + r] = S.ramp_in(r)[::-1][:len(gate[i:i + r])]
    fgate = np.ones(n)
    fgate[(t >= key1 - SILENCE_BEFORE_KEY - 0.002) & (t < sw0)] = 0.0
    fade = np.clip((end - t) / 1.5, 0, 1)            # ring out by the last frame
    fade = 0.5 - 0.5 * np.cos(np.pi * fade)
    music = [((wet[c] + dry_bus[c]) * gate + free[c] * fgate) * fade for c in range(2)]
    grid = {
        'bpm': BPM, 'beat_s': BEAT, 'bar_s': BAR, 'beat_frames_60fps': 36, 'bar_frames_60fps': 144,
        'part_a': {'from': 0.0, 'to': catch, 'chords_per_bar': ['Dm(add9)', 'Bbmaj7', 'F', 'C(add9)'] * 3, 'downbeats': [round(k * BAR, 4) for k in range(int(np.ceil(catch / BAR)))],
                   'beats': [round(k * BEAT, 4) for k in range(int(np.ceil(catch / BEAT)))]},
        'drone': [round(d0, 4), round(d1, 4)] if d1 - d0 > 2.0 else None,
        'silence': [round(key1 - SILENCE_BEFORE_KEY, 4), round(key1, 4)],
        'part_b': {'from': settle, 'to': end_card,
                   'downbeats': [round(settle + k * BAR, 4) for k in range(int(np.ceil((end_card - settle) / BAR)))],
                   'beats': [round(settle + k * BEAT, 4) for k in range(int(np.ceil((end_card - settle) / BEAT)))],
                   'chords_per_bar': chords_b},
        'resolution': [end_card, end],
    }
    return music, grid


# ------------------------------------------------------------------ effects
def build_sfx(cues, n, lv, silence):
    out = [np.zeros(n), np.zeros(n)]
    placed, skipped, unmapped = [], [], []
    shapes = {}  # the first 200 ms of each effect as placed (left channel), so measure.py can find it in the file
    counters = {}
    cue_t = {c['id']: float(c['t']) for c in cues}
    for c in sorted(cues, key=lambda c: c['t']):
        cid, t = c['id'], float(c['t'])
        kind = kind_of(cid)
        if kind is None:
            if cid not in SILENT:
                unmapped.append(cid)
            continue
        if kind == 'big' and 'key_1' in cue_t and abs(t - cue_t['key_1']) < 0.25:
            skipped.append({'id': cid, 't': t, 'why': 'within 0.25 s of key_1: the keypress is the sound'})
            continue
        if silence[0] <= t < silence[1] and kind != 'hero':
            skipped.append({'id': cid, 't': t, 'why': 'inside the silence before the keypress'})
            continue
        k = counters.get(kind, 0)
        counters[kind] = k + 1
        num = int(re.findall(r'\d+', cid)[-1]) if re.findall(r'\d+', cid) else k + 1
        pan, stereo = 0.0, None
        if kind == 'type':
            x = S.key_click(seed=k)
            pan = 0.1 * np.sin(k * 1.7)
        elif kind == 'key':
            x = S.key_click(seed=50 + k, weight=1.4)
        elif kind == 'line':
            x = S.lowpass(S.key_click(seed=200 + k, weight=0.6), 3000)
            pan = 0.12 * np.sin(k * 2.3)
        elif kind == 'thud':
            x = {'neq': S.thud(f_hi=120, f_lo=52, tau=0.16), 'catch': S.thud(f_hi=100, f_lo=45, tau=0.24, air=0.35),
                 'held': S.thud(f_hi=88, f_lo=42, tau=0.28)}.get(cid, S.thud())
        elif kind == 'stamp':
            x = S.thud(f_hi=150, f_lo=70, tau=0.07, air=0.45, seed=14)
        elif kind == 'cut':
            x = S.thud(f_hi=130, f_lo=55, tau=0.12, air=0.4, seed=9)
            if cid == 'lockfile':   # the wrong lockfile appearing: a duller, lower bump
                x = S.thud(f_hi=90, f_lo=48, tau=0.12, air=0.2, seed=10)
        elif kind == 'box':
            x = S.tock(f=(500 if cid.startswith('box') else 620) + 40 * (num - 1), seed=num)
            pan = (-0.3, -0.15, 0.0, 0.15, 0.3, 0.0, 0.0)[min(num - 1, 6)] if cid.startswith('box') else (-0.3, 0.0, 0.3, 0.0)[min(num - 1, 3)]
        elif kind == 'title':
            x = S.thud(f_hi=82, f_lo=40, tau=0.35, air=0.15, seed=12)
        elif kind == 'big':
            x = S.thud(f_hi=110, f_lo=50, tau=0.14, air=0.1, seed=13)
        elif kind == 'hero':
            x = S.hero_key()
        elif kind == 'bloom':
            stereo = S.bloom([hz(m) for m in (38, 50, 57, 62, 66, 69, 76)])
        elif kind == 'row':
            x = S.pluck(hz(ROW_NOTES[min(num - 1, len(ROW_NOTES) - 1)]), 0.8, 0.8, 4.0)
            pan = 0.15 if num % 2 else -0.15
        elif kind == 'tick':
            x = S.glass(hz(TICK_NOTES[min(num - 1, len(TICK_NOTES) - 1)]))
            pan = (-0.25, 0.0, 0.25)[(num - 1) % 3]
        elif kind == 'card':
            x = S.thud(f_hi=125, f_lo=50, tau=0.15, air=0.3, seed=20 + num)
        elif kind == 'endcard':
            x = S.thud(f_hi=80, f_lo=40, tau=0.4, air=0.1, seed=30)
        target = lv + SFX_LEVEL[kind]
        first, steep, peak_t = S.attack_times(stereo if stereo is not None else x)
        lead = steep if steep > ATTACK_ALIGN else 0.0
        if lead and kind != 'hero' and silence[0] <= t - lead < silence[1]:
            lead = max(t - silence[1], 0.0)  # never start inside the silence before the keypress
        at = t - lead
        if stereo is not None:
            L, R = stereo
            pad = int(0.1 * SR)
            _, p = S.block_power([np.pad(L, (0, pad)), np.pad(R, (0, pad))], win=0.1, hop=0.005)
            g = 10 ** ((target - float(S.lufs(np.max(p)))) / 20)
            rows = sorted(v for k_, v in cue_t.items() if re.match(r'^row_\d+$', k_) and 0 < v - at < len(L) / SR)
            if rows:  # step the bloom's tail back under the rows: down over 120 ms, ending 30 ms before the first row; back up over 400 ms after the last
                tt = np.arange(len(L)) / SR + at
                a0, a1 = rows[0] - 0.15, rows[-1] + 0.25   # fully down 30 ms before the first row
                dn = np.clip((tt - a0) / 0.12, 0, 1) * np.clip(1 - (tt - a1) / 0.4, 0, 1)
                gd = 10 ** (-ROW_BLOOM_DUCK_DB * (0.5 - 0.5 * np.cos(np.pi * dn)) / 20)
                L, R = L * gd, R * gd
            place2(out, (L, R), at, gain=g)
            shapes[cid] = L[:int(0.2 * SR)] * g
        else:
            g = 10 ** ((target - S.peak_loudness(x)) / 20)
            place(out, x, at, pan=pan, gain=g)
            shapes[cid] = x[:int(0.2 * SR)] * g
        placed.append({'id': cid, 't': t, 'placed_at': round(at, 5), 'lead_ms': round(lead * 1000, 2), 'kind': kind,
                       'attack_ms_from_start': [round(first * 1000, 1), round(steep * 1000, 1), round(peak_t * 1000, 1)],
                       'level_lu_re_voice': SFX_LEVEL[kind]})
    # true silence before the keypress: nothing of an earlier effect may ring into it (2 ms fade at its edge)
    i0, i1 = int(round(silence[0] * SR)), int(round(silence[1] * SR))
    f = int(0.002 * SR)
    for ch in out:
        ch[max(i0 - f, 0):i0] *= S.ramp_in(f)[::-1][:i0 - max(i0 - f, 0)]
        ch[i0:i1] = 0.0
    return out, placed, skipped, unmapped, shapes


# ------------------------------------------------------------------ ducking
def duck_gain(v, depth_db, n):
    hop = int(0.005 * SR)
    m = len(v) // hop
    rms = np.sqrt(np.mean(v[:m * hop].reshape(m, hop) ** 2, axis=1) + 1e-20)
    db = 20 * np.log10(rms)
    thr = np.percentile(db[db > -90], 90) - 28
    act = (db > thr).astype(float)
    pre, hold = int(0.08 / 0.005), int(0.35 / 0.005)
    L = pre + hold + 1
    a2 = (np.convolve(act, np.ones(L))[pre:pre + m] > 0).astype(float)
    k = int(0.09 / 0.005)
    sm = np.convolve(a2, np.ones(k) / k, mode='same')
    g_db = -depth_db * sm
    g = 10 ** (np.interp(np.arange(n) / SR, (np.arange(m) + 0.5) * 0.005, g_db, left=0, right=0) / 20)
    return g, act


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--data', required=True)
    ap.add_argument('--work', help='scratch folder for pre-normalisation mixes and stems (default <data>/sound-work)')
    a = ap.parse_args()
    data = a.data
    work = a.work or os.path.join(data, 'sound-work')
    os.makedirs(work, exist_ok=True)

    timing = json.load(open(os.path.join(data, 'timing.json')))
    cues_path = os.path.join(data, 'cues.json')
    if os.path.exists(cues_path):
        cues = json.load(open(cues_path))
        cues = cues['cues'] if isinstance(cues, dict) else cues
        source = cues_path
    else:
        cues = estimate_cues(timing)
        source = os.path.join(work, 'cues.estimate.json')
        json.dump(cues, open(source, 'w'), indent=1)
        print(f'no cues.json in {data}: using estimated cues ({source})')
    cue = {c['id']: float(c['t']) for c in cues}
    est = {c['id']: c['t'] for c in estimate_cues(timing)}
    filled = [k for k in ('catch', 'key_1', 'settle', 'end_card', 'end') if k not in cue]
    for k in filled:
        cue[k] = est[k]
        print(f'warning: cue {k} missing, estimated at {est[k]:.3f}s')

    voice = read_mono(os.path.join(data, 'narration.wav'))
    dur = max(float(timing.get('total', 0)), cue['end'], len(voice) / SR)
    n = int(np.ceil(dur * SR))
    voice = np.pad(voice, (0, n - len(voice)))[:n]
    voice = S.highpass(voice, 20.0)  # no DC, no rumble
    vst = [voice, voice]
    lv = S.integrated(vst)
    speech = [(s['start'], s['end']) for s in timing['sentences']]

    music, grid = build_music(timing, cue, n)
    duck, _ = duck_gain(voice, DUCK_DB, n)
    music = [m * duck for m in music]
    # set the music by its loudness under speech, measured only where the pulse plays (not the drone or the silence)
    spans = [(a, b) for a, b in speech if b <= cue['catch'] or a >= cue['settle']]
    lm = S.loudness_in(music, spans)
    mg = 10 ** ((lv + MUSIC_UNDER_SPEECH - lm) / 20)
    music = [m * mg for m in music]

    silence = (cue['key_1'] - SILENCE_BEFORE_KEY, cue['key_1'])
    sfx, placed, skipped, unmapped, shapes = build_sfx(cues, n, lv, silence)
    np.savez(os.path.join(work, 'sfx-shapes.npz'), **shapes)

    mixes = {
        'mix-full': [voice + music[c] + sfx[c] for c in range(2)],
        'mix-sfx': [voice + sfx[c] for c in range(2)],
        'mix-voice': vst,
    }
    report = {'inputs': {'timing': os.path.join(data, 'timing.json'), 'narration': os.path.join(data, 'narration.wav'),
                         'cues': source, 'cues_estimated': source != cues_path, 'cues_filled_by_estimate': filled},
              'duration_s': round(dur, 3), 'voice_integrated_lufs_raw': round(lv, 2),
              'music_under_speech_lu': MUSIC_UNDER_SPEECH, 'duck_db': DUCK_DB, 'grid': grid,
              'effects': placed, 'effects_skipped': skipped, 'cues_without_sound': unmapped, 'mixes': {}}
    for name in ('music', 'sfx', 'voice'):
        write_wav(os.path.join(work, f'stem-{name}.wav'), {'music': music, 'sfx': sfx, 'voice': vst}[name], 'pcm_f32le')
    full_gain_db = None
    for name, x in mixes.items():
        raw = os.path.join(work, f'{name}.raw.wav')
        write_wav(raw, x, 'pcm_f32le')
        i_raw = S.integrated(x)
        gain = -16.0 - i_raw
        tp = true_peak_db(x)
        limited = 0
        if tp + gain > -2.0:  # keep loudnorm in linear mode: shave only the peaks that would cross the ceiling
            x, limited = tp_limit(x, -2.0 - gain)
            write_wav(raw, x, 'pcm_f32le')
        m, r = loudnorm(raw, os.path.join(data, f'{name}.wav'))
        if name == 'mix-full':
            full_gain_db = -16.0 - float(m['input_i'])
        report['mixes'][name] = {'file': os.path.join(data, f'{name}.wav'), 'pre_tp_db': round(tp, 2),
                                 'limited_samples': limited, 'pass1': m, 'pass2': r}
        print(f"{name}: in {m['input_i']} LUFS / {m['input_tp']} dBTP -> out {r['output_i']} LUFS / {r['output_tp']} dBTP,"
              f" LRA {r['output_lra']}, {r['normalization_type']}, limited {limited} samples")
    g = 10 ** (full_gain_db / 20)
    write_wav(os.path.join(data, 'music.wav'), [m * g for m in music])
    write_wav(os.path.join(data, 'sfx.wav'), [s * g for s in sfx])
    report['stems_gain_db'] = round(full_gain_db, 3)
    json.dump(grid, open(os.path.join(data, 'sound-grid.json'), 'w'), indent=1)
    json.dump(report, open(os.path.join(data, 'sound-levels.json'), 'w'), indent=1)
    print(f'{len(placed)} effects placed, {len(skipped)} skipped, cues without a sound: {unmapped or "none"}')
    print(f"grid: {BPM} BPM; part A bars from 0.000 s every {BAR:.1f} s until the catch at {cue['catch']:.3f}; "
          f"part B bars from the flood at {cue['settle']:.3f} s; resolution at {cue['end_card']:.3f} s")


if __name__ == '__main__':
    main()
