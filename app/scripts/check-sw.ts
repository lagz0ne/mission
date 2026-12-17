// Proof that the PWA opens from its service worker's cache (Done when 10). It starts the built server
// (dist/server) on a free port, opens the page and waits for the worker to hold it. Then it opens the page again:
// the page and its start code must come from the worker. Then it stops the server and opens the page a third time:
// the app must still draw. Then, the server still down, it drops the kept shell and opens the page a fourth time: the
// worker's offline page must show, say the server does not answer and count down to its next try. Then a proxy's
// 502 stands on the port (a deploy restart behind it): an open must still give the offline page, not the 502. Then it
// starts the server again on the same port: the offline page must open the app by itself, and the worker must keep
// that page as the shell again; an open that answers an error (a 404) with no shell kept keeps the shell too.
//   bun scripts/check-sw.ts
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { chromium } from "playwright";

const ledgers = await mkdtemp(tmpdir() + "/mission-sw-");
// The folder goes when the script ends, also on a throw or a failed check.
process.on("exit", () => rmSync(ledgers, { recursive: true, force: true }));
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(sig, () => process.exit(code));

/** The built server on a port (0: a free one), and the url it says it listens on. */
const serve = async (port: string) => {
  const server = Bun.spawn(["dist/server"], {
  env: {
    ...process.env,
    PORT: port,
    NODE_ENV: "production",
    // A service worker needs a secure context: 127.0.0.1 is one, the 0.0.0.0 a bare HOST gives is not.
    HOST: "127.0.0.1",
    // The sign-in gate is checked on its own (scripts/check-gate.ts).
    APP_GATE: "off",
    APP_LEDGER_DIR: ledgers,
    OTEL_SERVICE_NAME: "mission-check-sw",
    VICTORIA_TRACES_URL: "http://127.0.0.1:9/traces",
    VICTORIA_LOGS_URL: "http://127.0.0.1:9/logs",
  },
  stdout: "pipe",
  stderr: "ignore",
});

  // The server says where it listens: "tinker: listening on <url>".
  let said = "";
  const reader = server.stdout.getReader();

  while (!/listening on (\S+)/.test(said)) {
    const { value, done } = await reader.read();
    if (done) throw new Error("dist/server ended before it listened: " + said);
    said += new TextDecoder().decode(value);
  }
  reader.releaseLock();

  return { server, url: /listening on (\S+)/.exec(said)?.[1] ?? "" };
};

const { server, url } = await serve("0");
const browser = await chromium.launch();
const page = await browser.newPage();
const fails: string[] = [];

await page.goto(url, { waitUntil: "load" });

await page.evaluate(
  "navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done)))",
);

// The first open loads the chat screens' files a second after its load (cmds/browser.tsx), maybe before the worker
// held the page: they land before the second open counts.
await page.waitForTimeout(2500);
await page.waitForLoadState("networkidle");

// The second open: the page and every start file from the worker.
const seen: { url: string; worker: boolean }[] = [];

page.on("response", (response) => {
  seen.push({ url: response.url(), worker: response.fromServiceWorker() });
});

await page.reload({ waitUntil: "load" });
// The start code: the page, its scripts and styles. A font the page loaded before the worker held it may come
// from the browser's memory cache instead; the worker keeps it from the next load.
const start = seen.filter((one) => one.url === url || /\/assets\/.+\.(js|css)$/.test(one.url));
const missed = start.filter((one) => !one.worker);
if (!start.length) fails.push("the second open loaded nothing");
if (missed.length) fails.push("not from the worker: " + missed.map((one) => one.url).join(", "));

// The third open, with the server down: the app still draws.
server.kill();
await server.exited;

await page
  .reload({ waitUntil: "load" })
  .catch((error: unknown) => fails.push("offline open: " + String(error)));

const drawn = await page
  .waitForFunction("document.getElementById('app')?.childElementCount > 0", undefined, {
    timeout: 10000,
  })
  .then(() => true)
  .catch(() => false);

if (!drawn) fails.push("offline, the app drew nothing");

// The fourth open, the server down and no shell kept (a first open, or a session that ran out): the offline page.
await page.evaluate("caches.keys().then((names) => Promise.all(names.map((name) => caches.open(name).then((cache) => cache.delete('/')))))");

await page
  .reload({ waitUntil: "load" })
  .catch((error: unknown) => fails.push("open with no shell: " + String(error)));

const offlineText = await page
  .waitForFunction("document.querySelector('[data-offline-next]')?.textContent.includes('Next try in')", undefined, {
    timeout: 10000,
  })
  .then(() => page.evaluate("document.body.innerText"))
  .then(String)
  .catch(() => "");

if (!offlineText.includes("Mission's server does not answer")) {
  fails.push("no shell and the server down: no offline page that says so: " + JSON.stringify(offlineText.slice(0, 200)));
}

if (!offlineText.includes("Retry now")) fails.push("the offline page has no Retry now");

// A proxy in front of a server that restarts answers 502: the offline page, not the proxy's error page.
const proxy = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(new URL(url).port),
  fetch: () => new Response("Bad Gateway", { status: 502 }),
});

await page
  .reload({ waitUntil: "load" })
  .catch((error: unknown) => fails.push("open behind a 502: " + String(error)));

const gatewayText = await page
  .waitForFunction("document.querySelector('[data-offline-next]')?.textContent.includes('Next try in')", undefined, {
    timeout: 10000,
  })
  .then(() => page.evaluate("document.body.innerText"))
  .then(String)
  .catch(() => page.evaluate("document.body.innerText").then(String));

if (!gatewayText.includes("Mission's server does not answer")) {
  fails.push("a proxy's 502: no offline page: " + JSON.stringify(gatewayText.slice(0, 200)));
}

await proxy.stop(true);

// The server back on the same port: the offline page opens the app by itself, at its next try (10 s).
const again = await serve(new URL(url).port);

// Polled by hand: the page reloads in the middle, which ends a waitForFunction.
let back = false;

for (const end = Date.now() + 25000; !back && Date.now() < end; await Bun.sleep(250)) {
  back = await page
    .evaluate("!document.querySelector('[data-offline-what]') && document.getElementById('app')?.childElementCount > 0")
    .then(Boolean)
    .catch(() => false);
}

if (!back) fails.push("the server back: the offline page did not open the app");

// The page that opened with no shell is the shell again: the next open needs no network.
let kept = false;

for (const end = Date.now() + 10000; !kept && Date.now() < end; await Bun.sleep(250)) {
  kept = await page
    .evaluate("caches.match('/').then(Boolean)")
    .then(Boolean)
    .catch(() => false);
}

if (!kept) fails.push("an open with no shell kept no shell");

// With no shell kept, an open of another page (the offline page itself here) keeps the shell, never that page.
await page.evaluate("caches.keys().then((names) => Promise.all(names.map((name) => caches.open(name).then((cache) => cache.delete('/')))))");
await page.goto(url + "offline.html", { waitUntil: "load" }).catch(() => undefined);

let shellText = "";

for (const end = Date.now() + 10000; !shellText && Date.now() < end; await Bun.sleep(250)) {
  shellText = await page
    .evaluate("caches.match('/').then((kept) => (kept ? kept.text() : ''))")
    .then(String)
    .catch(() => "");
}

if (!shellText) fails.push("an open of another page with no shell kept no shell");
if (shellText.includes("data-offline-what")) fails.push("the offline page was kept as the shell");

// With no shell kept, an open whose answer is an error (a 404 here) while "/" is fine keeps the shell all the same.
// The offline page's timer fetches "/" and reloads, which keeps the shell too. So a marker page (no script, no timer)
// stands as the shell; its open shows it, and the worker's revalidate puts the real shell over it. Once the marker is
// gone (that put is done, so it cannot race the delete), the shell is dropped and seen gone right before the open.
// The marker goes in with no offline page's timer running: about:blank ends the offline page, then a sign-in path
// gives the origin's caches back. The server answers it with the app page (index.html for /*), which loads, but the
// worker neither answers that open nor keeps it (it lets a sign-in path go to the network as it is).
const marker = "<!doctype html><title>check-sw marker</title>";

await page.goto("about:blank").catch(() => undefined);
await page.goto(url + "oauth2/check-sw", { waitUntil: "load" }).catch(() => undefined);

const cacheNames = await page
  .evaluate("caches.keys()")
  .then((names) => (Array.isArray(names) ? names.length : 0))
  .catch(() => 0);

if (!cacheNames) fails.push("no cache to put the marker in before the 404 step");

const putMarker = () => page
  .evaluate(
    `caches.keys().then((names) => Promise.all(names.map((name) => caches.open(name).then((cache) => cache.put('/', new Response(${JSON.stringify(marker)}, { headers: { "content-type": "text/html" } }))))))`,
  )
  .catch((error: unknown) => fails.push("the marker was not put: " + String(error)));

// A router can reload as soon as a stale import fails. The fresh shell must already be cached when that 404
// reaches the page; otherwise the old page can open just as its start files are being pruned.
await putMarker();
const shellNow = "caches.match('/').then((kept) => (kept ? kept.text() : ''))";
const chunk = await page.evaluate("fetch('/assets/no-such-chunk.js').then((reply) => reply.status)");
const afterChunk = await page.evaluate(shellNow).then(String);

if (chunk !== 404) fails.push("a missing script did not keep its 404: " + String(chunk));
if (!afterChunk || afterChunk === marker) fails.push("a missing script failed before the new shell was kept");

await putMarker();
await page.goto(url, { waitUntil: "load" }).catch(() => undefined);

let keptNew = false;

for (const end = Date.now() + 10000; !keptNew && Date.now() < end; await Bun.sleep(250)) {
  const text = await page.evaluate(shellNow).then(String).catch(() => "");
  keptNew = text !== "" && text !== marker;
}

if (!keptNew) fails.push("the marker's open before the 404 step kept no new shell");

await page.evaluate("caches.keys().then((names) => Promise.all(names.map((name) => caches.open(name).then((cache) => cache.delete('/')))))");
await Bun.sleep(500);

const goneBefore = await page
  .evaluate("caches.match('/').then((kept) => !kept)")
  .then(Boolean)
  .catch(() => false);

if (!goneBefore) fails.push("the shell was kept again before the open of a missing file");

const missing = await page
  .goto(url + "assets/no-such-file.js", { waitUntil: "load" })
  .then((response) => response?.status() ?? 0)
  .catch(() => 0);

let keptAfterError = false;

for (const end = Date.now() + 10000; !keptAfterError && Date.now() < end; await Bun.sleep(250)) {
  keptAfterError = await page
    .evaluate("caches.match('/').then(Boolean)")
    .then(Boolean)
    .catch(() => false);
}

if (missing < 400) fails.push("an open of a missing file did not answer an error: " + missing);

if (!keptAfterError) {
  fails.push("an open that answered " + missing + " with no shell kept no shell");
}

again.server.kill();
await again.server.exited;
await browser.close();

console.log(
  fails.length
    ? "check-sw: FAILED\n" + fails.join("\n")
    : "check-sw: OK: " + start.length + " start files from the worker; offline it draws; with no shell the offline page shows (a 502 too), and opens the app when the server is back, which is kept; another page is never kept as the shell, nor is an error page's open left without one",
);

process.exit(fails.length ? 1 : 0);
