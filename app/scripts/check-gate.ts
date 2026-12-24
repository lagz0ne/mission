// Proof of the sign-in gate on the built server (Done when 11). It starts dist/server with a gate and a fresh password
// file, then checks: a screen with no session goes to the sign-in page; a call on the socket with no session is
// refused; a wrong password goes back to the form; the right one gets a cookie that opens the screens and the socket;
// when the session is gone, an open from the service worker's cached shell ends on the sign-in page. The socket
// compresses its frames (permessage-deflate) for a browser that offers it.
//   bun scripts/check-gate.ts
import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { chromium } from "playwright";

const folder = await mkdtemp(tmpdir() + "/mission-gate-");
const file = folder + "/app-password";
// The folder goes when the script ends, also on a throw or a failed check.
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(sig, () => process.exit(code));

const server = Bun.spawn(["dist/server"], {
  env: {
    ...process.env,
    PORT: "0",
    NODE_ENV: "production",
    // A service worker needs a secure context: 127.0.0.1 is one, the 0.0.0.0 a bare HOST gives is not.
    HOST: "127.0.0.1",
    APP_PASSWORD_FILE: file,
    APP_LEDGER_DIR: folder,
    OTEL_SERVICE_NAME: "mission-check-gate",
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

const url = new URL(/listening on (\S+)/.exec(said)?.[1] ?? "");
const fails: string[] = [];

const expect = (ok: boolean, what: string) => {
  if (!ok) fails.push(what);
};

/** One call on the socket from a browser tab, with the session cookie or none: the first answer's text. */
const browser = await chromium.launch();

const call = async (cookie: string) => {
  const context = await browser.newContext();
  const value = cookie.split("=")[1];
  if (value) await context.addCookies([{ name: "mission", value, url: url.origin }]);

  const page = await context.newPage();
  await page.goto(new URL("/login", url).href);
  const answer = await page.evaluate(
    "new Promise((done) => { const s = new WebSocket(location.origin.replace('http', 'ws') + '/rpc'); " +
      "s.onopen = () => s.send(JSON.stringify([{ i: 1, a: 'board.read', t: '{}' }])); " +
      "s.onmessage = (e) => { done(String(e.data)); s.close(); }; s.onerror = () => done('socket error'); })",
  );
  await context.close();
  return String(answer);
};

const bare = await fetch(url, { redirect: "manual" });

expect(
  bare.status === 303 && bare.headers.get("location") === "/login",
  "a screen with no session: " + bare.status,
);

expect(
  said.includes("made the sign-in password at first start"),
  "the server did not say it made the password",
);

const form = await fetch(new URL("/login", url));
expect((await form.text()).includes('action="/api/login"'), "no sign-in form at /login");
expect((await call("")).includes("refused"), "the socket took a call with no session");

const password = (await Bun.file(file).text()).trim();
expect(!said.includes(password), "the server printed the password");

const login = (given: string) => {
  const body = new FormData();
  body.set("password", given);
  return fetch(new URL("/api/login", url), { method: "POST", body, redirect: "manual" });
};

const wrong = await login("not-it");

expect(
  wrong.headers.get("location") === "/login?wrong" && !wrong.headers.get("set-cookie"),
  "a wrong password got in",
);

const right = await login(password);
const cookie = (right.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

expect(
  right.headers.get("location") === "/" && cookie.startsWith("mission="),
  "the right password got no cookie",
);

const inside = await fetch(url, { headers: { cookie }, redirect: "manual" });

expect(
  inside.status === 200 && (await inside.text()).includes('id="first"'),
  "with the cookie, no screen: " + inside.status,
);

const answer = await call(cookie);

// What the socket agreed with the browser on: Chromium offers permessage-deflate.
const signedIn = await browser.newContext();

await signedIn.addCookies([
  { name: "mission", value: cookie.split("=")[1] ?? "", url: url.origin },
]);

const probe = await signedIn.newPage();

await probe.goto(new URL("/login", url).href);

const agreed = await probe.evaluate(
  "new Promise((done) => { const s = new WebSocket(location.origin.replace('http', 'ws') + '/rpc'); " +
    "s.onopen = () => { done(s.extensions); s.close(); }; s.onerror = () => done('socket error'); })",
);

await signedIn.close();

expect(
  String(agreed).startsWith("permessage-deflate"),
  "the socket is not compressed: " + String(agreed),
);

expect(
  !answer.includes("refused") && answer !== "socket error",
  "with the cookie, the socket refused: " + answer.slice(0, 120),
);

// Signed in, the worker keeps the shell. With the cookie gone, the next open shows the cached shell, the worker finds
// the redirect to the sign-in, and the page reloads onto it.
const again = await browser.newContext();
await again.addCookies([{ name: "mission", value: cookie.split("=")[1] ?? "", url: url.origin }]);
const tab = await again.newPage();
await tab.goto(url.href);

await tab.evaluate(
  "navigator.serviceWorker.ready.then(() => navigator.serviceWorker.controller || new Promise((done) => navigator.serviceWorker.addEventListener('controllerchange', done)))",
);

const kept = await tab.evaluate(
  "(async () => { for (let i = 0; i < 20; i++) { if (await caches.match('/')) return true; await new Promise((done) => setTimeout(done, 250)); } return false; })()",
);

expect(kept === true, "signed in, the worker kept no shell");

// The built page draws itself: no browser test loads its start file (cmds/browser.tsx).
const drawn = await tab
  .waitForFunction(
    "!document.querySelector('[data-splash]') && document.querySelector('#app a[href=\"/settings\"]') !== null",
    undefined,
    { timeout: 15_000 },
  )
  .then(() => true)
  .catch(() => false);

expect(drawn, "signed in, the page drew nothing");

// A first open at Settings, as after its Update button: no worker is there yet, and the push row must still find one.
// Headless Chromium blocks notifications, so the row says blocked; "Unsupported here" means it found no worker.
const fresh = await browser.newContext();

await fresh.addCookies([{ name: "mission", value: cookie.split("=")[1] ?? "", url: url.origin }]);

const settings = await fresh.newPage();

await settings.goto(new URL("/settings", url).href);

const found = await settings
  .waitForFunction("document.body.innerText.includes('Notifications are blocked')", undefined, {
    timeout: 15_000,
  })
  .then(() => true)
  .catch(() => false);

expect(found, "a first open at Settings says this device gets no notifications");
await fresh.close();

await again.clearCookies();
await tab.goto(url.href);

const landed = await tab
  .waitForURL((now) => now.pathname === "/login", { timeout: 15_000 })
  .then(() => true)
  .catch(() => false);

expect(landed, "signed out, the cached shell did not go to the sign-in: " + tab.url());
await again.close();

await browser.close();
server.kill();
await server.exited;
console.log(fails.length ? "check-gate: FAILED\n" + fails.join("\n") : "check-gate: OK");
process.exit(fails.length ? 1 : 0);
