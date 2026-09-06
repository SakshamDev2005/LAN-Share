/**
 * sw.js — LanShare Service Worker (PWA offline shell)
 *
 * Strategy:
 *   - App shell (HTML/JS/CSS/fonts): Cache-first with network fallback.
 *   - API / signaling WS: Never intercepted (ws:// is not interceptable anyway).
 *   - All other navigation: Serve cached shell so the SPA loads offline.
 *
 * Cache versioning: bump CACHE_VERSION on each deploy to purge stale assets.
 */

const CACHE_VERSION = "lanshare-v4-0";
const STATIC_CACHE  = `${CACHE_VERSION}-static`;

// Derive the base path from where the SW itself is served.
// e.g. if sw.js is at /Lanshare/sw.js → BASE = "/Lanshare/"
// if sw.js is at /sw.js → BASE = "/"
const BASE = new URL(".", self.location).pathname;

// App shell assets to pre-cache on install
// Vite hashes these filenames — we only pre-cache the root and let
// the runtime cache fill in the hashed bundles.
const PRECACHE_URLS = [
  BASE,
  `${BASE}index.html`,
  `${BASE}site.webmanifest`,
  `${BASE}favicon.svg`,
];

// ─── Install ──────────────────────────────────────────────────────────────────

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  // Activate immediately — don't wait for old SW to finish
  self.skipWaiting();
});

// ─── Activate ─────────────────────────────────────────────────────────────────

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith("lanshare-") && k !== STATIC_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  // Take control of all open tabs immediately
  self.clients.claim();
});

// ─── Fetch ────────────────────────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only handle GET requests on our own origin
  if (request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;

  // Never intercept WebSocket upgrade requests
  if (request.headers.get("upgrade") === "websocket") return;

  // Strategy: stale-while-revalidate for hashed JS/CSS assets,
  //            network-first for HTML/navigation so deploys cannot serve an
  //            old shell that points at missing or incompatible bundles.
  const isAsset = url.pathname.startsWith(`${BASE}assets/`) ||
                  url.pathname.endsWith(".js") ||
                  url.pathname.endsWith(".css") ||
                  url.pathname.endsWith(".woff2");

  if (isAsset) {
    // Stale-while-revalidate: serve from cache instantly, update in background
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkFetch = fetch(request).then((resp) => {
          if (resp.ok) cache.put(request, resp.clone());
          return resp;
        }).catch(() => null);
        return cached || await networkFetch || new Response("", { status: 503 });
      })
    );
    return;
  }

  const isDocument = request.mode === "navigate" ||
                     request.destination === "document" ||
                     url.pathname.endsWith(".html");

  if (isDocument) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        try {
          const response = await fetch(request, { cache: "no-store" });
          if (response.ok) cache.put(request, response.clone());
          return response;
        } catch {
          const shell = await cache.match(request) || await cache.match(BASE) || await cache.match(`${BASE}index.html`);
          return shell || new Response("Offline - LanShare is not available right now.", {
            status: 503,
            headers: { "Content-Type": "text/plain" },
          });
        }
      })
    );
    return;
  }

  // Cache-first for non-document shell assets, with a network fallback.
  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      if (cached) return cached;

      try {
        const resp = await fetch(request);
        if (resp.ok) cache.put(request, resp.clone());
        return resp;
      } catch {
        // Fallback to root HTML shell for navigation requests
        if (request.mode === "navigate") {
          const shell = await cache.match(BASE) || await cache.match(`${BASE}index.html`);
          if (shell) return shell;
        }
        return new Response("Offline — LanShare is not available right now.", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        });
      }
    })
  );
});

// ─── Message handler ──────────────────────────────────────────────────────────
// Support postMessage({ type: "SKIP_WAITING" }) from the app to force update.

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});
