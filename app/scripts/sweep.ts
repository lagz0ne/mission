// The sweep: a scripted, read-only pass over the live app on a phone and a desktop, to find bugs a person would meet.
// Per viewport: open the board, switch between missions (the menu, the recents), scroll a long chat, open and shut a
// steps fold and a sub-agent card (and its side panel), the brief, the New mission dialog (shut, never started), a
// row's held menu (shut with Escape, no command), offline and back, and tooltips hovered and left fast.
// It never writes: no mission made, no message sent, no lead started or stopped, no ask or permit answered, no command.
// Per step it records console errors and warnings, page errors, failed and 4xx/5xx requests, the layout shift (summed),
// long tasks over 100 ms, and a screenshot; it prints one JSON report.
// The app's address is a machine fact: SWEEP_URL, else the "mission" target's origin in the bench's config file.
// Reached at the server's own address (behind the sign-in proxy), the page goes through a relay on 127.0.0.1 that gives
// the public origin the server expects (SWEEP_ORIGIN, else the config's public-origin file) as each request's Origin.
//   SWEEP_URL=<origin> SWEEP_OUT=<dir> bun scripts/sweep.ts [--config <file>] [--only phone|desktop]
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";

import { chromium, devices, type BrowserContext, type Page } from "playwright";
import { z } from "zod";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const configHome = process.env.XDG_CONFIG_HOME ?? homedir() + "/.config";
const config = flag("config", configHome + "/mission/bench.json");

/** The live app's origin: the env, else the bench's "mission" target. */
const origin = async () => {
  if (process.env.SWEEP_URL) return new URL(process.env.SWEEP_URL).origin;

  const targets = z
    .object({ targets: z.array(z.object({ name: z.string(), url: z.string() })) })
    .parse(await Bun.file(config).json()).targets;
  const mission = targets.find((one) => one.name === "mission");
  if (!mission) throw new Error("no SWEEP_URL, and no mission target in " + config);
  return new URL(mission.url).origin;
};

const base = await origin();

// The origin the server checks (it refuses a live link from any other); none when the config has none or the app is
// reached at it.
const publicOrigin = (
  process.env.SWEEP_ORIGIN ??
  (await Bun.file(configHome + "/mission/public-origin")
    .text()
    .catch(() => ""))
).trim();

type Relay = {
  path: string;
  upstream: WebSocket | null;
  held: (string | Uint8Array<ArrayBuffer>)[];
};

/** What the relay saw: each answer's status by path, and the live links (opened, refused, closed and their codes). */
const relayed = new Map<string, number>();

const count = (key: string) => relayed.set(key, (relayed.get(key) ?? 0) + 1);

/** A socket to the server with the public origin: Bun's WebSocket takes headers, which the DOM's type does not say. */
const upstreamOf = (path: string) => {
  const made: unknown = Reflect.construct(WebSocket, [
    base.replace(/^http/, "ws") + path,
    { headers: { Origin: publicOrigin } },
  ]);
  if (!(made instanceof WebSocket)) throw new Error("no WebSocket to the server");
  return made;
};

/**
 * The page opens the app through a relay on 127.0.0.1 (a secure context, so the service worker runs, as it does behind
 * the public https origin): each request and the live link go on to the server with the public origin as their Origin.
 */
const relay = () =>
  Bun.serve<Relay>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request, server) => {
      const url = new URL(request.url);
      const path = url.pathname + url.search;

      if (request.headers.get("upgrade") === "websocket") {
        return server.upgrade(request, { data: { path, upstream: null, held: [] } })
          ? undefined
          : new Response("no upgrade", { status: 400 });
      }

      const headers = new Headers(request.headers);
      headers.delete("host");
      if (headers.has("origin")) headers.set("origin", publicOrigin);

      const answer = await fetch(base + path, {
        method: request.method,
        headers,
        body:
          request.method === "GET" || request.method === "HEAD"
            ? undefined
            : await request.arrayBuffer(),
        redirect: "manual",
      });
      count(
        "http " +
          request.method +
          " " +
          url.pathname.replace(/\/assets\/.+/, "/assets/*") +
          " " +
          answer.status,
      );

      // fetch unpacked the body: its packed length and encoding no longer hold
      const back = new Headers(answer.headers);
      back.delete("content-encoding");
      back.delete("content-length");
      return new Response(answer.body, { status: answer.status, headers: back });
    },
    websocket: {
      open: (socket) => {
        const upstream = upstreamOf(socket.data.path);
        count("ws asked");
        upstream.binaryType = "arraybuffer";
        socket.data.upstream = upstream;

        upstream.addEventListener("error", () => count("ws error"));

        upstream.addEventListener("open", () => {
          count("ws open");
          for (const one of socket.data.held) upstream.send(one);
          socket.data.held = [];
        });

        upstream.addEventListener("message", (event) => {
          const data: unknown = event.data;
          if (typeof data === "string") socket.send(data);
          else if (data instanceof ArrayBuffer) socket.send(new Uint8Array(data));
        });

        upstream.addEventListener("close", (event) => {
          count("ws closed " + event.code);
          socket.close(event.code === 1005 || event.code === 1006 ? 1000 : event.code);
        });
      },
      message: (socket, message) => {
        const upstream = socket.data.upstream;
        if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(message);
        else socket.data.held.push(typeof message === "string" ? message : new Uint8Array(message));
      },
      close: (socket) => socket.data.upstream?.close(),
    },
  });

const proxy = publicOrigin && publicOrigin !== base ? relay() : null;
// what the page opens
const app = proxy ? "http://127.0.0.1:" + proxy.port : base;

const out = process.env.SWEEP_OUT ?? "sweep-out";
const only = flag("only", "");
await mkdir(out, { recursive: true });

// Runs in the page before its own code: the layout shift and the long tasks, read and cleared per step.
const probe = String.raw`(() => {
  const s = { shift: 0, shifts: 0, inputShift: 0, longs: [], sources: [] };
  window.__sweep = s;
  const name = (n) => {
    if (!n || !n.tagName) return String(n && n.nodeName);
    const marks = [...n.attributes].filter((a) => a.name.startsWith("data-") || a.name === "aria-label").map((a) => "[" + a.name + (a.value ? "=" + a.value.slice(0, 24) : "") + "]").join("");
    return n.tagName.toLowerCase() + marks + " ." + String(n.className && n.className.baseVal === undefined ? n.className : "").split(" ").slice(0, 3).join(".");
  };
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      if (e.hadRecentInput) { s.inputShift += e.value; continue; }
      s.shift += e.value; s.shifts++;
      for (const one of e.sources || []) {
        const dy = Math.round(one.currentRect.y - one.previousRect.y), dh = Math.round(one.currentRect.height - one.previousRect.height);
        s.sources.push({ value: Math.round(e.value * 10000) / 10000, node: name(one.node), dy, dh });
      }
    }
  }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (e.duration > 100) s.longs.push(Math.round(e.duration));
  }).observe({ type: "longtask", buffered: true });
})();`;

const Source = z.object({ value: z.number(), node: z.string(), dy: z.number(), dh: z.number() });

const Probe = z.object({
  shift: z.number(),
  shifts: z.number(),
  inputShift: z.number(),
  longs: z.array(z.number()),
  sources: z.array(Source),
});

const empty = { shift: 0, shifts: 0, inputShift: 0, longs: [], sources: [] };

type Event = { kind: string; text: string };

type Step = {
  view: string;
  step: string;
  ms: number;
  ok: boolean;
  note: string;
  shot: string;
  layoutShift: number;
  shifts: number;
  inputShift: number;
  longTasks: number[];
  shiftSources: z.infer<typeof Source>[];
  events: Event[];
};

const viewports = {
  phone: {
    ...devices["Pixel 7"],
    viewport: { width: 390, height: 844 },
    screen: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};

/** The first of a selector's matches that shows, or null. */
const shown = async (page: Page, selector: string) => {
  const one = page.locator(selector).filter({ visible: true }).first();
  return (await one.count()) ? one : null;
};

/** The missions in the menu, each key with the path of its link, and whether a lead runs it. */
const Missions = z.array(z.object({ key: z.string(), href: z.string(), lead: z.boolean() }));

const listMissions = async (page: Page) =>
  Missions.parse(
    await page.evaluate(
      "[...document.querySelectorAll(\"nav[aria-label='Missions menu'] li[data-mission]\")].map((li) => ({ " +
        "key: li.getAttribute('data-mission') || '', href: li.querySelector('a')?.getAttribute('href') || '', " +
        "lead: !!li.querySelector(\"[aria-label^='Lead ']\") }))",
    ),
  );

/** The chat's scroller (column-reverse: 0 is the newest, up is negative), its height and place. */
const Scroll = z.object({ height: z.number(), top: z.number(), client: z.number() });

const scroller = "[data-chat-pane] [data-scroller]";

const readScroll = async (page: Page) =>
  Scroll.parse(
    await page.evaluate(
      "(() => { const s = document.querySelector(" +
        JSON.stringify(scroller) +
        "); return s ? { height: s.scrollHeight, top: s.scrollTop, client: s.clientHeight } : { height: 0, top: 0, client: 0 }; })()",
    ),
  );

const sweep = async (context: BrowserContext, view: "phone" | "desktop") => {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.addInitScript({ content: probe });
  const steps: Step[] = [];
  let events: Event[] = [];
  const sent = new Map<string, number>();

  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      events.push({ kind: "console-" + message.type(), text: message.text().slice(0, 500) });
    }
  });

  page.on("pageerror", (error) =>
    events.push({ kind: "pageerror", text: String(error).slice(0, 500) }),
  );

  page.on("requestfailed", (request) =>
    events.push({
      kind: "requestfailed",
      text: request.method() + " " + request.url() + " " + (request.failure()?.errorText ?? ""),
    }),
  );

  page.on("response", (response) => {
    if (response.status() >= 400) {
      events.push({
        kind: "http-" + response.status(),
        text: response.request().method() + " " + response.url(),
      });
    }
  });

  // What the page sends on its live link, by its first words: the audit that the sweep wrote nothing.
  page.on("websocket", (socket) => {
    events.push({ kind: "ws-open", text: socket.url() });
    socket.on("close", () => events.push({ kind: "ws-close", text: socket.url() }));
    socket.on("socketerror", (error) => events.push({ kind: "ws-error", text: error }));

    socket.on("framesent", (frame) => {
      const head = String(frame.payload).slice(0, 48);
      sent.set(head, (sent.get(head) ?? 0) + 1);
    });
  });

  const read = async () =>
    Probe.parse(
      (await page
        .evaluate(
          "(() => { const s = window.__sweep; if (!s) return null; const now = { ...s, longs: [...s.longs], sources: [...s.sources] }; " +
            "Object.assign(s, { shift: 0, shifts: 0, inputShift: 0, longs: [], sources: [] }); return now; })()",
        )
        .catch(() => null)) ?? empty,
    );

  const step = async (name: string, run: () => Promise<string>) => {
    await read();
    events = [];
    const started = Date.now();
    let note = "";
    let ok = true;

    try {
      note = await run();
    } catch (error) {
      ok = false;
      note = String(error).split("\n")[0] ?? "";
    }

    await page.waitForTimeout(500);
    const perf = await read();
    const shot =
      out + "/" + view + "-" + String(steps.length + 1).padStart(2, "0") + "-" + name + ".png";
    await page.screenshot({ path: shot }).catch(() => undefined);
    steps.push({
      view,
      step: name,
      ms: Date.now() - started,
      ok,
      note,
      shot,
      layoutShift: Math.round(perf.shift * 10000) / 10000,
      shifts: perf.shifts,
      inputShift: Math.round(perf.inputShift * 10000) / 10000,
      longTasks: perf.longs,
      // the biggest shifts' nodes, and how far each moved (dy) or grew (dh)
      shiftSources: perf.sources.sort((a, b) => b.value - a.value).slice(0, 6),
      events,
    });
    console.error(view, name, ok ? "ok" : "FAILED", note);
  };

  /** The missions menu in sight: a phone's under the chat, a desktop's column (folded beside a lead's chat). */
  const openMenu = async () => {
    const menu = page.locator("nav[aria-label='Missions menu']");
    if (await menu.isVisible()) return "already shown";

    const button = await shown(
      page,
      view === "phone"
        ? "[aria-label='Open the missions']"
        : "nav[aria-label='Places'] [aria-label='Missions']",
    );
    if (!button) throw new Error("no button opens the missions menu");
    await button.click();
    await menu.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(400);
    return "opened";
  };

  /** A link in the menu, by its mission's key. */
  const pick = async (key: string) => {
    await openMenu();
    await page
      .locator("nav[aria-label='Missions menu'] li[data-mission='" + key + "'] a")
      .first()
      .click();
    await page.waitForURL((url) => url.pathname.startsWith("/m/" + key), { timeout: 10000 });
    await page.waitForTimeout(1200);
  };

  let missions: z.infer<typeof Missions> = [];
  const heights = new Map<string, number>();

  await step("open-board", async () => {
    await page.goto(app + "/", { waitUntil: "load", timeout: 30000 });
    await page.waitForFunction("document.getElementById('app')?.childElementCount > 0", undefined, {
      timeout: 30000,
    });

    // drawn: the menu is in the page (shown or not), and the live link has given the agents (a lead's dot)
    await page
      .locator("nav[aria-label='Missions menu']")
      .waitFor({ state: "attached", timeout: 30000 });
    const live = await page
      .locator("nav[aria-label='Missions menu'] [aria-label^='Lead ']")
      .first()
      .waitFor({ state: "attached", timeout: 20000 })
      .then(
        () => "live",
        () => "no lead's dot after 20 s",
      );

    await page.waitForTimeout(1000);
    const how = await openMenu();
    missions = await listMissions(page);
    return (
      live +
      "; menu " +
      how +
      ", " +
      missions.length +
      " missions, " +
      missions.filter((one) => one.lead).length +
      " with a lead; at " +
      new URL(page.url()).pathname
    );
  });

  await step("menu-switch", async () => {
    // the leads' missions first: they have chats, so the crossfade has the most to draw
    const order = [
      ...missions.filter((one) => one.lead),
      ...missions.filter((one) => !one.lead),
    ].slice(0, 4);
    if (order.length < 3) throw new Error("fewer than 3 missions in the menu: " + order.length);

    for (const one of order) {
      await pick(one.key);
      heights.set(one.key, (await readScroll(page)).height);
    }

    return "switched " + order.map((one) => one.key).join(" -> ");
  });

  await step("recents-switch", async () => {
    // desktop: the Rail's recents, while the menu is folded; a phone has no Rail, so back and forth through the menu
    if (view === "phone") {
      const visited = [...heights.keys()];
      for (const key of visited.slice(-3).reverse()) await pick(key);
      return "phone: no Rail; back through " + visited.slice(-3).reverse().join(" -> ");
    }

    const links = page.locator("nav[aria-label='Places'] a[data-recent]").filter({ visible: true });
    const count = await links.count();
    if (count === 0) {
      return (
        "no recents on the Rail (the menu shows as a column: data-fold " +
        (await page.locator("nav[aria-label='Missions menu']").getAttribute("data-fold")) +
        ")"
      );
    }

    const went: string[] = [];
    for (let at = 0; at < 3; at++) {
      const link = page
        .locator("nav[aria-label='Places'] a[data-recent]")
        .filter({ visible: true })
        .first();
      if (!(await link.count())) break;
      went.push((await link.getAttribute("data-recent")) ?? "");
      await link.click();
      await page.waitForTimeout(1200);
    }

    return count + " recents; went " + went.join(" -> ");
  });

  const longest = [...heights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";

  await step("chat-scroll", async () => {
    if (!longest) throw new Error("no mission with a chat");
    await pick(longest);
    await page.locator(scroller).first().waitFor({ state: "visible", timeout: 10000 });
    const first = await readScroll(page);

    // up: the older turns load as the top comes near
    for (let at = 0; at < 20; at++) {
      await page.evaluate(
        "(() => { const s = document.querySelector(" +
          JSON.stringify(scroller) +
          "); if (s) s.scrollBy(0, -1200); })()",
      );
      await page.waitForTimeout(200);
    }

    const up = await readScroll(page);

    for (let at = 0; at < 20; at++) {
      await page.evaluate(
        "(() => { const s = document.querySelector(" +
          JSON.stringify(scroller) +
          "); if (s) s.scrollBy(0, 1200); })()",
      );
      await page.waitForTimeout(120);
    }

    const down = await readScroll(page);
    return (
      longest +
      ": height " +
      first.height +
      " -> " +
      up.height +
      " up (top " +
      up.top +
      "), back down top " +
      down.top
    );
  });

  await step("steps-fold", async () => {
    // the newest fold (the column runs oldest first), so no older page loads under it
    const fold = await page
      .locator(scroller + " details[data-steps]")
      .last()
      .elementHandle({ timeout: 3000 })
      .catch(() => null);
    if (!fold) return "no steps fold in this chat";

    const state = () =>
      fold.evaluate((node) => ({
        open: node instanceof HTMLDetailsElement && node.open,
        here: node.isConnected,
      }));
    const line = await fold.$("summary");
    if (!line) throw new Error("the steps fold has no summary");

    await line.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await line.click();
    await page.waitForTimeout(400);
    const open = await state();

    await line.click().catch(() => undefined);
    await page.waitForTimeout(300);
    const shut = await state();
    if (!open.open) {
      throw new Error("a click on the fold left it shut (still in the page: " + open.here + ")");
    }

    return (
      "opened " +
      open.open +
      ", shut again " +
      !shut.open +
      "; " +
      (await line.innerText()).slice(0, 60)
    );
  });

  let card = false;

  await step("subagent-card", async () => {
    const line = page.locator(scroller + " details[data-subagent] > summary").first();
    const looked: string[] = [];

    // none in this chat: the leads' chats in turn, each scrolled up a little, until one has a card
    for (const one of missions.filter((each) => each.lead).slice(0, 8)) {
      if (await line.count()) break;

      looked.push(one.key);
      await pick(one.key);
      for (let at = 0; at < 6 && !(await line.count()); at++) {
        await page.evaluate(
          "(() => { const s = document.querySelector(" +
            JSON.stringify(scroller) +
            "); if (s) s.scrollBy(0, -2500); })()",
        );
        await page.waitForTimeout(400);
      }
    }

    if (!(await line.count())) return "no sub-agent card in " + looked.join(", ");

    card = true;
    await line.scrollIntoViewIfNeeded();
    await line.click();
    await page.waitForTimeout(400);

    await line.click();
    await page.waitForTimeout(300);
    return "opened and shut " + (await line.innerText()).slice(0, 80);
  });

  await step("subagent-panel", async () => {
    if (!card) return "no sub-agent card, so no panel";

    const details = page.locator(scroller + " details[data-subagent]").first();
    await details.locator("summary").click();
    const open = details.getByRole("button", { name: "Open", exact: true });
    if (!(await open.count())) return "the card has no Open (no sub-agent id)";

    await open.click();
    const panel = page.locator("[data-subagent-panel]");
    await panel.waitFor({ state: "visible", timeout: 8000 });
    await page.waitForTimeout(1500);

    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden", timeout: 5000 });
    await details.locator("summary").click();
    return "panel opened and shut with Escape";
  });

  await step("brief", async () => {
    const button = await shown(page, "[aria-label='The brief'], [aria-label='Open the brief']");
    const brief = page.locator("[data-brief]").first();
    if (button) await button.click();

    await brief.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(400);
    await brief.evaluate((node) => node.scrollBy(0, 600));
    await page.waitForTimeout(300);
    await brief.evaluate((node) => node.scrollTo(0, 0));

    const back = await shown(page, "[aria-label='The brief']");
    if (view === "phone" && back) await back.click();
    return button
      ? "opened with " + (await button.getAttribute("aria-label").catch(() => "?"))
      : "already beside the chat";
  });

  await step("new-mission-dialog", async () => {
    await openMenu();
    const trigger = await shown(page, "nav[aria-label='Missions menu'] [aria-label='New mission']");
    if (!trigger) throw new Error("no New mission button in sight");

    await trigger.click();
    const dialog = page.locator("[data-slot='dialog-content']");
    await dialog.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: out + "/" + view + "-new-mission-open.png" });

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden", timeout: 5000 });
    return "opened and shut with Escape, never started";
  });

  await step("row-held-menu", async () => {
    await openMenu();
    const row = page
      .locator("nav[aria-label='Missions menu'] li[data-mission]")
      .filter({ visible: true })
      .first();
    const box = await row.boundingBox();
    if (!box) throw new Error("no row in sight");
    const [x, y] = [box.x + box.width * 0.6, box.y + box.height / 2];

    // held, never let go over the menu: a phone's touch is cancelled, a desktop gets the contextmenu event alone
    if (view === "phone") {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.waitForTimeout(800);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    } else {
      await row.dispatchEvent("contextmenu", { clientX: x, clientY: y, button: 2, bubbles: true });
    }

    const menu = page.locator("[role='menu']").filter({ visible: true }).first();
    const opened = await menu.waitFor({ state: "visible", timeout: 3000 }).then(
      () => true,
      () => false,
    );
    if (!opened) throw new Error("the held menu did not open");
    const items = await menu.locator("[role='menuitem']").allInnerTexts();
    await page.waitForTimeout(400);
    await page.screenshot({ path: out + "/" + view + "-row-menu-open.png" });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    const still = await page.locator("[role='menu']").filter({ visible: true }).count();
    if (still) throw new Error("Escape left the held menu open");
    return "items: " + items.map((one) => one.trim()).join(" | ");
  });

  await step("offline-bar", async () => {
    await context.setOffline(true);
    const bar = page.locator("[data-connection]");
    await bar.waitFor({ state: "visible", timeout: 20000 });
    await page.waitForTimeout(1500);
    return (
      "bar: " +
      (await bar.getAttribute("data-connection")) +
      ": " +
      (await bar.innerText()).slice(0, 160)
    );
  });

  await step("offline-reload", async () => {
    await page.reload({ waitUntil: "load", timeout: 15000 }).catch(() => undefined);
    await page.waitForTimeout(3000);

    // what shows: the worker's offline page, the app from the worker's shell, or nothing
    const what = await page.evaluate("document.body.innerText.slice(0, 120)");
    const page2 = await page.evaluate(
      "document.querySelector('[data-offline-what]') ? 'offline page' : (document.getElementById('app')?.childElementCount ? 'the app from the worker' : 'blank')",
    );
    const bar = await page
      .locator("[data-connection]")
      .getAttribute("data-connection", { timeout: 2000 })
      .catch(() => "none");
    return String(page2) + "; bar " + bar + "; says " + JSON.stringify(what);
  });

  await step("online-recover", async () => {
    await context.setOffline(false);
    const began = Date.now();
    // the bar says "back" a moment, then goes; the offline page opens the app by itself at its next try
    const back = await page
      .waitForFunction(
        "!document.querySelector('[data-offline-what]') && document.getElementById('app')?.childElementCount > 0 && (!document.querySelector('[data-connection]') || document.querySelector('[data-connection]').getAttribute('data-connection') === 'back')",
        undefined,
        { timeout: 60000, polling: 250 },
      )
      .then(
        () => true,
        () => false,
      );
    if (!back) {
      throw new Error(
        "not back within 60 s: says " +
          JSON.stringify(
            await page.evaluate("document.querySelector('main')?.innerText.slice(0, 60) ?? ''"),
          ) +
          "; bar " +
          (await page
            .locator("[data-connection]")
            .getAttribute("data-connection", { timeout: 1000 })
            .catch(() => "none")),
      );
    }

    const took = Date.now() - began;
    await page.waitForTimeout(4000);
    return (
      "recovered in " +
      took +
      " ms; bar now " +
      (await page
        .locator("[data-connection]")
        .getAttribute("data-connection", { timeout: 1000 })
        .catch(() => "none"))
    );
  });

  await step("tooltips", async () => {
    const tips = page.locator("[data-tip]").filter({ visible: true });
    const count = Math.min(await tips.count(), 12);
    let seen = 0;

    // hover and leave fast, one after another, then the pointer away: no tip may stay
    for (let at = 0; at < count; at++) {
      const box = await tips.nth(at).boundingBox();
      if (!box) continue;

      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(at % 2 ? 40 : 700);
      seen += await page.locator("[role='tooltip']").filter({ visible: true }).count();

      await page.mouse.move(2, view === "phone" ? 400 : 450);
      await page.waitForTimeout(30);
    }

    await page.waitForTimeout(600);
    const left = await page.locator("[role='tooltip']").filter({ visible: true }).count();
    if (left) throw new Error(left + " tooltip(s) stayed after the pointer left");
    return count + " controls hovered; a tip showed " + seen + " times; none stayed";
  });

  await page.close();
  return { steps, sent: Object.fromEntries(sent) };
};

const browser = await chromium.launch();

const report: {
  at: string;
  base: string;
  relay: Record<string, number>;
  views: Record<string, Awaited<ReturnType<typeof sweep>>>;
} = {
  at: new Date().toISOString(),
  base: "(from SWEEP_URL or the bench config)",
  relay: {},
  views: {},
};

for (const view of ["phone", "desktop"] as const) {
  if (only && only !== view) continue;
  const context = await browser.newContext(viewports[view]);
  report.views[view] = await sweep(context, view);
  await context.close();
}

await browser.close();
await proxy?.stop(true);
report.relay = Object.fromEntries(relayed);
await Bun.write(out + "/report.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
