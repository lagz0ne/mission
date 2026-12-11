// The bench: Mission's app beside Paseo's own web app, the same steps on a phone-class CPU (Chromium slowed 4x).
// Per run and app: a cold open of one agent's chat, typing in its box, a quiet spell shown, one hidden, then the
// way back (the page shown again, as when a phone user comes back to the app).
// Targets (urls, a text that shows the chat is drawn) are machine facts: they live in a config file, not here.
//   bun scripts/bench-app.ts [--runs 5] [--idle 10000] [--cpu 4] [--net slow4g|none] [--out bench.json] [--config <file>]
// Numbers on a shared box are rough: read the median, and compare the two apps of the same run.
import { homedir } from "node:os";

import { chromium, type Browser } from "playwright";
import { z } from "zod";

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at > 0 ? (process.argv[at + 1] ?? fallback) : fallback;
};

const configHome = process.env.XDG_CONFIG_HOME ?? homedir() + "/.config";

const options = {
  runs: Number(flag("runs", "5")),
  idle: Number(flag("idle", "10000")),
  cpu: Number(flag("cpu", "4")),
  // Lighthouse's mobile profile ("slow 4G"): 150 ms round trip, 1.6 Mbit/s down, 750 kbit/s up. "none": no limit.
  net: flag("net", "slow4g"),
  out: flag("out", "bench.json"),
  config: flag("config", configHome + "/mission/bench.json"),
};

const Target = z.object({
  name: z.string(),
  url: z.string(),
  ready: z.string(),
  composer: z.string().default("textarea"),
  state: z.string().optional(),
  dismiss: z.array(z.string()).default([]),
});

const targets = z
  .object({ targets: z.array(Target) })
  .parse(await Bun.file(options.config).json()).targets;

// Runs in the page before its own code: counts React commits and the components each one drew (the way React's
// devtools walk a commit), timer and frame callbacks, and lets the bench say the page is hidden.
const probe = String.raw`(() => {
  const b = { commits: 0, drawn: 0, frames: 0, timers: 0, deep: false, lcp: 0, ready: 0, events: [], longs: 0 };
  window.__bench = b;
  const later = window.setTimeout.bind(window);
  const kinds = new Set([0, 1, 11, 15]);
  const walk = (next, prev) => {
    let n = kinds.has(next.tag) && (!prev || next.memoizedProps !== prev.memoizedProps || next.memoizedState !== prev.memoizedState) ? 1 : 0;
    if (prev && next.child === prev.child) return n;
    for (let c = next.child; c; c = c.sibling) n += walk(c, prev ? c.alternate : null);
    return n;
  };
  const hook = {
    supportsFiber: true, renderers: new Map(), isDisabled: false,
    inject(r) { const id = hook.renderers.size + 1; hook.renderers.set(id, r); return id; },
    checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      b.commits++;
      if (b.deep) b.drawn += walk(root.current, root.current.alternate);
    },
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (fn) => raf((t) => { b.frames++; fn(t); });
  const st = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...rest) => st(typeof fn === "function" ? (...a) => { b.timers++; fn(...a); } : fn, ms, ...rest);
  const si = window.setInterval.bind(window);
  window.setInterval = (fn, ms, ...rest) => si(typeof fn === "function" ? (...a) => { b.timers++; fn(...a); } : fn, ms, ...rest);
  let hidden = false;
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  b.hide = (h) => { hidden = h; document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event(h ? "blur" : "focus")); };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) b.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) b.events.push({ name: e.name, id: e.interactionId, duration: e.duration }); }).observe({ type: "event", buffered: true, durationThreshold: 16 });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) b.longs += Math.max(0, e.duration - 50); }).observe({ type: "longtask", buffered: true });
  const look = () => {
    // The page drew the text: a script that carries it as data (a page's first data) does not count.
    const shown = document.body && [...document.body.children].some((e) => e.tagName !== "SCRIPT" && e.textContent.includes(window.__benchReady));
    if (shown) b.ready = performance.now();
    else later(look, 50);
  };
  later(look, 0);
})();`;

const Probe = z.object({
  commits: z.number(),
  drawn: z.number(),
  frames: z.number(),
  timers: z.number(),
  lcp: z.number(),
  ready: z.number(),
  longs: z.number(),
  events: z.array(z.object({ name: z.string(), id: z.number(), duration: z.number() })),
});

const Start = z.object({
  fcp: z.number(),
  js: z.number(),
  all: z.number(),
  unpacked: z.number(),
  scripts: z.number(),
});

/** Lighthouse's simulated mobile network, as Chrome DevTools sets it. */
const slow4g = {
  offline: false,
  latency: 150,
  downloadThroughput: (1638.4 * 1024) / 8,
  uploadThroughput: (750 * 1024) / 8,
};

const Metrics = z.object({ metrics: z.array(z.object({ name: z.string(), value: z.number() })) });

const once = async (browser: Browser, target: z.infer<typeof Target>) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    storageState: target.state,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: options.cpu });
  await cdp.send("Performance.enable");
  await cdp.send("Network.enable");
  if (options.net === "slow4g") await cdp.send("Network.emulateNetworkConditions", slow4g);
  const wire = { frames: 0, bytes: 0 };
  cdp.on("Network.webSocketFrameReceived", (event) => {
    wire.frames++;
    wire.bytes += event.response.payloadData.length;
  });
  await page.addInitScript({
    content: "window.__benchReady = " + JSON.stringify(target.ready) + ";" + probe,
  });
  const read = async () => Probe.parse(await page.evaluate("window.__bench"));
  const script = async () => {
    const { metrics } = Metrics.parse(await cdp.send("Performance.getMetrics"));
    return (metrics.find((one) => one.name === "ScriptDuration")?.value ?? 0) * 1000;
  };
  const reset = (deep: boolean) =>
    page.evaluate(
      "Object.assign(window.__bench, { commits: 0, drawn: 0, frames: 0, timers: 0, events: [], deep: " +
        deep +
        " })",
    );

  // 1. Cold open of the chat.
  await page.goto(target.url, { waitUntil: "load" });
  await page.waitForFunction("window.__bench.ready > 0", undefined, {
    timeout: 60000,
    polling: 250,
  });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
  const opened = await read();
  // Start JS: the scripts that arrived before the chat showed, as sent on the wire (after compression).
  const startJs =
    "(() => { const js = performance.getEntriesByType('resource').filter((r) => /\\.m?js(\\?|$)/.test(r.name)); " +
    "const early = js.filter((r) => r.responseEnd <= window.__bench.ready); " +
    "return { fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0, " +
    "js: early.reduce((s, r) => s + r.transferSize, 0), all: js.reduce((s, r) => s + r.transferSize, 0), " +
    "unpacked: early.reduce((s, r) => s + r.decodedBodySize, 0), scripts: early.length }; })()";
  const start = Start.parse(await page.evaluate(startJs));
  for (const text of target.dismiss) {
    await page
      .getByText(text)
      .first()
      .click({ timeout: 8000 })
      .catch(() => undefined);
  }

  // 2. Typing in the chat box (never sent; the box is cleared after).
  const box = page.locator(target.composer).first();
  // Focus, not a click: a dialog over the box (Paseo's plugin prompt) would take the click.
  await box.focus();
  await reset(true);
  await page.keyboard.type("the quick brown fox jumps over", { delay: 60 });
  await page.waitForTimeout(1000);
  const typed = await read();
  const chars = (await box.inputValue().catch(() => "")).length;
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.evaluate("document.activeElement && document.activeElement.blur()");
  const worst = new Map<number, number>();

  for (const one of typed.events) {
    if (one.id) worst.set(one.id, Math.max(worst.get(one.id) ?? 0, one.duration));
  }

  const keys = [...worst.values()].sort((a, b) => a - b);

  // 3. A quiet spell shown, one hidden (each counted per 10 s, after the switch), then the way back.
  const spell = async (ms: number) => {
    await reset(true);
    const [before, wireBefore] = [await script(), { ...wire }];

    await page.waitForTimeout(ms);
    const after = await read();
    const spent = (await script()) - before;

    const per = 10000 / ms;
    return {
      commits: after.commits * per,
      drawn: after.drawn * per,
      frames: after.frames * per,
      timers: after.timers * per,
      scriptMs: spent * per,
      wireFrames: (wire.frames - wireBefore.frames) * per,
      wireKB: ((wire.bytes - wireBefore.bytes) / 1024) * per,
    };
  };
  const shown = await spell(options.idle);
  await page.evaluate("window.__bench.hide(true)");
  const hidden = await spell(options.idle);
  await reset(true);
  const [backScript, backWire] = [await script(), { ...wire }];
  await page.evaluate("window.__bench.hide(false)");
  await page.waitForTimeout(4000);
  const backed = await read();
  const back = {
    commits: backed.commits,
    drawn: backed.drawn,
    scriptMs: (await script()) - backScript,
    wireFrames: wire.frames - backWire.frames,
    wireKB: (wire.bytes - backWire.bytes) / 1024,
  };

  // 4. The second open, as a phone opens the app it used before: the browser's cache, and the app's service
  // worker if it has one.
  await page.close();
  const warm = await context.newPage();
  const warmCdp = await context.newCDPSession(warm);
  await warmCdp.send("Emulation.setCPUThrottlingRate", { rate: options.cpu });
  await warmCdp.send("Network.enable");
  if (options.net === "slow4g") await warmCdp.send("Network.emulateNetworkConditions", slow4g);
  await warm.addInitScript({
    content: "window.__benchReady = " + JSON.stringify(target.ready) + ";" + probe,
  });

  await warm.goto(target.url, { waitUntil: "load" });
  await warm.waitForFunction("window.__bench.ready > 0", undefined, {
    timeout: 60000,
    polling: 250,
  });
  const warmed = Probe.parse(await warm.evaluate("window.__bench"));
  const warmStart = Start.parse(await warm.evaluate(startJs));
  await context.close();
  return {
    open: {
      fcp: start.fcp,
      lcp: opened.lcp,
      ready: opened.ready,
      blockingMs: opened.longs,
      startJsKB: start.js / 1024,
      startJsUnpackedKB: start.unpacked / 1024,
      allJsKB: start.all / 1024,
      scripts: start.scripts,
      commits: opened.commits,
    },
    typing: {
      chars,
      worstKeyMs: keys.at(-1) ?? 0,
      slowKeys: keys.length,
      commits: typed.commits,
      drawn: typed.drawn,
    },
    shown,
    hidden,
    back,
    again: {
      fcp: warmStart.fcp,
      ready: warmed.ready,
      startJsKB: warmStart.js / 1024,
      scripts: warmStart.scripts,
    },
  };
};

type Run = Awaited<ReturnType<typeof once>>;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

const browser = await chromium.launch();
const runs = new Map<string, Run[]>(targets.map((one) => [one.name, []]));

for (let at = 0; at < options.runs; at++) {
  // Each run takes the apps in turn, so a busy spell on the box falls on both.
  for (const target of at % 2 ? [...targets].reverse() : targets) {
    const run = await once(browser, target);
    runs.get(target.name)?.push(run);
    console.error("run", at + 1, target.name, "ready", Math.round(run.open.ready), "ms");
  }
}

await browser.close();

const medians = Object.fromEntries(
  [...runs].map(([name, list]) => [
    name,
    Object.fromEntries(
      (["open", "typing", "shown", "hidden", "back", "again"] as const).map((step) => [
        step,
        Object.fromEntries(
          Object.keys(list[0]?.[step] ?? {}).map((key) => [
            key,
            median(list.map((one) => Number(Reflect.get(one[step], key)))),
          ]),
        ),
      ]),
    ),
  ]),
);

const report = {
  at: new Date().toISOString(),
  options: { runs: options.runs, idle: options.idle, cpu: options.cpu, net: options.net },
  medians,
  runs: Object.fromEntries(runs),
};

await Bun.write(options.out, JSON.stringify(report, null, 2));

for (const [name, steps] of Object.entries(medians)) {
  for (const [step, values] of Object.entries(steps)) {
    console.log(
      name.padEnd(8),
      step.padEnd(7),
      Object.entries(values)
        .map(([key, value]) => key + " " + Math.round(value * 10) / 10)
        .join("  "),
    );
  }
}
