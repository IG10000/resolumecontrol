// Draws what a file will look like on a screen, using the real slice map.
// Shared by the client page and your admin page.
//
// The math matches the converter exactly: the picture is placed in the
// screen's area of the composition with Fit / Fill / Stretch, then every
// slice copies its input shape from the composition to its output shape.
(function () {
  'use strict';

  /** Where the picture lands inside the region, in composition pixels. */
  function placeRect(fit, sw, sh, region) {
    const { x, y, w, h } = region;
    if (!sw || !sh || fit === 'stretch') return { x, y, w, h };
    const s = fit === 'fill' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
    const dw = sw * s, dh = sh * s;
    return { x: x + (w - dw) / 2, y: y + (h - dh) / 2, w: dw, h: dh };
  }

  function srcSize(src) {
    if (!src) return [0, 0];
    if (src.videoWidth) return [src.videoWidth, src.videoHeight];
    if (src.naturalWidth) return [src.naturalWidth, src.naturalHeight];
    return [src.width || 0, src.height || 0];
  }

  // The composition as Resolume would hold it with this file in place.
  const compCache = new WeakMap();
  function compCanvas(setup, screen, src, fit, maxSide) {
    const comp = setup.comp;
    const sc = Math.min(1, maxSide / Math.max(comp.w, comp.h));
    let c = compCache.get(setup);
    if (!c) { c = document.createElement('canvas'); compCache.set(setup, c); }
    c.width = Math.max(1, Math.round(comp.w * sc));
    c.height = Math.max(1, Math.round(comp.h * sc));
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, c.width, c.height);
    const [sw, sh] = srcSize(src);
    if (src && sw && screen) {
      const r = screen.region;
      const p = placeRect(fit, sw, sh, r);
      g.save();
      g.beginPath();
      g.rect(r.x * sc, r.y * sc, r.w * sc, r.h * sc); // Fill crops at the area's edge
      g.clip();
      g.imageSmoothingQuality = 'high';
      g.drawImage(src, p.x * sc, p.y * sc, p.w * sc, p.h * sc);
      g.restore();
    }
    return { canvas: c, sc };
  }

  function outBox(screen) {
    const pts = screen.slices.filter((s) => !s.mask && s.enabled !== false).flatMap((s) => s.output);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
  }

  function size(canvas, w, h) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    return dpr;
  }

  /** The screen itself: each slice's output, as the audience sees it. */
  function drawScreen(canvas, setup, screen, src, fit, cssWidth) {
    const ob = outBox(screen);
    const cw = cssWidth || canvas.clientWidth || 640;
    const ch = Math.max(40, Math.min(cw * 1.4, cw * ob.h / ob.w));
    const dpr = size(canvas, cw, ch);
    const so = Math.min(cw / ob.w, ch / ob.h) * dpr;
    const ox = (canvas.width - ob.w * so) / 2 - ob.x * so;
    const oy = (canvas.height - ob.h * so) / 2 - ob.y * so;
    const g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#050403';
    g.fillRect(0, 0, canvas.width, canvas.height);
    const { canvas: cc, sc } = compCanvas(setup, screen, src, fit, 1600);
    for (const s of screen.slices) {
      if (s.mask || s.enabled === false) continue;
      const [i0, i1, , i3] = s.input;
      const [o0, o1, , o3] = s.output;
      // Affine map from the slice's input corners to its output corners.
      const ux = i1[0] - i0[0], uy = i1[1] - i0[1], vx = i3[0] - i0[0], vy = i3[1] - i0[1];
      const det = ux * vy - vx * uy;
      if (!det) continue;
      const Ux = o1[0] - o0[0], Uy = o1[1] - o0[1], Vx = o3[0] - o0[0], Vy = o3[1] - o0[1];
      // M = [U V] * inverse([u v])
      const inv = [vy / det, -vx / det, -uy / det, ux / det]; // [a b; c d] row-major
      const m11 = Ux * inv[0] + Vx * inv[2], m12 = Ux * inv[1] + Vx * inv[3];
      const m21 = Uy * inv[0] + Vy * inv[2], m22 = Uy * inv[1] + Vy * inv[3];
      const k = so / sc;
      const ex = so * (o0[0] - (m11 * i0[0] + m12 * i0[1])) + ox;
      const ey = so * (o0[1] - (m21 * i0[0] + m22 * i0[1])) + oy;
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.beginPath();
      s.output.forEach(([x, y], n) => (n ? g.lineTo : g.moveTo).call(g, x * so + ox, y * so + oy));
      g.closePath();
      g.fillStyle = '#000';
      g.fill();
      g.clip();
      g.setTransform(k * m11, k * m21, k * m12, k * m22, ex, ey);
      g.imageSmoothingQuality = 'high';
      g.drawImage(cc, 0, 0);
      g.restore();
    }
    // thin seams so separate panels read as separate
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.strokeStyle = 'rgba(227,194,95,.28)';
    g.lineWidth = 1;
    for (const s of screen.slices) {
      if (s.mask || s.enabled === false) continue;
      g.beginPath();
      s.output.forEach(([x, y], n) => (n ? g.lineTo : g.moveTo).call(g, x * so + ox + .5, y * so + oy + .5));
      g.closePath();
      g.stroke();
    }
  }

  /** The whole composition, with every screen outlined and the chosen one in gold. */
  function drawStage(canvas, setup, screen, src, fit, cssWidth) {
    const comp = setup.comp;
    const cw = cssWidth || canvas.clientWidth || 640;
    const ch = cw * comp.h / comp.w;
    const dpr = size(canvas, cw, ch);
    const k = canvas.width / comp.w;
    const g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    const { canvas: cc } = compCanvas(setup, screen, src, fit, 1600);
    g.drawImage(cc, 0, 0, canvas.width, canvas.height);
    const quad = (pts) => { g.beginPath(); pts.forEach(([x, y], n) => (n ? g.lineTo : g.moveTo).call(g, x * k, y * k)); g.closePath(); };
    g.lineWidth = 1 * dpr;
    for (const s of setup.screens) {
      if (screen && s.id === screen.id) continue;
      g.strokeStyle = 'rgba(166,154,132,.45)';
      for (const sl of s.slices) if (!sl.mask) { quad(sl.input); g.stroke(); }
    }
    if (screen) {
      g.strokeStyle = '#E3C25F';
      g.lineWidth = 1.5 * dpr;
      for (const sl of screen.slices) if (!sl.mask) { quad(sl.input); g.stroke(); }
      const r = screen.region;
      g.setLineDash([6 * dpr, 4 * dpr]);
      g.strokeStyle = 'rgba(247,232,168,.7)';
      g.strokeRect(r.x * k, r.y * k, r.w * k, r.h * k);
      g.setLineDash([]);
    }
  }

  /** Small map of where a screen sits, for settings. */
  function drawMap(canvas, setup, screen, cssWidth) { drawStage(canvas, setup, screen, null, 'fit', cssWidth); }

  window.DropPreview = { placeRect, drawScreen, drawStage, drawMap, outBox };
})();
