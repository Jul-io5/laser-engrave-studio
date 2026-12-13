// Export: real-size SVG + 1-bit PNG (with DPI) + mockup + size text + zip. All in the browser.
import { gaussBlur, maskBBox } from "./imgproc.js";

const MM_PER_IN = 25.4;

// ------------------------------------------------------------------ CRC32 (PNG + ZIP)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}
const crcDone = (c) => (c ^ 0xffffffff) >>> 0;

// ------------------------------------------------------------------ PNG (1-bit grayscale + pHYs)
async function zlibDeflate(bytes) {
  const cs = new CompressionStream("deflate");
  const out = await new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(out);
}
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crcDone(crc32(out.subarray(4, 8 + data.length))));
  return out;
}
// engrave: Uint8Array (1 = engrave = black). Returns a PNG Blob.
export async function encodePNG1bit(engrave, w, h, dpi) {
  const rowBytes = Math.ceil(w / 8), raw = new Uint8Array((rowBytes + 1) * h);
  for (let y = 0; y < h; y++) {
    const o = y * (rowBytes + 1); raw[o] = 0; // filter: none
    for (let x = 0; x < w; x++) if (!engrave[y * w + x]) raw[o + 1 + (x >> 3)] |= 0x80 >> (x & 7); // 1 = white
    if (w & 7) for (let x = w; x < rowBytes * 8; x++) raw[o + 1 + (x >> 3)] |= 0x80 >> (x & 7); // pad white
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 1; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const phys = new Uint8Array(9), pv = new DataView(phys.buffer);
  const ppm = Math.round(dpi / 0.0254);           // pixels per metre
  pv.setUint32(0, ppm); pv.setUint32(4, ppm); phys[8] = 1;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = await zlibDeflate(raw);
  return new Blob([sig, chunk("IHDR", ihdr), chunk("pHYs", phys), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))], { type: "image/png" });
}

// ------------------------------------------------------------------ ZIP (stored, no compression)
export async function makeZip(files) { // files: [{name, blob}]
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crcDone(crc32(data));
    const lh = new Uint8Array(30 + name.length), l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x0800, true); l.setUint16(8, 0, true);
    l.setUint16(10, dosTime, true); l.setUint16(12, dosDate, true); l.setUint32(14, crc, true);
    l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, name.length, true); l.setUint16(28, 0, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length), c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true); ch.set(name, 46);
    parts.push(lh, data); central.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

// ------------------------------------------------------------------ rendering helpers
export function safeName(name) {
  return (name || "project").replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "_") || "project";
}
// Grayscale design canvas (invert applied), white background, full resolution.
export function designGrayCanvas(designImg, invert) {
  const w = designImg.naturalWidth || designImg.width, h = designImg.naturalHeight || designImg.height;
  const c = new OffscreenCanvas(w, h), cx = c.getContext("2d");
  cx.fillStyle = "#fff"; cx.fillRect(0, 0, w, h); cx.drawImage(designImg, 0, 0);
  const id = cx.getImageData(0, 0, w, h), d = id.data;
  for (let j = 0; j < d.length; j += 4) {
    let g = Math.round(0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]);
    if (invert) g = 255 - g;
    d[j] = d[j + 1] = d[j + 2] = g; d[j + 3] = 255;
  }
  cx.putImageData(id, 0, 0);
  return c;
}
// Apply the placement transform: design pixel -> photo pixel
export function applyPlace(cx, place, dW, dH) {
  cx.translate(place.cx, place.cy);
  cx.rotate((place.rotation * Math.PI) / 180);
  cx.scale(place.scale, place.scale);
  cx.translate(-dW / 2, -dH / 2);
}
// Draw the design (image or repeating pattern) in design coordinates.
export function drawDesign(cx, img, dW, dH, tile, place, coverW, coverH) {
  if (tile) {
    const pat = cx.createPattern(img, "repeat");
    const iw = img.width, ih = img.height;
    if (iw !== dW || ih !== dH) pat.setTransform(new DOMMatrix().scale(dW / iw, dH / ih));
    cx.fillStyle = pat;
    const K = Math.ceil(Math.hypot(coverW, coverH) / (Math.min(dW, dH) * place.scale)) + 2;
    const ox = Math.ceil(Math.hypot(place.cx, place.cy) / (Math.min(dW, dH) * place.scale)) + K;
    cx.fillRect(-ox * dW, -ox * dH, (2 * ox + 1) * dW, (2 * ox + 1) * dH);
  } else cx.drawImage(img, 0, 0, dW, dH);
}

function maskToCanvas(mask, W, H) {
  const c = new OffscreenCanvas(W, H), cx = c.getContext("2d"), id = cx.createImageData(W, H);
  for (let i = 0, j = 0; i < mask.length; i++, j += 4) { const v = mask[i] ? 255 : 0; id.data[j] = id.data[j + 1] = id.data[j + 2] = v; id.data[j + 3] = 255; }
  cx.putImageData(id, 0, 0);
  return c;
}

function downsampleBin(bin, w, h, tw, th) {
  const out = new Uint8Array(tw * th), sx = w / tw, sy = h / th;
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    let on = 0, n = 0;
    for (let yy = Math.floor(y * sy); yy < Math.min(h, Math.floor((y + 1) * sy)); yy++)
      for (let xx = Math.floor(x * sx); xx < Math.min(w, Math.floor((x + 1) * sx)); xx++) { on += bin[yy * w + xx]; n++; }
    out[y * tw + x] = n && on * 2 >= n ? 1 : 0;
  }
  return out;
}

function hexRgb(h) { h = (h || "#ebebeb").replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0); }

// ------------------------------------------------------------------ main export
// p: {name, calib, design_settings, place, export}, mask (Uint8Array W*H), photo (HTMLImageElement), design (HTMLImageElement)
export async function exportProject(p, mask, W, H, photo, design, onStep = () => {}) {
  const mmpp = p.calib && p.calib.mm_per_px;
  if (!photo) throw new Error("Add a photo of the object first (Step 1).");
  if (!mmpp) throw new Error("Set the real size first: Step 1, draw a line on the ruler.");
  if (!design) throw new Error("Add a design first (Step 3).");
  if (!p.place) throw new Error("Place the design first (Step 4).");
  const bb = maskBBox(mask, W, H);
  if (!bb) throw new Error("The outline is empty. Go to Step 2 and outline the object.");
  const dpi = Math.max(50, Math.min(1500, parseInt(p.export.dpi) || 300));
  const outW = Math.max(1, Math.round((bb.w * mmpp / MM_PER_IN) * dpi));
  const outH = Math.max(1, Math.round((bb.h * mmpp / MM_PER_IN) * dpi));
  if (outW * outH > 80e6 || outW > 16000 || outH > 16000) throw new Error(`That is too big at ${dpi} DPI (${outW} × ${outH} pixels). Lower the DPI.`);
  const k = outW / bb.w;
  const wMM = (outW / dpi) * MM_PER_IN, hMM = (outH / dpi) * MM_PER_IN;
  const ds = p.design_settings;

  onStep("Drawing the design at full size…");
  // mask at output resolution
  const mc = new OffscreenCanvas(outW, outH), mx = mc.getContext("2d");
  mx.imageSmoothingEnabled = true; mx.imageSmoothingQuality = "high";
  mx.fillStyle = "#000"; mx.fillRect(0, 0, outW, outH);
  mx.setTransform(k, 0, 0, k, -k * bb.x0, -k * bb.y0);
  mx.drawImage(maskToCanvas(mask, W, H), 0, 0);
  let mf = new Float32Array(outW * outH);
  { const d = mx.getImageData(0, 0, outW, outH).data; for (let i = 0, j = 0; i < mf.length; i++, j += 4) mf[i] = d[j] / 255; }
  if (k > 1.5) mf = gaussBlur(mf, outW, outH, Math.min(k * 0.5, 6));

  // design at output resolution
  const dc = new OffscreenCanvas(outW, outH), dx = dc.getContext("2d");
  dx.imageSmoothingEnabled = true; dx.imageSmoothingQuality = "high";
  dx.fillStyle = "#fff"; dx.fillRect(0, 0, outW, outH);
  dx.setTransform(k, 0, 0, k, -k * bb.x0, -k * bb.y0);
  const dW = design.naturalWidth, dH = design.naturalHeight;
  applyPlace(dx, p.place, dW, dH);
  drawDesign(dx, designGrayCanvas(design, ds.invert), dW, dH, ds.tile, p.place, W, H);
  const dd = dx.getImageData(0, 0, outW, outH).data;
  const T = ds.threshold;
  const engrave = new Uint8Array(outW * outH), inside = new Uint8Array(outW * outH);
  for (let i = 0, j = 0; i < engrave.length; i++, j += 4) {
    inside[i] = mf[i] > 0.5 ? 1 : 0;
    engrave[i] = inside[i] && dd[j] < T ? 1 : 0;
  }

  const base = safeName(p.name);
  onStep("Making the PNG…");
  const png = await encodePNG1bit(engrave, outW, outH, dpi);

  onStep("Tracing vectors (this can take a few seconds)…");
  await new Promise((r) => setTimeout(r, 30));
  const ts = Math.min(1, 5000 / Math.max(outW, outH));
  let eT = engrave, mT = inside, tw = outW, th = outH;
  if (ts < 1) { tw = Math.max(1, Math.round(outW * ts)); th = Math.max(1, Math.round(outH * ts)); eT = downsampleBin(engrave, outW, outH, tw, th); mT = downsampleBin(inside, outW, outH, tw, th); }
  const pxToMm = wMM / tw;
  const designD = Potrace.curvesToPath(Potrace.traceBitmap(eT, tw, th, { turdsize: 3, alphamax: 1, optcurve: true, opttolerance: 0.2, turnpolicy: "minority" }), pxToMm);
  const outlineD = Potrace.curvesToPath(Potrace.traceBitmap(mT, tw, th, { turdsize: 10, alphamax: 1, optcurve: true, opttolerance: 0.2, turnpolicy: "minority" }), pxToMm);
  const svgText =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${wMM.toFixed(3)}mm" height="${hMM.toFixed(3)}mm" viewBox="0 0 ${wMM.toFixed(3)} ${hMM.toFixed(3)}">\n` +
    `  <!-- Layer 1 (black): engraving design -->\n` +
    `  <g id="design"><path fill="#000000" stroke="none" fill-rule="evenodd" d="${designD}"/></g>\n` +
    `  <!-- Layer 2 (red): outline of the allowed area, for framing / alignment -->\n` +
    `  <g id="outline"><path fill="none" stroke="#FF0000" stroke-width="0.1" d="${outlineD}"/></g>\n` +
    `</svg>\n`;
  const svg = new Blob([svgText], { type: "image/svg+xml" });

  onStep("Making the mockup…");
  const mock = new OffscreenCanvas(W, H), kx = mock.getContext("2d");
  kx.drawImage(photo, 0, 0, W, H);
  // colored engraving clipped to the mask, at photo resolution
  const ov = new OffscreenCanvas(W, H), ox = ov.getContext("2d");
  ox.imageSmoothingEnabled = true;
  ox.fillStyle = "#fff"; ox.fillRect(0, 0, W, H);
  ox.save(); applyPlace(ox, p.place, dW, dH);
  drawDesign(ox, designGrayCanvas(design, ds.invert), dW, dH, ds.tile, p.place, W, H); ox.restore();
  const od = ox.getImageData(0, 0, W, H), [cr, cg, cb] = hexRgb(p.export.mockup_color);
  const base2 = kx.getImageData(0, 0, W, H);
  let a = new Float32Array(W * H);
  for (let i = 0, j = 0; i < a.length; i++, j += 4) a[i] = mask[i] && od.data[j] < T ? 1 : 0;
  a = gaussBlur(a, W, H, 0.6);
  for (let i = 0, j = 0; i < a.length; i++, j += 4) {
    const al = a[i] * 0.92, b = base2.data;
    b[j] = b[j] * (1 - al) + cr * al; b[j + 1] = b[j + 1] * (1 - al) + cg * al; b[j + 2] = b[j + 2] * (1 - al) + cb * al;
  }
  kx.putImageData(base2, 0, 0);
  const mockup = await mock.convertToBlob({ type: "image/jpeg", quality: 0.92 });

  const now = new Date();
  const txt =
    `Project: ${p.name}\nExported: ${now.toLocaleString()}\n\n` +
    `Final size (width x height):\n  ${wMM.toFixed(2)} mm x ${hMM.toFixed(2)} mm\n  ${(wMM / MM_PER_IN).toFixed(3)} in x ${(hMM / MM_PER_IN).toFixed(3)} in\n\n` +
    `PNG: ${outW} x ${outH} pixels at ${dpi} DPI\nScale used: ${mmpp.toFixed(5)} mm per photo pixel\n\n` +
    `Files:\n  ${base}_design.svg  -> vector. Black = design layer, red = outline layer.\n` +
    `  ${base}_design_${dpi}dpi.png  -> image engraving (1-bit, DPI saved in file).\n` +
    `  ${base}_mockup.jpg  -> preview for customers.\n` +
    `Both the SVG and PNG cover exactly the same area, so they line up in LightBurn.\n`;

  return {
    files: [
      { name: `${base}_design.svg`, blob: svg, label: "SVG (vector for LightBurn)" },
      { name: `${base}_design_${dpi}dpi.png`, blob: png, label: `PNG ${dpi} DPI (image engraving)` },
      { name: `${base}_mockup.jpg`, blob: mockup, label: "Mockup picture" },
      { name: `${base}_size.txt`, blob: new Blob([txt.replace(/\n/g, "\r\n")], { type: "text/plain" }), label: "Size info (text)" },
    ],
    zipName: `${base}_LightBurn_files.zip`,
    wMM, hMM, outW, outH, dpi,
  };
}
