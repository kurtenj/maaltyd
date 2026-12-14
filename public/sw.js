/*
 * Maaltyd service worker — makes the installed app open instantly.
 *
 * Registered by src/components/ServiceWorkerRegistrar.tsx as /sw.js?v=<build>, so every
 * deploy installs a fresh worker, which clears cached pages from older builds.
 *
 *   Pages (navigations)      stale-while-revalidate: show the cached copy now, fetch a fresh
 *                            one, then message the page so it re-renders with fresh data
 *   /_next/static/*          cache-first (content-hashed, never changes)
 *   Clerk scripts            stale-while-revalidate (the dev instance sends no-store, so
 *                            without this ~325KB is re-downloaded on every open)
 *   Recipe photos/thumbnails cache-first, capped (viewed recipes work offline)
 *   Everything else          untouched — /api/*, React Server Component requests, Clerk's
 *                            session API, and non-GET requests always go to the network
 */

const BUILD = new URL(self.location.href).searchParams.get('v') || 'dev';
const PAGES = `pages-${BUILD}`; // per build: old pages reference old builds' assets
const STATIC = 'static-v1'; // shared across builds so already-open pages keep working
const LIBS = 'libs-v1';
const IMAGES = 'images-v1';
const KEEP = [PAGES, STATIC, LIBS, IMAGES];

const LIMITS = { [PAGES]: 60, [STATIC]: 300, [LIBS]: 20, [IMAGES]: 200 };

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => !KEEP.includes(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

/** Decide how to handle a request: 'page' | 'static' | 'lib' | 'image' | null (network only). */
function route(request) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.startsWith('/api/')) return null;
    // Client-side navigations / router.refresh() fetch React Server Component payloads
    if (request.headers.get('RSC') || url.searchParams.has('_rsc')) return null;
    if (url.pathname.startsWith('/_next/static/')) return 'static';
    if (request.mode === 'navigate') {
      // A just-created recipe whose photo is still generating: always fresh
      if (url.searchParams.has('photo')) return null;
      return 'page';
    }
    return null;
  }

  if (url.hostname.endsWith('.public.blob.vercel-storage.com') && request.destination === 'image') {
    return 'image';
  }
  // Clerk's JS bundles only (…/npm/@clerk/…), never its session/auth API
  if (/(^|\.)clerk\.(accounts\.dev|com)$|^clerk\./.test(url.hostname) && url.pathname.startsWith('/npm/')) {
    return 'lib';
  }
  return null;
}

self.__route = route; // exposed for tests

/** Keep a cache to `max` entries, dropping the oldest first. */
async function trim(cacheName) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const excess = keys.length - (LIMITS[cacheName] || 100);
  for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
}

/** Opaque (cross-origin, no-cors) responses have status 0 but are still usable. */
const cacheable = (res) => res && (res.ok || res.type === 'opaque');

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (cacheable(res)) {
    await cache.put(request, res.clone());
    trim(cacheName);
  }
  return res;
}

async function staleWhileRevalidate(event, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(event.request);
  const refresh = fetch(event.request).then(async (res) => {
    if (cacheable(res)) {
      await cache.put(event.request, res.clone());
      trim(cacheName);
    }
    return res;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => undefined));
    return cached;
  }
  return refresh;
}

/** Pages are keyed by path only, so tracking params etc. don't create duplicates. */
const pageKey = (request) => new URL(request.url).pathname;

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Maaltyd</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f4;color:#44403c;
font-family:system-ui,sans-serif;text-align:center;padding:24px}</style></head>
<body><div><h1 style="font-size:20px">You're offline</h1>
<p>This page hasn't been saved on this device yet. Recipes you've opened before still work.</p>
<p><a href="/" style="color:#047857">Go to recipes</a></p></div></body></html>`;

async function handlePage(event) {
  const cache = await caches.open(PAGES);
  const key = pageKey(event.request);
  const cached = await cache.match(key);

  const network = fetch(event.request).then(async (res) => {
    // Only keep real, successful page responses (not redirects or errors)
    if (res.ok && res.type === 'basic' && !res.redirected) {
      await cache.put(key, res.clone());
      trim(PAGES);
    }
    return res;
  });

  if (cached) {
    // Show the saved copy now; once a fresh one is cached, tell the page to refresh its data
    event.waitUntil(
      network
        .then(async (res) => {
          if (!res.ok) return;
          const clientId = event.resultingClientId || event.clientId;
          const client = clientId && (await self.clients.get(clientId));
          if (client) client.postMessage({ type: 'maaltyd:page-updated', path: key });
        })
        .catch(() => undefined)
    );
    return cached;
  }

  try {
    return await network;
  } catch {
    return new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

self.addEventListener('fetch', (event) => {
  const kind = route(event.request);
  if (kind === 'page') event.respondWith(handlePage(event));
  else if (kind === 'static') event.respondWith(cacheFirst(event.request, STATIC));
  else if (kind === 'image') event.respondWith(cacheFirst(event.request, IMAGES));
  else if (kind === 'lib') event.respondWith(staleWhileRevalidate(event, LIBS));
  // otherwise: not intercepted, the browser handles it normally
});
