const CACHE_NAME = 'vega-pwa-1.0.3-0f5434e5a592'
const SCOPE = new URL(self.registration.scope)
const assets = new Set([
  "./assets/index-BHfRE1eY.js",
  "./assets/index-Dq_AQ-3s.css",
  "./core/dbCore.js",
  "./core/dbMerge.js",
  "./core/inlineMemory.js",
  "./ghost-complete.css",
  "./ghost-complete.js",
  "./icon.png",
  "./index.html",
  "./manifest.webmanifest",
  "./mobile-shell.js",
  "./mobile.css",
  "./oauth-callback.html",
  "./pwa-config.js",
  "./pwa/oauth-callback.js",
  "./pwa/pwa-adapter.js",
  "./pwa/pwa-ai.js",
  "./pwa/pwa-gdrive.js",
  "./pwa/pwa-io.js",
  "./pwa/pwa-storage.js",
  "./vendor/sql-wasm.js",
  "./vendor/sql-wasm.wasm"
].map(asset => new URL(asset, SCOPE).href))
const index = new URL('./index.html', SCOPE).href
self.addEventListener('install', e => e.waitUntil((async () => {
  const cache = await caches.open(CACHE_NAME)
  await cache.addAll([...assets].map(url => new Request(url, { cache: 'reload' })))
  // Pages may redirect *.html to clean URLs. A navigation cannot reuse a redirected response.
  for (const url of assets) {
    if (!url.endsWith('.html')) continue
    const hit = await cache.match(url)
    if (hit?.redirected) await cache.put(url, new Response(hit.body, { headers: hit.headers, status: hit.status }))
  }
  await self.skipWaiting()
})()))
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith('vega-pwa-') && key !== CACHE_NAME) await caches.delete(key)
  }
  await self.clients.claim()
})()))
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== SCOPE.origin) return
  url.search = url.hash = ''
  let key = url.href
  if (!assets.has(key)) {
    if (req.mode !== 'navigate' || !key.startsWith(SCOPE.href)) return
    key = key === new URL('./oauth-callback', SCOPE).href ? key + '.html' : index
  }
  e.respondWith(caches.open(CACHE_NAME).then(cache => cache.match(key)).then(hit => hit || fetch(req)))
})
