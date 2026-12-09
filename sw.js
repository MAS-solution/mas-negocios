// MAS Negocios — permite abrir la app sin internet. Siempre intenta la versión nueva; si no hay red, usa la guardada.
const CACHE = 'mas-negocios-v2';
const BASE = ['./', 'index.html', 'app.js', 'estilos.css', 'manifest.webmanifest', 'icono-192.png', 'fonts/jetbrains-mono-latin.woff2',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  const propio = u.origin === location.origin;
  const lib = u.href.startsWith('https://cdn.jsdelivr.net/npm/@supabase/');
  if (!propio && !lib) return; // Supabase, Google: siempre directo a la red
  e.respondWith(fetch(r).then(resp => {
    if (resp.ok) { const copia = resp.clone(); caches.open(CACHE).then(c => c.put(r, copia)); }
    return resp;
  }).catch(() => caches.match(r, { ignoreSearch: propio }).then(m => m || caches.match('index.html'))));
});
