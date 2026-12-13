// __SW_BUILD_CONFIG_START__
const CACHE_NAME = "mtc-attendance-dev";
const PRECACHE_URLS = [
  "/",
  "/absentees",
  "/monthly",
  "/manage",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-192-maskable.png",
  "/icons/icon-512-maskable.png",
  "/icons/apple-touch-icon.png",
];
// __SW_BUILD_CONFIG_END__

function normalizePathname(pathname) {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const concurrency = 6;
      let cursor = 0;
      async function worker() {
        while (cursor < PRECACHE_URLS.length) {
          const url = PRECACHE_URLS[cursor++];
          if (!url) continue;
          try {
            const response = await fetch(url, { cache: "reload" });
            if (response && response.ok) {
              const cacheKey = normalizePathname(url);
              if (response.redirected) {
                const cleanResponse = new Response(await response.blob(), {
                  status: response.status,
                  statusText: response.statusText,
                  headers: new Headers(response.headers),
                });
                await cache.put(cacheKey, cleanResponse);
              } else {
                await cache.put(cacheKey, response);
              }
            }
          } catch {
            // Ignore offline precache misses during install
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(concurrency, PRECACHE_URLS.length) }, () =>
          worker()
        )
      );
    })
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith("mtc-attendance-") && key !== CACHE_NAME
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/_next/webpack-hmr") || url.pathname === "/sw.js") {
    return;
  }

  // Immutable static bundles (including lazy pdfmake + vfs_fonts), fonts & icons
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (
          response &&
          response.ok &&
          !response.redirected &&
          response.type === "basic"
        ) {
          await cache.put(request, response.clone());
        }
        return response;
      })
    );
    return;
  }

  // App Router static-export RSC payloads (*.txt?_rsc=...)
  if (url.pathname.endsWith(".txt")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(url.pathname)) ||
          (await cache.match(request, { ignoreSearch: true }));
        if (cached) return cached;
        try {
          const response = await fetch(request);
          if (
            response &&
            response.ok &&
            !response.redirected &&
            response.type === "basic"
          ) {
            await cache.put(url.pathname, response.clone());
          }
          return response;
        } catch {
          return new Response("Offline", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain" },
          });
        }
      })
    );
    return;
  }

  // Page navigations and other same-origin GETs
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (
          response &&
          response.ok &&
          !response.redirected &&
          response.type === "basic"
        ) {
          const copy = response.clone();
          const cacheKey =
            request.mode === "navigate" ? normalizePathname(url.pathname) : request;
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const normalizedPath = normalizePathname(url.pathname);
        const cached =
          (await cache.match(request)) ||
          (await cache.match(normalizedPath)) ||
          (await cache.match(request, { ignoreSearch: true }));
        if (cached) return cached;

        if (request.mode === "navigate") {
          const rootFallback = await cache.match("/");
          if (rootFallback) return rootFallback;
        }
        return new Response("Offline", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain" },
        });
      })
  );
});
