// Minimal service worker so the web app is installable (PWA). Network-first, no API caching.
const CACHE = "varashare-v33";
const ASSETS = ["/", "/index.html", "/style.css", "/app.js", "/manifest.json",
  "/brand-logo.png", "/icon-192.png", "/icon-512.png", "/favicon.png", "/apple-touch-icon.png",
  "/vendor/leaflet/leaflet.js", "/vendor/leaflet/leaflet.css"];

self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS))));
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api")) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
