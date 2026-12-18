// Mission's service worker: the app opens from its cache, as an app shell. It is Workbox's precache and
// stale-while-revalidate written out by hand, so there is no build step. The shell is "/" plus the files it
// names. Any other /assets/ file is kept the first time it loads; a hashed name never changes. Calls to
// /api and /rpc use the network. Background telemetry asks for a 401 when signed out. A sign-in in front of the app (the server's own /login, or a proxy's
// /oauth2/) is never the shell: when the network says the session is gone, the shell is dropped and the opening page reloads.
// It also shows the server's push notifications, and a tap on one opens its screen. A page that cannot open (no shell
// kept, and no network or no server) gets the offline page, kept at install: it says which, and opens the app once the
// server answers again. A page whose live link stays down asks how the shell answers ("probe", src/shell/connection.ts).
const CACHE = "mission-shell-v2";
const SHELL = "/";
const OFFLINE = "/offline.html";

// With skip-provider-button the proxy starts OAuth on the first redirect. Even a manual
// fetch can replace another tab's CSRF cookie. Ask for its API refusal (401) on background
// reads. Mission itself serves the same HTML or hashed asset to an authenticated request.
const background = { accept: "application/json" };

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

/** Keeps a page as the shell, with the files it names; a new shell drops the files only the old one named. Says
 * whether it kept it. */
const keep = async (response) => {
  // Only a whole page counts. A redirect (to a sign-in) or an error is not the shell.
  if (!response.ok || response.redirected || response.type !== "basic") return false;

  // The page carries its first data, so it changes each time; only the files it names that are new are fetched.
  const cache = await caches.open(CACHE);
  const files = named(await response.clone().text());
  const old = await cache.match(SHELL);
  const before = old ? named(await old.text()) : [];
  const fresh = files.filter((file) => !before.includes(file));

  await cache.addAll(fresh.map((file) => new Request(file, { headers: background })));
  await cache.put(SHELL, response);
  if (old && fresh.length) await prune(cache, files);
  return true;
};

/** The shell as the network has it now. A redirect stays a redirect, so a sign-in shows as one. */
const ask = (signal) =>
  fetch(SHELL, { cache: "no-cache", headers: background, redirect: "manual", signal });

/** The network sent the shell to a sign-in: the session is gone. */
const out = (response) =>
  response.type === "opaqueredirect" || response.status === 401 || response.status === 403;

/** Only the new page reloads into sign-in. Reloading every tab starts competing sign-ins.
 * Other tabs have their own signed-out banner and explicit Sign in link (shell/frame.tsx). */
const signedOut = async (event) => {
  const opened = await self.clients.get(event.resultingClientId).catch(() => undefined);
  if (!opened) return;
  const cache = await caches.open(CACHE);
  await cache.delete(SHELL);
  opened.postMessage("signed-out");
};

/** Keeps the offline page: only the page itself (its marker), never a sign-in or the app sent in its place. */
const keepOffline = async () => {
  // a fetch that hangs ends after 8 s, as no answer
  const response = await fetch(OFFLINE, {
    headers: background,
    cache: "no-cache",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || response.type !== "basic") return;
  if (!(await response.clone().text()).includes("data-offline-what")) return;
  const cache = await caches.open(CACHE);
  await cache.put(OFFLINE, response);
};

/** The shell kept, or the install fails: the older worker and its cache stay, so a rename never drops a working shell. */
const keepShell = async () => {
  if (!(await keep(await ask()))) throw new Error("the shell was not kept");
};

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([keepShell(), keepOffline()]).then(() => self.skipWaiting()));
});

/** The caches of older workers go (Workbox's cleanupOutdatedCaches): a new name holds all this one needs. */
const tidy = async () => {
  for (const name of await caches.keys()) {
    if (name.startsWith("mission-shell-") && name !== CACHE) await caches.delete(name);
  }
};

self.addEventListener("activate", (event) =>
  event.waitUntil(tidy().then(() => self.clients.claim())),
);

// A page on an older build found a file gone: it asks for the new shell before it reloads (src/shell/stale.ts). It
// reloads only on "refreshed": a shell not kept would load the old build again.
self.addEventListener("message", (event) => {
  if (event.data !== "refresh") return;
  event.waitUntil(
    ask()
      .then(keep)
      .catch(() => false)
      .then((kept) => event.source?.postMessage(kept ? "refreshed" : "refresh-failed")),
  );
});

// A page's live link stays down (src/shell/connection.ts): how does the shell answer? "ok", "out" (a sign-in: the
// session is gone), or "down" (no network, no server, or an error in its place). The answer goes back on the port.
self.addEventListener("message", (event) => {
  if (event.data !== "probe") return;
  event.waitUntil(
    ask()
      .then(
        (response) => (out(response) ? "out" : response.ok ? "ok" : "down"),
        () => "down",
      )
      .then((said) => event.ports[0]?.postMessage(said)),
  );
});

/**
 * The offline page, for a page that cannot open. None kept (an older worker's install, or the install got something
 * else): one more try to keep it, else the answer given (a proxy's 502), else the network's own error.
 */
const offline = async (given = Response.error()) => {
  const kept = await caches.match(OFFLINE);
  if (kept) return kept;
  await keepOffline().catch(() => undefined);
  return (await caches.match(OFFLINE)) ?? given;
};

/** A proxy in front of a server that is down or restarting (a deploy) answers one of these. */
const gateway = (response) => [502, 503, 504].includes(response.status);

/**
 * No shell kept: the network's answer; then the shell is kept again, fetched as the other callers do (this answer may
 * be another page, an icon, a 404 or a 500 while "/" is fine). Not after a sign-in: the session is gone. No answer, or
 * a proxy's error: the offline page.
 */
const network = async (event, cached) => {
  const response = await fetch(event.request).catch(() => null);
  if (!response) return cached ?? offline();
  if (cached && response.status >= 500) return cached;
  if (gateway(response)) return offline(response);

  if (out(response)) {
    if (cached) await (await caches.open(CACHE)).delete(SHELL);
  } else {
    event.waitUntil(
      ask()
        .then(keep)
        .catch(() => false),
    );
  }
  return response;
};

/** A page opens from the cached shell at once; the network updates the shell for the next open. */
const shell = async (event) => {
  const cached = await caches.match(SHELL);
  // A browser without a resulting ID cannot single out the opening page for a reload.
  // Let its own navigation handle sign-in, keeping the cached page for offline use.
  if (!cached || !event.resultingClientId) return network(event, cached);

  const fresh = ask().then((response) => (out(response) ? signedOut(event) : keep(response)));
  event.waitUntil(fresh.catch(() => undefined));
  return cached;
};

/** The server's sign-in page and a proxy's sign-in steps go to the network as they are. */
const signIn = (path) => path === "/login" || path.startsWith("/oauth2/");

// A router may reload as soon as a chunk goes missing. Keep the new shell first, so it cannot open the
// old one as its start files are pruned. Share one attempt across missing dependencies, bounded as in
// shell.stale.refresh. On failure the caller still gets the original 404.
let refreshing;

const beforeReload = async () => {
  const signal = AbortSignal.timeout(2000);
  const limit = new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
  await Promise.race([
    ask(signal)
      .then(keep)
      .catch(() => false),
    limit,
  ]);
  refreshing = undefined;
};

const readBackground = async (request) => {
  const headers = new Headers(request.headers);
  headers.set("accept", background.accept);
  const response = await fetch(request, { headers, redirect: "manual" });
  return response.type === "opaqueredirect" ? Response.error() : response;
};

/** A hashed file: from the cache, else from the network, and kept. */
const asset = async (request) => {
  const cached = await caches.match(request);
  if (cached) return cached;

  const response = await readBackground(request);
  if (response.status === 404 && /\.(js|css)$/.test(new URL(request.url).pathname)) {
    refreshing ??= beforeReload();
    await refreshing;
  }
  // Only the file itself is kept: never an error, a sign-in or a page sent in its place.
  if (response.ok && !response.headers.get("content-type")?.startsWith("text/html")) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
};

// Push (src/push): the server sends { title, body, url, tag }. A newer note with the same tag replaces the older one,
// so a mission shows one line, its latest.
self.addEventListener("push", (event) => {
  const note = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(note.title ?? "Mission", {
      body: note.body ?? "",
      tag: note.tag,
      renotify: Boolean(note.tag),
      icon: "/icon-192.png",
      data: { url: note.url ?? "/" },
    }),
  );
});

/** A tap on a note opens its screen: in a window of the app that is open already, else in a new one. */
const open = async (url) => {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const page = pages.find((one) => "focus" in one);
  if (!page) return self.clients.openWindow(url);

  await page.focus();
  return page.navigate(url).catch(() => self.clients.openWindow(url));
};

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(new URL(event.notification.data?.url ?? "/", self.location.origin).href));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // A tab can flush telemetry as it leaves for sign-in. Do not start another OAuth flow.
  if (request.method === "POST" && url.pathname === "/api/telemetry") {
    event.respondWith(readBackground(request));
    return;
  }
  if (request.method !== "GET") return;

  if (request.mode === "navigate" && !signIn(url.pathname)) event.respondWith(shell(event));
  else if (url.pathname.startsWith("/assets/")) event.respondWith(asset(request));
});
