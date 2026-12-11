// Mission's service worker: the app opens from its cache, as an app shell. It is Workbox's precache and
// stale-while-revalidate written out by hand, so there is no build step. The shell is "/" plus the files it
// names. Any other /assets/ file is kept the first time it loads; a hashed name never changes. Calls to
// /api and /rpc go straight to the network.
const CACHE = "mission-shell-v1";
const SHELL = "/";

/** The /assets/ files a page names: its start code, styles and the preloads. */
const named = (html) => [
  ...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1])),
];

/** Drops the /assets/ files the new shell does not name. */
const prune = async (cache, files) => {
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/assets/") && !files.includes(path)) await cache.delete(request);
  }
};

/** Keeps a page as the shell, with the files it names; a new shell drops the files only the old one named. */
const keep = async (response) => {
  // Only a whole page counts. A redirect (to a sign-in) or an error is not the shell.
  if (!response.ok || response.redirected || response.type !== "basic") return;

  // The page carries its first data, so it changes each time; only the files it names that are new are fetched.
  const cache = await caches.open(CACHE);
  const files = named(await response.clone().text());
  const old = await cache.match(SHELL);
  const before = old ? named(await old.text()) : [];
  const fresh = files.filter((file) => !before.includes(file));

  await cache.addAll(fresh);
  await cache.put(SHELL, response);
  if (old && fresh.length) await prune(cache, files);
};

self.addEventListener("install", (event) => {
  event.waitUntil(
    fetch(SHELL, { cache: "no-cache" })
      .then(keep)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** A page opens from the cached shell at once; the network updates the shell for the next open. */
const shell = async (event) => {
  const cached = await caches.match(SHELL);
  const fresh = fetch(SHELL, { cache: "no-cache" }).then(async (response) => {
    await keep(response.clone());
    return response;
  });
  if (!cached) return fresh.catch(() => fetch(event.request));

  event.waitUntil(fresh.catch(() => undefined));
  return cached;
};

/** A hashed file: from the cache, else from the network, and kept. */
const asset = async (request) => {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
};

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  // The sign-in page is the server's own, not the app's shell.
  if (request.mode === "navigate" && url.pathname !== "/login") event.respondWith(shell(event));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(asset(request));
});
