// Shot 11. The end card, on paper: the name (ink, "mem" in green: the same object as in shot 4) with the install line
// (one setting: js/settings.js) arriving with it, then the line, the agents it works with (from the README; the tool's
// own names), and what is real. Still for the last three seconds.
(function () {
  'use strict';
  const F = window.Film;
  const AGENTS = ['Claude Code', 'Codex', 'Grok Build', 'Gemini CLI / Antigravity', 'opencode', 'GitHub Copilot', 'Windsurf', 'Cline', 'Grok Build terminal'];
  F.scenes[11] = (t, sh, ctx) => {
    const show = (at) => `visibility:${t >= at ? 'visible' : 'hidden'}`;
    return `<div class="layer" style="background:var(--paper)"></div>
      <div style="position:absolute;left:0;right:0;top:44px;text-align:center">${F.wordmark(288, 'var(--ink)', 'var(--ok-ink)')}</div>
      <div style="position:absolute;left:0;right:0;top:470px;display:flex;justify-content:center">
        <div class="mono" style="height:150px;padding:0 60px;border-radius:24px;background:var(--ink);color:var(--paper);font:800 82px/150px 'JB';white-space:pre"><span style="color:var(--ok)">$</span> ${F.esc(ctx.settings.install)}</div>
      </div>
      <div style="position:absolute;left:0;right:0;top:350px;text-align:center;font:700 84px/1 'ID';letter-spacing:-0.015em;color:var(--ink);${show(sh.tagline)}">One memory, every coding agent.</div>
      <div style="position:absolute;left:120px;right:120px;top:672px;text-align:center;font:700 42px/1.25 'ID';color:#2E2D34;text-wrap:balance;${show(sh.rest)}">${AGENTS.map(F.esc).join(' · ')}</div>
      <div style="position:absolute;left:100px;right:100px;bottom:40px;text-align:center;font:600 40px/1.2 'ID';color:#3E3D45;text-wrap:balance;${show(sh.rest)}">Open source, MIT. ${F.esc(ctx.settings.disclosure)}</div>`;
  };
})();
