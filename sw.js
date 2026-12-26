// Offline cache so the app keeps working at the track with a weak connection.
// Adapted from tennis-analyzer sw.js.
// Bump with each release so old caches are dropped.
const CACHE = 'vertical-tracker-v3';
const SHELL = [
  './', 'index.html', 'css/styles.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/player.js', 'js/skeleton.js', 'js/overlay.js', 'js/timeline.js',
  'js/core/keypoints.js', 'js/core/mp4.js', 'js/core/pose.js', 'js/core/video.js',
  'js/core/analyze.js', 'js/core/signal.js', 'js/core/clean.js', 'js/core/scale.js', 'js/core/phases.js', 'js/core/events.js',
  'js/core/metrics/height.js', 'js/core/metrics/plant.js',
  'vendor/tf-4.22.0.min.js',
];
// The pose model (12 MB) is cached the first time it's used.

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first for the app code (so updates arrive), cache first for the
// large model files, which never change under the same name.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isModel = url.pathname.includes('/models/') || url.pathname.includes('/vendor/');
  if (isModel) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    })));
    return;
  }
  // 'no-cache' checks with the server every time (cheap when unchanged), so
  // a new release shows on the next load instead of after the HTTP cache expires.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
