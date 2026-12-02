
"use strict";

/* ==========================================
   STUDYFLOW - SERVICE WORKER
   Cache y funcionamiento offline
========================================== */

const CACHE_NAME = "studyflow-v9";

const APP_FILES = [
    "./",
    "./index.html",
    "./manifest.json",
    "./css/styles.css",
    "./js/database.js",
    "./js/app.js",
    "./js/enhancements.js",
    "./js/install.js",
    "./js/api.js",
    "./js/sync.js",
    "./js/auth-sync.js",
    "./js/supabase-config.js",
    "./assets/icons/icon-192.png",
    "./assets/icons/icon-512.png"
];

// INSTALAR
self.addEventListener("install", event => {

    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(APP_FILES))
            .then(() => self.skipWaiting())
    );

});

// ACTIVAR Y LIMPIAR CACHÉS ANTIGUAS
self.addEventListener("activate", event => {

    event.waitUntil(
        caches.keys()
            .then(cacheNames => {
                return Promise.all(
                    cacheNames
                        .filter(name =>
                            name.startsWith("studyflow-") &&
                            name !== CACHE_NAME
                        )
                        .map(name => caches.delete(name))
                );
            })
            .then(() => self.clients.claim())
    );

});

// INTERCEPTAR PETICIONES
self.addEventListener("fetch", event => {

    const request = event.request;

    // Solo peticiones GET del mismo origen.
    if (
        request.method !== "GET" ||
        new URL(request.url).origin !== self.location.origin
    ) {
        return;
    }

    // Navegación: primero internet, después caché.
    if (request.mode === "navigate") {

        event.respondWith(
            fetch(request)
                .then(response => {
                    if (response.ok) {
                        const copy = response.clone();

                        caches.open(CACHE_NAME).then(cache => {
                            cache.put("./index.html", copy);
                        });
                    }

                    return response;
                })
                .catch(async () => {
                    return (
                        await caches.match(request) ||
                        await caches.match("./index.html")
                    );
                })
        );

        return;
    }

    // Recursos: primero caché, después internet.
    event.respondWith(
        caches.match(request).then(cachedResponse => {

            if (cachedResponse) {
                return cachedResponse;
            }

            return fetch(request).then(response => {

                if (response.ok) {

                    const copy = response.clone();

                    caches.open(CACHE_NAME).then(cache => {
                        cache.put(request, copy);
                    });
                }

                return response;
            });

        })
    );

});
