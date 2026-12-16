/* Daybook offline shell. Bump CACHE when you change any file in SHELL. */

const CACHE = "daybook-v0.8";
let replacingPrevious = false;

const SHELL = [
  "./",
  "./index.html",
  "./css/app.css",
  "./js/app.js",
  "./js/util.js",
  "./js/storage.js",
  "./js/drag.js",
  "./js/sync.js",
  "./js/firebase-config.js",
  "./js/firebase-adapter.js",
  "./vendor/firebase/firebase-app.js",
  "./vendor/firebase/firebase-auth.js",
  "./vendor/firebase/firebase-firestore.js",
  "./manifest.webmanifest",
  "./favicon.ico",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/favicon-32.png",
];

self.addEventListener("install", (event) => {
  replacingPrevious = Boolean(self.registration.active);
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

function clientWillReload(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 400);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      resolve(true);
    };
    try {
      client.postMessage({ type: "daybook-updated", cache: CACHE }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
    if (!replacingPrevious) return;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    await Promise.all(clients.map(async (client) => {
      // A current page answers and reloads itself when nobody is editing.
      // A page from the previous build does not, so open this build for it.
      const willReload = await clientWillReload(client);
      if (willReload) return;
      try {
        await client.navigate(client.url);
      } catch {
        /* The page was already closing. */
      }
    }));
  })());
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "daybook-skip-waiting") {
    self.skipWaiting();
    return;
  }
  if (data.type === "daybook-version" && event.ports[0]) {
    event.ports[0].postMessage({ cache: CACHE });
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // GitHub Pages caches sw.js for ten minutes. Leave it to the browser so an
  // update check can revalidate instead of sticking to this shell's copy.
  if (url.pathname.endsWith("/sw.js")) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    } catch (error) {
      if (request.mode === "navigate") {
        return (await cache.match("./index.html")) || (await cache.match("./"));
      }
      throw error;
    }
  })());
});
