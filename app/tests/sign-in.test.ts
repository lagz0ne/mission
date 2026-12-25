import { chromium, type Page } from "playwright";
import { expect, test } from "vite-plus/test";

// The worker is the production file. A signed-out request behaves like oauth2-proxy with
// skip-provider-button and one CSRF cookie. The first redirect replaces that cookie even
// when the caller never follows it. An API refusal leaves the in-flight sign-in alone.
const shell = `<!doctype html><title>Mission</title><script>
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data === "signed-out") location.reload();
  });
  navigator.serviceWorker.register("/sw.js");
</script>`;

const files = new Map([
  ["/sw.js", Bun.file(new URL("../cmds/public/sw.js", import.meta.url))],
  ["/offline.html", Bun.file(new URL("../cmds/public/offline.html", import.meta.url))],
]);

function gate() {
  let inside = true;
  const attempts: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, search } = new URL(request.url);
      const file = files.get(pathname);
      if (file) return new Response(file);
      if (pathname === "/favicon.ico") return new Response(null, { status: 204 });

      if (pathname === "/oauth2/start") return new Response("waiting for approval");
      if (pathname === "/oauth2/callback") {
        if (request.headers.get("cookie") !== "csrf=" + search.slice(1)) {
          return new Response("Sign-in started somewhere else", { status: 403 });
        }
        inside = true;
        return Response.redirect(new URL("/chats", request.url), 302);
      }

      if (inside) return new Response(shell, { headers: { "content-type": "text/html" } });
      if (request.headers.get("accept") === "application/json") {
        return new Response(null, { status: 401 });
      }
      attempts.push(pathname);
      return new Response(null, {
        status: 302,
        headers: {
          location: "/oauth2/start?" + attempts.length,
          "set-cookie": "csrf=" + attempts.length + "; Path=/; HttpOnly; SameSite=Lax",
        },
      });
    },
  });
  return {
    server,
    attempts,
    expire: () => {
      inside = false;
    },
  };
}

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((done) =>
        navigator.serviceWorker.addEventListener("controllerchange", done, { once: true }),
      );
    }
  });
}

async function duringLogin(first: Page, offline: Page) {
  const result = await first.evaluate(async () => {
    const channel = new MessageChannel();
    const reply = new Promise((done) => {
      channel.port1.onmessage = (event) => done(event.data);
    });
    navigator.serviceWorker.controller?.postMessage("probe", [channel.port2]);
    const asset = await fetch("/assets/late.js");

    const flush = await fetch("/api/telemetry", {
      method: "POST",
      body: "[]",
      keepalive: true,
      redirect: "error",
      headers: { "content-type": "application/json" },
    });
    return [await reply, asset.status, flush.status];
  });
  expect.soft(result).toEqual(["out", 401, 401]);
  expect.soft(new URL(first.url()).pathname).toBe("/terminals");
  await offline.locator("#retry").click();
  await offline.locator("#sign-in").waitFor({ state: "visible" });
}

test.each([true, false])(
  "one sign-in across tabs, probes, late assets and offline retries (resultingClientId %s)",
  async (withId) => {
    const browser = await chromium.launch();
    const { server, attempts, expire } = gate();
    try {
      const context = await browser.newContext({ baseURL: server.url.href });

      const offline = await context.newPage();
      await offline.goto("/offline.html");
      const first = await context.newPage();
      await open(first, "/terminals");
      if (!withId) {
        const worker = context.serviceWorkers().at(0);
        if (!worker) throw new Error("The service worker did not start");
        await worker.evaluate(
          "Object.defineProperty(FetchEvent.prototype, 'resultingClientId', {value: ''}); true",
        );
      }

      const current = await context.newPage();
      expire();
      await current.goto("/m/alpha/beta");
      await current.waitForURL("**/oauth2/start?*", { timeout: 5000 });
      const state = new URL(current.url()).search;
      await duringLogin(first, offline);
      expect.soft(attempts).toEqual(["/m/alpha/beta"]);

      await current.goto("/oauth2/callback" + state);
      expect.soft(await current.title()).toBe("Mission");
      expect.soft(new URL(current.url()).pathname).toBe("/chats");
    } finally {
      await server.stop(true);
      await browser.close();
    }
  },
  30_000,
);
