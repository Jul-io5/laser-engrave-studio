// Saving: automatic saving in the browser (IndexedDB) + a single project file to download/open.
const DB = "laser-engrave-studio", STORE = "projects";

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode), s = t.objectStore(STORE);
    const out = fn(s);
    t.oncomplete = () => res(out && "result" in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}
export const putProject = (p) => tx("readwrite", (s) => s.put(p));
export const getProject = (id) => tx("readonly", (s) => s.get(id));
export const deleteProject = (id) => tx("readwrite", (s) => s.delete(id));
export async function listProjects() {
  const all = (await tx("readonly", (s) => s.getAll())) || [];
  return all.map((p) => ({ id: p.id, name: p.name, updated: p.updated, thumb: p.thumb || null }))
    .sort((a, b) => b.updated - a.updated);
}
export function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

// ---------------------------------------------------------------- project file (.laserproj)
const blobToDataURL = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(b); });
const dataURLToBlob = async (u) => (await fetch(u)).blob();

function maskToB64(mask) { // run-length encode then base64 (masks compress very well)
  const runs = []; let cur = 0, n = 0;
  for (let i = 0; i < mask.length; i++) { const v = mask[i] ? 1 : 0; if (v === cur) n++; else { runs.push(n); cur = v; n = 1; } }
  runs.push(n);
  const u = new Uint32Array(runs); let s = ""; const b = new Uint8Array(u.buffer);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToMask(b64, len) {
  const s = atob(b64), b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  const runs = new Uint32Array(b.buffer), mask = new Uint8Array(len);
  let o = 0, v = 0;
  for (const r of runs) { if (v) mask.fill(255, o, o + r); o += r; v ^= 1; }
  return mask;
}

export async function projectToFile(p) {
  const out = {
    format: "laser-engrave-studio", version: 1,
    name: p.name, created: p.created, updated: p.updated,
    calib: p.calib, design_settings: p.design_settings, place: p.place, export: p.export, outline_points: p.outline_points,
    W: p.W, H: p.H,
    photo: p.photo ? await blobToDataURL(p.photo) : null,
    design: p.design ? await blobToDataURL(p.design) : null,
    mask: p.mask ? maskToB64(p.mask) : null,
  };
  return new Blob([JSON.stringify(out)], { type: "application/json" });
}

export async function fileToProject(file) {
  let j;
  try { j = JSON.parse(await file.text()); } catch { throw new Error("That file isn't a Laser Engrave Studio project."); }
  if (j.format !== "laser-engrave-studio") throw new Error("That file isn't a Laser Engrave Studio project.");
  return {
    id: newId(), name: j.name || "Project", created: j.created || Date.now(), updated: Date.now(),
    calib: j.calib || null, design_settings: j.design_settings || { threshold: 128, invert: false, tile: false },
    place: j.place || null, export: j.export || { dpi: 300, mockup_color: "#ebebeb" }, outline_points: j.outline_points || [],
    W: j.W || 0, H: j.H || 0,
    photo: j.photo ? await dataURLToBlob(j.photo) : null,
    design: j.design ? await dataURLToBlob(j.design) : null,
    mask: j.mask && j.W ? b64ToMask(j.mask, j.W * j.H) : null,
  };
}
