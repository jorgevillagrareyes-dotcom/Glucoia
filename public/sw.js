// Service worker: guarda la app para abrir rápido; los datos (/api) siempre van a la red.
const CACHE = 'glucoia-v14';
const ASSETS = ['/', '/index.html', '/styles.css', '/manifest.json', '/js/app.js', '/js/bolus.js', '/js/icons.js', '/js/sources.js', '/js/forecast.js', '/js/learn.js', '/js/nutri.js', '/js/report.js', '/js/pdf.js', '/js/patterns.js', '/js/portions.js', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.origin !== location.origin) return;
  // Primero lo guardado (abre al instante) y en paralelo se baja la versión nueva para la próxima vez.
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const cached = await c.match(e.request, { ignoreSearch: url.pathname === '/' });
    const network = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (cached) { e.waitUntil(network.catch(() => {})); return cached; }
    return network.catch(() => c.match('/index.html'));
  }));
});

// Notificaciones push (alertas de glucosa y «Tu noche»)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'GlucoIA', {
    body: d.body || '',
    tag: d.tag || 'glucoia',
    renotify: Boolean(d.renotify),
    requireInteraction: Boolean(d.requireInteraction),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: d.url || (d.tag === 'night' ? '/?noche=1' : '/') },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
