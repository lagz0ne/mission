// Proof of the sign-in error page (auth/error.html), as oauth2-proxy draws it in front of Mission. It starts a
// local oauth2-proxy (a dummy GitHub client, on 127.0.0.1) with this repo's template, opens two of its errors in a
// browser and reads what the page says:
//   - Mission's server down behind the proxy (a 502 with the dial error): "Mission isn't answering", Try again.
//   - GitHub's sign-in cancelled (access_denied on the callback): still the sign-in words, Sign in again.
// The binary: OAUTH2_PROXY, else oauth2-proxy on PATH. Prints "evidence: <png>" of the 502 page.
//   OAUTH2_PROXY=<bin> bun scripts/check-auth-error.ts
import { tmpdir } from "node:os";

import { chromium } from "playwright";

const port = 20000 + Math.floor(Math.random() * 10000);

const proxy = Bun.spawn(
  [
    process.env.OAUTH2_PROXY || "oauth2-proxy",
    "--provider=github",
    "--client-id=check",
    "--client-secret=check",
    `--cookie-secret=${crypto.randomUUID().replaceAll("-", "")}`,
    "--email-domain=*",
    // nothing listens on port 9: the proxy's dial fails, as when Mission's server is down
    "--upstream=http://127.0.0.1:9/",
    `--http-address=127.0.0.1:${port}`,
    `--custom-templates-dir=${import.meta.dir}/../auth`,
    "--show-debug-on-error",
    "--skip-auth-route=^/down",
    "--cookie-secure=false",
  ],
  { stdout: "ignore", stderr: "pipe" },
);

const base = `http://127.0.0.1:${port}`;

for (let i = 0; i < 50; i++) {
  const up = await fetch(`${base}/ping`).then(
    () => true,
    () => false,
  );

  if (up) break;
  await Bun.sleep(100);
}

const browser = await chromium.launch();
const page = await browser.newPage();
const fails: string[] = [];

const down = await page.goto(`${base}/down`);

// read at once: a template without a part says null, rather than waiting for it
const said: {
  title: string | null;
  button: string | null;
  href: string | null;
  where: string | null;
} = await page.evaluate(
  `({ title: document.querySelector("h1")?.textContent ?? null,
      button: document.querySelector("[data-again]")?.textContent ?? null,
      href: document.querySelector("[data-again]")?.href ?? null,
      where: document.querySelector("header span")?.textContent ?? null })`,
);

const downSays = { status: down?.status(), ...said };
const shot = `${tmpdir()}/check-auth-error-502.png`;
await page.screenshot({ path: shot });
if (downSays.status !== 502) fails.push(`down: status ${downSays.status}, not 502`);
if (downSays.title !== "Mission isn't answering") fails.push(`down: title "${downSays.title}"`);
if (downSays.button?.trim() !== "Try again") fails.push(`down: button "${downSays.button}"`);
if (downSays.href !== `${base}/down`) fails.push(`down: Try again goes to ${downSays.href}`);
if (downSays.where !== "502 · server") fails.push(`down: header "${downSays.where}"`);

await page.goto(`${base}/oauth2/callback?error=access_denied&state=x`);

const cancelled: { title: string | null; button: string | null } = await page.evaluate(
  `({ title: document.querySelector("h1")?.textContent ?? null,
      button: document.querySelector("[data-again]")?.textContent ?? null })`,
);

if (cancelled.title !== "GitHub sign-in was cancelled") {
  fails.push(`cancelled: title "${cancelled.title}"`);
}

if (cancelled.button?.trim() !== "Sign in again") {
  fails.push(`cancelled: button "${cancelled.button}"`);
}

await browser.close();
proxy.kill();
await proxy.exited;

console.log(`502: ${JSON.stringify(downSays)}`);
console.log(`cancelled: ${JSON.stringify(cancelled)}`);
console.log(`evidence: ${shot}`);
console.log(fails.length === 0 ? "PASS" : `FAIL: ${fails.join("; ")}`);
process.exit(fails.length === 0 ? 0 : 1);
