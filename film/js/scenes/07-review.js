// Shot 7. The real `harnessmem review`. While "You pick one." is spoken, its lines fill the frame, unstyled, up to the
// prompt. A true silence, `1` is typed, a giant 1 fills the frame for one beat. Behind it the frame re-lays: on top, the
// two rules as drawn cards (as in shot 6), marked by what the tool did (kept; forgotten, then deleted from Codex's
// file); below them the real lines from `> 1` to `Deleted.`, unstyled. Then the frame floods to paper from the prompt.
// The tool's own text is never recoloured or struck: the marks are on the drawn cards.
(function () {
  'use strict';
  const F = window.Film;
  const LEFT = 56, TOP = 66, WIDTH = 1920 - LEFT - 40;

  const chip = (text, bg, fg) => `<div style="position:absolute;right:34px;top:50%;transform:translateY(-50%);height:76px;padding:0 26px;border-radius:14px;background:${bg};color:${fg};font:800 48px/76px 'ID';letter-spacing:0.02em;text-transform:uppercase">${text}</div>`;

  F.scenes[7] = (t, sh, ctx) => {
    const L = sh.shown;
    const decided = t >= sh.bigEnd;
    let body = '', promptX = LEFT, promptY = 0;
    if (!decided) {
      // before the answer: the lines up to the prompt, sized to the widest choice line; long lines wrap at a word
      const optionsAt = L.findIndex((l) => /^\s*\[1\]/.test(F.plain(l)));
      const shown = L.slice(0, sh.promptAt + 1);
      const cols = Math.max(...shown.filter((_, i) => i !== optionsAt && i !== 0).map((l) => F.plain(l).length));
      const FS = F.fitFont(cols, WIDTH, 60), LH = Math.round(FS * 1.24);
      F.layoutLines(shown, cols).forEach((v, r) => {
        if (v.src >= optionsAt && t < sh.options) return;
        let html = F.spans(v.spans);
        if (v.src === sh.promptAt) {
          promptY = TOP + r * LH + LH / 2; promptX = LEFT + F.plain(v.spans).indexOf('>') * FS * 0.6;
          if (t < sh.key) html = `${F.spans(v.spans, F.plain(v.spans).indexOf('>') + 2)}<span class="cursor"></span>`;
        }
        body += `<div class="tl" style="top:${TOP + r * LH}px;height:${LH}px;font-size:${FS}px;line-height:${LH}px;padding-left:${LEFT}px">${html}</div>`;
      });
    } else {
      // the two rules, drawn, with what the tool did to each
      const f = ctx.transcript.files.afterSync;
      const ruleOf = (txt) => txt.split('\n').find((l) => /^- /.test(l));
      const kept = t >= sh.after[0], deleted = t >= sh.deleted;
      const card = (id, color, y, mark, struck) => `
        <div style="position:absolute;left:56px;right:56px;top:${y}px;height:142px;background:var(--ink2);border-radius:18px;border-left:14px solid ${color};padding:24px 0 0 40px;white-space:nowrap;opacity:${struck ? 0.7 : 1}">
          <div class="mono" style="font:800 58px/1 'JB';color:var(--paper);position:relative;display:inline-block">${F.esc(ruleOf(f[id].text))}${struck ? '<div style="position:absolute;left:-8px;right:-8px;top:50%;height:7px;margin-top:-3px;background:var(--a)"></div>' : ''}</div>
          <div style="font:700 36px/1 'ID';color:var(--sub);margin-top:16px">${F.esc(f[id].name)} · <span class="mono" style="font:500 34px/1 'JB'">${F.esc(f[id].path)}</span></div>
          ${mark}
        </div>`;
      body += card('claude', 'var(--a)', 58, kept ? chip('kept', 'var(--ok)', 'var(--ink)') : '', false);
      body += card('codex', 'var(--b)', 216, deleted ? chip('deleted', 'var(--paper)', 'var(--ink)') : kept ? chip('forgotten', '#3A3A46', 'var(--paper)') : '', deleted);
      // the real lines, from `> 1` to `Deleted.`, unstyled; only the indentation they share is cropped
      const run = L.slice(sh.promptAt);
      const indent = Math.min(...run.map((l) => F.plain(l).length - F.plain(l).trimStart().length));
      const cols = Math.max(...run.map((l) => F.plain(l).length - indent));
      const FS = F.fitFont(cols, WIDTH - 24, 60), LH = Math.round(FS * 1.22), T0 = 402;
      run.forEach((line, k) => {
        const i = sh.promptAt + k;
        if (i > sh.promptAt && t < sh.after[k - 1]) return;
        const text = F.plain(line);
        let html = F.spans(line);
        if (k - 1 === sh.askAt && t < sh.keyY) html = `${F.spans(line, text.lastIndexOf(']') + 2)}<span class="cursor"></span>`;
        body += `<div class="tl" style="top:${T0 + k * LH}px;height:${LH}px;font-size:${FS}px;line-height:${LH}px;padding-left:${LEFT}px;margin-left:${-indent * FS * 0.6}px">${html}</div>`;
        if (k === 0) { promptY = T0 + LH / 2; promptX = LEFT + (text.indexOf('>') - indent) * FS * 0.6; }
      });
    }
    let over = '';
    if (t >= sh.key + 0.02 && t < sh.bigEnd) {
      over = `<div class="layer" style="background:var(--a)"></div>
        <div style="position:absolute;left:0;right:0;top:-40px;text-align:center;font:900 1000px/1 'ID';color:var(--paper);letter-spacing:-0.04em">1</div>`;
    }
    let flood = '';
    // The disc is on screen from the cue's own frame (at most half a 30 fps frame early), never after it.
    if (t >= sh.settle - 1 / 60) {
      const k = F.prog(t, sh.settle - 1 / 60, sh.floodEnd - sh.settle, F.outCubic);
      flood = `<div class="layer" style="background:var(--paper);clip-path:circle(${(90 + k * 2300).toFixed(1)}px at ${promptX.toFixed(1)}px ${promptY.toFixed(1)}px)"></div>`;
    }
    return `${F.terminal({ rows: [body] })}
      ${F.caption(ctx.tl, 7, 'var(--paper)')}
      ${F.note('var(--paper)')}
      ${over}${flood}`;
  };
})();
