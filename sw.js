/* sw.js — オフライン対応 Service Worker */
"use strict";

const CACHE = "kakeibo-v1";
const ASSETS = [
  "./",
  "./index.html",
  "./style.css",
  "./db.js",
  "./parser.js",
  "./sync.js",
  "./app.js",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // GitHub APIは常にネットワーク(キャッシュすると同期が壊れる)
  if (url.hostname === "api.github.com") return;
  if (e.request.method !== "GET") return;

  // キャッシュ優先 + バックグラウンド更新(CDNのTesseract関連もキャッシュしてオフライン対応)
  e.respondWith(
    caches.match(e.request).then((cached) => {
      const fetched = fetch(e.request)
        .then((res) => {
          if (res.ok || res.type === "opaque") {
            const clone = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, clone));
          }
          return res;
        })
        .catch(() => cached);
      return cached || fetched;
    })
  );
});
