// Shot 5. The frame is the terminal. `$ harnessmem` is typed, the real output arrives at reading pace (contiguous lines
// from the capture, sized so the longest fits the frame whole), the conflict line is caught on a yellow band, and a
// stamp lifted from it lands: HELD: pnpm or npm. That is moment 1.
(function () {
  'use strict';
  const F = window.Film;
  const LEFT = 56, TOP = 84;

  F.terminal = function ({ rows, strip = 'zsh — ~/api' }) {
    return `<div class="term mono">
      <div class="strip" style="font-family:'ID' !important">${F.esc(strip)}</div>
      ${rows.join('')}
    </div>`;
  };

  F.scenes[5] = (t, sh, ctx) => {
    const cols = Math.max(...sh.shown.map((l) => F.plain(l).length), 14);
    const FS = F.fitFont(cols, 1920 - LEFT - 40), LH = Math.round(FS * 1.36);
    const typed = sh.keys.filter((k) => t >= k).length;
    const rows = [];
    const row = (i, html, extra = '') => `<div class="tl" style="top:${TOP + i * LH}px;height:${LH}px;font-size:${FS}px;line-height:${LH}px;padding-left:${LEFT}px;${extra}">${html}</div>`;
    rows.push(row(0, `<span class="c">$</span> ${F.esc('harnessmem'.slice(0, typed))}${t < sh.enter ? '<span class="cursor"></span>' : ''}`));
    sh.shown.forEach((line, i) => {
      if (t < sh.lines[i]) return;
      if (i === sh.conflictAt) {
        const k = F.prog(t, sh.band, 0.14, (q) => q);
        const clip = `clip-path:inset(0 ${(100 - 100 * k).toFixed(3)}% 0 0)`;
        rows.push(`<div style="position:absolute;left:0;right:0;top:${TOP + (i + 1) * LH}px;height:${LH}px;background:var(--held);${clip}"></div>`);
        rows.push(row(i + 1, F.spans(line)));
        rows.push(row(i + 1, F.esc(F.plain(line)), `color:var(--ink);font-weight:800;${clip}`));
      } else rows.push(row(i + 1, F.spans(line)));
    });
    // the stamp: the topic of the conflict, lifted from the caught line, in the two sides' colours
    let stamp = '';
    if (t >= sh.stamp) {
      const m = F.plain(sh.shown[sh.conflictAt]).match(/\(([^)]+) or ([^)]+)\)/);
      const s = 1 + 0.14 * (1 - F.prog(t, sh.stamp, 0.1, F.outCubic));
      if (m) stamp = `<div style="position:absolute;right:120px;top:${TOP + (sh.shown.length + 1) * LH + 44}px;transform:rotate(-3deg) scale(${s.toFixed(4)});transform-origin:70% 50%;
          background:var(--paper);color:var(--ink);padding:18px 44px 26px;border-radius:14px;box-shadow:0 0 0 6px var(--ink), 0 0 0 10px var(--paper);
          font:900 112px/1 'ID';letter-spacing:-0.03em;white-space:nowrap">HELD: <span style="color:var(--a)">${F.esc(m[1])}</span> or <span style="color:var(--b)">${F.esc(m[2])}</span></div>`;
    }
    return `${F.terminal({ rows })}
      ${stamp}
      ${F.caption(ctx.tl, 5, 'var(--paper)')}
      ${F.note('var(--paper)')}`;
  };
})();
