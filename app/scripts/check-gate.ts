// Proof of the sign-in gate on the built server (Done when 11). It starts dist/server with a gate and a fresh password
// file, then checks: a screen with no session goes to the sign-in page; a call on the socket with no session is
// refused; a wrong password goes back to the form; the right one gets a cookie that opens the screens and the socket.
//   bun scripts/check-gate.ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";

import { chromium } from "playwright";

const folder = await mkdtemp(tmpdir() + "/mission-gate-");
const file = folder + "/app-password";

const server = Bun.spawn(["dist/server"], {
  env: {
    ...process.env,
    PORT: "0",
    NODE_ENV: "production",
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

expect(
  !answer.includes("refused") && answer !== "socket error",
  "with the cookie, the socket refused: " + answer.slice(0, 120),
);

await browser.close();
server.kill();
await server.exited;
console.log(fails.length ? "check-gate: FAILED\n" + fails.join("\n") : "check-gate: OK");
process.exit(fails.length ? 1 : 0);
