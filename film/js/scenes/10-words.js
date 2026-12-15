// Shot 10. Three full-frame word cards, cut on the words. The cards are the sentence, word for word.
(function () {
  'use strict';
  const F = window.Film;
  const CARDS = [
    { ground: 'var(--paper)', color: 'var(--ink)' },
    { ground: 'var(--ink)', color: 'var(--paper)' },
    { ground: 'var(--ok)', color: 'var(--ink)' },
  ];
  F.scenes[10] = (t, sh, ctx) => {
    const words = ctx.tl.sentences[9].caption.split(/(?<=\.)\s+/);
    let n = 0;
    for (let i = 0; i < sh.words.length; i++) if (t >= sh.words[i]) n = i;
    const c = CARDS[n] || CARDS[0];
    return `<div class="layer" style="background:${c.ground}"></div>
      <div style="position:absolute;left:110px;right:110px;top:0;bottom:120px;display:flex;align-items:center;font:900 250px/0.92 'ID';letter-spacing:-0.045em;color:${c.color};text-wrap:balance">${F.esc(words[n] || '')}</div>
      ${F.note(c.color)}`;
  };
})();
