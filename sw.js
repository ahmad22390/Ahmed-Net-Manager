// يحفظ نسخة من التطبيق حتى يفتح بدون إنترنت، ويجيب الأحدث دائماً عند توفر الإنترنت
const CACHE = 'azonet-v23';
const SHELL = ['./', './index.html', './phone-reader.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './logo.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Firebase وساس تمر مباشرة
  // no-cache: يسأل GitHub كل مرة إذا أكو نسخة أحدث، حتى التحديثات توصل فوراً
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('./index.html'))));
});
