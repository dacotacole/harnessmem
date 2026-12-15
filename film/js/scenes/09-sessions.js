// Shot 9. Three fresh sessions, drawn (not screenshots): Claude Code, Codex, Gemini CLI. Each lands with "add zod";
// then each already runs pnpm, with a tick, one per beat. The only drawn agent behaviour in the film, and the
// disclosure line is readable here.
(function () {
  'use strict';
  const F = window.Film;
  const APPS = [
    { id: 'claude', bg: '#1E1915', strip: '#2A231E', accent: '#E07B53', prompt: '>', run: 'dot' },
    { id: 'codex', bg: '#0D1015', strip: '#181C24', accent: '#9FB4FF', prompt: '›', run: 'dot' },
    { id: 'gemini', bg: '#0E1222', strip: '#171C31', accent: '#6F9CFF', prompt: '>', run: 'star' },
  ];
  // Each app's marker before a command it runs, drawn as a shape: the bundled faces have no such glyphs, and a
  // system fallback font would draw them differently on another machine.
  const marker = (kind, color) => kind === 'star'
    ? `<svg width="44" height="44" viewBox="0 0 40 40" style="vertical-align:-4px"><path d="M20 2 C21.5 14 26 18.5 38 20 C26 21.5 21.5 26 20 38 C18.5 26 14 21.5 2 20 C14 18.5 18.5 14 20 2 Z" fill="${color}"/></svg>`
    : `<span style="display:inline-block;width:30px;height:30px;border-radius:50%;background:${color};vertical-align:4px;margin:0 7px"></span>`;
  F.scenes[9] = (t, sh, ctx) => {
    const W = 596, G = 26, X0 = (1920 - 3 * W - 2 * G) / 2;
    const cards = APPS.map((a, i) => {
      if (t < sh.cards[i]) return '';
      const done = t >= sh.ticks[i];
      const name = ctx.transcript.files.afterReview[a.id].name;
      return `<div style="position:absolute;left:${X0 + i * (W + G)}px;top:36px;width:${W}px;height:700px;background:${a.bg};border-radius:26px;overflow:hidden">
        <div style="height:104px;background:${a.strip};display:flex;align-items:center;gap:20px;padding-left:36px">
          <div style="width:28px;height:28px;border-radius:50%;background:${a.accent}"></div>
          <div style="font:800 ${name.length > 14 ? 38 : 46}px/1 'ID';color:var(--paper);white-space:nowrap">${F.esc(name)}</div>
        </div>
        <div class="mono" style="position:absolute;left:36px;top:164px;font:700 66px/1 'JB';color:var(--paper);white-space:pre">${F.esc(a.prompt)} add zod</div>
        <div style="visibility:${done ? 'visible' : 'hidden'}">
          <div class="mono" style="position:absolute;top:300px;left:36px;font:800 62px/1 'JB';color:var(--paper);white-space:pre">${marker(a.run, a.accent)} <span style="color:#FF7A4D">pnpm</span> add zod</div>
          <div style="position:absolute;left:36px;right:36px;top:440px;height:240px;border-radius:30px;background:var(--ok);display:flex;align-items:center;justify-content:center;gap:24px;font:900 110px/1 'ID';letter-spacing:-0.03em;color:var(--ink)">
            <svg width="120" height="120" viewBox="0 0 54 54"><path d="M9 28 L22 41 L45 13" fill="none" stroke="#0D0D10" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>pnpm</div>
        </div>
      </div>`;
    }).join('');
    return `<div class="layer" style="background:var(--paper)"></div>
      ${cards}
      ${F.caption(ctx.tl, 9, 'var(--ink)', 'bottom:136px')}
      ${F.note('var(--ink)', true)}`;
  };
})();
