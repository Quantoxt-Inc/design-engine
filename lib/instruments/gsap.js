// GSAP hook (03-motion §1). Installed at document start in the page's own
// world (it only reads a public global). When window.gsap appears, snapshot
// gsap.globalTimeline.getChildren() for tweens with real ease, duration,
// stagger and ScrollTrigger start/end. A setter trap catches a late-loading
// gsap; load + scroll listeners re-snapshot timelines that build tweens
// after load (ScrollTrigger reveals). Snapshots dedupe by target+vars.
// The motion stage also reads the live timeline directly (collectGsap),
// so this buffer is early evidence, not the source of truth.
(function () {
  if (window.__deGsap) return;
  var NS = (window.__deGsap = { snaps: [], seen: {} });
  function targetsOf(tw) {
    try {
      var ts = tw.targets ? tw.targets() : tw.target;
      if (!ts) return '';
      var arr = typeof ts.length === 'number' && typeof ts !== 'string' ? Array.prototype.slice.call(ts) : [ts];
      return arr.map(function (el) {
        try {
          if (!el || !el.tagName) return String(el);
          return (el.tagName || '').toLowerCase() + (el.id ? '#' + el.id : '');
        } catch (e) { return '?'; }
      }).join(',');
    } catch (e) { return ''; }
  }
  function snap() {
    try {
      var g = window.gsap;
      if (!g || !g.globalTimeline || typeof g.globalTimeline.getChildren !== 'function') return;
      var kids = g.globalTimeline.getChildren() || [];
      for (var i = 0; i < kids.length; i++) {
        var tw = kids[i];
        var key = '';
        try { key = targetsOf(tw) + '|' + JSON.stringify(tw.vars || {}); } catch (e) { key = 'tween' + i; }
        if (NS.seen[key]) continue;
        NS.seen[key] = true;
        var st = null;
        try { st = tw.scrollTrigger ? { start: tw.scrollTrigger.start, end: tw.scrollTrigger.end } : null; } catch (e) {}
        NS.snaps.push({
          targets: targetsOf(tw),
          ease: (tw.vars && tw.vars.ease) || null,
          duration: typeof tw.duration === 'function' ? tw.duration() : tw.duration,
          delay: (tw.vars && tw.vars.delay) || 0,
          stagger: (tw.vars && tw.vars.stagger) || null,
          scrollTrigger: st,
        });
        if (NS.snaps.length > 500) break;
      }
    } catch (e) {}
  }
  function arm() {
    try {
      if (window.gsap) { snap(); return; }
      var cur = undefined, has = false;
      Object.defineProperty(window, 'gsap', {
        configurable: true,
        get: function () { return has ? cur : undefined; },
        set: function (v) { cur = v; has = true; try { snap(); } catch (e) {} },
      });
    } catch (e) {}
  }
  try {
    arm();
    window.addEventListener('load', function () { setTimeout(snap, 500); }, { once: true });
    window.addEventListener('scroll', function () { try { snap(); } catch (e) {} }, { passive: true });
  } catch (e) {}
})();
