// Shot 8. On paper, after the release: one row per agent the real run wrote, with its file, the line now in that
// file, and what harnessmem did to it (the verb it printed; "yours" where the line is the user's own). (The paths are
// on shot 3 and in the tool's output; at row size they could not be read on a phone.) They land on
// the beat and then hold completely still.
(function () {
  'use strict';
  const F = window.Film;
  const ORDER = ['claude', 'codex', 'gemini', 'copilot', 'grok'];

  F.rowsData = function (ctx) {
    const review = ctx.transcript.runs[1].lines.map(F.plain);
    return ORDER.map((id) => {
      const f = ctx.transcript.files.afterReview[id];
      if (!f.text) return null;
      const out = review.find((l) => l.includes(`→`) && l.includes(f.path)) || '';
      const m = out.match(/→\s+(\w+)\s+\S+\s+\(([^)]*)\)/);
      const label = m ? m[2].split(', ').slice(1).join(', ') : f.name;
      const own = /^- /.test(f.text.split('\n')[0]); // the user's own line, outside harnessmem's block
      const rule = f.text.split('\n').find((l) => /^- /.test(l));
      return { id, name: label || f.name, path: f.path, rule, tag: own ? 'yours' : (m ? m[1] : '') };
    }).filter(Boolean);
  };

  F.scenes[8] = (t, sh, ctx) => {
    const rows = F.rowsData(ctx);
    const html = rows.map((r, i) => {
      if (t < sh.rows[i]) return '';
      const rule = F.esc(r.rule).replace('pnpm', '<span style="color:#FF5A26">pnpm</span>');
      const tag = r.tag === 'yours'
        ? `<div style="justify-self:end;font:800 48px/1 'ID';color:var(--paper);padding:14px 20px;border-radius:12px;box-shadow:inset 0 0 0 4px #6A6876">yours</div>`
        : `<div style="justify-self:end;font:800 48px/1 'ID';color:var(--ink);background:var(--ok);padding:14px 20px;border-radius:12px">${F.esc(r.tag)}</div>`;
      return `<div style="position:absolute;left:48px;right:48px;top:${40 + i * 166}px;height:150px;display:grid;grid-template-columns:690px 1fr 250px;align-items:center;
          background:var(--ink);border-radius:20px;overflow:hidden;padding-right:28px">
        <div style="height:100%;display:flex;align-items:center;padding-left:34px;background:var(--ink2);border-right:8px solid var(--ok)">
          <div style="font:800 50px/1 'ID';color:var(--paper);white-space:nowrap">${F.esc(r.name)}</div>
        </div>
        <div class="mono" style="font:800 56px/1 'JB';color:var(--paper);padding-left:34px;white-space:pre">${rule}</div>
        ${tag}
      </div>`;
    }).join('');
    return `<div class="layer" style="background:var(--paper)"></div>
      ${html}
      ${F.caption(ctx.tl, 8, 'var(--ink)')}
      ${F.note('var(--ink)')}`;
  };
})();
