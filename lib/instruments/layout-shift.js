// Bounded namespaces injected before page JS. Ring buffers so heavy pages can't OOM.
window.__designEngine = window.__designEngine || {
  shifts: [],
  raf: [],
  styles: [],
  canvas: { frames: 0, byType: {} },
  webgl: { programs: 0 },
};
try {
  if (typeof PerformanceObserver !== 'undefined') {
    var __deObs = new PerformanceObserver(function (list) {
      var now = Date.now();
      var arr = window.__designEngine.shifts;
      for (var _i = 0, _a = list.getEntries(); _i < _a.length; _i++) {
        var e = _a[_i];
        arr.push({ t: now, value: e.value || 0 });
        if (arr.length > 500) arr.shift();
      }
    });
    try { __deObs.observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  }
} catch (e) {}
