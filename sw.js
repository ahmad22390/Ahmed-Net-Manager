// يحفظ نسخة من التطبيق حتى يفتح بدون إنترنت، ويجيب الأحدث دائماً عند توفر الإنترنت
const CACHE = 'azonet-v34';
const SHELL = ['./', './index.html', './phone-reader.js', './manifest.webmanifest', './icon-192.png', './icon-512.png', './logo.png', './brand/azonet-square.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Firebase وساس تمر مباشرة
  // يسأل GitHub عن الأحدث، بس إذا النت بطيء (أكثر من ثانيتين) يفتح النسخة المحفوظة فوراً.
  // وإذا وصلت نسخة أحدث بعدها، يگول للصفحة حتى تحدّث نفسها، بدل ما الوكيل يستنى للفتحة الجاية
  let servedOld = null;
  const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; });
  e.waitUntil(net.then(async r => {
    if (!servedOld || !r.ok) return;
    const [a, b] = await Promise.all([servedOld.text(), r.clone().text()]);
    if (a === b) return;
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'fresh' });
  }).catch(() => {}));
  e.respondWith(caches.match(e.request).then(hit => {
    if (!hit) return net.catch(() => caches.match('./index.html'));
    const keep = hit.clone();
    return Promise.race([net.catch(() => hit), new Promise(ok => setTimeout(() => { servedOld = keep; ok(hit); }, 2000))]);
  }));
});
