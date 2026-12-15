// Shot 6. Held from every agent: both rules, each with its agent and file, in a yellow bracket. Then the line the
// real run wrote into both files, quoted whole (wrapped at a word, never reworded).
(function () {
  'use strict';
  const F = window.Film;
  /** Break text at spaces into lines of at most `max` characters, preferring a break after a full stop. */
  F.wrapWords = function (text, max) {
    const out = [];
    let rest = text;
    while (rest.length > max) {
      const head = rest.slice(0, max + 1);
      let at = head.lastIndexOf('. ') >= max * 0.5 ? head.lastIndexOf('. ') + 1 : head.lastIndexOf(' ');
      if (at <= 0) at = max;
      out.push(rest.slice(0, at).trimEnd());
      rest = rest.slice(at).trimStart();
    }
    out.push(rest);
    return out;
  };

  F.scenes[6] = (t, sh, ctx) => {
    const f = ctx.transcript.files.afterSync;
    const ruleOf = (txt) => txt.split('\n').find((l) => /^- /.test(l));
    const written = f.codex.text.split('\n').find((l) => /under review/.test(l));
    const both = f.claude.text.includes(written);
    const card = (rule, who, path, color, y) => `
      <div style="position:absolute;left:100px;right:100px;top:${y}px;height:176px;background:var(--ink2);border-radius:18px;border-left:14px solid ${color};padding:28px 0 0 40px;overflow:hidden">
        <div class="mono" style="font:800 64px/1 'JB';color:var(--paper);white-space:pre">${F.esc(rule)}</div>
        <div style="font:700 44px/1 'ID';color:var(--sub);margin-top:20px;white-space:nowrap">${F.esc(who)} · <span class="mono" style="font:500 42px/1 'JB'">${F.esc(path)}</span></div>
      </div>`;
    const lines = F.wrapWords(written, 50);
    return `
      <div class="layer" style="background:var(--ink)"></div>
      <div style="position:absolute;left:56px;right:56px;top:62px;height:470px;border:6px solid var(--held);border-radius:26px"></div>
      <div class="kick" style="position:absolute;left:96px;top:36px;padding:0 20px;background:var(--ink);color:var(--held);font-size:50px;line-height:56px">Held · shared with no agent</div>
      ${card(ruleOf(f.claude.text), f.claude.name, f.claude.path, 'var(--a)', 112)}
      <div style="position:absolute;right:150px;top:272px;height:60px;padding:0 22px;border-radius:30px;background:var(--held);font:800 44px/60px 'ID';color:var(--ink)">or</div>
      ${card(ruleOf(f.codex.text), f.codex.name, f.codex.path, 'var(--b)', 324)}
      <div style="visibility:${t >= sh.written ? 'visible' : 'hidden'}">
        <div style="position:absolute;left:60px;top:568px;font:700 46px/1 'ID';color:var(--held)">${both ? 'Written into both files:' : 'Written into ' + F.esc(f.codex.path) + ':'}</div>
        <div class="mono" style="position:absolute;left:56px;right:56px;top:630px;padding:24px 40px;background:var(--paper);border-radius:18px;color:var(--ink);font:700 58px/78px 'JB';white-space:pre">${lines.map(F.esc).join('\n')}</div>
      </div>
      ${F.caption(ctx.tl, 6, 'var(--paper)')}
      ${F.note('var(--paper)')}`;
  };
})();
