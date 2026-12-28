// __SW_BUILD_CONFIG_START__
const CACHE_NAME = "mtc-attendance-dev";
const PRECACHE_URLS = [
  "/",
  "/absentees",
  "/monthly",
  "/manage",
  "/admin",
  "/manifest.webmanifest",
  "/icons/mtc-logo.png",
  "/icons/favicon-32.png",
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

function shouldReloadOnInstall(urlPath) {
  if (urlPath.startsWith("/_next/static/") || urlPath.startsWith("/icons/")) {
    return false;
  }
  return true;
}

async function toCacheableResponse(response) {
  if (!response || !response.ok) return null;
  if (response.type !== "basic" && response.type !== "default") return null;
  const cacheControl = response.headers
    ? response.headers.get("cache-control") || ""
    : "";
  if (/\bno-store\b/i.test(cacheControl)) return null;
  if (!response.redirected) return response;
  return new Response(await response.blob(), {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

async function matchNavigateCache(cache, request, normalizedPath) {
  if (normalizedPath === "/") {
    return (await cache.match("/")) || (await cache.match("/index.html"));
  }
  const candidates = normalizedPath.endsWith(".html")
    ? [normalizedPath, normalizedPath.slice(0, -5) || "/"]
    : [normalizedPath, `${normalizedPath}.html`, `${normalizedPath}/index.html`];
  for (const candidate of candidates) {
    const hit = await cache.match(candidate);
    if (hit) return hit;
  }
  return cache.match(request, { ignoreSearch: true });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const concurrency = 3;
      let cursor = 0;
      async function worker() {
        while (cursor < PRECACHE_URLS.length) {
          const url = PRECACHE_URLS[cursor++];
          if (!url) continue;
          const fetchInit = shouldReloadOnInstall(url)
            ? { cache: "reload" }
            : undefined;
          const response = await fetch(url, fetchInit);
          const cacheable = await toCacheableResponse(response);
          if (!cacheable) {
            throw new Error(
              `Precache failed (${response ? response.status : "no-response"}) for ${url}`
            );
          }
          await cache.put(normalizePathname(url), cacheable);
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

  if (
    url.pathname.startsWith("/_next/webpack-hmr") ||
    url.pathname === "/sw.js" ||
    url.pathname.startsWith("/api/")
  ) {
    return;
  }

  const reqCacheControl = request.headers
    ? request.headers.get("cache-control") || ""
    : "";
  if (/\bno-store\b/i.test(reqCacheControl)) {
    return;
  }

  // Immutable static bundles (including lazy pdfmake + vfs_fonts), fonts & icons
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/")
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(request)) ||
          (await cache.match(normalizePathname(url.pathname)));
        if (cached) return cached;
        const response = await fetch(request);
        const cacheable = await toCacheableResponse(response);
        if (cacheable) {
          await cache.put(request, cacheable.clone());
          return cacheable;
        }
        return response;
      })
    );
    return;
  }

  // Web App Manifest: network-first aligned with _headers Cache-Control (max-age=3600)
  if (url.pathname === "/manifest.webmanifest") {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          const cacheable = await toCacheableResponse(response);
          if (cacheable) {
            const copy = cacheable.clone();
            event.waitUntil(
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put("/manifest.webmanifest", copy))
                .catch(() => undefined)
            );
            return cacheable;
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          const cached =
            (await cache.match("/manifest.webmanifest")) ||
            (await cache.match(request, { ignoreSearch: true }));
          if (cached) return cached;
          return new Response("Offline", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain" },
          });
        })
    );
    return;
  }

  // App Router static-export RSC payloads (*.txt?_rsc=...): Stale-While-Revalidate
  if (url.pathname.endsWith(".txt")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached =
          (await cache.match(request)) ||
          (await cache.match(url.pathname)) ||
          (await cache.match(request, { ignoreSearch: true }));

        const revalidatePromise = fetch(request)
          .then(async (response) => {
            const cacheable = await toCacheableResponse(response);
            if (cacheable) {
              await cache.put(url.pathname, cacheable.clone());
              return cacheable;
            }
            return response;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(revalidatePromise);
          return cached;
        }

        const networkResponse = await revalidatePromise;
        if (networkResponse) return networkResponse;

        return new Response("Offline", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain" },
        });
      })
    );
    return;
  }

  // HTML page navigations: Stale-While-Revalidate with exact route matching (never fallback sub-routes to /)
  if (request.mode === "navigate") {
    const normalizedPath = normalizePathname(url.pathname);
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await matchNavigateCache(cache, request, normalizedPath);

        const revalidatePromise = fetch(request)
          .then(async (response) => {
            const cacheable = await toCacheableResponse(response);
            if (cacheable) {
              await cache.put(normalizedPath, cacheable.clone());
              return cacheable;
            }
            return response;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(revalidatePromise);
          return cached;
        }

        const networkResponse = await revalidatePromise;
        if (networkResponse) return networkResponse;

        return new Response("Offline", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain" },
        });
      })
    );
    return;
  }

  // Other same-origin GETs: Network-first with cache fallback
  event.respondWith(
    fetch(request)
      .then(async (response) => {
        const cacheable = await toCacheableResponse(response);
        if (cacheable) {
          const copy = cacheable.clone();
          event.waitUntil(
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, copy))
              .catch(() => undefined)
          );
          return cacheable;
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

        return new Response("Offline", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain" },
        });
      })
  );
});
