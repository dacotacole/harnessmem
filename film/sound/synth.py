"""Instruments and effects for the launch film, synthesised with numpy alone.

Everything here is additive sine synthesis, filtered noise and envelopes, so there is nothing to
license. Taste is enforced by construction, because nobody on the team can listen:
  - every partial is kept below 5 kHz and every noise burst is low-passed (no harsh high end);
  - every envelope has a rounded attack of at least 1.5 ms (no clicks from the synthesis itself);
  - harmony is chosen from a handful of consonant chords (see sound.py), never chromatic.
"""
import numpy as np

SR = 48000
HF_LIMIT = 5000.0  # no partial above this


def midi_hz(m):
    return 440.0 * 2.0 ** ((m - 69) / 12.0)


def _t(n):
    return np.arange(n) / SR


def ramp_in(n_att):
    """Raised-cosine attack: smooth from 0 to 1 in n_att samples."""
    n_att = max(int(n_att), 1)
    return 0.5 - 0.5 * np.cos(np.pi * np.arange(n_att) / n_att)


def shape(x, attack, release=0.01):
    """Round the start and end of a sound so it never clicks."""
    x = np.array(x, dtype=np.float64)
    a = min(int(attack * SR), len(x))
    r = min(int(release * SR), len(x) - a)
    if a > 0:
        x[:a] *= ramp_in(a)
    if r > 0:
        x[len(x) - r:] *= ramp_in(r)[::-1]
    return x


def lowpass(x, fc, order=2):
    """Zero-phase low-pass in the frequency domain (Butterworth magnitude)."""
    n = len(x)
    m = 1 << int(np.ceil(np.log2(n + SR // 10)))
    X = np.fft.rfft(x, m)
    f = np.fft.rfftfreq(m, 1 / SR)
    X *= 1.0 / np.sqrt(1.0 + (f / fc) ** (2 * order))
    return np.fft.irfft(X, m)[:n]


def bandpass(x, lo, hi, order=2):
    n = len(x)
    m = 1 << int(np.ceil(np.log2(n + SR // 10)))
    X = np.fft.rfft(x, m)
    f = np.fft.rfftfreq(m, 1 / SR) + 1e-9
    X *= 1.0 / np.sqrt(1.0 + (f / hi) ** (2 * order)) / np.sqrt(1.0 + (lo / f) ** (2 * order))
    return np.fft.irfft(X, m)[:n]


def highpass(x, fc, order=2):
    """Zero-phase high-pass in the frequency domain; removes DC and rumble."""
    n = len(x)
    m = 1 << int(np.ceil(np.log2(n + SR // 10)))
    X = np.fft.rfft(x - np.mean(x), m)
    f = np.fft.rfftfreq(m, 1 / SR) + 1e-9
    X *= 1.0 / np.sqrt(1.0 + (fc / f) ** (2 * order))
    return np.fft.irfft(X, m)[:n]


def norm(x):
    p = np.max(np.abs(x))
    return x / p if p > 0 else x


# ---------------------------------------------------------------- instruments

def pluck(f, dur=1.4, bright=1.0, decay=2.4, phase=0.0):
    """A soft, warm plucked note (felt-piano / kalimba family): a few harmonics, the higher ones dying faster."""
    n = int(dur * SR)
    t = _t(n)
    out = np.zeros(n)
    for k in range(1, 7):
        fk = f * k
        if fk > HF_LIMIT:
            break
        amp = (1.0 / k ** 1.7) * (1.0 if k == 1 else bright)
        rate = decay * (1.0 + 1.1 * (k - 1)) * (f / 300.0) ** 0.25
        out += amp * np.sin(2 * np.pi * fk * t + phase * k) * np.exp(-rate * t)
    return norm(shape(out, attack=0.004, release=0.05))


def bass(f, dur, attack=0.03, release=0.25):
    """Round low bed: sine with a little 2nd and 3rd harmonic, so it is felt on big speakers and implied on small ones."""
    n = int((dur + release) * SR)
    t = _t(n)
    x = np.sin(2 * np.pi * f * t) + 0.22 * np.sin(2 * np.pi * 2 * f * t) + 0.07 * np.sin(2 * np.pi * 3 * f * t)
    env = np.ones(n)
    a = int(attack * SR)
    env[:a] = ramp_in(a)
    s = int(dur * SR)
    env[s:] = np.exp(-np.arange(n - s) / (release * SR / 4))
    return x * env * 0.8


def pad(freqs, dur, attack=0.8, release=1.0, detune=0.0015):
    """Very soft sustained chord: each tone is two sines a hair apart, giving slow movement, no edge. Returns (L, R)."""
    n = int((dur + release) * SR)
    t = _t(n)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, f in enumerate(freqs):
        L += np.sin(2 * np.pi * f * (1 - detune) * t + i) + 0.12 * np.sin(2 * np.pi * 2 * f * t)
        R += np.sin(2 * np.pi * f * (1 + detune) * t + 2 * i) + 0.12 * np.sin(2 * np.pi * 2 * f * t + 1)
    env = np.ones(n)
    a = int(attack * SR)
    env[:a] = ramp_in(a)
    s = int(dur * SR)
    env[s:] = ramp_in(n - s)[::-1]
    g = 1.0 / max(len(freqs), 1)
    return L * env * g, R * env * g


def kick(f0=48.0, f1=118.0, dur=0.45, tau=0.16):
    """A soft, round kick: a sine falling in pitch, no click layer."""
    n = int(dur * SR)
    t = _t(n)
    freq = f0 + (f1 - f0) * np.exp(-t / 0.03)
    ph = 2 * np.pi * np.cumsum(freq) / SR
    x = np.sin(ph) * np.exp(-t / tau)
    return norm(shape(x, attack=0.002, release=0.03))


# ---------------------------------------------------------------- effects

def key_click(seed=0, weight=1.0):
    """A soft key click: a short low-passed noise tick plus a small woody body. Each seed varies it slightly."""
    rng = np.random.default_rng(1000 + seed)
    n = int(0.08 * SR)
    t = _t(n)
    noise = rng.standard_normal(n) * np.exp(-t / 0.0025)
    tick = bandpass(noise, 900, 3800)
    body_f = 260 + 70 * rng.random()
    body = np.sin(2 * np.pi * body_f * t) * np.exp(-t / 0.018)
    x = 0.8 * norm(tick) + 0.45 * weight * body
    return norm(shape(x, attack=0.0015, release=0.02))


def hero_key():
    """The one keypress: a close, clear mechanical key. Press transient, a 'thock' body, and the key bottoming out."""
    rng = np.random.default_rng(77)
    n = int(0.35 * SR)
    t = _t(n)
    press = bandpass(rng.standard_normal(n) * np.exp(-t / 0.003), 700, 4200)
    f = 150 + 60 * np.exp(-t / 0.02)
    thock = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.055)
    bottom = np.zeros(n)
    d = int(0.022 * SR)
    bot = bandpass(rng.standard_normal(n - d) * np.exp(-_t(n - d) / 0.002), 500, 2500)
    bottom[d:] = 0.45 * norm(bot)
    knock = np.sin(2 * np.pi * 420 * t) * np.exp(-t / 0.012)
    x = 0.9 * norm(press) + 0.9 * thock + bottom + 0.25 * knock
    return norm(shape(x, attack=0.0015, release=0.05))


def thud(f_hi=95.0, f_lo=44.0, tau=0.22, dur=0.7, air=0.25, seed=3):
    """A low, soft thud: falling sine and a breath of low-passed noise at the start."""
    rng = np.random.default_rng(seed)
    n = int(dur * SR)
    t = _t(n)
    f = f_lo + (f_hi - f_lo) * np.exp(-t / 0.05)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / tau)
    puff = lowpass(rng.standard_normal(n) * np.exp(-t / 0.012), 700)
    x = body + air * norm(puff)
    return norm(shape(x, attack=0.002, release=0.08))


def tock(f=540.0, seed=5):
    """A light woody tick for boxes: short, mostly unpitched."""
    rng = np.random.default_rng(seed)
    n = int(0.12 * SR)
    t = _t(n)
    x = np.sin(2 * np.pi * f * t) * np.exp(-t / 0.022) + 0.4 * np.sin(2 * np.pi * 2.01 * f * t) * np.exp(-t / 0.01)
    x += 0.25 * norm(bandpass(rng.standard_normal(n) * np.exp(-t / 0.002), 800, 3500))
    return norm(shape(x, attack=0.0015, release=0.02))


def glass(f, dur=0.9):
    """A light glass tick: a sine and its octave, gentle bell decay. Used for the three green ticks."""
    n = int(dur * SR)
    t = _t(n)
    x = np.sin(2 * np.pi * f * t) * np.exp(-t / 0.22) + 0.22 * np.sin(2 * np.pi * 2 * f * t) * np.exp(-t / 0.08)
    if 3 * f < HF_LIMIT:
        x += 0.06 * np.sin(2 * np.pi * 3 * f * t) * np.exp(-t / 0.04)
    return norm(shape(x, attack=0.0015, release=0.1))


def bloom(freqs, dur=3.2):
    """The release: a warm chord that opens with a soft (25 ms) attack and rings. Returns (L, R)."""
    n = int(dur * SR)
    t = _t(n)
    L = np.zeros(n)
    R = np.zeros(n)
    for i, f in enumerate(freqs):
        amp = 1.0 if f < 200 else 0.8
        tau = 1.4 if f < 200 else 1.0
        for k, ak in ((1, 1.0), (2, 0.25), (3, 0.08)):
            if f * k > HF_LIMIT:
                continue
            p = np.sin(2 * np.pi * f * k * (1 + 0.0007 * (i % 3 - 1)) * t + i) * np.exp(-t * k / tau)
            L += amp * ak * p * (1.0 - 0.15 * (i % 2))
            R += amp * ak * p * (0.85 + 0.15 * (i % 2))
    env = np.ones(n)
    a = int(0.025 * SR)
    env[:a] = ramp_in(a)
    r = int(0.3 * SR)
    env[n - r:] = ramp_in(r)[::-1]
    p = max(np.max(np.abs(L)), np.max(np.abs(R)))
    return L * env / p, R * env / p


# ---------------------------------------------------------------- space

def reverb_ir(rt60=1.5, predelay=0.015, seed=11, damp=3200.0):
    """A plain synthetic room: decaying noise, darker as it decays (low-passed), stereo decorrelated."""
    n = int(rt60 * SR * 1.1)
    t = _t(n)
    rng = np.random.default_rng(seed)
    env = 10 ** (-3 * t / rt60)
    out = []
    for ch in range(2):
        x = rng.standard_normal(n) * env
        x = lowpass(x, damp)
        x = np.concatenate([np.zeros(int(predelay * SR)), x])
        out.append(x / np.sqrt(np.sum(x ** 2)))
    return out


def convolve(x, h):
    n = len(x) + len(h) - 1
    m = 1 << int(np.ceil(np.log2(n)))
    return np.fft.irfft(np.fft.rfft(x, m) * np.fft.rfft(h, m), m)[:len(x)]


# ---------------------------------------------------------------- loudness (ITU-R BS.1770, numpy only)

_K1 = ([1.53512485958697, -2.69169618940638, 1.19839281085285], [1.0, -1.69065929318241, 0.73248077421585])
_K2 = ([1.0, -2.0, 1.0], [1.0, -1.99004745483398, 0.99007225036621])


def k_weight(x):
    """K-weighting at 48 kHz, applied as the two biquads' frequency response (the IIR tails die in < 1 s of padding)."""
    n = len(x)
    m = 1 << int(np.ceil(np.log2(n + SR)))
    w = np.exp(-1j * np.pi * np.fft.rfftfreq(m, 1 / SR) / (SR / 2))
    H = np.ones_like(w)
    for b, a in (_K1, _K2):
        H *= (b[0] + b[1] * w + b[2] * w ** 2) / (a[0] + a[1] * w + a[2] * w ** 2)
    return np.fft.irfft(np.fft.rfft(x, m) * H, m)[:n]


def block_power(chans, win=0.4, hop=0.1):
    """Mean-square K-weighted power per block, summed over channels. Returns (block start times, power)."""
    kw = [k_weight(c) for c in chans]
    w = int(win * SR)
    h = int(hop * SR)
    n = len(kw[0])
    starts = np.arange(0, max(n - w, 0) + 1, h)
    p = np.zeros(len(starts))
    for c in kw:
        cs = np.concatenate([[0.0], np.cumsum(c ** 2)])
        p += (cs[starts + w] - cs[starts]) / w
    return starts / SR, p


def lufs(p):
    return -0.691 + 10 * np.log10(np.maximum(p, 1e-12))


def integrated(chans):
    t, p = block_power(chans)
    p = p[lufs(p) > -70]
    if len(p) == 0:
        return -70.0
    rel = lufs(np.mean(p)) - 10
    p = p[lufs(p) > rel]
    return float(lufs(np.mean(p)))


def loudness_in(chans, spans, win=0.4, hop=0.1):
    """Loudness of the blocks that lie wholly inside the given (start, end) spans; absolute gate only."""
    t, p = block_power(chans, win, hop)
    keep = np.zeros(len(t), bool)
    for a, b in spans:
        keep |= (t >= a) & (t + win <= b)
    q = p[keep]
    q = q[lufs(q) > -70] if len(q) else q
    return float(lufs(np.mean(q))) if len(q) else -70.0


def peak_loudness(x, win=0.1):
    """Loudest 100 ms block of a short mono sound placed centre in a stereo mix (both channels)."""
    pad = np.pad(x, (0, int(win * SR)))
    t, p = block_power([pad, pad], win=win, hop=0.005)
    return float(lufs(np.max(p)))


def attack_times(x, win=0.005, hop=0.0005, look=0.3):
    """Where a sound's attack is, from its start: (first attack = 10 % of peak, steepest rise, peak), in seconds.
    The envelope is RMS over 5 ms, smooth enough not to ripple on the lowest notes used here."""
    if isinstance(x, tuple):
        x = np.sqrt((x[0] ** 2 + x[1] ** 2) / 2)
    x = np.asarray(x)[:int(look * SR)]
    w, h = int(win * SR), int(hop * SR)
    cs = np.concatenate([[0.0], np.cumsum(np.pad(x, (w // 2, w)) ** 2)])
    idx = np.arange(0, len(x), h)
    env = np.sqrt((cs[idx + w] - cs[idx]) / w)
    pk = int(np.argmax(env))
    first = int(np.argmax(env >= 0.1 * env[pk]))
    d = np.diff(env[:pk + 1]) if pk > 0 else np.array([0.0])
    steep = int(np.argmax(d)) + 0.5 if pk > 0 else 0.0
    return first * hop, steep * hop, pk * hop
