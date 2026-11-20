// Canvas 2D / WebGL / GSAP hooks (document-start, idempotent).
// Phase 7: per-frame draw-call counts by type, composite ops, line-length
// distribution (2D); shader sources, uniform names and time-like uniform
// values (WebGL). Bounded: per-canvas plain records, uniform ring buffer.
(function () {
  var NS = (window.__designEngine = window.__designEngine || {});
  // Legacy keys (phase 0 presence) stay readable; phase 7 adds detail.
  NS.canvas = NS.canvas || { frames: 0, byType: {} };
  NS.webgl = NS.webgl || { programs: 0 };
  if (window.__deGfx7) return;
  window.__deGfx7 = true;

  NS.canvas2d = NS.canvas2d || { frames: 0, ctx: [] };
  NS.webgl7 = NS.webgl7 || { programs: [], uniforms: [], frames: 0, draws: { drawArrays: 0, drawElements: 0 } };

  var BIN_W = 20, BIN_N = 11; // 0-20..180-200, 200+

  function newRec(id, w, h, kind) {
    return {
      id: id, w: w, h: h, kind: kind, frames: 0,
      total: {}, cur: {}, comp: {}, compCur: null, compSeen: {},
      lines: { n: 0, sum: 0, bins: [0,0,0,0,0,0,0,0,0,0,0] },
      xy: null, perFrame: [],
    };
  }
  function bump(rec, name, n) {
    rec.cur[name] = (rec.cur[name] || 0) + (n || 1);
    rec.total[name] = (rec.total[name] || 0) + (n || 1);
  }

  // Wrap requestAnimationFrame once: delimits frames for 2D counters and
  // the WebGL uniform log. Reads comp op per context per tick (no
  // prototype setter hacks: instance assignment stays native).
  // F56: WebGL recs have no _el (no comp op to read) but still delimit
  // frames from their own per-frame draw bumps — a drawing canvas must
  // report draw frames, not zeros.
  try {
    if (!window.__deRafGfxWrapped) {
      window.__deRafGfxWrapped = true;
      var origRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = function (cb) {
        return origRaf(function (t) {
          try {
            NS.canvas2d.frames++;
            NS.webgl7.frames++;
            var list = NS.canvas2d.ctx;
            for (var i = 0; i < list.length; i++) {
              var rec = list[i];
              if (rec._el) {
                try { rec.compCur = rec._el.globalCompositeOperation || 'source-over'; } catch (e) {}
                if (rec.compCur) rec.compSeen[rec.compCur] = (rec.compSeen[rec.compCur] || 0) + 1;
              }
              var keys = Object.keys(rec.cur);
              var sum = 0;
              for (var k = 0; k < keys.length; k++) sum += rec.cur[keys[k]];
              // Only ticks that drew count as frames for this canvas: an
              // empty interleave (e.g. a second rAF loop for another canvas)
              // must not halve the per-frame averages.
              if (sum > 0) {
                rec.frames++;
                if (rec.perFrame.length < 240) rec.perFrame.push(sum);
              }
              rec.cur = {};
            }
          } catch (e) {}
          return cb(t);
        });
      };
    }
  } catch (e) {}

  function wrap2d(ctx) {
    if (!ctx || ctx.__deWrapped) return ctx;
    try { ctx.__deWrapped = true; } catch (e) { return ctx; }
    var rec = newRec(NS.canvas2d.ctx.length, ctx.canvas ? ctx.canvas.width : 0, ctx.canvas ? ctx.canvas.height : 0, '2d');
    rec._el = ctx;
    NS.canvas2d.ctx.push(rec);
    var methods = ['beginPath', 'closePath', 'moveTo', 'lineTo', 'arc', 'arcTo', 'ellipse',
      'rect', 'fillRect', 'strokeRect', 'clearRect', 'fill', 'stroke', 'drawImage',
      'fillText', 'strokeText', 'save', 'restore', 'clip', 'resetTransform',
      'setTransform', 'translate', 'scale', 'rotate', 'transform',
      'createLinearGradient', 'createRadialGradient', 'createPattern',
      'drawFocusIfNeeded', 'putImageData'];
    methods.forEach(function (name) {
      try {
        var orig = ctx[name];
        if (typeof orig !== 'function' || orig.__deWrapped) return;
        var fn = function () {
          try {
            if (name === 'moveTo' && arguments.length >= 2) {
              rec.xy = [+arguments[0], +arguments[1]];
            } else if (name === 'lineTo' && arguments.length >= 2 && rec.xy) {
              var dx = (+arguments[0]) - rec.xy[0], dy = (+arguments[1]) - rec.xy[1];
              var len = Math.sqrt(dx * dx + dy * dy);
              if (isFinite(len)) {
                var L = rec.lines;
                L.n++; L.sum += len;
                var b = Math.min(BIN_N - 1, Math.floor(len / BIN_W));
                L.bins[b]++;
              }
              rec.xy = [+arguments[0], +arguments[1]];
            }
            bump(rec, name);
          } catch (e) {}
          return orig.apply(this, arguments);
        };
        fn.__deWrapped = true;
        ctx[name] = fn;
      } catch (e) {}
    });
    return ctx;
  }

  // Tag canvases at getContext time: kind + stable id for the pipeline
  // merge (query order and context order can differ).
  try {
    var celProto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
    if (celProto && celProto.getContext && !celProto.getContext.__deWrapped) {
      var origGet = celProto.getContext;
      var gc = function () {
        var c = origGet.apply(this, arguments);
        try {
          var mode = String(arguments[0] || '2d');
          var kind = /webgl2/i.test(mode) ? 'webgl2' : /webgl|experimental-webgl/i.test(mode) ? 'webgl' : '2d';
          if (this.dataset && this.dataset.deGfx === undefined) this.dataset.deGfx = String(NS.canvas2d.ctx.length);
          if (mode === '2d' || kind === '2d') return wrap2d(c);
          // WebGL: record kind on the shared list so the summary sees it.
          var id = this.dataset ? this.dataset.deGfx : String(NS.canvas2d.ctx.length);
          var found = null;
          for (var i = 0; i < NS.canvas2d.ctx.length; i++) {
            if (String(NS.canvas2d.ctx[i].id) === String(id)) { found = NS.canvas2d.ctx[i]; break; }
          }
          if (!found) {
            found = newRec(NS.canvas2d.ctx.length, this.width || 0, this.height || 0, kind);
            found.id = id;
            NS.canvas2d.ctx.push(found);
          } else if (found.kind === '2d') { found.kind = kind; }
          // F56: link the live context to its rec so WebGL draw calls
          // attribute per canvas (the hook knows this.canvas / gl.canvas).
          // The rec serializes plain fields only; _gl never leaves the page.
          try { found._gl = c; } catch (e) {}
        } catch (e) {}
        return c;
      };
      gc.__deWrapped = true;
      celProto.getContext = gc;
    }
  } catch (e) {}

  // WebGL: shader sources, program links, uniform names + values.
  // Location maps live in closures (never serialized); NS.webgl7 holds
  // plain records + a bounded uniform ring.
  try {
    var glProtos = [];
    if (window.WebGLRenderingContext && window.WebGLRenderingContext.prototype) glProtos.push(window.WebGLRenderingContext.prototype);
    if (window.WebGL2RenderingContext && window.WebGL2RenderingContext.prototype && window.WebGL2RenderingContext.prototype !== (window.WebGLRenderingContext && window.WebGLRenderingContext.prototype)) glProtos.push(window.WebGL2RenderingContext.prototype);
    var locNames = []; // per-proto WeakMap(ctx -> Map(loc -> name))
    glProtos.forEach(function (proto, pi) {
      var maps = new WeakMap();
      locNames[pi] = maps;
      var mapFor = function (ctx) {
        var m = maps.get(ctx);
        if (!m) { m = new Map(); maps.set(ctx, m); }
        return m;
      };
      // F45: track the shader stage explicitly at creation. The old
      // linkProgram classifier guessed by source regex, and a WebGL2
      // fragment shader (`in vec3 v…`, no gl_Position) matched the vertex
      // pattern — its program lost the frag (treg: 19 verts, 3 frags).
      try {
        if (proto.createShader && !proto.createShader.__deWrapped) {
          var origCS = proto.createShader;
          var cs = function (type) {
            var sh = origCS.call(this, type);
            try { if (sh) sh.__deType = type; } catch (e) {}
            return sh;
          };
          cs.__deWrapped = true;
          proto.createShader = cs;
        }
      } catch (e) {}
      try {
        if (proto.shaderSource && !proto.shaderSource.__deWrapped) {
          var origSS = proto.shaderSource;
          var ss = function (shader, src) {
            try {
              NS.webgl.programs++;
              NS.webgl.lastBytes = String(src).length;
              try { shader.__deSrc = String(src).slice(0, 262144); } catch (e) {}
            } catch (e) {}
            return origSS.call(this, shader, src);
          };
          ss.__deWrapped = true;
          proto.shaderSource = ss;
        }
      } catch (e) {}
      try {
        if (proto.linkProgram && !proto.linkProgram.__deWrapped) {
          var origLP = proto.linkProgram;
          var lp = function (prog) {
            var r = origLP.call(this, prog);
            try {
              var attached = [];
              try { attached = this.getAttachedShaders(prog) || []; } catch (e) {}
              var vert = null, frag = null;
              for (var i = 0; i < attached.length; i++) {
                var s = attached[i] && attached[i].__deSrc;
                if (!s) continue;
                // Explicit stage from createShader first; the source guess
                // is a fallback only (and must not claim a frag as vert:
                // GLSL3 `in vec` inputs are fragment-legal).
                var t = attached[i] && attached[i].__deType;
                var isV = (t === 35633), isF = (t === 35632);
                if (!isV && !isF) {
                  if (/gl_Position/.test(s)) isV = true;
                  else isF = true;
                }
                if (isV) { if (!vert) vert = s; }
                else if (isF) { if (!frag) frag = s; }
              }
              NS.webgl7.programs.push({ vert: vert, frag: frag });
            } catch (e) {}
            return r;
          };
          lp.__deWrapped = true;
          proto.linkProgram = lp;
        }
      } catch (e) {}
      try {
        if (proto.getUniformLocation && !proto.getUniformLocation.__deWrapped) {
          var origGUL = proto.getUniformLocation;
          var gul = function (prog, name) {
            var loc = origGUL.call(this, prog, name);
            try { if (loc) mapFor(this).set(loc, String(name)); } catch (e) {}
            return loc;
          };
          gul.__deWrapped = true;
          proto.getUniformLocation = gul;
        }
      } catch (e) {}
      ['uniform1f', 'uniform2f', 'uniform3f', 'uniform4f', 'uniform1i', 'uniform2i', 'uniform3i', 'uniform4i',
       'uniform1fv', 'uniform2fv', 'uniform3fv', 'uniform4fv', 'uniform1iv', 'uniformMatrix2fv',
       'uniformMatrix3fv', 'uniformMatrix4fv'].forEach(function (uname) {
        try {
          var orig = proto[uname];
          if (typeof orig !== 'function' || orig.__deWrapped) return;
          var fn = function () {
            try {
              var name = null;
              try { name = mapFor(this).get(arguments[0]) || null; } catch (e) {}
              var v = null;
              try {
                if (/fv$|iv$/.test(uname)) {
                  var arr = arguments[1];
                  v = arr && typeof arr.length === 'number' ? Array.prototype.slice.call(arr, 0, 4) : String(arr);
                } else {
                  v = Array.prototype.slice.call(arguments, 1, 5);
                  if (v.length === 1) v = v[0];
                }
                if (typeof v === 'number' && !isFinite(v)) v = String(v);
              } catch (e) { v = '?'; }
              var ring = NS.webgl7.uniforms;
              ring.push({ f: NS.webgl7.frames, n: name, v: v });
              if (ring.length > 4000) ring.splice(0, ring.length - 4000);
            } catch (e) {}
            return orig.apply(this, arguments);
          };
          fn.__deWrapped = true;
          proto[uname] = fn;
        } catch (e) {}
      });
      // F39: WebGL draw-call counts. A page whose canvases draw nothing
      // (omniroute's single canvas drew 0 counted draws) must be visible
      // as zeros, not as missing data.
      // F56: attribute per canvas as well as page-wide. The draw hook's
      // `this` is the GL context; the getContext hook linked each context
      // to its rec (_gl), so a canvas's own draws land in its own rec
      // (per-frame rAF accounting picks them up from rec.cur).
      ['drawArrays', 'drawElements'].forEach(function (dname) {
        try {
          var origD = proto[dname];
          if (typeof origD !== 'function' || origD.__deWrapped) return;
          var dfn = function () {
            try {
              var dd = NS.webgl7.draws || (NS.webgl7.draws = { drawArrays: 0, drawElements: 0 });
              dd[dname] = (dd[dname] || 0) + 1;
              try {
                var list = NS.canvas2d.ctx;
                for (var i = 0; i < list.length; i++) {
                  if (list[i]._gl === this) { bump(list[i], dname); break; }
                }
              } catch (e) {}
            } catch (e) {}
            return origD.apply(this, arguments);
          };
          dfn.__deWrapped = true;
          proto[dname] = dfn;
        } catch (e) {}
      });
    });
  } catch (e) {}
  try {
    Object.defineProperty(window, '__designEngineGsap', {
      get: function () { return typeof window.gsap !== 'undefined' ? true : false; },
      configurable: true,
    });
  } catch (e) {}
})();
