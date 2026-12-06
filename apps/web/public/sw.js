/*
 * Personal OS service worker — makes the app installable and opens instantly.
 *
 * Privacy: it caches ONLY the app shell (page, icons, content-hashed assets).
 * Requests to /api/ are never intercepted or stored, so your data stays in
 * your database and is always fresh.
 */
// One cache per release: the page registers this file as /sw.js?v=<build id>, so each release installs
// a new worker with its own cache, and `activate` below deletes every older one (their hashed files
// would otherwise pile up, a few MB per release).
const SHELL = "ppos-shell-" + (new URL(self.location.href).searchParams.get("v") || "dev");
const PRECACHE = ["/", "/favicon.svg", "/manifest.webmanifest", "/icon-192.png"];

// Shown when the server is not running (instead of an app that can only say "Loading…").
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Personal OS</title>
<body style="font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fafafa;color:#1d1d22">
<main style="max-width:28rem;padding:24px"><h1 style="margin:0 0 8px">Personal OS isn't running</h1>
<p>Start it on this computer with <code>ppos serve</code>. This page reconnects by itself.</p>
<button onclick="location.reload()" style="padding:8px 14px;font:inherit">Try again</button></main>
<script>setInterval(function(){fetch("/",{cache:"no-store"}).then(function(r){if(r.ok)location.reload()}).catch(function(){})},3000)</script></body>`;

self.addEventListener("install", (event) => {
  // Calls to /api go straight to the network without waking this worker (a page that is closing
  // can then still deliver its last save). Browsers without the Static Routing API ignore this.
  try {
    event.addRoutes?.([{ condition: { urlPattern: "/api/*" }, source: "network" }]);
  } catch {
    /* older browser */
  }
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/assets/")) {
    // content-hashed file names: cache first, forever
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) caches.open(SHELL).then((c) => c.put(req, res.clone()));
            return res;
          }),
      ),
    );
    return;
  }
  if (req.mode === "navigate") {
    // always try the network (fresh shell + session cookie); fall back to the cached shell
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) caches.open(SHELL).then((c) => c.put("/", res.clone()));
          return res;
        })
        .catch(() => new Response(OFFLINE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } })),
    );
  }
});
