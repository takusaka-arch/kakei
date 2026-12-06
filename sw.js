// オフラインで動くように、アプリ本体をキャッシュする。
// ファイルを更新したら VERSION を上げる。
const VERSION = 'v31';
const CACHE = `kakei-${VERSION}`;
const FILES = [
  './',
  './index.html',
  './style.css',
  './secure.js',
  './app.js',
  './vendor/jsQR.min.js',
  './vendor/qrcode.min.js',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ネットワーク優先。iPhoneやGitHub Pagesのキャッシュは使わず、毎回サーバーに最新版を確かめる。
// つながらないときだけ、保存しておいた版を使う。
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return response;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
