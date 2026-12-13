// Service worker: keeps the app on the device so it opens fast and works offline.
// Bump VERSION whenever the app is updated so devices pick up the new files.
const VERSION = "v3";
const SHELL = "les-shell-" + VERSION;
const RUNTIME = "les-runtime-v1";
const SHELL_FILES = [
  "./", "index.html", "manifest.webmanifest", "css/style.css",
  "js/app.js", "js/segment.js", "js/imgproc.js", "js/exporter.js", "js/store.js",
  "vendor/ort/ort.wasm.min.js", "vendor/ort/ort-wasm-simd-threaded.wasm", "vendor/ort/ort-wasm-simd-threaded.mjs",
  "vendor/potrace/potrace.js",
  "icons/icon-32.png", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith("les-shell-") && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.includes("/models/")) return;          // the page stores the AI model itself
  if (url.pathname.includes("/vendor/")) {                 // big libraries: cache first
    e.respondWith((async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      const resp = await fetch(req);
      if (resp.ok) (await caches.open(RUNTIME)).put(req, resp.clone());
      return resp;
    })());
    return;
  }
  // app pages/scripts: try the network first (to get updates), fall back to the saved copy offline
  e.respondWith((async () => {
    try {
      // "no-cache" = always ask GitHub if the file changed (cheap), never reuse a stale browser copy
      const resp = req.mode === "navigate"
        ? await fetch(req.url, { cache: "no-cache", credentials: "same-origin" })
        : await fetch(req, { cache: "no-cache" });
      if (resp.ok) (await caches.open(SHELL)).put(req.mode === "navigate" ? "index.html" : req, resp.clone());
      return resp;
    } catch {
      return (await caches.match(req, { ignoreSearch: true })) ||
             (req.mode === "navigate" ? await caches.match("index.html") : Response.error());
    }
  })());
});
