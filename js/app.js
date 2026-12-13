/* Laser Engrave Studio (web version): everything runs in the browser. */
import * as seg from "./segment.js";
import { cleanMask, maskBBox, countOn } from "./imgproc.js";
import { exportProject, makeZip, applyPlace, drawDesign, safeName } from "./exporter.js";
import * as store from "./store.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const PHOTO_MAX = 1600, DESIGN_MAX = 4000;

// ------------------------------------------------------------------ state
const S = {
  p: null,                                // project record (saved to IndexedDB)
  step: "photo",
  photo: null, W: 0, H: 0, photoData: null, photoKey: "",
  mask: null, maskImg: null, maskCanvas: null,
  undo: [], redo: [],
  design: null, dW: 0, dH: 0, bwCanvas: null, colCanvas: null,
  comp: null,
  view: { s: 1, tx: 0, ty: 0 },
  tool: "remove", tapSize: "medium", pan: false,
  calLine: null, bboxCache: undefined, lastExport: null,
};
window.__S = S; // handy for troubleshooting from the browser console
const canvas = $("#stage"), ctx = canvas.getContext("2d");

// ------------------------------------------------------------------ helpers
function toast(msg, err = false, ms = 2800) {
  const t = $("#toast"); t.textContent = msg; t.className = "show" + (err ? " err" : "");
  clearTimeout(t._h); t._h = setTimeout(() => (t.className = ""), ms);
}
const paint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 20)));
async function busy(on, text = "Working…") {
  $("#busy").classList.toggle("hidden", !on); $("#busyText").textContent = text;
  if (on) await paint();   // let the spinner show before heavy work starts
}
const loadImage = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const blobImage = async (b) => { const u = URL.createObjectURL(b); try { return await loadImage(u); } finally { URL.revokeObjectURL(u); } };
const mmpp = () => S.p?.calib?.mm_per_px || null;
const fmt = (v, d = 2) => (Math.round(v * 10 ** d) / 10 ** d).toString();
function download(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
function friendlyImageError(file) {
  const n = (file.name || "").toLowerCase();
  if (n.endsWith(".heic") || n.endsWith(".heif") || file.type.includes("heic"))
    return "This is an iPhone HEIC photo, which this browser can't open. Re-save it as JPG (or set the iPhone camera to 'Most Compatible') and try again.";
  return "That file couldn't be opened as a picture. Please use a JPG or PNG.";
}

// ------------------------------------------------------------------ AI model loading (with progress bar)
function startModel() {
  const bar = $("#modelBar");
  let shown = false;
  const t = setTimeout(() => { if (seg.status() === "loading") { bar.classList.remove("hidden"); shown = true; } }, 400);
  return seg.loadModel((f, done, total) => {
    $("#modelFill").style.width = Math.round(f * 100) + "%";
    $("#modelText").textContent = f < 1
      ? `Getting the auto-outline tool ready (first time only): ${done.toFixed(0)} of ${total.toFixed(0)} MB`
      : "Auto-outline tool ready ✓";
  }).then((ok) => {
    clearTimeout(t);
    if (!ok) {
      bar.classList.remove("hidden");
      $("#modelText").textContent = "The AI outline tool couldn't load, so a simpler outline method will be used. You can fix it by hand in Step 2.";
      $("#modelFill").style.width = "0";
      setTimeout(() => bar.classList.add("hidden"), 9000);
    } else if (shown) setTimeout(() => bar.classList.add("hidden"), 1500);
    $("#engineInfo").textContent = "Outline engine: " + (ok ? "AI (MobileSAM)" : "basic (OpenCV)");
    // make the backup tool available offline too
    const idle = self.requestIdleCallback || ((f) => setTimeout(f, 3000));
    idle(() => { if ("caches" in self) caches.open("les-runtime-v1").then((c) => c.add("vendor/opencv/opencv.js")).catch(() => {}); });
    return ok;
  });
}

// ------------------------------------------------------------------ saving (automatic + project file)
let saveTimer = null;
function save() {
  if (!S.p) return;
  $("#saveState").textContent = "saving…";
  clearTimeout(saveTimer); saveTimer = setTimeout(flushSave, 700);
}
async function flushSave() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!S.p) return;
  S.p.mask = S.mask; S.p.updated = Date.now();
  try { await store.putProject(S.p); $("#saveState").textContent = "saved ✓"; }
  catch (e) { $("#saveState").textContent = "not saved!"; toast("Couldn't save in the browser: " + e.message, true); }
}
window.addEventListener("pagehide", () => { if (saveTimer) flushSave(); });
document.addEventListener("visibilitychange", () => { if (document.hidden && saveTimer) flushSave(); });

$("#btnSaveFile").onclick = async () => {
  if (!S.p) return;
  await flushSave();
  await busy(true, "Preparing project file…");
  try { download(await store.projectToFile(S.p), `${safeName(S.p.name)}.laserproj`); toast("Project file downloaded ✓"); }
  catch (e) { toast(e.message, true); } finally { busy(false); }
};

// ------------------------------------------------------------------ start screen
async function showHome() {
  if (saveTimer) await flushSave();
  S.p = null;
  $("#home").classList.remove("hidden"); $("#editor").classList.add("hidden");
  $("#btnSaveFile").classList.add("hidden");
  $("#projName").textContent = ""; $("#saveState").textContent = "";
  history.replaceState(null, "", location.pathname);
  const list = await store.listProjects().catch(() => []);
  const box = $("#projList"); box.innerHTML = "";
  if (!list.length) box.innerHTML = '<p class="muted">No projects yet. Type a name above and press <b>New project</b>.</p>';
  for (const p of list) {
    const row = document.createElement("div"); row.className = "proj";
    row.innerHTML = `<img alt=""><div class="nm"><b></b><div class="small muted"></div></div>
      <button class="open">Open</button><button class="ghost danger del" title="Delete">🗑</button>`;
    if (p.thumb) row.querySelector("img").src = p.thumb;
    row.querySelector("b").textContent = p.name;
    row.querySelector(".small").textContent = new Date(p.updated).toLocaleString();
    row.querySelector(".nm").onclick = row.querySelector(".open").onclick = () => openProject(p.id);
    row.querySelector(".del").onclick = async () => {
      if (!confirm(`Delete "${p.name}" from this device? This can't be undone (unless you saved a project file).`)) return;
      await store.deleteProject(p.id); showHome();
    };
    box.appendChild(row);
  }
}
function blankProject(name) {
  return {
    id: store.newId(), name, created: Date.now(), updated: Date.now(),
    calib: null, design_settings: { threshold: 128, invert: false, tile: false }, place: null,
    export: { dpi: 300, mockup_color: "#ebebeb" }, outline_points: [],
    W: 0, H: 0, photo: null, design: null, mask: null, thumb: null,
  };
}
$("#newForm").onsubmit = async (e) => {
  e.preventDefault();
  const p = blankProject($("#newName").value.trim() || "Untitled");
  await store.putProject(p); $("#newName").value = ""; openProject(p.id);
};
$("#openFile").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  await busy(true, "Opening project file…");
  try { const p = await store.fileToProject(f); await store.putProject(p); await openProject(p.id); toast("Project opened ✓"); }
  catch (err) { toast(err.message, true, 5000); } finally { busy(false); }
};
$("#btnHome").onclick = showHome;

async function openProject(id) {
  await busy(true, "Opening…");
  try {
    const p = await store.getProject(id);
    if (!p) throw new Error("Project not found");
    S.p = p; S.undo = []; S.redo = []; S.calLine = null; S.lastExport = null;
    S.photo = null; S.mask = null; S.design = null; S.comp = null; S.bwCanvas = null; S.colCanvas = null;
    history.replaceState(null, "", "?p=" + id);
    $("#home").classList.add("hidden"); $("#editor").classList.remove("hidden"); $("#btnSaveFile").classList.remove("hidden");
    $("#projName").textContent = p.name; $("#saveState").textContent = "";
    if (p.photo) await loadPhoto(p.mask);
    if (p.design) await loadDesign();
    if (p.calib && p.calib.mode === "line") S.calLine = { p1: p.calib.p1, p2: p.calib.p2 };
    syncControls(); resize();
    setStep(!p.photo ? "photo" : !p.calib ? "photo" : !p.design ? "outline" : "place");
    fitView();
  } catch (e) { toast(e.message, true); showHome(); }
  finally { busy(false); }
}

async function loadPhoto(mask) {
  S.photo = await blobImage(S.p.photo);
  S.W = S.photo.naturalWidth; S.H = S.photo.naturalHeight;
  const c = new OffscreenCanvas(S.W, S.H), cx = c.getContext("2d"); cx.drawImage(S.photo, 0, 0);
  S.photoData = cx.getImageData(0, 0, S.W, S.H);
  S.photoKey = S.p.id + ":" + S.p.photo.size + ":" + S.W;
  S.mask = mask && mask.length === S.W * S.H ? mask : new Uint8Array(S.W * S.H);
  S.maskCanvas = document.createElement("canvas"); S.maskCanvas.width = S.W; S.maskCanvas.height = S.H;
  S.maskImg = S.maskCanvas.getContext("2d").createImageData(S.W, S.H);
  S.comp = document.createElement("canvas"); S.comp.width = S.W; S.comp.height = S.H;
  $("#measureBox").classList.remove("hidden");
  refreshMask();
}
function refreshMask(x0 = 0, y0 = 0, x1 = S.W, y1 = S.H) {
  if (!S.mask) return;
  x0 = Math.max(0, x0 | 0); y0 = Math.max(0, y0 | 0); x1 = Math.min(S.W, Math.ceil(x1)); y1 = Math.min(S.H, Math.ceil(y1));
  if (x1 <= x0 || y1 <= y0) return;
  const d = S.maskImg.data;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * S.W + x, j = i * 4;
    if (S.mask[i]) { d[j] = 40; d[j + 1] = 160; d[j + 2] = 255; d[j + 3] = 255; } else d[j + 3] = 0;
  }
  S.maskCanvas.getContext("2d").putImageData(S.maskImg, 0, 0, x0, y0, x1 - x0, y1 - y0);
  S.bboxCache = undefined;
  if (S.step === "place" || S.step === "export") rebuildComposite();
  redraw();
}
function bbox() { if (S.bboxCache === undefined) S.bboxCache = S.mask ? maskBBox(S.mask, S.W, S.H) : null; return S.bboxCache; }
function pushUndo() { S.undo.push(S.mask.slice()); if (S.undo.length > 20) S.undo.shift(); S.redo = []; }
function maskChanged() { refreshMask(); save(); }

// ------------------------------------------------------------------ design preview
async function loadDesign() {
  S.design = await blobImage(S.p.design);
  S.dW = S.design.naturalWidth; S.dH = S.design.naturalHeight;
  rebuildDesign();
}
function hexRgb(h) { h = (h || "#ebebeb").replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
function rebuildDesign() {
  if (!S.design) return;
  const ds = S.p.design_settings;
  const f = Math.min(1, 1600 / Math.max(S.dW, S.dH));
  const w = Math.max(1, Math.round(S.dW * f)), h = Math.max(1, Math.round(S.dH * f));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const cx = c.getContext("2d"); cx.fillStyle = "#fff"; cx.fillRect(0, 0, w, h); cx.drawImage(S.design, 0, 0, w, h);
  const src = cx.getImageData(0, 0, w, h), bw = cx.createImageData(w, h), col = cx.createImageData(w, h);
  const [cr, cg, cb] = hexRgb(S.p.export.mockup_color), T = ds.threshold, inv = ds.invert;
  for (let j = 0; j < src.data.length; j += 4) {
    let g = Math.round(0.299 * src.data[j] + 0.587 * src.data[j + 1] + 0.114 * src.data[j + 2]);
    if (inv) g = 255 - g;
    const on = g < T, v = on ? 0 : 255;
    bw.data[j] = bw.data[j + 1] = bw.data[j + 2] = v; bw.data[j + 3] = 255;
    col.data[j] = cr; col.data[j + 1] = cg; col.data[j + 2] = cb; col.data[j + 3] = on ? 235 : 0;
  }
  cx.putImageData(bw, 0, 0); S.bwCanvas = c;
  S.colCanvas = document.createElement("canvas"); S.colCanvas.width = w; S.colCanvas.height = h;
  S.colCanvas.getContext("2d").putImageData(col, 0, 0);
  rebuildComposite(); redraw();
}
function fitScale() { const bb = bbox() || { w: S.W, h: S.H }; return S.dW ? Math.max(bb.w / S.dW, bb.h / S.dH) : 1; }
function defaultPlace() {
  const b = bbox() || { x0: 0, y0: 0, w: S.W, h: S.H };
  return { cx: b.x0 + b.w / 2, cy: b.y0 + b.h / 2, scale: fitScale(), rotation: 0 };
}
function rebuildComposite() {
  if (!S.comp || !S.colCanvas || !S.p.place) return;
  const cc = S.comp.getContext("2d");
  cc.setTransform(1, 0, 0, 1, 0, 0); cc.globalCompositeOperation = "source-over"; cc.clearRect(0, 0, S.W, S.H);
  applyPlace(cc, S.p.place, S.dW, S.dH);
  drawDesign(cc, S.colCanvas, S.dW, S.dH, S.p.design_settings.tile, S.p.place, S.W, S.H);
  cc.setTransform(1, 0, 0, 1, 0, 0);
  cc.globalCompositeOperation = "destination-in"; cc.drawImage(S.maskCanvas, 0, 0);
  cc.globalCompositeOperation = "source-over";
}

// ------------------------------------------------------------------ view / drawing
let dpr = 1, cssW = 0, cssH = 0, rafPending = false;
function resize() {
  const r = $("#stageWrap").getBoundingClientRect();
  dpr = window.devicePixelRatio || 1; cssW = r.width; cssH = r.height;
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  redraw();
}
new ResizeObserver(() => { const had = cssW; resize(); if (!had) fitView(); }).observe($("#stageWrap"));
function contentSize() {
  if (S.step === "design") return S.bwCanvas ? [S.dW, S.dH] : null;
  return S.photo ? [S.W, S.H] : null;
}
function fitView() {
  const sz = contentSize(); if (!sz || !cssW) return;
  const s = Math.min(cssW / sz[0], cssH / sz[1]) * 0.94;
  S.view = { s, tx: (cssW - sz[0] * s) / 2, ty: (cssH - sz[1] * s) / 2 }; redraw();
}
function zoomAt(f, sx, sy) {
  const v = S.view, ns = Math.min(40, Math.max(0.02, v.s * f));
  v.tx = sx - ((sx - v.tx) * ns) / v.s; v.ty = sy - ((sy - v.ty) * ns) / v.s; v.s = ns; redraw();
}
const toPhoto = (sx, sy) => [(sx - S.view.tx) / S.view.s, (sy - S.view.ty) / S.view.s];
const toScreen = (x, y) => [x * S.view.s + S.view.tx, y * S.view.s + S.view.ty];
window.__toScreen = toScreen;
function redraw() { if (!rafPending) { rafPending = true; requestAnimationFrame(draw); } }
function hint(t) { if ($("#stageHint").textContent !== t) $("#stageHint").textContent = t; }

function draw() {
  rafPending = false;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
  const v = S.view, st = S.step;
  ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.tx, dpr * v.ty);
  ctx.imageSmoothingEnabled = v.s < 2;
  if (st === "design") {
    if (S.bwCanvas) ctx.drawImage(S.bwCanvas, 0, 0, S.dW, S.dH);
    hint(S.bwCanvas ? "Black areas will be engraved." : "Choose a design image →");
    return;
  }
  if (!S.photo) { hint(st === "photo" ? "Choose a photo of the object to start." : "Add the object photo in Step 1 first."); return; }
  ctx.drawImage(S.photo, 0, 0);
  if (st === "outline") { ctx.globalAlpha = 0.42; ctx.drawImage(S.maskCanvas, 0, 0); ctx.globalAlpha = 1; }
  else if (st === "photo") { ctx.globalAlpha = 0.2; ctx.drawImage(S.maskCanvas, 0, 0); ctx.globalAlpha = 1; }
  else if (st === "place" || st === "export") {
    if (S.comp && S.p.place) ctx.drawImage(S.comp, 0, 0);
    if (st === "place") { ctx.globalAlpha = 0.12; ctx.drawImage(S.maskCanvas, 0, 0); ctx.globalAlpha = 1; }
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (st === "outline") {
    for (const [x, y, lb] of S.p.outline_points || []) {
      const [sx, sy] = toScreen(x, y);
      ctx.beginPath(); ctx.arc(sx, sy, 10, 0, 7); ctx.fillStyle = lb ? "#22c55e" : "#ef4444"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.font = "bold 15px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(lb ? "+" : "−", sx, sy + 1);
    }
    if (cursor && (S.tool === "paint" || S.tool === "erase") && !S.pan) {
      ctx.beginPath(); ctx.arc(cursor[0], cursor[1], +$("#brushSize").value / 2, 0, 7);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke(); ctx.strokeStyle = "#000"; ctx.lineWidth = 0.5; ctx.stroke();
    }
    hint("Zoom: two fingers or mouse wheel. Move the view: ✋ button (or hold space and drag).");
  }
  if (st === "photo") {
    if (S.calLine) {
      const a = toScreen(...S.calLine.p1), b = toScreen(...S.calLine.p2);
      ctx.lineWidth = 3.5; ctx.strokeStyle = "#000"; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
      ctx.lineWidth = 2; ctx.strokeStyle = "#ffdd00"; ctx.stroke();
      for (const p of [a, b]) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 12, 0, 7); ctx.strokeStyle = "#ffdd00"; ctx.lineWidth = 2.5; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(p[0] - 6, p[1]); ctx.lineTo(p[0] + 6, p[1]); ctx.moveTo(p[0], p[1] - 6); ctx.lineTo(p[0], p[1] + 6); ctx.stroke();
      }
      const len = Math.hypot(S.calLine.p2[0] - S.calLine.p1[0], S.calLine.p2[1] - S.calLine.p1[1]);
      let label = mmpp() ? `${fmt(len * mmpp(), 1)} mm / ${fmt((len * mmpp()) / 25.4, 3)} in` : "now type its real length →";
      ctx.font = "bold 15px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      ctx.lineWidth = 4; ctx.strokeStyle = "#000"; ctx.strokeText(label, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 14);
      ctx.fillStyle = "#ffdd00"; ctx.fillText(label, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 14);
    }
    hint("Drag a line along the ruler. Drag the circles to adjust. Zoom in for accuracy.");
  }
  if (st === "place") hint(S.design ? "Drag to move the design." : "Add a design in Step 3 first.");
  if (st === "export") hint("Mockup preview");
}

// ------------------------------------------------------------------ pointer input
const pointers = new Map();
let gesture = null, cursor = null, stroke = null, spaceDown = false;
const cssPos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  const pos = cssPos(e); pointers.set(e.pointerId, pos);
  if (pointers.size === 2) {
    if (gesture && gesture.type === "tool") toolCancel();
    const [a, b] = [...pointers.values()];
    gesture = { type: "pinch", d: Math.hypot(a[0] - b[0], a[1] - b[1]), c: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
    return;
  }
  if (pointers.size > 2) return;
  if (S.pan || e.button === 1 || e.button === 2 || spaceDown) { gesture = { type: "pan", last: pos }; return; }
  gesture = { type: "tool", start: pos, moved: false };
  toolDown(pos);
});
canvas.addEventListener("pointermove", (e) => {
  const pos = cssPos(e);
  cursor = e.pointerType === "mouse" ? pos : gesture?.type === "tool" ? pos : null;
  if (!pointers.has(e.pointerId)) { if (S.step === "outline") redraw(); return; }
  pointers.set(e.pointerId, pos);
  if (!gesture) return;
  if (gesture.type === "pinch" && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]), c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    S.view.tx += c[0] - gesture.c[0]; S.view.ty += c[1] - gesture.c[1];
    zoomAt(d / gesture.d, c[0], c[1]); gesture.d = d; gesture.c = c;
  } else if (gesture.type === "pan") {
    S.view.tx += pos[0] - gesture.last[0]; S.view.ty += pos[1] - gesture.last[1]; gesture.last = pos; redraw();
  } else if (gesture.type === "tool") {
    if (Math.hypot(pos[0] - gesture.start[0], pos[1] - gesture.start[1]) > 6) gesture.moved = true;
    toolMove(pos);
  }
});
function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (e.pointerType !== "mouse") cursor = null;
  if (!gesture) return;
  if (gesture.type === "tool") { if (e.type === "pointerup") toolUp(cssPos(e), gesture.moved); else toolCancel(); }
  if (pointers.size === 0) gesture = null; else if (gesture.type === "pinch") gesture = { type: "done" };
  redraw();
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("pointerleave", () => { cursor = null; redraw(); });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("wheel", (e) => {
  e.preventDefault(); const [sx, sy] = cssPos(e);
  zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), sx, sy);
}, { passive: false });
window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.code === "Space") { spaceDown = true; e.preventDefault(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") { e.preventDefault(); doRedo(); }
});
window.addEventListener("keyup", (e) => { if (e.code === "Space") spaceDown = false; });
$("#zIn").onclick = () => zoomAt(1.4, cssW / 2, cssH / 2);
$("#zOut").onclick = () => zoomAt(1 / 1.4, cssW / 2, cssH / 2);
$("#zFit").onclick = fitView;
$("#panBtn").onclick = () => { S.pan = !S.pan; $("#panBtn").classList.toggle("on", S.pan); };

// ------------------------------------------------------------------ tools
function toolDown(pos) {
  const st = S.step;
  if (!S.photo) return;
  if (st === "outline" && (S.tool === "paint" || S.tool === "erase")) {
    pushUndo(); stroke = { last: toPhoto(...pos), value: S.tool === "paint" ? 255 : 0 };
    paintAt(stroke.last, stroke.last);
  } else if (st === "photo") {
    const p = toPhoto(...pos); let grab = null;
    if (S.calLine) for (const k of ["p1", "p2"]) { const s = toScreen(...S.calLine[k]); if (Math.hypot(s[0] - pos[0], s[1] - pos[1]) < 26) grab = k; }
    if (grab) stroke = { handle: grab, off: [S.calLine[grab][0] - p[0], S.calLine[grab][1] - p[1]] };
    else { S.calLine = { p1: p, p2: p.slice() }; stroke = { handle: "p2", off: [0, 0], fresh: true }; }
  } else if (st === "place" && S.p.place) stroke = { start: toPhoto(...pos), cx: S.p.place.cx, cy: S.p.place.cy };
}
function toolMove(pos) {
  if (!stroke) { redraw(); return; }
  const p = toPhoto(...pos);
  if (S.step === "outline" && stroke.value !== undefined) { paintAt(stroke.last, p); stroke.last = p; }
  else if (S.step === "photo") { S.calLine[stroke.handle] = [p[0] + stroke.off[0], p[1] + stroke.off[1]]; redraw(); }
  else if (S.step === "place") {
    S.p.place.cx = stroke.cx + p[0] - stroke.start[0]; S.p.place.cy = stroke.cy + p[1] - stroke.start[1];
    rebuildComposite(); redraw();
  }
}
function toolUp(pos, moved) {
  const st = S.step;
  if (st === "outline") {
    if (stroke && stroke.value !== undefined) { stroke = null; save(); return; }
    stroke = null;
    if (moved) return;
    const p = toPhoto(...pos);
    if (p[0] < 0 || p[1] < 0 || p[0] >= S.W || p[1] >= S.H) return;
    if (S.tool === "dotIn" || S.tool === "dotOut") addDot(p, S.tool === "dotIn" ? 1 : 0);
    else if (S.tool === "remove" || S.tool === "add") tapRegion(p, S.tool === "add");
  } else if (st === "photo") {
    if (stroke?.fresh && !moved) S.calLine = null;
    stroke = null; redraw();
    if (S.calLine) setTimeout(() => $("#calLen").focus({ preventScroll: true }), 0);
  } else if (st === "place") { stroke = null; save(); }
  stroke = null;
}
function toolCancel() {
  if (stroke && stroke.value !== undefined && S.undo.length) { S.mask = S.undo.pop(); refreshMask(); }
  if (stroke && S.step === "place") { S.p.place.cx = stroke.cx; S.p.place.cy = stroke.cy; rebuildComposite(); }
  stroke = null;
}
function paintAt(a, b) {
  const r = +$("#brushSize").value / 2 / S.view.s, v = stroke.value;
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.max(1, r / 3)));
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (let i = 0; i <= steps; i++) {
    const cx = a[0] + ((b[0] - a[0]) * i) / steps, cy = a[1] + ((b[1] - a[1]) * i) / steps;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(S.W - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(S.H - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++)
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) S.mask[y * S.W + x] = v;
    minx = Math.min(minx, x0); miny = Math.min(miny, y0); maxx = Math.max(maxx, x1 + 1); maxy = Math.max(maxy, y1 + 1);
  }
  refreshMask(minx, miny, maxx, maxy);
}
async function ensureModel() {
  if (seg.status() === "loading") await busy(true, "Waiting for the auto-outline tool to finish downloading…");
  await seg.loadModel();
}
async function runOutline() {
  await ensureModel();
  await busy(true, "Finding the outline… (first time on a photo takes a few seconds)");
  try {
    const m = await seg.autoOutline(S.photoKey, S.photoData, S.p.outline_points || []);
    pushUndo(); S.mask = m; maskChanged();
  } catch (e) { console.error(e); toast("Outline failed: " + e.message, true, 5000); }
  finally { busy(false); }
}
function addDot(p, label) { S.p.outline_points = [...(S.p.outline_points || []), [Math.round(p[0]), Math.round(p[1]), label]]; save(); runOutline(); }
async function tapRegion(p, add) {
  await ensureModel();
  await busy(true, add ? "Adding that part…" : "Removing that part…");
  try {
    const reg = await seg.regionAt(S.photoKey, S.photoData, p[0], p[1], S.tapSize);
    if (!add) {
      let hit = 0, total = 0;
      for (let i = 0; i < reg.length; i++) if (S.mask[i]) { total++; if (reg[i]) hit++; }
      if (total && hit > 0.4 * total) {
        await busy(false);
        if (!confirm("That tap grabbed most of the object. It probably landed just beside the small part.\n\nTip: zoom in, tap right on the part, or set 'Tap grabs' to Small.\n\nRemove it anyway?")) return;
      }
    }
    pushUndo();
    for (let i = 0; i < reg.length; i++) if (reg[i]) S.mask[i] = add ? 255 : 0;
    maskChanged();
  } catch (e) { console.error(e); toast(e.message, true); }
  finally { busy(false); }
}
function doUndo() { if (S.step !== "outline" || !S.undo.length) return; S.redo.push(S.mask); S.mask = S.undo.pop(); maskChanged(); }
function doRedo() { if (S.step !== "outline" || !S.redo.length) return; S.undo.push(S.mask); S.mask = S.redo.pop(); maskChanged(); }

// ------------------------------------------------------------------ steps
const toolHints = {
  remove: "Tap a part that must stay bare (a hole, pin, stamped text, logo). Zoom in for small parts.",
  add: "Tap an area to add it back.",
  erase: "Paint with your finger or mouse to remove area (good for edges and lettering).",
  paint: "Paint to add area.",
  dotIn: "Tap on the object where the outline missed it. The outline is recalculated.",
  dotOut: "Tap on background that was included by mistake. The outline is recalculated.",
};
function setTool(t) {
  S.tool = t;
  $$("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
  $("#toolHelp").textContent = toolHints[t];
  $("#brushRow").classList.toggle("hidden", !(t === "paint" || t === "erase"));
  $("#tapSizeRow").classList.toggle("hidden", !(t === "remove" || t === "add"));
  if (S.pan) $("#panBtn").click();
}
$$("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
$$("#tapSize button").forEach((b) => (b.onclick = () => { S.tapSize = b.dataset.v; $$("#tapSize button").forEach((x) => x.classList.toggle("on", x === b)); }));
$("#brushSize").oninput = () => { $("#brushVal").textContent = $("#brushSize").value + "px"; };
$("#btnAuto").onclick = () => { if (!S.photo) return toast("Add a photo first", true); runOutline(); };
$("#btnUndo").onclick = doUndo; $("#btnRedo").onclick = doRedo;
$("#btnClearDots").onclick = () => { S.p.outline_points = []; save(); redraw(); toast("Dots cleared"); };
$("#btnInvertMask").onclick = () => { pushUndo(); S.mask = S.mask.map((v) => 255 - v); maskChanged(); };
$("#btnClearMask").onclick = () => { pushUndo(); S.mask = new Uint8Array(S.W * S.H); maskChanged(); };
$("#btnClean").onclick = async () => {
  await busy(true, "Smoothing…");
  try { const m = cleanMask(S.mask, S.W, S.H, { smooth: 2 }); pushUndo(); S.mask = m; maskChanged(); }
  finally { busy(false); }
};

function setStep(step) {
  const prev = S.step; S.step = step;
  $$("#steps button").forEach((b) => b.classList.toggle("on", b.dataset.step === step));
  $$(".step").forEach((d) => d.classList.toggle("on", d.dataset.step === step));
  if ((step === "place" || step === "export") && S.design && S.photo) {
    if (!S.p.place) { S.p.place = defaultPlace(); save(); }
    rebuildComposite(); syncPlaceControls();
  }
  if (step === "photo") updateCalInfo();
  if (step === "export") updateSizePreview();
  if ((prev === "design") !== (step === "design")) fitView();
  $("#panel").scrollTop = 0;
  redraw();
}
$$("#steps button").forEach((b) => (b.onclick = () => setStep(b.dataset.step)));
$$(".next").forEach((b) => (b.onclick = () => setStep(b.dataset.goto)));

// ------------------------------------------------------------------ uploads
async function fileToCanvas(file, maxSide) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { try { bmp = await blobImage(file); } catch { throw new Error(friendlyImageError(file)); } }
  const w0 = bmp.width, h0 = bmp.height, s = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement("canvas"); c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
  const cx = c.getContext("2d"); cx.imageSmoothingQuality = "high"; cx.drawImage(bmp, 0, 0, c.width, c.height);
  return c;
}
const canvasBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));

$("#photoFile").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (S.p.photo && !confirm("Replace the photo? The outline and size will be reset.")) return;
  await busy(true, "Loading photo…");
  try {
    const c = await fileToCanvas(f, PHOTO_MAX);
    S.p.photo = await canvasBlob(c, "image/jpeg", 0.93);
    S.p.W = c.width; S.p.H = c.height;
    const t = document.createElement("canvas"), ts = 96 / Math.max(c.width, c.height);
    t.width = Math.round(c.width * ts); t.height = Math.round(c.height * ts); t.getContext("2d").drawImage(c, 0, 0, t.width, t.height);
    S.p.thumb = t.toDataURL("image/jpeg", 0.7);
    S.p.calib = null; S.p.place = null; S.p.outline_points = []; S.calLine = null; S.undo = []; S.redo = [];
    await loadPhoto(null); syncControls(); fitView(); await flushSave();
    await busy(false);
    await runOutline();
    updateCalInfo();
    toast("Now drag a line along the ruler to set the size");
  } catch (err) { toast(err.message, true, 6000); } finally { busy(false); }
};
$("#designFile").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  await busy(true, "Loading design…");
  try {
    const c = await fileToCanvas(f, DESIGN_MAX);
    S.p.design = await canvasBlob(c, "image/png");
    S.p.place = null;
    await loadDesign(); fitView(); save();
  } catch (err) { toast(err.message, true, 6000); } finally { busy(false); }
};
const dsChanged = () => { rebuildDesign(); save(); };
$("#thr").oninput = () => { S.p.design_settings.threshold = +$("#thr").value; $("#thrVal").textContent = $("#thr").value; dsChanged(); };
$("#inv").onchange = () => { S.p.design_settings.invert = $("#inv").checked; dsChanged(); };
for (const id of ["#tile", "#tile2"]) $(id).onchange = (e) => {
  S.p.design_settings.tile = e.target.checked; $("#tile").checked = $("#tile2").checked = e.target.checked; dsChanged();
};

// ------------------------------------------------------------------ size calibration
const toMM = (v, unit) => (unit === "in" ? v * 25.4 : v);
$("#btnCalLine").onclick = () => {
  const len = parseFloat($("#calLen").value);
  if (!S.calLine) return toast("First drag a line on the photo along the ruler", true);
  const px = Math.hypot(S.calLine.p2[0] - S.calLine.p1[0], S.calLine.p2[1] - S.calLine.p1[1]);
  if (px < 5) return toast("The line is too short", true);
  if (!(len > 0)) return toast("Type how long the line is", true);
  const unit = $("#calUnit").value;
  S.p.calib = { mode: "line", p1: S.calLine.p1, p2: S.calLine.p2, length: len, unit, mm_per_px: toMM(len, unit) / px };
  save(); updateCalInfo(); redraw(); toast("Size set ✓");
};
$("#btnCalWidth").onclick = () => {
  const len = parseFloat($("#calWidth").value), bb = bbox();
  if (!bb) return toast("The object needs an outline first (Step 2)", true);
  if (!(len > 0)) return toast("Type the real width", true);
  const unit = $("#calWUnit").value;
  S.p.calib = { mode: "width", length: len, unit, mm_per_px: toMM(len, unit) / bb.w };
  save(); updateCalInfo(); redraw(); toast("Size set ✓");
};
function updateCalInfo() {
  const c = S.p?.calib, bb = bbox();
  let h;
  if (!c) h = "⚠️ Size not set yet. The exports need this.";
  else {
    h = `✓ Size set (${c.mode === "line" ? `line = ${c.length} ${c.unit}` : `width = ${c.length} ${c.unit}`}).`;
    if (bb) { const w = bb.w * c.mm_per_px, hh = bb.h * c.mm_per_px; h += `<br>Outlined area: <b>${fmt(w, 1)} × ${fmt(hh, 1)} mm</b> (${fmt(w / 25.4, 3)} × ${fmt(hh / 25.4, 3)} in)`; }
  }
  $("#calInfo").innerHTML = h;
  $("#calInfo").classList.toggle("ok", !!c);
}

// ------------------------------------------------------------------ placement
const scaleRange = () => { const f = fitScale(); return [f / 40, f * 4]; };
function syncPlaceControls() {
  const p = S.p.place; if (!p) return;
  const [a, b] = scaleRange();
  $("#scl").value = Math.round((1000 * Math.log(p.scale / a)) / Math.log(b / a));
  $("#rot").value = p.rotation; $("#rotN").value = fmt(p.rotation, 1);
  const m = mmpp();
  $("#patWUnit").textContent = m ? "mm" : "% of photo";
  $("#patW").value = m ? fmt(S.dW * p.scale * m, 2) : fmt((100 * S.dW * p.scale) / S.W, 1);
}
function placeChanged() { rebuildComposite(); redraw(); save(); }
$("#scl").oninput = () => {
  const p = S.p.place; if (!p) return;
  const [a, b] = scaleRange(); p.scale = a * (b / a) ** (+$("#scl").value / 1000);
  syncPlaceControls(); placeChanged();
};
$("#patW").onchange = () => {
  const p = S.p.place, v = parseFloat($("#patW").value); if (!p || !(v > 0)) return;
  const m = mmpp(); p.scale = m ? v / m / S.dW : ((v / 100) * S.W) / S.dW;
  syncPlaceControls(); placeChanged();
};
const setRot = (r) => { const p = S.p.place; if (!p) return; p.rotation = (((r + 180) % 360) + 360) % 360 - 180; syncPlaceControls(); placeChanged(); };
$("#rot").oninput = () => setRot(+$("#rot").value);
$("#rotN").onchange = () => setRot(parseFloat($("#rotN").value) || 0);
$("#rotM90").onclick = () => S.p.place && setRot(S.p.place.rotation - 90);
$("#rotP90").onclick = () => S.p.place && setRot(S.p.place.rotation + 90);
$("#rot0").onclick = () => setRot(0);
$("#btnCenter").onclick = () => { if (!S.p.place) return; const d = defaultPlace(); S.p.place.cx = d.cx; S.p.place.cy = d.cy; placeChanged(); };
$("#btnFitDesign").onclick = () => { if (!S.design) return; S.p.place = defaultPlace(); syncPlaceControls(); placeChanged(); };
function setMockColor(c) { S.p.export.mockup_color = c; $("#mockColor").value = c; rebuildDesign(); save(); }
$("#mockColor").oninput = () => setMockColor($("#mockColor").value);
$$(".swatch").forEach((b) => (b.onclick = () => setMockColor(b.dataset.c)));

// ------------------------------------------------------------------ export
$("#dpi").onchange = () => { S.p.export.dpi = Math.max(50, Math.min(1500, parseInt($("#dpi").value) || 300)); $("#dpi").value = S.p.export.dpi; save(); updateSizePreview(); };
function updateSizePreview() {
  const bb = bbox(), m = mmpp(), problems = [];
  if (!S.photo) problems.push("add the object photo (Step 1)");
  if (!m) problems.push("set the size with the ruler (Step 1)");
  if (!bb) problems.push("outline the object (Step 2)");
  if (!S.design) problems.push("add a design (Step 3)");
  $("#btnExport").disabled = problems.length > 0;
  if (problems.length) { $("#sizePreview").innerHTML = "Before exporting, please: " + problems.join(", ") + "."; $("#sizePreview").classList.remove("ok"); return; }
  const w = bb.w * m, h = bb.h * m, dpi = S.p.export.dpi;
  $("#sizePreview").classList.add("ok");
  $("#sizePreview").innerHTML = `Final size: <b>${fmt(w, 2)} × ${fmt(h, 2)} mm</b> (${fmt(w / 25.4, 3)} × ${fmt(h / 25.4, 3)} in)
    <br><span class="muted small">PNG will be about ${Math.round((w / 25.4) * dpi)} × ${Math.round((h / 25.4) * dpi)} pixels</span>`;
}
$("#btnExport").onclick = async () => {
  await busy(true, "Creating files…");
  try {
    await flushSave();
    const r = await exportProject(S.p, S.mask, S.W, S.H, S.photo, S.design, (t) => { $("#busyText").textContent = t; });
    S.lastExport = r;
    const box = $("#exportResult"); box.innerHTML = "";
    const info = document.createElement("div"); info.className = "info ok";
    info.innerHTML = `✅ Files ready: <b>${fmt(r.wMM, 2)} × ${fmt(r.hMM, 2)} mm</b> (${fmt(r.wMM / 25.4, 3)} × ${fmt(r.hMM / 25.4, 3)} in)`;
    box.appendChild(info);
    const all = document.createElement("button"); all.className = "primary big"; all.textContent = "⬇ Download all (zip)";
    all.onclick = async () => download(await makeZip(r.files), r.zipName);
    box.appendChild(all);
    for (const f of r.files) {
      const b = document.createElement("button"); b.className = "wide"; b.textContent = `⬇ ${f.label}`;
      b.title = f.name; b.onclick = () => download(f.blob, f.name);
      box.appendChild(b);
    }
    toast("Files ready ✓");
  } catch (e) { console.error(e); toast(e.message, true, 6000); }
  finally { busy(false); }
};

// ------------------------------------------------------------------ misc
function syncControls() {
  const p = S.p, ds = p.design_settings;
  $("#thr").value = ds.threshold; $("#thrVal").textContent = ds.threshold;
  $("#inv").checked = !!ds.invert; $("#tile").checked = $("#tile2").checked = !!ds.tile;
  $("#dpi").value = p.export.dpi || 300; $("#mockColor").value = p.export.mockup_color || "#ebebeb";
  const c = p.calib;
  $("#calLen").value = c && c.mode === "line" ? c.length : ""; if (c && c.mode === "line") $("#calUnit").value = c.unit;
  $("#calWidth").value = c && c.mode === "width" ? c.length : ""; if (c && c.mode === "width") $("#calWUnit").value = c.unit;
  $("#measureBox").classList.toggle("hidden", !S.photo);
  $("#exportResult").innerHTML = "";
  updateCalInfo();
}

// install as an app
let installEvt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("#btnInstall").classList.remove("hidden"); });
$("#btnInstall").onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("#btnInstall").classList.add("hidden"); };
window.addEventListener("appinstalled", () => { $("#btnInstall").classList.add("hidden"); toast("Installed ✓ Look for the Laser Engrave Studio icon."); });

// offline support
if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW:", e));
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// start
setTool("remove");
$$("#tapSize button")[1].click();
$("#brushSize").oninput();
startModel();
const startId = new URLSearchParams(location.search).get("p");
if (startId) openProject(startId); else showHome();

// ------------------------------------------------------------------ help screen
function openHelp() {
  const inEditor = !$("#editor").classList.contains("hidden");
  const target = inEditor ? "help-" + S.step : "help-start";
  $$(".help-body section").forEach((s) => s.classList.toggle("here", s.id === target));
  $("#helpModal").classList.remove("hidden");
  const sec = document.getElementById(target);
  $("#helpBody").scrollTop = sec ? sec.offsetTop - $("#helpBody").offsetTop : 0;
  $("#helpClose").focus();
}
function closeHelp() { $("#helpModal").classList.add("hidden"); }
$("#btnHelp").onclick = openHelp;
$("#linkHelp").onclick = (e) => { e.preventDefault(); openHelp(); };
$("#helpClose").onclick = closeHelp;
$("#helpModal").addEventListener("click", (e) => { if (e.target.id === "helpModal") closeHelp(); });
window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeHelp(); });
$$(".help-nav a").forEach((a) => (a.onclick = (e) => {
  e.preventDefault();
  const sec = document.querySelector(a.getAttribute("href"));
  $("#helpBody").scrollTo({ top: sec.offsetTop - $("#helpBody").offsetTop, behavior: "smooth" });
}));
