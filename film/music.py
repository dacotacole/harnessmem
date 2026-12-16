#!/usr/bin/env python3
"""The first launch film's music: "Fire Place" by HoliznaCC0 (CC0 1.0), remastered and laid under the narration.

  python3 film/music.py --track film/music/holiznacc0-fire-place.mp3 --map film/music/fire-place.map.json
                        --narration narration.wav --timing timing.json --out <folder> [--work <scratch>] [--excerpt-seconds 60]

Writes into <folder>:
  mix-full.wav               voice + music, 48 kHz stereo, -16 LUFS integrated, true peak <= -1.5 dBTP, the film's length
  music-only.wav, .mp3       the music bed exactly as it sits in mix-full.wav (same gain, ducking included)
  remaster-excerpt-60s.mp3   the remaster, from the start of the main groove (map: film1.excerpt_from_bar)
  original-excerpt-60s.mp3   the raw track over the same span, at the same loudness, for a fair comparison
  music-plan.json            what went where: every bar of the film, its source bar, the stretch, the anchors
  mix-full.DONE              written last, once mix-full.wav is final

Everything is a pure function of the four inputs, so when the timing changes, run it again. Needs numpy, scipy,
soundfile and ffmpeg (with its rubberband filter, for the small time-stretches). The track and its licence record are
in film/music/.

The map (JSON) says where the track's bars are and which bars play which part of the film:
  { "bpm": 93, "bar1_s": <seconds where bar 1 starts>,
    "sections": { "<name>": [first bar, last bar], ... }       ("groove" sections are named groove)
    "film1": { "excerpt_from_bar": 5, "intro": [1, 4], "intro_pre": [21, 23], "held": [42, 44],
               "groove": [45, 60], "outro": [61, 63], "outro_bars": 1, "final": 64 } }

The remaster ("smoother and more rhythmic"), applied to the track before it is cut:
  smoother  - a de-harsh dip at the keys' peaky upper-mid (1.5 kHz) and a gentle low-pass that removes a high whine;
            - the vinyl/fire crackle kept, but its click-like spikes held to a soft, even texture (transient
              limiting in the band above 2.5 kHz only, on spikes far shorter than a hat);
            - a gentle bus compressor (2.5:1, slow) and light tape-style saturation of the band below 2 kHz (its new
              harmonics filtered away, so it warms without fizz); a true-peak limiter at the end.
  rhythmic  - layered drums on the track's own grid (a straight, unswung 93 BPM; its hats sit within a few ms of the
              straight eighths, so the layers are straight too): a soft round kick on beats 1 and 3, a muffled snare
              and a rim on the backbeats 2 and 4 (where the track's own snare is), and a dull shaker on the eighths,
              accented off the beat; in the keys-only bars a quieter kick, rim and shaker keep the pulse;
            - a sidechain-style dip of the track's 120 Hz - 3 kHz band (keys and bass) on every layered kick: the lofi
              pump (the sub, where the track's own kick sits, is left alone).

The film (no beat grid of its own; the picture follows the sentences), by rule from timing.json:
  anchors   - the title (title.start: the wordmark), the keypress that settles it (settle.start + 0.12), and the end
              card (close.start - 0.3: the wordmark starts to appear). Downbeats land on them as closely as whole bars
              allow, each section stretched by at most MAX_STRETCH (pitch kept), the errors balanced between anchors.
  sections  - frame 0 to the title: keys-only bars counted back from the title, ending on the track's intro (its last
              bar has the drum pickup); the pulse layer builds under them;
            - the title: one bar of the full groove; then the conflict is held on keys-only bars (the last one the
              pickup bar), lighter;
            - the keypress: the full groove again, every bar to the end card;
            - the end card: the track's own outro bar (sparse keys), then its final chord, ringing out, fully faded
              by the last frame.
  voice     - centred; the music ducks smoothly under it (slow attack and release, no pumping) and comes up in the gaps.
"""
import argparse, json, os, subprocess

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

SR = 48000
MAX_STRETCH = 0.03          # per section, pitch kept
XFADE = 0.040               # crossfade at every bar-aligned edit, ending on the downbeat
FADE_IN = 1.5               # the film's first seconds
TAIL_FADE = 2.5             # the final chord fades to nothing by the last frame over this long

# remaster
DEHARSH = (1450.0, 1.2, -5.0)   # bell: centre Hz, bandwidth in octaves, dB
LOWPASS = 6000.0                # 2nd order: removes the 8-12 kHz whine and dulls the top
CLICK_BAND = 2500.0             # crackle de-clicking above this
CLICK_RATIO = 1.6               # a spike may rise at most this far above its 6 ms surroundings
PUMP_DB = 4.0                   # the dip of keys and bass on each layered kick
PUMP_RELEASE = 0.22
COMP = dict(ratio=2.5, attack=0.020, release=0.300, above_rms_db=1.0)
SATURATION = 1.35
LAYER_DB = {'kick': 6.0, 'snare': -6.0, 'rim': -15.0, 'shaker': -17.0}   # peak level re the track's RMS
GROOVE = {'kick': [(0, 1.0), (8, 0.8)], 'snare': [(4, 1.0), (12, 1.0)], 'rim': [(4, 1.0), (12, 1.0)],
          'shaker': [(k, (1.0 if k % 4 == 2 else 0.7)) for k in range(0, 16, 2)]}
KEYS = {'kick': [(0, 0.55), (8, 0.4)], 'snare': [], 'rim': [(12, 0.5)],
        'shaker': [(k, (0.8 if k % 4 == 2 else 0.55)) for k in range(0, 16, 2)]}

# mix
MUSIC_UNDER_SPEECH = -16.0   # LU re the voice, while it speaks (after ducking)
DUCK_DB = 6.0
DUCK_ATTACK, DUCK_RELEASE, DUCK_HOLD = 0.15, 0.45, 0.30


# ------------------------------------------------------------------ io and small dsp
def read(path, ch=2):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    return np.stack([x[c::ch] for c in range(ch)])


def write_wav(path, x):
    sf.write(path, np.ascontiguousarray(x.T.astype(np.float32)), SR, subtype='PCM_24')


def write_mp3(path, x):
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-',
                    '-c:a', 'libmp3lame', '-b:a', '256k', path],
                   input=np.ascontiguousarray(x.T.astype(np.float32)).tobytes(), check=True)


def fft_filter(x, H):
    """Zero-phase filter; H(f) gives the linear gain at frequency f (Hz)."""
    n = x.shape[-1]
    m = 1 << int(np.ceil(np.log2(n + SR)))
    f = np.fft.rfftfreq(m, 1 / SR)
    return np.fft.irfft(np.fft.rfft(x, m, axis=-1) * H(f), m, axis=-1)[..., :n]


def lp(f, fc, order=2):
    return 1.0 / np.sqrt(1.0 + (f / fc) ** (2 * order))


def hp(f, fc, order=2):
    return 1.0 / np.sqrt(1.0 + (fc / np.maximum(f, 1e-3)) ** (2 * order))


def bell(f, fc, octaves, db):
    lf = np.log2(np.maximum(f, 1e-3) / fc)
    return 10 ** (db * np.exp(-0.5 * (lf / (octaves / 2.355)) ** 2) / 20)


def ramp(n):
    n = max(int(n), 1)
    return 0.5 - 0.5 * np.cos(np.pi * np.arange(n) / n)


def movavg(x, w):
    w = max(int(w), 1)
    c = np.concatenate([[0.0], np.cumsum(x)])
    i = np.arange(len(x))
    a = np.clip(i - w // 2, 0, len(x))
    b = np.clip(i + (w - w // 2), 0, len(x))
    return (c[b] - c[a]) / np.maximum(b - a, 1)


# loudness (ITU-R BS.1770 K-weighting at 48 kHz)
_K = (([1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585]),
      ([1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621]))


def block_power(x, win=0.4, hop=0.1):
    x = np.atleast_2d(x)
    n = x.shape[-1]
    m = 1 << int(np.ceil(np.log2(n + SR)))
    w = np.exp(-1j * np.pi * np.fft.rfftfreq(m, 1 / SR) / (SR / 2))
    H = np.ones_like(w)
    for b, a in _K:
        H *= (b[0] + b[1] * w + b[2] * w ** 2) / (a[0] + a[1] * w + a[2] * w ** 2)
    kw = np.fft.irfft(np.fft.rfft(x, m, axis=-1) * H, m, axis=-1)[..., :n]
    W, h = int(win * SR), int(hop * SR)
    st = np.arange(0, max(n - W, 0) + 1, h)
    p = np.zeros(len(st))
    for c in kw:
        cs = np.concatenate([[0.0], np.cumsum(c ** 2)])
        p += (cs[st + W] - cs[st]) / W
    return st / SR, p


def lufs(p):
    return -0.691 + 10 * np.log10(np.maximum(p, 1e-12))


def integrated(x):
    _, p = block_power(x)
    p = p[lufs(p) > -70]
    if not len(p):
        return -70.0
    p = p[lufs(p) > lufs(np.mean(p)) - 10]
    return float(lufs(np.mean(p)))


def loudness_in(x, spans):
    t, p = block_power(x)
    keep = np.zeros(len(t), bool)
    for a, b in spans:
        keep |= (t >= a) & (t + 0.4 <= b)
    q = p[keep]
    q = q[lufs(q) > -70]
    return float(lufs(np.mean(q))) if len(q) else -70.0


def true_peak_db(x):
    return 20 * np.log10(max(np.max(np.abs(resample_poly(c, 4, 1))) for c in np.atleast_2d(x)) + 1e-12)


def tp_limit(x, ceiling_db, look=0.005):
    """Lookahead limiter on the 4x-oversampled envelope; a smooth gain that touches only what crosses the ceiling."""
    c = 10 ** (ceiling_db / 20)
    n = x.shape[-1]
    env = np.max([np.abs(resample_poly(ch, 4, 1))[:4 * n].reshape(n, 4).max(axis=1) for ch in x], axis=0)
    g = np.minimum(1.0, c / np.maximum(env, 1e-12))
    w = int(look * SR)
    gmin = np.ones(n)
    for i in np.flatnonzero(g < 1.0):
        np.minimum(gmin[max(i - w, 0):i + w + 1], g[i], out=gmin[max(i - w, 0):i + w + 1])
    return x * movavg(gmin, 2 * w + 1)


# ------------------------------------------------------------------ instruments (after film/sound/synth.py)
def _t(n):
    return np.arange(n) / SR


def shape(x, attack, release):
    x = np.array(x, float)
    a, r = int(attack * SR), int(release * SR)
    x[:a] *= ramp(a)
    x[len(x) - r:] *= ramp(r)[::-1]
    return x


def norm(x):
    return x / (np.max(np.abs(x)) + 1e-12)


def band(x, lo, hi, order=2):
    return fft_filter(x, lambda f: lp(f, hi, order) * hp(f, lo, order))


def soft_kick(seed=0):
    """A soft, round kick: a sine falling to A1 (55 Hz, in the track's C major), slow decay, a felt thump."""
    rng = np.random.default_rng(400 + seed)
    t = _t(int(0.5 * SR))
    freq = 55.0 + 50.0 * np.exp(-t / 0.035)
    body = np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.2)
    thump = fft_filter(rng.standard_normal(len(t)) * np.exp(-t / 0.006), lambda f: lp(f, 900))
    x = np.tanh(1.6 * (body + 0.18 * norm(thump))) / np.tanh(1.6)
    return norm(shape(x, 0.0015, 0.05))


def muffled_snare(seed=0):
    rng = np.random.default_rng(500 + seed)
    t = _t(int(0.32 * SR))
    body = np.sin(2 * np.pi * 185 * t) * np.exp(-t / 0.045) + 0.5 * np.sin(2 * np.pi * 330 * t) * np.exp(-t / 0.025)
    noise = band(rng.standard_normal(len(t)) * np.exp(-t / 0.085), 350, 3600)
    return norm(shape(0.6 * body + norm(noise), 0.0015, 0.04))


def rim(seed=0):
    rng = np.random.default_rng(600 + seed)
    t = _t(int(0.12 * SR))
    x = np.sin(2 * np.pi * 1650 * t) * np.exp(-t / 0.007) + 0.8 * np.sin(2 * np.pi * 540 * t) * np.exp(-t / 0.016)
    x += 0.35 * norm(band(rng.standard_normal(len(t)) * np.exp(-t / 0.0025), 1200, 4800))
    return norm(fft_filter(shape(x, 0.003, 0.02), lambda f: lp(f, 3000)))


def shaker(seed=0):
    """A soft, dull shaker: band-limited noise with a short swell (not a click) and a quick decay."""
    rng = np.random.default_rng(700 + seed)
    t = _t(int(0.12 * SR))
    env = (1 - np.exp(-t / 0.006)) * np.exp(-t / 0.03)
    return norm(band(rng.standard_normal(len(t)), 2200, 5000, 3) * env)


def attack_of(x, lo=None):
    """Steepest rise of a sound's 2 ms envelope (of its band below `lo` Hz, if given), in seconds from its start: this
    is what lands on the grid point, measured the way the track's own hits are."""
    if lo:
        x = fft_filter(x, lambda f: lp(f, lo, 4))
    e = np.sqrt(movavg(x[:int(0.1 * SR)] ** 2, int(0.002 * SR)))
    return float(np.argmax(np.diff(e))) / SR


# ------------------------------------------------------------------ the remaster's track processing
def clicks(c, ratio=3.0):
    """Click-like transients in a high-band signal: 0.25 ms bursts more than `ratio` above their 6 ms surroundings."""
    fast = np.sqrt(movavg(c ** 2, int(0.00025 * SR)) + 1e-14)
    slow = np.sqrt(movavg(c ** 2, int(0.006 * SR)) + 1e-14)
    hot = (fast / slow > ratio) & (fast > 1e-4)
    return int(np.sum(np.diff(hot.astype(int)) == 1))


def smooth(tr):
    """EQ and crackle de-clicking. Returns the processed track and the click counts before and after."""
    x = fft_filter(tr, lambda f: bell(f, *DEHARSH) * lp(f, LOWPASS) * hp(f, 28.0))
    hb = fft_filter(x, lambda f: hp(f, CLICK_BAND, 4))
    lo = x - hb
    before = after = 0
    out = []
    for c in hb:
        fast = np.sqrt(movavg(c ** 2, int(0.00025 * SR)) + 1e-14)
        slow = np.sqrt(movavg(c ** 2, int(0.006 * SR)) + 1e-14)
        g = np.minimum(1.0, CLICK_RATIO * slow / fast)
        w = int(0.0005 * SR)
        gm = g.copy()
        for k in range(1, w + 1):                                  # widen each dip by 0.5 ms either side
            np.minimum(gm[k:], g[:-k], out=gm[k:])
            np.minimum(gm[:-k], g[k:], out=gm[:-k])
        y = c * movavg(gm, w)                                      # and smooth it: no new edges
        before += clicks(c)
        after += clicks(y)
        out.append(y)
    return lo + np.array(out), before, after


# ------------------------------------------------------------------ plans: which source bar plays where
def bar_len(tmap):
    return 240.0 / float(tmap['bpm'])


def bar_at(tmap, b):
    return float(tmap['bar1_s']) + (b - 1) * bar_len(tmap)


def solve_anchors(title, key, endc, B, n1, n2):
    """The settle downbeat's offset e from the keypress, and the two stretches, that balance the anchor errors."""
    best = None
    for e in np.arange(-0.6, 0.6001, 0.001):
        s1 = (key + e - title) / (n1 * B)
        if abs(s1 - 1) > MAX_STRETCH + 1e-9:
            continue
        s2 = min(max((endc - key - e) / (n2 * B), 1 - MAX_STRETCH), 1 + MAX_STRETCH)
        err = key + e + n2 * B * s2 - endc
        cost = max(abs(e), abs(err))
        if best is None or cost < best[0]:
            best = (cost, float(e), s1, s2, err)
    return best


def film_plan(timing, tmap):
    """The film's bars: [(film_start, stretch, source_bar, role)], and the anchors and where they landed."""
    B = bar_len(tmap)
    T = {s['id']: s for s in timing['sentences']}
    total = float(timing['total'])
    R = tmap['film1']
    title = T['title']['start']
    key = T['settle']['start'] + 0.12
    endc = T['close']['start'] - 0.3
    options = []
    for n1 in {int(np.floor((key - title) / B)), int(np.ceil((key - title) / B))} - {0}:
        for n2 in {int(np.floor((endc - key) / B)), int(np.ceil((endc - key) / B))} - {0, 1, 2}:
            b = solve_anchors(title, key, endc, B, n1, n2)
            if b:
                options.append((b[0], n1, n2) + b[1:])
    if not options:
        raise SystemExit('no whole-bar plan fits the anchors within the stretch limit')
    cost, n1, n2, e, s1, s2, err = min(options)
    bars = []
    # 1. frame 0 to the title: keys-only bars counted back from the title, ending on the intro
    intro = list(range(R['intro'][0], R['intro'][1] + 1))
    pre = list(range(R['intro_pre'][0], R['intro_pre'][1] + 1))
    nb = int(np.ceil(title / B - 1e-9))
    seq = intro[-nb:] if nb <= len(intro) else list(intro)
    k = 0
    while len(seq) < nb:
        seq.insert(0, pre[-1 - (k % len(pre))])
        k += 1
    for i, b in enumerate(seq):
        bars.append((title - (nb - i) * B, 1.0, b, 'keys'))
    # 2. the title: one bar of groove, then the conflict held on keys-only bars ending on the pickup bar
    held = list(range(R['held'][0], R['held'][1] + 1))
    bars.append((title, s1, R['groove'][0], 'groove'))
    hs = (held * n1)[-(n1 - 1):] if n1 > 1 else []
    for i, b in enumerate(hs):
        bars.append((title + (1 + i) * B * s1, s1, b, 'keys'))
    # 3. the keypress: the groove, looping by whole phrases, to the end card
    settle = key + e
    g0, g1 = R['groove']
    loop = 4 * max(1, (g1 - g0 + 1) // 4)
    for i in range(n2):
        bars.append((settle + i * B * s2, s2, g0 + (i % loop), 'groove'))
    # 4. the end card: the track's outro bar(s), then its final chord, ringing out to the end
    E = settle + n2 * B * s2
    outro = list(range(R['outro'][0], R['outro'][1] + 1))[-int(R.get('outro_bars', 1)):]
    for i, b in enumerate(outro):
        bars.append((E + i * B, 1.0, b, 'keys'))
    bars.append((E + len(outro) * B, 1.0, R['final'], 'final'))
    info = {'bar_s': B,
            'anchors': {'title': {'want': round(title, 3), 'downbeat': round(title, 3), 'error_s': 0.0},
                        'settle_keypress': {'want': round(key, 3), 'downbeat': round(settle, 3), 'error_s': round(e, 3)},
                        'end_card': {'want': round(endc, 3), 'downbeat': round(E, 3), 'error_s': round(E - endc, 3)}},
            'stretch': {'title_to_settle': round(s1, 4), 'settle_to_end_card': round(s2, 4), 'elsewhere': 1.0},
            'bars_title_to_settle': n1, 'bars_settle_to_end_card': n2, 'total': total}
    return bars, info


def excerpt_plan(tmap, seconds):
    B = bar_len(tmap)
    b0 = int(tmap['film1']['excerpt_from_bar'])
    roles = {}
    for name, (lo, hi) in tmap['sections'].items():
        for b in range(lo, hi + 1):
            roles[b] = 'groove' if name.strip() == 'groove' else 'keys'
    return [(i * B, 1.0, b0 + i, roles.get(b0 + i, 'keys')) for i in range(int(np.ceil(seconds / B)) + 1)]


# ------------------------------------------------------------------ rendering a plan
def stretch(x, s):
    """Pitch-kept time-stretch by factor s (s > 1: longer), with ffmpeg's rubberband."""
    if abs(s - 1) < 1e-6:
        return x
    out = subprocess.run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '2', '-i', '-', '-af',
                          f'rubberband=tempo={1 / s:.6f}:transients=crisp:detector=percussive', '-f', 'f32le', '-'],
                         input=np.ascontiguousarray(x.T.astype(np.float32)).tobytes(), capture_output=True, check=True).stdout
    return np.frombuffer(out, np.float32).astype(np.float64).reshape(-1, 2).T


def render(bars, tr, tmap, n, total_end):
    """The track's bars at their film times (each section stretched as planned), the drum layers on the same grid,
    and the pump. Returns (track part, layers, kick times)."""
    B = bar_len(tmap)
    out = np.zeros((2, n))
    X = int(XFADE * SR)
    groups = []                                       # consecutive bars sharing a stretch: one section, one stretch
    for bar in bars:
        if groups and abs(groups[-1][-1][1] - bar[1]) < 1e-9 and 'final' not in (bar[3], groups[-1][-1][3]):
            groups[-1].append(bar)
        else:
            groups.append([bar])
    for g in groups:
        s = g[0][1]
        pieces = []
        for _, _, b, role in g:
            a = bar_at(tmap, b)
            dur = B if role != 'final' else tr.shape[1] / SR - a
            ia, ib = int(round(a * SR)) - X, int(round((a + dur) * SR))
            seg = np.zeros((2, ib - ia))
            lo, hi = max(ia, 0), min(ib, tr.shape[1])
            seg[:, lo - ia:hi - ia] = tr[:, lo:hi]
            env = np.ones(seg.shape[1])
            env[:X] = ramp(X)                          # fade in over the 40 ms before the downbeat
            if role != 'final':
                env[-X:] = ramp(X)[::-1]               # fade out over the 40 ms before the next downbeat
            pieces.append(seg * env)
        L = X + sum(p.shape[1] - X for p in pieces)
        src = np.zeros((2, L))
        pos = 0
        for p in pieces:                               # each piece overlaps the one before by X: equal-gain crossfade
            src[:, pos:pos + p.shape[1]] += p
            pos += p.shape[1] - X
        y = stretch(src, s)
        i0 = int(round((g[0][0] - XFADE * s) * SR))
        j = max(0, -i0)
        m = min(y.shape[1], n - i0)
        if m > j:
            out[:, i0 + j:i0 + m] += y[:, j:m]
    # the drum layers, on the (stretched) grid of each bar
    rms = np.sqrt(np.mean(out[:, np.any(out != 0, axis=0)] ** 2)) + 1e-9
    inst = {'kick': [soft_kick(k) for k in range(4)], 'snare': [muffled_snare(k) for k in range(4)],
            'rim': [rim(k) for k in range(4)], 'shaker': [shaker(k) for k in range(8)]}
    att = {k: [attack_of(v, 150 if k == 'kick' else None) for v in vs] for k, vs in inst.items()}
    pan = {'kick': 0.0, 'snare': 0.05, 'rim': -0.15, 'shaker': 0.3}
    layers = np.zeros((2, n))
    kicks = []
    first_groove = next((i for i, b in enumerate(bars) if b[3] == 'groove'), len(bars))
    for bi, (start, s, b, role) in enumerate(bars):
        if role == 'final':
            continue
        pat = GROOVE if role == 'groove' else KEYS
        build = 1.0
        if role == 'keys' and bi < first_groove:      # the opening builds towards the title
            build = 0.55 + 0.45 * (bi + 1) / max(first_groove, 1)
        for name, hits in pat.items():
            for k, (six, vel) in enumerate(hits):
                t = start + six * B * s / 16
                if t < 0 or t >= total_end - 0.2:
                    continue
                q = k % len(inst[name])                     # the same sound on the same step every bar
                v, a = inst[name][q], att[name][q]
                gain = rms * 10 ** (LAYER_DB[name] / 20) * vel * build
                i = int(round((t - a) * SR))
                if i < 0 or i >= n:
                    continue
                mm = min(len(v), n - i)
                th = (pan[name] + 1) * np.pi / 4
                layers[0, i:i + mm] += v[:mm] * gain * np.cos(th) * np.sqrt(2)
                layers[1, i:i + mm] += v[:mm] * gain * np.sin(th) * np.sqrt(2)
                if name == 'kick':
                    kicks.append((t, vel * build))
    # the pump: the track's keys and bass dip on each kick and swell back
    gdb = np.zeros(n)
    a_, r_ = int(0.025 * SR), int(PUMP_RELEASE * 1.6 * SR)
    curve = np.concatenate([ramp(a_), 1 - ramp(r_)])    # down over 25 ms from the hit (its attack passes), back up
    for t, v in kicks:
        i = int(round(t * SR))
        if i < 0 or i + len(curve) > n:
            continue
        np.minimum(gdb[i:i + len(curve)], -PUMP_DB * v * curve, out=gdb[i:i + len(curve)])
    keys = fft_filter(out, lambda f: lp(f, 3000, 4) * hp(f, 150, 4))   # keys and bass above the track's own kick
    return keys * 10 ** (gdb / 20) + (out - keys), layers, kicks


def bus(x):
    """Gentle glue: an RMS compressor (2:1, slow attack and release), then light tape-style saturation."""
    n = x.shape[1]
    hop = int(0.001 * SR)
    m = n // hop
    p = np.mean(x[:, :m * hop] ** 2, axis=0).reshape(m, hop).mean(axis=1)
    lev = 10 * np.log10(movavg(p, 10) + 1e-12)
    active = lev > np.max(lev) - 50
    thr = 10 * np.log10(np.mean(10 ** (lev[active] / 10))) + COMP['above_rms_db']
    want = np.minimum(0.0, -(lev - thr) * (1 - 1 / COMP['ratio']))
    aa, ar = np.exp(-0.001 / COMP['attack']), np.exp(-0.001 / COMP['release'])
    g = np.zeros(m)
    cur = 0.0
    for i in range(m):
        k = aa if want[i] < cur else ar
        cur = k * cur + (1 - k) * want[i]
        g[i] = cur
    y = x * 10 ** (np.interp(np.arange(n), (np.arange(m) + 0.5) * hop, g) / 20)
    # tape-style warmth on the band below 2 kHz only, its new harmonics filtered back below 2 kHz: no fizz, no clicks
    low = fft_filter(y, lambda f: lp(f, 2000, 4))
    pk = np.max(np.abs(low)) + 1e-12
    sat = pk * np.tanh(SATURATION * low / pk) / np.tanh(SATURATION)
    return fft_filter(sat, lambda f: lp(f, 2000, 4)) + (y - low)


# ------------------------------------------------------------------ ducking and the mix
def duck(voice, n):
    """The music's gain under the voice: smooth (150 ms down, 450 ms up, 300 ms hold), so it never pumps."""
    hop = int(0.005 * SR)
    m = n // hop
    db = 20 * np.log10(np.sqrt(np.mean(voice[:m * hop].reshape(m, hop) ** 2, axis=1) + 1e-20))
    act = (db > np.percentile(db[db > -90], 90) - 30).astype(float)
    act = (np.convolve(act, np.ones(int(DUCK_HOLD / 0.005) + 1))[:m] > 0).astype(float)
    lead = int(0.10 / 0.005)
    act = np.maximum(act, np.concatenate([act[lead:], np.zeros(lead)]))   # start going down just before speech
    g = np.zeros(m)
    cur = 0.0
    aa, ar = np.exp(-0.005 / DUCK_ATTACK), np.exp(-0.005 / DUCK_RELEASE)
    for i in range(m):
        k = aa if act[i] > cur else ar
        cur = k * cur + (1 - k) * act[i]
        g[i] = cur
    return 10 ** (np.interp(np.arange(n) / SR, (np.arange(m) + 0.5) * 0.005, -DUCK_DB * g) / 20)


def loudnorm(src, dst, target=-16.0, tp=-1.5):
    """Two passes of ffmpeg's loudnorm, the second in linear mode (a single gain)."""
    def run(af, out):
        err = subprocess.run(['ffmpeg', '-hide_banner', '-i', src, '-af', af] + out, capture_output=True, text=True).stderr
        return json.loads(err[err.rindex('{'):err.rindex('}') + 1])
    m = run(f'loudnorm=I={target}:TP={tp}:LRA=11:print_format=json', ['-f', 'null', '-'])
    lra = 11 if float(m['input_lra']) <= 11 else min(20, int(np.ceil(float(m['input_lra']))) + 1)
    af = (f"loudnorm=I={target}:TP={tp}:LRA={lra}:measured_I={m['input_i']}:measured_TP={m['input_tp']}"
          f":measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:offset={m['target_offset']}"
          f":linear=true:print_format=json")
    r = run(af, ['-ar', str(SR), '-c:a', 'pcm_s24le', '-y', dst])
    err = subprocess.run(['ffmpeg', '-hide_banner', '-i', dst, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
                         capture_output=True, text=True).stderr
    off = float(json.loads(err[err.rindex('{'):err.rindex('}') + 1])['input_i']) - target
    if abs(off) > 0.03:   # linear mode can land a little off target: correct the measurement once and apply again
        r = run(af.replace(f"measured_I={m['input_i']}", f"measured_I={float(m['input_i']) + off:.2f}"),
                ['-ar', str(SR), '-c:a', 'pcm_s24le', '-y', dst])
    return m, r


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--track', required=True)
    ap.add_argument('--map', required=True)
    ap.add_argument('--narration', required=True)
    ap.add_argument('--timing', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--work', help='scratch for intermediate files (default <out>/music-work)')
    ap.add_argument('--excerpt-seconds', type=float, default=60.0)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    work = a.work or os.path.join(a.out, 'music-work')
    os.makedirs(work, exist_ok=True)
    done = os.path.join(a.out, 'mix-full.DONE')
    if os.path.exists(done):
        os.remove(done)
    tmap = json.load(open(a.map))
    timing = json.load(open(a.timing))
    total = float(timing['total'])
    n = int(round(total * SR))

    raw = read(a.track)
    tr, clicks_before, clicks_after = smooth(raw)
    report = {'track': os.path.basename(a.track), 'clicks_above_2_5kHz_whole_track': {'before': clicks_before, 'after': clicks_after}}

    # the excerpts: the remaster and the original over the same span, matched in loudness
    ex = excerpt_plan(tmap, a.excerpt_seconds)
    ne = int(round(a.excerpt_seconds * SR))
    p, l, _ = render(ex, tr, tmap, ne + 2 * SR, a.excerpt_seconds + 10)
    rem = bus(p + l)[:, :ne]
    t0 = bar_at(tmap, ex[0][2])
    orig = raw[:, int(round(t0 * SR)):int(round(t0 * SR)) + ne].copy()
    target = -18.0
    for name, x in (('remaster', rem), ('original', orig)):
        x[:, :int(0.01 * SR)] *= ramp(int(0.01 * SR))
        x[:, -2 * SR:] *= ramp(2 * SR)[::-1]
        y = tp_limit(x * 10 ** ((target - integrated(x)) / 20), -1.5)
        write_mp3(os.path.join(a.out, f'{name}-excerpt-60s.mp3'), y)
        write_wav(os.path.join(work, f'{name}-excerpt-60s.wav'), y)
    report['excerpt'] = {'from_bar': ex[0][2], 'from_s': round(t0, 4), 'seconds': a.excerpt_seconds, 'lufs_both': target}

    # the film
    bars, info = film_plan(timing, tmap)
    p, l, kicks = render(bars, tr, tmap, n, total)
    music = bus(p + l)
    tt = np.arange(n) / SR
    fade = 0.5 - 0.5 * np.cos(np.pi * np.minimum(1.0, tt / FADE_IN))
    fade *= 0.5 - 0.5 * np.cos(np.pi * np.clip((total - 0.05 - tt) / TAIL_FADE, 0, 1))
    music *= fade

    v = read(a.narration, 1)[0]
    v = fft_filter(np.pad(v, (0, max(0, n - len(v))))[:n], lambda f: hp(f, 60.0))
    voice = np.stack([v, v])                                       # centred
    music *= duck(v, n)
    speech = [(s['start'], s['end']) for s in timing['sentences']]
    lv = loudness_in(voice, speech)
    music *= 10 ** ((lv + MUSIC_UNDER_SPEECH - loudness_in(music, speech)) / 20)
    mix = voice + music
    gain = -16.0 - integrated(mix)
    if true_peak_db(mix) + gain > -2.0:                            # keep loudnorm in linear mode
        mix = tp_limit(mix, -2.0 - gain)
    rawp = os.path.join(work, 'mix-full.raw.wav')
    sf.write(rawp, mix.T.astype(np.float32), SR, subtype='FLOAT')
    m1, m2 = loudnorm(rawp, os.path.join(a.out, 'mix-full.wav'))
    g = 10 ** ((float(m2['output_i']) - float(m1['input_i'])) / 20)
    write_wav(os.path.join(a.out, 'music-only.wav'), music * g)
    write_mp3(os.path.join(a.out, 'music-only.mp3'), music * g)
    write_wav(os.path.join(work, 'voice-only.wav'), voice * g)
    info['bars'] = [{'film_s': round(s, 3), 'stretch': round(k, 4), 'track_bar': b, 'role': r} for s, k, b, r in bars]
    info['layered_kicks'] = len(kicks)
    report['film'] = info
    report['mix'] = {'pass1': m1, 'pass2': m2, 'gain_db': round(20 * np.log10(g), 3),
                     'music_re_voice_lu_while_speaking': round(loudness_in(music, speech) - lv, 2)}
    json.dump(report, open(os.path.join(a.out, 'music-plan.json'), 'w'), indent=1)
    print(f"mix-full: {m2['output_i']} LUFS, {m2['output_tp']} dBTP ({m2['normalization_type']}); anchors "
          + ', '.join(f"{k} {v['error_s']:+.3f} s" for k, v in info['anchors'].items())
          + f"; stretch {info['stretch']}; clicks {clicks_before} -> {clicks_after}")
    open(done, 'w').close()


if __name__ == '__main__':
    main()
