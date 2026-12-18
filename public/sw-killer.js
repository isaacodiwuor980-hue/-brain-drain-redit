/*!
 * MindSpool legacy service-worker cleanup.
 *
 * The app no longer registers a service worker. Older releases did register
 * /sw.js, so remove only that known legacy worker. Never clear Cache Storage:
 * it is origin-wide and may belong to other applications on the same origin.
 *
 * If the legacy worker currently controls this page, wait until its
 * registration is unregistered, then perform one cache-busting navigation.
 * The marker prevents a reload loop if the browser keeps the old controller
 * attached to the current document after unregister().
 */
(function () {
  var LEGACY_WORKER_PATH = "/sw.js";
  var RELOAD_MARKER = "swcleanup=2";

  function workerPath(worker) {
    if (!worker || typeof worker.scriptURL !== "string") return null;
    try {
      var parsed = new URL(worker.scriptURL, window.location.href);
      if (parsed.origin !== window.location.origin) return null;
      return parsed.pathname;
    } catch (_) {
      return null;
    }
  }

  function isLegacyRegistration(registration) {
    if (!registration) return false;
    var worker = registration.active || registration.waiting || registration.installing;
    return workerPath(worker) === LEGACY_WORKER_PATH;
  }

  function isLegacyController(controller) {
    return workerPath(controller) === LEGACY_WORKER_PATH;
  }

  try {
    var serviceWorkers = navigator.serviceWorker;
    if (!serviceWorkers || typeof serviceWorkers.getRegistrations !== "function") return;

    var currentUrl = new URL(window.location.href);
    var alreadyReloaded = currentUrl.searchParams.get("swcleanup") === "2";
    var controlledByLegacyWorker = isLegacyController(serviceWorkers.controller);

    // Do not unregister workers owned by another app or another scope.
    serviceWorkers.getRegistrations()
      .then(function (registrations) {
        var legacyRegistrations = registrations.filter(isLegacyRegistration);
        if (legacyRegistrations.length === 0) return Promise.resolve([]);

        return Promise.all(legacyRegistrations.map(function (registration) {
          return Promise.resolve(registration.unregister()).catch(function () {
            return false;
          });
        }));
      })
      .catch(function () {
        // Cleanup is best-effort; the page must still boot.
      })
      .then(function () {
        if (!controlledByLegacyWorker || alreadyReloaded) return;

        currentUrl.searchParams.set("swcleanup", "2");
        // location.replace avoids leaving the stale-worker document in history.
        window.location.replace(currentUrl.pathname + currentUrl.search + currentUrl.hash);
      });
  } catch (_) {
    // Sandboxed/opaque origins may block ServiceWorkerContainer access.
    // Never let cleanup prevent the application module from loading.
  }
})();
