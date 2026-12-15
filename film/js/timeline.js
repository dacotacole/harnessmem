// The film's clock: when each shot starts and when everything in it happens, as a pure function of the narration's
// timing (timing.json) and the real run (transcript.json). The scenes read their times from here, and cues.mjs writes
// the same times to cues.json for the sound, so picture and sound cannot drift apart. Change the voice, rerun
// narrate.py, and every shot and cue moves with it.
//
// timing.json: { total, sentences: [{ id, caption, start, end, phrases? }] }, one sentence per shot, in order.
// Optional, per sentence: `words`, one { text, start, end } per whitespace-separated word of the caption (used when the
// count matches), or `phrases`, the times each spoken phrase starts (narrate.py finds the pauses). Without either, or when
// they do not line up, phrase starts are estimated from the length of each piece of the caption.
(function (root) {
  'use strict';
  // The music's tempo: one beat in seconds (100 BPM; a bar is 4 beats). Cuts that are not tied to the voice land on
  // this grid: counted from 0 before the catch, and from `settle` (the flood) after it, as the music is.
  const BEAT = 0.6, BAR = 4 * BEAT;
  // A cut is moved onto the grid only if that moves it no more than this far from where the voice would put it.
  const MAX_SNAP = 0.2;
  /** The nearest grid point (every `unit` seconds from `anchor`) to t, or null if it is more than `max` away. */
  const snapTo = (t, unit, anchor, max = MAX_SNAP) => { const g = anchor + Math.round((t - anchor) / unit) * unit; return Math.abs(g - t) <= max + 1e-9 ? g : null; };
  const snapLog = [];
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const plain = (line) => line.map((s) => s.text).join('');

  /** The start of each phrase of sentence `s`, split at the punctuation given. Detected pauses win when they line up. */
  function phraseStarts(s, split) {
    const pieces = s.caption.split(split).filter((p) => p.trim());
    // Best: word times, one per whitespace-separated word of the caption ({ text, start, end }, seconds in narration.wav).
    const capWords = s.caption.trim().split(/\s+/);
    if (Array.isArray(s.words) && s.words.length === capWords.length) {
      let n = 0;
      return pieces.map((p) => { const at = s.words[n].start; n += p.trim().split(/\s+/).length; return at; });
    }
    const dur = s.end - s.start;
    const weight = pieces.map((p) => p.replace(/\s+/g, '').length + 4); // a few characters' worth for each pause
    const sum = weight.reduce((a, b) => a + b, 0);
    let acc = 0;
    const est = pieces.map((p, i) => { const at = s.start + (dur * acc) / sum; acc += weight[i]; return at; });
    const found = (s.phrases || []).filter((x) => x > s.start + 0.05 && x < s.end);
    // Snap each estimate (after the first) to the nearest detected phrase start within 0.45 s.
    return est.map((e, i) => {
      if (i === 0) return s.start;
      let best = null;
      for (const f of found) if (Math.abs(f - e) < 0.45 && (best === null || Math.abs(f - e) < Math.abs(best - e))) best = f;
      return best === null ? e : best;
    });
  }

  function build(timing, transcript) {
    const S = timing.sentences;
    if (S.length !== 11) throw new Error(`timing.json has ${S.length} sentences; the film has 11 shots, one per sentence`);
    const T = timing.total;
    const cues = [];
    const cue = (id, t) => { cues.push({ id, t: r3(t) }); return t; };

    // ---- the real run ----
    const sync = transcript.runs[0].lines;
    const review = transcript.runs[1].lines;
    // Shot 5 shows the plain run from its first line to "1 memory needs your review", and crops there.
    const lastSync = sync.findIndex((l) => /memor(y|ies) needs? your review/.test(plain(l)));
    const syncShown = sync.slice(0, lastSync + 1);
    const conflictAt = syncShown.findIndex((l) => /conflict held for review/.test(plain(l)));
    // Shot 7 shows the review from its first line to "Deleted."
    const deletedAt = review.findIndex((l) => /^\s*Deleted\.\s*$/.test(plain(l)));
    const reviewShown = review.slice(0, deletedAt + 1);
    const promptAt = reviewShown.findIndex((l) => /^\s*>\s/.test(plain(l)) || /^\s*>$/.test(plain(l).trimEnd()));

    // ---- shot starts: a cut lands just before its sentence is spoken ----
    const cut = [0];
    cut[1] = S[1].start - 0.06;
    cut[2] = S[2].start - 0.12;
    cut[3] = S[3].start - 0.12;
    cut[4] = Math.max(S[3].end + 0.08, S[4].start - 0.55);
    cut[5] = S[5].start - 0.12;
    cut[6] = S[6].start - 0.3;
    // cut[7] is the flood to paper (below)
    cut[8] = S[8].start - 0.12;
    cut[9] = S[9].start - 0.08;
    cut[10] = S[10].start - 0.1;

    const shot = {};
    // 1. Monday: frame 0 is already the thumbnail.
    shot[1] = { start: 0 };
    // 2. Tuesday: the cobalt panel cuts in, then the not-equal disc lands on the seam.
    shot[2] = { start: cut[1], neq: cut[1] + 0.22, typed: cut[1] + 0.55, lockfile: cut[1] + 1.05 };
    cue('cut_cobalt', shot[2].start); cue('neq', shot[2].neq); cue('lockfile', shot[2].lockfile);
    // 3. Five separate files, one per beat, over the first phrase.
    {
      const ph = phraseStarts(S[2], /(?<=\.)\s+/);
      // one beat apart, on the beats counted from frame 0 (five beats in a row always include a bar line); the first
      // on the first beat after the cut. If that would run into the next shot, half-beats instead.
      const first = Math.ceil((cut[2] + 0.05) / BEAT - 1e-9) * BEAT;
      const step = first + 4 * BEAT <= cut[3] - 0.5 ? BEAT : BEAT / 2;
      const boxes = [0, 1, 2, 3, 4].map((i) => first + i * step);
      snapLog.push({ what: 'box_1..5', grid: `beats from 0, ${step} s apart`, from: r3(cut[2] + 0.12), to: r3(first) });
      shot[3] = { start: cut[2], boxes, apart: ph[1] };
      cue('cut_ink', cut[2]);
      boxes.forEach((t, i) => cue(`box_${i + 1}`, t));
    }
    // 4. The wordmark: the five files are drawn into the middle, and the name punches in as they arrive.
    shot[4] = { start: cut[3], wipe: cut[3] + 0.06, wipeEnd: cut[3] + 0.38 };
    shot[4].title = shot[4].wipe; // the name is revealed by the wipe's edge, left to right
    cue('wipe', shot[4].wipe); cue('title', shot[4].title); cue('wipe_end', shot[4].wipeEnd);
    // 5. The terminal: `$ harnessmem` typed, the real output at reading pace, the conflict caught on "disagree".
    {
      const c = cut[4];
      const cmd = 'harnessmem';
      const keys = [...cmd].map((_, i) => c + 0.08 + i * 0.032);
      const enter = keys[keys.length - 1] + 0.12;
      const ph = phraseStarts(S[4], /(?<=,)\s+/);
      // lines up to the conflict arrive at a steady pace and the conflict line lands on the first phrase's stress
      const catchAt = Math.max(enter + 0.2 + conflictAt * 0.12, Math.min(ph[0] + 0.85, ph[1] - 0.1));
      const lines = syncShown.map((_, i) => (i <= conflictAt
        ? enter + 0.08 + ((catchAt - 0.1 - enter - 0.08) * i) / Math.max(1, conflictAt)
        : catchAt + 0.55 + (i - conflictAt - 1) * 0.16));
      shot[5] = { start: c, keys, enter, lines, catchAt, band: catchAt, stamp: catchAt + 0.32, conflictAt, shown: syncShown };
      cue('cut_terminal', c);
      keys.forEach((t, i) => cue(`type_${i + 1}`, t));
      cue('enter', enter);
      let n = 0;
      lines.forEach((t, i) => { if (plain(syncShown[i]).trim()) cue(`out_line_${++n}`, t); });
      cue('catch', catchAt); cue('stamp', catchAt + 0.32);
    }
    // 6. Held from every agent, then the line harnessmem wrote into both files.
    {
      const ph = phraseStarts(S[5], /(?<=,)\s+/);
      shot[6] = { start: cut[5], held: cut[5], written: Math.max(cut[5] + 0.9, ph[1] - 0.05) };
      cue('held', shot[6].held); cue('written', shot[6].written);
    }
    // 7. The review. A beat of silence after "You pick one", the key, a giant 1 for one beat, the answer, the flood.
    {
      const c = cut[6];
      // A true 0.8 s of nothing before the key: counted from the end of the voice's audio (and of its last word),
      // not from the gap in script.json.
      const spoken = Math.max(S[6].end, ...(S[6].words || []).map((w) => w.end));
      const key = spoken + 0.85;
      const bigEnd = key + 0.46;
      const after = reviewShown.slice(promptAt + 1);
      // after the answer: each line of what it printed, with the y typed into the delete question
      const times = after.map((_, i) => bigEnd + 0.02 + i * 0.17);
      const askAt = after.findIndex((l) => /\[y\/N\]/.test(plain(l)));
      const keyY = times[askAt] + 0.32;
      for (let i = askAt; i < times.length; i++) times[i] += i === askAt ? 0 : 0.32 + 0.14;
      const deleted = times[times.length - 1];
      const settle = Math.max(deleted + 0.4, S[7].start - 0.5);
      const floodEnd = settle + 0.36;
      shot[7] = { start: c, key, bigEnd, after: times, askAt, keyY, deleted, settle, floodEnd, promptAt, shown: reviewShown, options: c + 0.28 };
      cue('cut_review', c); cue('options', shot[7].options); cue('key_1', key); cue('big_1', key + 0.02); cue('big_1_end', bigEnd);
      cue('kept', times[0]); cue('key_y', keyY); cue('deleted', deleted); cue('settle', settle); cue('settled', floodEnd);
      cut[7] = floodEnd;
    }
    // 8. Every agent's file, one row per beat, then held completely still.
    {
      // on eighth notes after the flood: settle + one beat + half a beat each
      const settle = shot[7].settle;
      const rows = [0, 1, 2, 3, 4].map((i) => settle + BEAT + (BEAT / 2) * i);
      snapLog.push({ what: 'row_1..5', grid: 'eighths from settle + 1 beat', from: r3(Math.max(cut[7] + 0.05, S[7].start - 0.05)), to: r3(rows[0]) });
      shot[8] = { start: cut[7], rows };
      rows.forEach((t, i) => cue(`row_${i + 1}`, t));
    }
    // 9. Three fresh sessions: the cards land one per beat, then each one already uses pnpm.
    {
      const ph = phraseStarts(S[8], /(?<=\.)\s+/);
      const settle = shot[7].settle;
      // card_1 on a bar line counted from settle if one is within reach of its sentence, else a beat, else an eighth; the others on eighths
      const c1 = snapTo(cut[8], BAR, settle) ?? snapTo(cut[8], BEAT, settle) ?? snapTo(cut[8], BEAT / 2, settle);
      snapLog.push({ what: 'card_1', grid: c1 === null ? 'not snapped' : 'bar, beat or eighth from settle', from: r3(cut[8]), to: r3(c1 ?? cut[8]) });
      if (c1 !== null) { cut[8] = c1; shot[8].end = c1; }
      const cards = [0, 1, 2].map((i) => cut[8] + i * (BEAT / 2));
      // the ticks on eighths, on "It already knows"; the last on a bar line if one is near, else on a beat
      const want = Math.max(cards[2] + 0.5, ph[1] - 0.1) + 2 * (BEAT / 2);
      const last = snapTo(want, BAR, settle) ?? snapTo(want, BEAT, settle) ?? snapTo(want, BEAT / 2, settle, BEAT);
      const ticks = [0, 1, 2].map((i) => last - (2 - i) * (BEAT / 2));
      snapLog.push({ what: 'tick_1..3', grid: 'eighths from settle, last on a bar/beat', from: r3(want - BEAT), to: r3(ticks[0]) });
      shot[9] = { start: cut[8], cards, ticks };
      cards.forEach((t, i) => cue(`card_${i + 1}`, t));
      ticks.forEach((t, i) => cue(`tick_${i + 1}`, t));
    }
    // 10. Three word cards, cut on the words.
    {
      const ph = phraseStarts(S[9], /(?<=\.)\s+/);
      const words = [cut[9], ph[1] - 0.06, ph[2] - 0.06];
      shot[10] = { start: cut[9], words };
      words.forEach((t, i) => cue(`word_${i + 1}`, t));
    }
    // 11. The end card: the name, then the line, the install line and the rest; still for the last three seconds.
    {
      const ph = phraseStarts(S[10], /(?<=\.)\s+/);
      const tagline = Math.max(cut[10] + 0.4, ph[1] - 0.04);
      shot[11] = { start: cut[10], tagline, install: cut[10], rest: tagline + 0.85 };
      cue('end_card', cut[10]); cue('tagline', tagline); cue('install', shot[11].install); cue('end_rest', shot[11].rest);
      cue('last_word', S[10].end);
      cue('end', T);
    }
    for (let i = 1; i <= 11; i++) shot[i].end = i < 11 ? shot[i + 1].start : T;
    cues.sort((a, b) => a.t - b.t);
    return { total: T, sentences: S, shot, cues, syncShown, reviewShown, snaps: snapLog, beat: BEAT };
  }

  /** Which shot is on screen at time t. */
  function shotAt(tl, t) {
    for (let i = 11; i >= 1; i--) if (t >= tl.shot[i].start) return i;
    return 1;
  }

  const api = { build, shotAt, phraseStarts, plain };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Timeline = api;
})(this);
