/* global self, caches, fetch, Response, URL */

const PROJECT_BASE = "__PWA_PROJECT_BASE__";
const CACHE_PREFIX = "__PWA_CACHE_PREFIX__";
const CACHE_NAME = `${CACHE_PREFIX}__PWA_CACHE_VERSION__`;
const MAX_RUNTIME_CACHE_ENTRIES = 96;
const API_APP_SHELL = JSON.parse("__PWA_API_APP_SHELL__");
const APP_SHELL = [
  ...new Set([
    PROJECT_BASE,
    `${PROJECT_BASE}playground/`,
    `${PROJECT_BASE}api/`,
    `${PROJECT_BASE}manifest.webmanifest`,
    `${PROJECT_BASE}assets/shared.css`,
    `${PROJECT_BASE}assets/shared.js`,
    `${PROJECT_BASE}assets/home.js`,
    `${PROJECT_BASE}assets/playground.js`,
    `${PROJECT_BASE}assets/playground.css`,
    `${PROJECT_BASE}assets/api.css`,
    `${PROJECT_BASE}assets/api.js`,
    ...API_APP_SHELL,
  ]),
];
const APP_SHELL_PATHS = new Set(APP_SHELL);

function canCache(response) {
  return (
    response.ok &&
    response.status === 200 &&
    response.type !== "opaque" &&
    response.type !== "opaqueredirect"
  );
}

function isProjectRequest(request) {
  const url = new URL(request.url);
  return (
    request.method === "GET" &&
    url.origin === self.location.origin &&
    url.pathname.startsWith(PROJECT_BASE) &&
    !url.pathname.endsWith(".map")
  );
}

async function trimCache(cache) {
  const keys = await cache.keys();
  const runtimeKeys = keys.filter((key) => {
    const url = new URL(key.url);
    return !APP_SHELL_PATHS.has(`${url.pathname}${url.search}`);
  });
  await Promise.all(
    runtimeKeys
      .slice(0, Math.max(0, runtimeKeys.length - MAX_RUNTIME_CACHE_ENTRIES))
      .map((key) => cache.delete(key)),
  );
}

async function cacheResponse(request, response) {
  if (!canCache(response)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
    await trimCache(cache);
  } catch {
    // Cache Storage is best-effort; a valid network response must still win.
  }
}

async function matchCurrentCache(request) {
  try {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(request);
  } catch {
    return undefined;
  }
}

async function networkFirst(request) {
  // Static pages share their HTML across query preferences and index aliases.
  const navigation = request.mode === "navigate" ? new URL(request.url) : null;
  const cacheKey =
    navigation && /(?:\/|\.html)$/.test(navigation.pathname)
      ? navigation.pathname.replace(/\/index\.html$/, "/")
      : request;
  try {
    const response = await fetch(request);
    await cacheResponse(cacheKey, response);
    return response;
  } catch (error) {
    if (navigation && APP_SHELL_PATHS.has(navigation.pathname + "/")) {
      navigation.pathname += "/";
      return Response.redirect(navigation);
    }
    const cached = await matchCurrentCache(cacheKey);
    if (cached) return cached;
    if (navigation && cacheKey !== PROJECT_BASE) {
      // Home uses relative links, so it must load at the project root.
      navigation.pathname = PROJECT_BASE;
      return Response.redirect(navigation);
    }
    throw error;
  }
}

async function cacheFirst(request) {
  const cached = await matchCurrentCache(request);
  if (cached) return cached;
  const response = await fetch(request);
  await cacheResponse(request, response);
  return response;
}

async function cacheAppShell() {
  const cache = await caches.open(CACHE_NAME);
  const results = await Promise.allSettled(
    APP_SHELL.map(async (url) => {
      const response = await fetch(url, { cache: "reload" });
      if (!canCache(response))
        throw new Error(`Cannot precache ${url}: HTTP ${response.status}`);
      await cache.put(url, response);
    }),
  );
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") {
    await caches.delete(CACHE_NAME).catch(() => undefined);
    throw failure.reason;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(cacheAppShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter(
              (name) =>
                name !== CACHE_NAME &&
                name.startsWith(CACHE_PREFIX) &&
                /^[a-f0-9]{16}$/.test(name.slice(CACHE_PREFIX.length)),
            )
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!isProjectRequest(request)) return;

  const isDocument =
    request.mode === "navigate" || request.destination === "document";
  const needsFreshness = ["script", "style", "manifest"].includes(
    request.destination,
  );
  const isCacheFirstAsset = ["font", "image"].includes(request.destination);

  if (isDocument || needsFreshness) event.respondWith(networkFirst(request));
  else if (isCacheFirstAsset) event.respondWith(cacheFirst(request));
});
