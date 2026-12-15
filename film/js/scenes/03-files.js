// Shots 3 and 4. Each agent keeps its own memory. The two that matter, large, with the line each really holds: Claude
// Code's file says pnpm, Codex's says npm. The other three agents, smaller and visibly empty: in the real run they have
// no file yet. One per beat; none touches another. Then a hard-edged wipe crosses the frame: behind it, the name over
// one set of the same five agents. Names and paths are the tool's own (transcript.json).
(function () {
  'use strict';
  const F = window.Film;
  const ORDER = ['claude', 'codex', 'gemini', 'copilot', 'grok'];
  const TINT = { claude: '#FF7A4D', codex: '#8EA6FF', gemini: '#D9D6E2', copilot: '#D9D6E2', grok: '#D9D6E2' };
  const RULE = { claude: 'var(--a)', codex: 'var(--b)' };

  function files(ctx, t, times) {
    const f = ctx.transcript.files.afterSync;
    const first = (txt) => (txt || '').split('\n').find((l) => /^- /.test(l));
    const big = ['claude', 'codex'].map((id, i) => {
      if (t < times[i]) return '';
      return `<div style="position:absolute;left:56px;right:56px;top:${44 + i * 214}px;height:196px;background:var(--ink2);border-radius:22px;border-left:14px solid ${RULE[id]};padding:30px 0 0 44px;white-space:nowrap">
        <div><span style="font:800 50px/1 'ID';color:${TINT[id]}">${F.esc(f[id].name)}</span>
          <span class="mono" style="font:500 42px/1 'JB';color:var(--sub);margin-left:22px">${F.esc(f[id].path)}</span></div>
        <div class="mono" style="font:800 76px/1 'JB';color:var(--paper);margin-top:30px">${F.esc(first(f[id].text))}</div>
      </div>`;
    }).join('');
    const W = (1920 - 112 - 2 * 24) / 3;
    const small = ['gemini', 'copilot', 'grok'].map((id, k) => {
      if (t < times[k + 2]) return '';
      return `<div style="position:absolute;left:${56 + k * (W + 24)}px;width:${W}px;top:484px;height:176px;border-radius:22px;border:4px dashed #4A4856;padding:30px 0 0 34px;white-space:nowrap">
        <div style="font:800 44px/1 'ID';color:${TINT[id]}">${F.esc(f[id].name)}</div>
        <div class="mono" style="font:500 42px/1 'JB';color:#9A97A6;margin-top:30px">nothing yet</div>
      </div>`;
    }).join('');
    return big + small;
  }

  F.scenes[3] = (t, sh, ctx) => `
    <div class="layer" style="background:var(--ink)"></div>
    ${files(ctx, t, sh.boxes)}
    ${F.caption(ctx.tl, 3, 'var(--paper)')}
    ${F.note('var(--paper)')}`;

  F.wordmark = (size, ink, mem) => `<span style="font:900 ${size}px/1 'ID';letter-spacing:-0.05em;color:${ink}">harness<span style="color:${mem}">mem</span></span>`;

  F.scenes[4] = (t, sh, ctx) => {
    const k = F.prog(t, sh.wipe, sh.wipeEnd - sh.wipe, F.inOutCubic);
    const x = t < sh.wipe ? 0 : Math.max(24, k * 1920);
    const names = ORDER.map((id) => ctx.transcript.files.afterReview[id].name);
    const chip = (id, name) => `<div style="height:92px;padding:0 32px;border-radius:46px;background:var(--ink2);box-shadow:inset 0 0 0 3px var(--line);
      display:flex;align-items:center;font:800 46px/1 'ID';color:${TINT[id]};white-space:nowrap">${F.esc(name)}</div>`;
    const row = (ids) => `<div style="display:flex;justify-content:center;gap:20px;margin-bottom:20px">${ids.map((id) => chip(id, names[ORDER.indexOf(id)])).join('')}</div>`;
    // The wipe carries everything: shot 3 (its files and its caption) on the right of the edge, the name, the agents
    // and this shot's caption on the left. Nothing of shot 4 shows before the edge reaches it.
    return `
    <div class="layer" style="background:var(--ink)"></div>
    <div class="layer" style="clip-path:inset(0 0 0 ${x.toFixed(1)}px)">${files(ctx, t, [0, 0, 0, 0, 0])}${F.caption(ctx.tl, 3, 'var(--paper)')}</div>
    <div class="layer" style="clip-path:inset(0 ${(1920 - x).toFixed(1)}px 0 0)">
      <div style="position:absolute;left:0;right:0;top:120px;text-align:center">${F.wordmark(300, 'var(--paper)', 'var(--ok)')}</div>
      <div style="position:absolute;left:0;right:0;top:490px">${row(['claude', 'codex', 'gemini'])}${row(['copilot', 'grok'])}</div>
      ${F.caption(ctx.tl, 4, 'var(--paper)')}
    </div>
    ${x > 0 && x < 1920 ? `<div style="position:absolute;top:0;bottom:0;left:${x.toFixed(1)}px;width:10px;margin-left:-5px;background:var(--ok)"></div>` : ''}
    ${F.note('var(--paper)')}`;
  };
})();
