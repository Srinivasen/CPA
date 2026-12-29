const CACHE_NAME = "careping-vault-v2.3.7";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const urls = [
        "./",
        "./carepinglogo.png",
        "./index.html",
        "./decodeqr.js",
        "./manifest.json",
        "./qrcodegen.js",
        "./sw.js"
      ];

      for (let i = 0; i < urls.length; i++) {
        try {
          const res = await fetch(urls[i], { cache: "reload" });
          if (res.ok) {
            await cache.put(urls[i], res);
          }
        } catch (e) {}
      }
    })
  );

  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );

  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;

      return fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();

            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, copy);
            });
          }

          return res;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});
