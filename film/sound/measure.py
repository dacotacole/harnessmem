#!/usr/bin/env python3
"""Evidence for the film's sound, for a team that cannot listen.

  <python with numpy, matplotlib, faster-whisper, jiwer> film/sound/measure.py --data <dir> --out <evidence dir>
      [--work <dir>/sound-work] [--whisper medium.en] [--whisper-root <model cache>] [--no-asr]

Measures what film/sound.py wrote: loudness (I, LRA, true peak) of each mix; clipping and DC offset; the music
and effects against the voice while it speaks; whether every effect starts within a frame (1/60 s) of its cue;
the drop-out at the catch and the silence before the keypress; and intelligibility, by transcribing each mix with
Whisper and comparing the word error rate against the script. Draws a spectrogram of the full mix with the cues
marked. Writes <out>/report.json and <out>/spectrogram.png and prints a summary.

What none of this can tell you: whether the music is pleasant, whether the effects feel right, whether the
timbres sound cheap. Those need ears.
"""
import argparse, json, os, re, subprocess, sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import synth as S  # noqa: E402

SR = S.SR
FRAME = 1 / 60


def read(path, ch=2):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-f', 'f32le', '-ac', str(ch), '-ar', str(SR), '-'],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(raw, np.float32).astype(np.float64)
    return [x[c::ch] for c in range(ch)]


def ebur128(path):
    err = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', path, '-af', 'ebur128=peak=true:framelog=quiet',
                          '-f', 'null', '-'], capture_output=True, text=True).stderr
    s = err[err.rindex('Summary:'):]
    g = lambda k: float(re.search(k + r':\s+(-?[\d.]+|-inf)', s).group(1))
    return {'I_lufs': g('I'), 'LRA_lu': g('LRA'), 'true_peak_dbtp': g('Peak')}


def lufs_precise(path):
    err = subprocess.run(['ffmpeg', '-hide_banner', '-i', path, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'],
                         capture_output=True, text=True).stderr
    j = json.loads(err[err.rindex('{'):err.rindex('}') + 1])
    return {'I_lufs': float(j['input_i']), 'true_peak_dbtp': float(j['input_tp']), 'LRA_lu': float(j['input_lra'])}


def db(x):
    return 20 * np.log10(max(x, 1e-12))


def norm_words(s):
    s = s.lower().replace('’', "'")
    s = re.sub(r'harness[\s-]*mem', 'harnessmem', s)
    s = re.sub(r'\bp[\s.-]*n[\s.-]*p[\s.-]*m\b', 'pnpm', s)
    s = re.sub(r'\bn[\s.-]*p[\s.-]*m\b', 'npm', s)
    s = re.sub(r'mark\s*down', 'markdown', s)
    s = re.sub(r"[^a-z0-9' ]+", ' ', s)
    return ' '.join(s.split())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--work')
    ap.add_argument('--out', required=True)
    ap.add_argument('--whisper', default='medium.en')
    ap.add_argument('--whisper-root')
    ap.add_argument('--no-asr', action='store_true')
    a = ap.parse_args()
    work = a.work or os.path.join(a.data, 'sound-work')
    os.makedirs(a.out, exist_ok=True)
    lv = json.load(open(os.path.join(a.data, 'sound-levels.json')))
    timing = json.load(open(os.path.join(a.data, 'timing.json')))
    cues = json.load(open(lv['inputs']['cues']))
    cues = cues['cues'] if isinstance(cues, dict) else cues
    cue = {c['id']: float(c['t']) for c in cues}
    grid = lv['grid']
    rep = {'inputs': lv['inputs']}

    # 1. loudness, clipping, DC
    rep['files'] = {}
    for name in ('mix-full', 'mix-sfx', 'mix-voice', 'music', 'sfx'):
        p = os.path.join(a.data, f'{name}.wav')
        x = read(p)
        info = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=sample_rate,channels,codec_name',
                               '-of', 'json', p], capture_output=True, text=True).stdout
        st = json.loads(info)['streams'][0]
        r = {'format': f"{st['codec_name']} {st['sample_rate']} Hz {st['channels']} ch", 'duration_s': round(len(x[0]) / SR, 3),
             'ebur128': ebur128(p), 'loudnorm_meter': lufs_precise(p),
             'sample_peak_dbfs': round(db(max(np.max(np.abs(c)) for c in x)), 2),
             'clipped_samples': int(sum(np.sum(np.abs(c) >= 0.99999) for c in x)),
             'dc_offset': [float(f'{np.mean(c):.2e}') for c in x], 'dc_offset_dbfs': round(db(max(abs(np.mean(c)) for c in x)), 1)}
        rep['files'][name] = r

    # 2. music and effects against the voice, while it speaks (stems at the same, pre-normalisation scale)
    v = read(os.path.join(work, 'stem-voice.wav'))
    m = read(os.path.join(work, 'stem-music.wav'))
    fx = read(os.path.join(work, 'stem-sfx.wav'))
    rows = []
    for s in timing['sentences']:
        sp = [(s['start'], s['end'])]
        lvv, lmm, lff = S.loudness_in(v, sp), S.loudness_in(m, sp, 0.4, 0.05), S.loudness_in(fx, sp, 0.4, 0.05)
        rows.append({'id': s['id'], 'start': s['start'], 'end': s['end'], 'voice_lufs': round(lvv, 1),
                     'music_re_voice_lu': round(lmm - lvv, 1) if lmm > -69 else None,
                     'sfx_re_voice_lu': round(lff - lvv, 1) if lff > -69 else None})
    allsp = [(s['start'], s['end']) for s in timing['sentences']]
    pulse = [(x, y) for x, y in allsp if y <= cue['catch'] or x >= cue['settle']]
    lvv = S.loudness_in(v, allsp)
    rep['under_voice'] = {
        'music_re_voice_lu_all_speech': round(S.loudness_in(m, allsp) - lvv, 1),
        'music_re_voice_lu_where_the_pulse_plays': round(S.loudness_in(m, pulse) - S.loudness_in(v, pulse), 1),
        'music_re_voice_lu_whole_film_integrated': round(S.integrated(m) - S.integrated(v), 1),
        'per_sentence': rows}
    # loudest 400 ms of music anywhere, against the voice
    t, p = S.block_power(m)
    rep['under_voice']['music_loudest_400ms_re_voice_integrated_lu'] = round(float(S.lufs(np.max(p))) - S.integrated(v), 1)

    # 3. effects on their cues: find each effect's own waveform in the final sfx.wav (matched filter, +-50 ms)
    xl = read(os.path.join(a.data, 'sfx.wav'))[0]
    shapes = np.load(os.path.join(work, 'sfx-shapes.npz'))
    sync = []
    eff = sorted(lv['effects'], key=lambda e: e['t'])
    for n_, e in enumerate(eff):
        # template: the effect up to the next one (at most 200 ms); search: +-50 ms, or half the gap to a neighbour
        nxt = eff[n_ + 1]['t'] - e['t'] if n_ + 1 < len(eff) else 0.2
        prv = e['t'] - eff[n_ - 1]['t'] if n_ else 0.2
        k = shapes[e['id']][:max(int(min(0.2, nxt) * SR), 48)]
        span = max(int(min(0.05, nxt / 2, prv / 2) * SR), 1)
        start = e.get('placed_at', e['t'])
        i0 = int(round(start * SR))
        seg = xl[max(i0 - span, 0):i0 + span + len(k)]
        c = np.correlate(seg, k, mode='valid')
        en = np.sqrt(np.convolve(seg ** 2, np.ones(len(k)), mode='valid') * np.sum(k ** 2)) + 1e-20
        j = int(np.argmax(c / en))
        o = (max(i0 - span, 0) + j) / SR
        # where its attack sits against the cue, measured on the effect's own envelope, from where it was found
        fa, st_, pk_ = S.attack_times(shapes[e['id']])
        rel = lambda d: round((o + d - e['t']) * 1000, 1)
        sync.append({'id': e['id'], 'cue_t': e['t'], 'found_start_t': round(o, 5),
                     'placement_error_ms': round((o - start) * 1000, 3), 'match': round(float(c[j] / en[j]), 3),
                     'first_attack_ms': rel(fa), 'steepest_rise_ms': rel(st_), 'peak_ms': rel(pk_),
                     'within_a_frame': bool(abs(o + st_ - e['t']) <= FRAME and abs(o - start) <= FRAME)})
    rep['sync'] = {'method': 'normalised cross-correlation of each placed effect (up to the next effect, at most 200 ms) against sfx.wav, searched +-50 ms or +-half the gap to a neighbour',
                   'frame_ms': round(FRAME * 1000, 2), 'all_within_a_frame': bool(all(s['within_a_frame'] for s in sync)),
                   'criterion': 'steepest rise within 1/60 s of the cue, and found within 1/60 s of where it was placed',
                   'worst_placement_error_ms': max((abs(s['placement_error_ms']) for s in sync), default=None),
                   'worst_steepest_rise_ms': max((abs(s['steepest_rise_ms']) for s in sync), default=None),
                   'lowest_match': min((s['match'] for s in sync), default=None), 'effects': sync}

    # 4. the three moments
    def peak(x, a_, b_):
        return db(max(np.max(np.abs(c[int(a_ * SR):int(b_ * SR)])) if int(b_ * SR) > int(a_ * SR) else 0 for c in x))

    def rms(x, a_, b_):
        return db(np.sqrt(np.mean(np.concatenate([c[int(a_ * SR):int(b_ * SR)] for c in x]) ** 2)))
    ca, k1, se = cue['catch'], cue['key_1'], cue['settle']
    sil = grid['silence']
    mf = read(os.path.join(a.data, 'music.wav'))
    xf = read(os.path.join(a.data, 'sfx.wav'))
    rep['moments'] = {
        'catch': {'t': ca, 'music_rms_1s_before_dbfs': round(rms(mf, ca - 1.0, ca), 1),
                  'music_peak_20ms_to_beat_after_dbfs': round(peak(mf, ca + 0.02, ca + grid['beat_s']), 1)},
        'silence_before_key': {'from': sil[0], 'to': sil[1],
                               'music_peak_dbfs': round(peak(mf, sil[0], sil[1]), 1),
                               'sfx_peak_dbfs': round(peak(xf, sil[0], sil[1]), 1),
                               'key_peak_dbfs': round(peak(xf, k1, k1 + 0.1), 1)},
        'settle': {'t': se, 'music_rms_1s_before_dbfs': round(rms(mf, se - 1.0, se - 0.5), 1),
                   'music_plus_sfx_rms_1s_after_dbfs': round(rms([mf[0] + xf[0], mf[1] + xf[1]], se, se + 1.0), 1)},
        'end': {'end_card': cue['end_card'], 'end': cue['end'],
                'music_rms_last_100ms_dbfs': round(rms(mf, cue['end'] - 0.1, cue['end']), 1)},
    }

    # 5. intelligibility
    if not a.no_asr:
        from faster_whisper import WhisperModel
        import jiwer
        model = WhisperModel(a.whisper, device='cpu', compute_type='int8', cpu_threads=4, download_root=a.whisper_root)
        ref = norm_words(' '.join(s['caption'] for s in timing['sentences']))
        rep['asr'] = {'model': a.whisper, 'reference': ref}
        for name in ('mix-voice', 'mix-sfx', 'mix-full'):
            x = read(os.path.join(a.data, f'{name}.wav'), 1)[0]
            x16 = x[::3].astype(np.float32)  # 48 kHz -> 16 kHz (content is low-passed well below 8 kHz by the voice)
            segs, _ = model.transcribe(x16, language='en', beam_size=5, condition_on_previous_text=False, temperature=0)
            hyp = norm_words(' '.join(sg.text for sg in segs))
            o = jiwer.process_words(ref, hyp)
            rep['asr'][name] = {'wer': round(o.wer, 4), 'substitutions': o.substitutions, 'deletions': o.deletions,
                                'insertions': o.insertions, 'hypothesis': hyp}
            print(f'  asr {name}: WER {o.wer:.3f}  "{hyp}"')

    json.dump(rep, open(os.path.join(a.out, 'report.json'), 'w'), indent=1)
    spectrogram(os.path.join(a.data, 'mix-full.wav'), cues, grid, timing, [v, m, fx], os.path.join(a.out, 'spectrogram.png'),
                10 ** (lv['stems_gain_db'] / 20))

    # summary
    print('loudness (ebur128 / loudnorm meter):')
    for k, r in rep['files'].items():
        e, l = r['ebur128'], r['loudnorm_meter']
        print(f"  {k:10s} I {e['I_lufs']:6.1f} ({l['I_lufs']:6.2f}) LUFS  LRA {e['LRA_lu']:4.1f}  TP {e['true_peak_dbtp']:5.1f} ({l['true_peak_dbtp']:5.2f}) dBTP"
              f"  clipped {r['clipped_samples']}  DC {r['dc_offset_dbfs']} dBFS  {r['format']} {r['duration_s']} s")
    u = rep['under_voice']
    print(f"music re voice while speaking: {u['music_re_voice_lu_all_speech']} LU (where the pulse plays: {u['music_re_voice_lu_where_the_pulse_plays']} LU)")
    print('  per sentence:', ', '.join(f"{r['id']} {r['music_re_voice_lu']}/{r['sfx_re_voice_lu']}" for r in u['per_sentence']), '(music/sfx LU)')
    print(f"sync: {len(sync)} effects, all within a frame: {rep['sync']['all_within_a_frame']}, steepest rise worst {rep['sync']['worst_steepest_rise_ms']} ms, placement worst {rep['sync']['worst_placement_error_ms']} ms, lowest match {rep['sync']['lowest_match']}")
    print('moments:', json.dumps(rep['moments']))


def spectrogram(path, cues, grid, timing, stems, out, g):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    x = read(path)
    mono = (x[0] + x[1]) / 2
    nfft, hop = 4096, 480
    win = np.hanning(nfft)
    frames = np.lib.stride_tricks.sliding_window_view(np.pad(mono, (nfft // 2, nfft // 2)), nfft)[::hop]
    spec = 20 * np.log10(np.abs(np.fft.rfft(frames * win, axis=1)).T + 1e-9)
    spec -= spec.max()
    f = np.fft.rfftfreq(nfft, 1 / SR)
    t = np.arange(spec.shape[1]) * hop / SR
    dur = len(mono) / SR
    fig, (ax, ax2) = plt.subplots(2, 1, figsize=(24, 11), dpi=100, sharex=True, gridspec_kw={'height_ratios': [3, 1.6]})
    ax.pcolormesh(t, f[1:], spec[1:], vmin=-90, vmax=0, cmap='magma', shading='auto', rasterized=True)
    ax.set_yscale('log')
    ax.set_ylim(30, 16000)
    ax.set_ylabel('Hz')
    ax.set_title('mix-full.wav: spectrogram (dB re max), cues marked. Bright vertical streaks = effects; '
                 'the dark band after "catch" is the music drop-out; "silence" is the hush before key_1.', fontsize=12)
    major = {'catch': '#FFD400', 'key_1': '#FFFFFF', 'settle': '#14C46E', 'end_card': '#2B59FF', 'cut_cobalt': '#2B59FF',
             'held': '#FFD400', 'title': '#F4F1EA', 'end': '#888888'}
    seen = set()
    for c in cues:
        fam = re.sub(r'_\d+$', '', c['id'])
        col = major.get(c['id'], '#9ad')
        lw = 2.0 if c['id'] in major else 0.6
        for a_ in (ax, ax2):
            a_.axvline(c['t'], color=col, lw=lw, alpha=0.9 if c['id'] in major else 0.55)
        if c['id'] in major or fam not in seen:
            label = c['id'] if c['id'] in major else f'{fam}…'
            ax.text(c['t'] + 0.03, 12500 if c['id'] in major else 6000, label, color=col, fontsize=10, rotation=90, va='top')
        seen.add(fam)
    s0, s1 = grid['silence']
    for a_ in (ax, ax2):
        a_.axvspan(s0, s1, color='white', alpha=0.12)
    ax.text((s0 + s1) / 2, 40, 'silence', color='white', ha='center', fontsize=10)
    # bar lines along the top
    for d in grid['part_a']['downbeats'] + grid['part_b']['downbeats']:
        ax.plot([d, d], [13000, 16000], color='#14C46E', lw=1.5)
    ax.text(0.05, 14500, f"bar lines ({grid['bpm']} BPM)", color='#14C46E', fontsize=9)
    # stems: short-term loudness (400 ms, 50 ms hop), at the level they sit in the final full mix
    names, cols = ('voice', 'music', 'effects'), ('#222222', '#E03A0B', '#2B59FF')
    for st, nm, col in zip(stems, names, cols):
        tt, p = S.block_power([c * g for c in st], 0.4, 0.05)
        ax2.plot(tt + 0.2, S.lufs(p), color=col, lw=1.4, label=nm)
    for s in timing['sentences']:
        ax2.plot([s['start'], s['end']], [-12, -12], color='#222', lw=5, solid_capstyle='butt')
    ax2.text(0.05, -10.5, 'speech', fontsize=9)
    ax2.set_ylim(-60, -8)
    ax2.set_ylabel('short-term LUFS (stems)')
    ax2.set_xlabel('seconds')
    ax2.legend(loc='lower left', ncol=3)
    ax2.grid(alpha=0.25)
    ax2.set_xlim(0, dur)
    ax.set_xticks(np.arange(0, dur, 1.0), minor=True)
    fig.tight_layout()
    fig.savefig(out)


if __name__ == '__main__':
    main()
