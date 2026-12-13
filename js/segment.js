// Outlining: MobileSAM in the browser (ONNX Runtime Web), with OpenCV.js / simple fallbacks.
import { cleanMask, largestComponent, roughObjectMask, floodRegion, maskBBox, countOn } from "./imgproc.js";

const BASE = new URL("../", import.meta.url).href;
const MODEL_FILES = {
  enc: { url: BASE + "models/mobile_sam_image_encoder.onnx", size: 28157093 },
  dec: { url: BASE + "models/sam_mask_decoder_multi.onnx", size: 16496559 },
};
export const MODEL_CACHE = "les-models-v1";
const SAM_SIZE = 1024;

let encoder = null, decoder = null, loading = null, failed = null;
let embCache = { key: null, emb: null, scale: 1 };

export const status = () => (encoder ? "ai" : failed ? "basic" : loading ? "loading" : "idle");

async function fetchWithProgress(url, size, onBytes) {
  const cache = "caches" in self ? await caches.open(MODEL_CACHE) : null;
  if (cache) {
    const hit = await cache.match(url);
    if (hit) { const b = await hit.arrayBuffer(); onBytes(b.byteLength); return b; }
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
  const reader = resp.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length; onBytes(got);
  }
  const buf = new Uint8Array(got); let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  if (cache) await cache.put(url, new Response(buf.slice().buffer, { headers: { "Content-Type": "application/octet-stream" } }));
  return buf.buffer;
}

// Loads the AI model. onProgress(fraction 0..1, mbDone, mbTotal)
export function loadModel(onProgress = () => {}) {
  if (loading) return loading;
  loading = (async () => {
    try {
      if (!self.ort) throw new Error("ONNX Runtime not loaded");
      // testing switch: localStorage.setItem("les_force_basic", "1") pretends the AI model failed
      if (self.localStorage && localStorage.getItem("les_force_basic") === "1") throw new Error("basic mode forced for testing");
      ort.env.wasm.wasmPaths = BASE + "vendor/ort/";
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      const total = MODEL_FILES.enc.size + MODEL_FILES.dec.size;
      const got = { enc: 0, dec: 0 };
      const report = () => onProgress((got.enc + got.dec) / total, (got.enc + got.dec) / 1e6, total / 1e6);
      const [eb, db] = await Promise.all(["enc", "dec"].map((k) =>
        fetchWithProgress(MODEL_FILES[k].url, MODEL_FILES[k].size, (n) => { got[k] = n; report(); })));
      encoder = await ort.InferenceSession.create(eb, { executionProviders: ["wasm"] });
      decoder = await ort.InferenceSession.create(db, { executionProviders: ["wasm"] });
      onProgress(1, total / 1e6, total / 1e6);
      return true;
    } catch (e) {
      console.warn("AI model unavailable, using basic outlining:", e);
      failed = String(e.message || e);
      return false;
    }
  })();
  return loading;
}

async function embed(key, imgData) {
  if (embCache.key === key) return embCache;
  const { width: W, height: H } = imgData;
  const scale = SAM_SIZE / Math.max(W, H);
  const w = Math.round(W * scale), h = Math.round(H * scale);
  const src = new OffscreenCanvas(W, H); src.getContext("2d").putImageData(imgData, 0, 0);
  const c = new OffscreenCanvas(w, h), cx = c.getContext("2d");
  cx.imageSmoothingQuality = "high"; cx.drawImage(src, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data, f = new Float32Array(w * h * 3);
  for (let i = 0, j = 0; i < d.length; i += 4) { f[j++] = d[i]; f[j++] = d[i + 1]; f[j++] = d[i + 2]; }
  const out = await encoder.run({ input_image: new ort.Tensor("float32", f, [h, w, 3]) });
  embCache = { key, emb: out.image_embeddings, scale };
  return embCache;
}

// points: [[x,y,label]] with labels 1 include / 0 exclude / 2,3 box corners
async function predict(key, imgData, points) {
  const { emb, scale } = await embed(key, imgData);
  const pts = points.slice();
  if (!pts.some((p) => p[2] === 2)) pts.push([0, 0, -1]);
  const coords = new Float32Array(pts.length * 2), labels = new Float32Array(pts.length);
  pts.forEach((p, i) => { coords[2 * i] = p[0] * scale; coords[2 * i + 1] = p[1] * scale; labels[i] = p[2]; });
  const { width: W, height: H } = imgData;
  const out = await decoder.run({
    image_embeddings: emb,
    point_coords: new ort.Tensor("float32", coords, [1, pts.length, 2]),
    point_labels: new ort.Tensor("float32", labels, [1, pts.length]),
    mask_input: new ort.Tensor("float32", new Float32Array(256 * 256), [1, 1, 256, 256]),
    has_mask_input: new ort.Tensor("float32", new Float32Array([0]), [1]),
    orig_im_size: new ort.Tensor("float32", new Float32Array([H, W]), [2]),
  });
  const n = out.masks.dims[1], per = W * H, data = out.masks.data, masks = [];
  for (let k = 0; k < n; k++) {
    const m = new Uint8Array(per); let a = 0;
    for (let i = 0; i < per; i++) if (data[k * per + i] > 0) { m[i] = 255; a++; }
    masks.push({ m, area: a, score: out.iou_predictions.data[k] });
  }
  return masks;
}

// ---------------------------------------------------------------- OpenCV.js fallback
let cvPromise = null;
export function loadOpenCV() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = BASE + "vendor/opencv/opencv.js"; s.async = true;
    s.onerror = () => reject(new Error("OpenCV failed to load"));
    s.onload = async () => {
      try {
        let mod = self.cv;
        if (mod instanceof Promise) mod = await mod;
        else if (!mod.Mat) await new Promise((r) => (mod.onRuntimeInitialized = r));
        // NOTE: the OpenCV module has its own .then(); handing it to resolve() directly makes the
        // browser chase it forever (page freezes). Wrap it in a plain object instead.
        resolve({ cv: mod });
      } catch (e) { reject(e); }
    };
    document.head.appendChild(s);
  });
  return cvPromise;
}

async function grabCut(imgData, rough, points) {
  const { cv } = await loadOpenCV();
  const { width: W, height: H } = imgData;
  const s = Math.min(1, 640 / Math.max(W, H)), w = Math.round(W * s), h = Math.round(H * s);
  const src = new OffscreenCanvas(W, H); src.getContext("2d").putImageData(imgData, 0, 0);
  const c = new OffscreenCanvas(w, h), cx = c.getContext("2d"); cx.drawImage(src, 0, 0, w, h);
  const small = cx.getImageData(0, 0, w, h);
  const rgba = cv.matFromImageData(small), rgb = new cv.Mat();
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  const mask = new cv.Mat(), bgd = new cv.Mat(), fgd = new cv.Mat();
  let bb = rough && maskBBox(rough, W, H);
  const pad = 0.03 * Math.max(W, H);
  const rx = bb ? Math.max(1, (bb.x0 - pad) * s) : w * 0.03, ry = bb ? Math.max(1, (bb.y0 - pad) * s) : h * 0.03;
  const rw = bb ? Math.min(w - rx - 1, (bb.w + 2 * pad) * s) : w * 0.94, rh = bb ? Math.min(h - ry - 1, (bb.h + 2 * pad) * s) : h * 0.94;
  cv.grabCut(rgb, mask, new cv.Rect(Math.round(rx), Math.round(ry), Math.round(rw), Math.round(rh)), bgd, fgd, 5, cv.GC_INIT_WITH_RECT);
  if (points.length) {
    const r = Math.max(3, Math.round(Math.min(w, h) * 0.015));
    for (const [x, y, lb] of points)
      cv.circle(mask, new cv.Point(Math.round(x * s), Math.round(y * s)), r, new cv.Scalar(lb === 1 ? cv.GC_FGD : cv.GC_BGD), -1);
    cv.grabCut(rgb, mask, new cv.Rect(0, 0, 1, 1), bgd, fgd, 4, cv.GC_INIT_WITH_MASK);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) { const v = mask.data[i]; out[i] = v === 1 || v === 3 ? 255 : 0; }
  [rgba, rgb, mask, bgd, fgd].forEach((m) => m.delete());
  const big = new OffscreenCanvas(w, h), bx = big.getContext("2d"); const id = bx.createImageData(w, h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) { id.data[j] = id.data[j + 1] = id.data[j + 2] = out[i]; id.data[j + 3] = 255; }
  bx.putImageData(id, 0, 0);
  const full = new OffscreenCanvas(W, H), fx = full.getContext("2d"); fx.drawImage(big, 0, 0, W, H);
  const px = fx.getImageData(0, 0, W, H).data, res = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < res.length; i++, j += 4) res[i] = px[j] > 127 ? 255 : 0;
  return res;
}

// ---------------------------------------------------------------- public API

// Outline the main object. points: [[x,y,label]] (1 = include, 0 = exclude)
export async function autoOutline(key, imgData, points = []) {
  const { width: W, height: H } = imgData;
  const hasPlus = points.some((p) => p[2] === 1);
  const rough = roughObjectMask(imgData);
  let m;
  if (encoder) {
    let bb = maskBBox(rough, W, H);
    let box;
    if (!bb || bb.w * bb.h < 0.01 * W * H) box = [W * 0.05, H * 0.05, W * 0.95, H * 0.95];
    else { const p = 0.02 * Math.max(W, H); box = [Math.max(0, bb.x0 - p), Math.max(0, bb.y0 - p), Math.min(W - 1, bb.x1 + p), Math.min(H - 1, bb.y1 + p)]; }
    if (hasPlus) { // grow the box to include every + dot
      for (const [x, y, lb] of points) if (lb === 1) { box[0] = Math.min(box[0], x - 10); box[1] = Math.min(box[1], y - 10); box[2] = Math.max(box[2], x + 10); box[3] = Math.max(box[3], y + 10); }
    }
    const masks = await predict(key, imgData, [...points, [box[0], box[1], 2], [box[2], box[3], 3]]);
    let best = masks[0];
    for (const c of masks) if (c.score > best.score) best = c;
    m = best.m;
    if (best.area < 0.25 * countOn(rough)) m = rough;
  } else {
    try { m = await grabCut(imgData, rough, points); }
    catch (e) { console.warn("GrabCut unavailable:", e); m = rough; }
  }
  m = cleanMask(m, W, H);
  if (!hasPlus) m = largestComponent(m, W, H);
  return m;
}

// The region under a tap (a pin, a hole, a logo...)
export async function regionAt(key, imgData, x, y, size = "medium") {
  const { width: W, height: H } = imgData;
  if (!encoder) return floodRegion(imgData, x, y, size);
  const masks = await predict(key, imgData, [[x, y, 1]]);
  let cand = masks.slice(1).filter((c) => c.score > 0.5 && c.area > 0);
  if (!cand.length) cand = masks.slice(1).filter((c) => c.area > 0);
  if (!cand.length) cand = [masks[0]];
  cand.sort((a, b) => a.area - b.area);
  const pick = { small: 0, medium: Math.floor(cand.length / 2), large: cand.length - 1 }[size] ?? 0;
  return cleanMask(cand[pick].m, W, H, { speckFrac: 0, holeFrac: 0.0005, smooth: 1 });
}
