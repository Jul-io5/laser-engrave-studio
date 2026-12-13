// Small image-processing helpers (masks are Uint8Array, 0 or 255, one byte per pixel).

export function gaussBlur(src, w, h, sigma) {
  // separable gaussian blur on a Float32Array
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) { const xx = Math.min(w - 1, Math.max(0, x + i)); a += src[row + xx] * k[i + r]; }
      tmp[row + x] = a;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a = 0;
      for (let i = -r; i <= r; i++) { const yy = Math.min(h - 1, Math.max(0, y + i)); a += tmp[yy * w + x] * k[i + r]; }
      out[y * w + x] = a;
    }
  }
  return out;
}

// Connected components of pixels where bin[i] is truthy.
export function components(bin, w, h, conn8 = true) {
  const labels = new Int32Array(w * h);
  const areas = [0], touches = [false];
  const stack = new Int32Array(w * h);
  let n = 0;
  for (let start = 0; start < w * h; start++) {
    if (!bin[start] || labels[start]) continue;
    n++;
    let sp = 0, area = 0, touch = false;
    stack[sp++] = start; labels[start] = n;
    while (sp) {
      const p = stack[--sp]; area++;
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touch = true;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          if (!conn8 && dx && dy) continue;
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (bin[q] && !labels[q]) { labels[q] = n; stack[sp++] = q; }
        }
      }
    }
    areas.push(area); touches.push(touch);
  }
  return { labels, areas, touches, n };
}

// Smooth edges, remove small islands, fill tiny pinholes. Same idea as the Mac version.
export function cleanMask(mask, w, h, { speckFrac = 0.0015, holeFrac = 0.0002, smooth = 1.5 } = {}) {
  let m = new Uint8Array(w * h);
  if (smooth > 0) {
    const f = new Float32Array(w * h);
    for (let i = 0; i < f.length; i++) f[i] = mask[i] > 127 ? 1 : 0;
    const b = gaussBlur(f, w, h, smooth);
    for (let i = 0; i < f.length; i++) m[i] = b[i] > 0.5 ? 1 : 0;
  } else for (let i = 0; i < m.length; i++) m[i] = mask[i] > 127 ? 1 : 0;
  const area = w * h;
  if (speckFrac > 0) {
    const c = components(m, w, h, true);
    for (let i = 0; i < m.length; i++) if (m[i] && c.areas[c.labels[i]] < speckFrac * area) m[i] = 0;
  }
  if (holeFrac > 0) {
    const inv = new Uint8Array(w * h);
    for (let i = 0; i < inv.length; i++) inv[i] = m[i] ? 0 : 1;
    const c = components(inv, w, h, false);
    for (let i = 0; i < m.length; i++) {
      const l = c.labels[i];
      if (l && !c.touches[l] && c.areas[l] < holeFrac * area) m[i] = 1;
    }
  }
  for (let i = 0; i < m.length; i++) m[i] = m[i] ? 255 : 0;
  return m;
}

export function largestComponent(mask, w, h) {
  const c = components(mask, w, h, true);
  if (c.n <= 1) return mask;
  let best = 1;
  for (let i = 2; i <= c.n; i++) if (c.areas[i] > c.areas[best]) best = i;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) if (c.labels[i] === best) out[i] = 255;
  return out;
}

// fill every hole that doesn't touch the image border
export function fillEnclosed(mask, w, h) {
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < inv.length; i++) inv[i] = mask[i] ? 0 : 1;
  const c = components(inv, w, h, false);
  const out = mask.slice();
  for (let i = 0; i < out.length; i++) if (c.labels[i] && !c.touches[c.labels[i]]) out[i] = 255;
  return out;
}

export function maskBBox(mask, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) if (mask[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1, w: x1 + 1 - x0, h: y1 + 1 - y0 };
}

export function countOn(mask) { let n = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) n++; return n; }

// Resize a 0/255 mask with smoothing (via canvas), re-threshold.
export function resizeMask(mask, w, h, nw, nh) {
  const c = new OffscreenCanvas(w, h), cx = c.getContext("2d");
  const id = cx.createImageData(w, h);
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) { const v = mask[i]; id.data[j] = id.data[j + 1] = id.data[j + 2] = v; id.data[j + 3] = 255; }
  cx.putImageData(id, 0, 0);
  const d = new OffscreenCanvas(nw, nh), dx = d.getContext("2d");
  dx.imageSmoothingEnabled = true; dx.imageSmoothingQuality = "high";
  dx.drawImage(c, 0, 0, nw, nh);
  const px = dx.getImageData(0, 0, nw, nh).data, out = new Uint8Array(nw * nh);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = px[j] > 127 ? 255 : 0;
  return out;
}

// Rough "object vs background" guess: pixels that differ from the border color.
export function roughObjectMask(imgData) {
  const { width: W, height: H, data } = imgData;
  const s = Math.min(1, 512 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
  const c = new OffscreenCanvas(W, H); c.getContext("2d").putImageData(imgData, 0, 0);
  const d = new OffscreenCanvas(w, h), dx = d.getContext("2d");
  dx.drawImage(c, 0, 0, w, h);
  const px = dx.getImageData(0, 0, w, h).data;
  // median color of a border ring
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let cnt = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= ring && y >= ring && x < w - ring && y < h - ring) continue;
    const j = (y * w + x) * 4; hist[0][px[j]]++; hist[1][px[j + 1]]++; hist[2][px[j + 2]]++; cnt++;
  }
  const med = hist.map((hh) => { let a = 0; for (let v = 0; v < 256; v++) { a += hh[v]; if (a >= cnt / 2) return v; } return 128; });
  const dist = new Float32Array(w * h);
  for (let i = 0, j = 0; i < dist.length; i++, j += 4)
    dist[i] = Math.hypot(px[j] - med[0], px[j + 1] - med[1], px[j + 2] - med[2]);
  const bl = gaussBlur(dist, w, h, 1.2);
  // Otsu threshold
  const bins = new Float64Array(256); let maxD = 1;
  for (const v of bl) if (v > maxD) maxD = v;
  for (const v of bl) bins[Math.min(255, Math.floor((v / maxD) * 255))]++;
  let total = bl.length, sumAll = 0; for (let i = 0; i < 256; i++) sumAll += i * bins[i];
  let wB = 0, sumB = 0, best = 0, thr = 40;
  for (let t = 0; t < 256; t++) {
    wB += bins[t]; if (!wB) continue; const wF = total - wB; if (!wF) break;
    sumB += t * bins[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  const T = Math.max((thr / 255) * maxD, 18);
  const m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = bl[i] > T ? 255 : 0;
  let small = largestComponent(cleanMask(m, w, h, { speckFrac: 0.002, holeFrac: 0.01, smooth: 1 }), w, h);
  small = fillEnclosed(small, w, h);
  return resizeMask(small, w, h, W, H);
}

// Fallback "tap to select": flood fill from the tapped pixel within a color tolerance.
export function floodRegion(imgData, x, y, size) {
  const { width: w, height: h, data } = imgData;
  const tol = { small: 14, medium: 26, large: 44 }[size] || 26;
  // light blur of the color channels to ignore noise
  const ch = [0, 1, 2].map((k) => {
    const f = new Float32Array(w * h);
    for (let i = 0, j = k; i < f.length; i++, j += 4) f[i] = data[j];
    return gaussBlur(f, w, h, 1.2);
  });
  x = Math.round(x); y = Math.round(y);
  const s = y * w + x, sr = ch[0][s], sg = ch[1][s], sb = ch[2][s];
  const out = new Uint8Array(w * h), stack = new Int32Array(w * h);
  let sp = 0; stack[sp++] = s; out[s] = 255;
  while (sp) {
    const p = stack[--sp], px = p % w, py = (p - px) / w;
    const nb = [px > 0 ? p - 1 : -1, px < w - 1 ? p + 1 : -1, py > 0 ? p - w : -1, py < h - 1 ? p + w : -1];
    for (const q of nb) {
      if (q < 0 || out[q]) continue;
      if (Math.abs(ch[0][q] - sr) <= tol && Math.abs(ch[1][q] - sg) <= tol && Math.abs(ch[2][q] - sb) <= tol) { out[q] = 255; stack[sp++] = q; }
    }
  }
  const m = cleanMask(out, w, h, { speckFrac: 0, holeFrac: 0.0005, smooth: 1 });
  return size === "small" ? m : fillEnclosed(m, w, h);
}
