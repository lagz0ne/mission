// Proof that the PWA opens from its service worker's cache (Done when 10). It starts the built server
// (dist/server) on a free port, opens the page and waits for the worker to hold it. Then it opens the page again:
// the page and its start code must come from the worker. Then it stops the server and opens the page a third time:
// the app must still draw.
//   bun scripts/check-sw.ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { chromium } from "playwright";

const ledgers = await mkdtemp(tmpdir() + "/mission-sw-");

const server = Bun.spawn(["dist/server"], {
  env: {
    ...process.env,
    PORT: "0",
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

const url = /listening on (\S+)/.exec(said)?.[1] ?? "";
const browser = await chromium.launch();
const page = await browser.newPage();
const fails: string[] = [];

await page.goto(url, { waitUntil: "load" });

await page.evaluate(
  "navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done)))",
);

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

await browser.close();

console.log(
  fails.length
    ? "check-sw: FAILED\n" + fails.join("\n")
    : "check-sw: OK: " + start.length + " start files from the worker; offline it draws",
);

process.exit(fails.length ? 1 : 0);
