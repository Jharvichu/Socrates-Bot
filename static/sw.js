// Service Worker para Socrates Bot PWA
const CACHE_NAME = "socrates-bot-v7";
const STATIC_ASSETS = [
  "/",
  "/static/css/styles.css",
  "/static/js/settings.js",
  "/static/js/app.js",
  "/static/js/voice_interface.js",
  "/static/js/dictation_langs.js",
  "/static/js/editor.js",
  "/static/js/runners.js",
  "/static/js/grader.js",
  "/static/js/room.js",
  "/static/js/classes.js",
  "/static/js/teacher.js",
  "/static/js/workers/python.worker.js",
  "/static/js/workers/javascript.worker.js",
  "/static/js/workers/sql.worker.js",
  "/static/manifest.json",
  "/static/img/mascota/huevo.webp",
  "/static/img/mascota/aprendiz.webp",
  "/static/img/mascota/junior.webp",
  "/static/img/mascota/senior.webp",
  "/static/img/mascota/sabio.webp"
];

// Instalacion del service worker y almacenamiento en cache
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    })
  );
  self.skipWaiting();
});

// Activacion y limpieza de caches antiguas
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Estrategia de respuesta de red con respaldo en cache
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Solo la propia app (estaticos y pagina); la API y otros origenes van directo a la red
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) {
    return;
  }
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          return event.request.mode === "navigate" ? caches.match("/") : Response.error();
        });
      })
  );
});
