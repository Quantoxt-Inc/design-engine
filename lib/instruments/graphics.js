// Canvas 2D / WebGL / GSAP hooks. Phase 0: presence + counters only.
// Full per-frame capture lands in phases 5-7.
(function () {
  var NS = (window.__designEngine = window.__designEngine || {});
  NS.canvas = NS.canvas || { frames: 0, byType: {} };
  NS.webgl = NS.webgl || { programs: 0 };
  try {
    if (window.WebGLRenderingContext && !window.__deWebglHooked) {
      window.__deWebglHooked = true;
      var proto = window.WebGLRenderingContext.prototype;
      if (proto && proto.shaderSource) {
        var orig = proto.shaderSource;
        proto.shaderSource = function (shader, src) {
          try {
            NS.webgl.programs++;
            NS.webgl.lastBytes = String(src).length;
          } catch (e) {}
          return orig.call(this, shader, src);
        };
      }
    }
  } catch (e) {}
  try {
    Object.defineProperty(window, '__designEngineGsap', {
      get: function () { return typeof window.gsap !== 'undefined' ? true : false; },
      configurable: true,
    });
  } catch (e) {}
})();
