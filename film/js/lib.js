// Small helpers shared by the scenes. Everything here is a pure function of its arguments.
(function () {
  'use strict';
  const Film = (window.Film = window.Film || { scenes: {} });
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, k) => a + (b - a) * k;
  /** 0 before `at`, 1 after `at + dur`, eased between. */
  const prog = (t, at, dur, ease = outCubic) => ease(clamp((t - at) / dur));
  function outCubic(k) { return 1 - Math.pow(1 - k, 3); }
  function outExpo(k) { return k >= 1 ? 1 : 1 - Math.pow(2, -10 * k); }
  function inOutCubic(k) { return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; }
  /** A pop: 0 -> overshoot -> 1 over `dur`. */
  function pop(t, at, dur) {
    const k = clamp((t - at) / dur);
    if (k <= 0) return 0;
    const c = 1.9;
    return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
  }
  const plain = (line) => line.map((s) => s.text).join('');
  /** One captured line as HTML, colours kept. `upto` crops it to that many characters (a prompt before its answer). */
  function spans(line, upto = Infinity) {
    let out = '', n = 0;
    for (const s of line) {
      if (n >= upto) break;
      const text = s.text.slice(0, Math.max(0, upto - n));
      n += s.text.length;
      const cls = [s.bold && 'b', s.dim && 'd', s.color].filter(Boolean).join(' ');
      out += cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text);
    }
    return out;
  }
  const S = () => window.FILM_SETTINGS;
  const caption = (tl, i, color, extra = '') => `<div class="cap" style="color:${color};${extra}">${esc(tl.sentences[i - 1].caption)}</div>`;
  const note = (color, big = false, extra = '') => `<div class="note${big ? ' big' : ''}" style="color:${color};${extra}">${esc(S().disclosure)}</div>`;
  Object.assign(Film, { esc, clamp, lerp, prog, outCubic, outExpo, inOutCubic, pop, plain, spans, caption, note });
})();

// ---- terminal text that fits the frame: a real line is never cut mid-word ----
(function () {
  'use strict';
  const F = window.Film;
  /** The pieces of `line` between characters a and b, styles kept. */
  function slice(line, a, b) {
    const out = [];
    let n = 0;
    for (const s of line) {
      const s0 = n, s1 = n + s.text.length;
      n = s1;
      const x = Math.max(a, s0), y = Math.min(b, s1);
      if (y > x) out.push({ ...s, text: s.text.slice(x - s0, y - s0) });
    }
    return out;
  }
  /**
   * Break a captured line that is wider than `cols` at word boundaries (at its double spaces, where it has them, as
   * a menu of choices does), with a hanging indent. Nothing is reworded or dropped: the rows joined are the line.
   */
  F.wrapLine = function (line, cols) {
    const plain = F.plain(line);
    if (plain.length <= cols) return [line];
    const lead = plain.length - plain.trimStart().length;
    const hang = lead + 4;
    const body = plain.slice(lead);
    const menu = body.includes('  ');
    const breaks = [];
    for (let i = lead + 1; i < plain.length; i++) {
      if (plain[i] === ' ' || plain[i - 1] !== ' ') continue;
      if (menu && plain[i - 2] !== ' ') continue;
      breaks.push(i);
    }
    const rows = [];
    let start = 0, indent = 0;
    while (plain.length - start + indent > cols) {
      const fit = breaks.filter((b) => b > start && b - start + indent <= cols);
      if (!fit.length) break; // one word wider than the frame: leave it whole
      const at = fit[fit.length - 1];
      let end = at;
      while (end > start && plain[end - 1] === ' ') end--;
      rows.push([...(indent ? [{ text: ' '.repeat(indent), bold: false, dim: false, color: '' }] : []), ...slice(line, start, end)]);
      start = at; indent = hang;
    }
    rows.push([...(indent ? [{ text: ' '.repeat(indent), bold: false, dim: false, color: '' }] : []), ...slice(line, start, plain.length)]);
    return rows;
  };
  /** Visual rows for a run of lines at `cols` columns: [{ src, spans, first }]. */
  F.layoutLines = function (lines, cols) {
    const out = [];
    lines.forEach((l, src) => F.wrapLine(l, cols).forEach((spans, k) => out.push({ src, spans, first: k === 0 })));
    return out;
  };
  /** The mono font size at which `cols` columns fill `width` pixels (JetBrains Mono advances 0.6 em). */
  F.fitFont = (cols, width = 1824, max = 64) => Math.min(max, Math.floor((width / (cols * 0.6)) * 10) / 10);
})();
