/* Service worker: rende l'app installabile e utilizzabile offline.
   I file dell'app si leggono prima dalla rete, poi dalla cache se la rete manca. */
const CACHE = "sistema-v6";
// Quando cambi style.css o app.js, aumenta ?v= in index.html e qui, e il numero di CACHE.
const SHELL = ["./", "index.html", "style.css?v=6", "app.js?v=6", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.endsWith("stato.json")) return; // sempre dalla rete
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        const copy = r.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return r;
      })
      .catch(() => caches.match(e.request))
  );
});
