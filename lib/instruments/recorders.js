// rAF stamp + style recorder stubs. Full recorders land in phases 5-7.
// Phase 0 only needs: no crash on any page, bounded memory, detectable presence.
(function () {
  var NS = (window.__designEngine = window.__designEngine || { shifts: [], raf: [], styles: [] });
  NS.raf = NS.raf || [];
  NS.styles = NS.styles || [];
  if (!window.__deRafWrapped) {
    window.__deRafWrapped = true;
    try {
      var origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = function (cb) {
        return origRaf(function (t) {
          try {
            NS.raf.push(t);
            if (NS.raf.length > 2000) NS.raf.splice(0, NS.raf.length - 2000);
          } catch (e) {}
          return cb(t);
        });
      };
    } catch (e) {}
  }
  if (!window.__deStyleObserved) {
    window.__deStyleObserved = true;
    try {
      var obs = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          NS.styles.push({ a: muts[i].attributeName, t: Date.now() });
          if (NS.styles.length > 5000) NS.styles.splice(0, NS.styles.length - 5000);
          if (NS.styles.length > 200000) NS.styles.splice(0, NS.styles.length - 200000);
        }
      });
      obs.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['style', 'class'] });
    } catch (e) {}
  }
})();
