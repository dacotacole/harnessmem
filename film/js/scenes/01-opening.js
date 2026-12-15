// Shots 1 and 2. Monday: a full vermilion frame, "Use pnpm." (frame 0 is the thumbnail). Tuesday: a cobalt panel cuts
// in on the right half with "Use npm.", and a not-equal disc lands on the seam. What Codex runs is drawn, not captured.
(function () {
  'use strict';
  const F = window.Film;

  F.scenes[1] = (t, sh, ctx) => `
    <div class="layer" style="background:var(--a)"></div>
    <div style="position:absolute;left:96px;top:80px;font-size:68px" class="kick">Monday · Claude Code</div>
    <div style="position:absolute;left:84px;top:186px;font:900 330px/0.86 'ID';letter-spacing:-0.045em;color:var(--paper)">Use<br>pnpm.</div>
    ${F.caption(ctx.tl, 1, 'var(--paper)')}
    ${F.note('var(--paper)')}`;

  F.scenes[2] = (t, sh, ctx) => {
    const k = F.pop(t, sh.neq, 0.2);
    const typed = 'npm install zod';
    const n = Math.round(F.clamp((t - sh.typed) / 0.36) * typed.length);
    const chip = t >= sh.lockfile;
    return `
    <div style="position:absolute;left:0;top:0;width:952px;height:840px;background:var(--a)"></div>
    <div style="position:absolute;left:968px;top:0;width:952px;height:840px;background:var(--b)"></div>
    <div style="position:absolute;left:0;right:0;top:840px;bottom:0;background:var(--ink)"></div>
    <div style="position:absolute;left:72px;top:62px;font-size:58px" class="kick">Monday · Claude Code</div>
    <div style="position:absolute;left:62px;top:156px;font:900 250px/0.86 'ID';letter-spacing:-0.045em">Use<br>pnpm.</div>
    <div style="position:absolute;left:1040px;top:62px;font-size:58px" class="kick">Tuesday · Codex</div>
    <div style="position:absolute;left:1030px;top:156px;font:900 250px/0.86 'ID';letter-spacing:-0.045em">Use<br>npm.</div>
    <div class="mono" style="position:absolute;left:1040px;top:640px;height:92px;padding:0 28px;border-radius:14px;background:rgba(13,13,16,.92);
      font:700 52px/92px 'JB';color:var(--paper);white-space:pre;visibility:${t >= sh.typed ? 'visible' : 'hidden'}">› ${F.esc(typed.slice(0, n))}${n < typed.length ? '<span class="cursor" style="background:var(--paper)"></span>' : ''}</div>
    <div class="mono" style="position:absolute;left:1040px;top:752px;height:72px;padding:0 22px;border-radius:10px;background:var(--paper);
      font:800 48px/72px 'JB';color:var(--b);white-space:pre;visibility:${chip ? 'visible' : 'hidden'}">+ package-lock.json</div>
    <div style="position:absolute;left:${960 - 86}px;top:${420 - 86}px;width:172px;height:172px;border-radius:50%;background:var(--ink);
      display:grid;place-items:center;transform:scale(${k});font:800 120px/1 'ID';color:var(--paper)"><span style="margin-top:-12px">≠</span></div>
    ${F.caption(ctx.tl, 2, 'var(--paper)')}
    ${F.note('var(--paper)')}`;
  };
})();
