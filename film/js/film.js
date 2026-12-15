// The film: window.seek(t) draws the moment t (seconds) as a pure function of t. Each shot is a function from its
// local time to HTML (js/scenes/), so nothing carries over from the frame drawn before.
(function () {
  'use strict';
  const Film = window.Film;
  const data = window.__DATA__;
  const tl = window.Timeline.build(data.timing, data.transcript);
  const ctx = { tl, transcript: data.transcript, settings: window.FILM_SETTINGS };
  const stage = document.getElementById('frame');
  let last = '';
  window.FILM = { tl, duration: tl.total };
  window.seek = (t) => {
    t = Math.max(0, Math.min(tl.total, t));
    const n = window.Timeline.shotAt(tl, t);
    const html = Film.scenes[n](t, tl.shot[n], ctx);
    if (html !== last) { stage.innerHTML = html; last = html; }
    stage.getBoundingClientRect(); // lay out now, so the capture sees this frame
  };
  document.fonts.ready.then(() => { window.seek(0); window.__ready = true; });
})();
