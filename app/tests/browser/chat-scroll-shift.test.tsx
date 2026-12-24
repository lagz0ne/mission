import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser } from "vite-plus/test/browser";
// the Playwright provider's types: they give cdp()'s session its send()
import type {} from "vite-plus/test/browser-playwright";

import { Markdown } from "@/components/markdown";
import { paseo } from "@/paseo";
import type { Link } from "@/paseo/bridge.server";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// b-chat-scroll-shift (sweep run 16, a lead's long chat scrolled as the sweep does: layout shift 0.456 on a phone,
// 0.252 on a desktop). The rows that moved were a reply that is only a screenshot, and the lines under it. Off screen,
// a line is skipped (content-visibility), so its lazy picture starts to load only once the line is drawn, near the
// view; it comes a moment later, and its row grows by the picture (412 px) where the reader sees it. A scroll up the
// chat and back down, at the sweep's pace, moves nothing the reader sees.

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: {},
      pendingPermissions: [],
    },
    project: { projectName: "mission" },
  }),
);

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const said = "Said at some length to fill the chat, and then some more of it. ";

/**
 * A long working chat, as the sweep reads it: the human asks, the agent answers at length (paragraphs, a list), runs
 * a few tools (a fold of steps), and says what it found, or shows it in a screenshot.
 */
const item = (at: number) => {
  switch (at % 6) {
    case 0:
      return {
        type: "user_message",
        text: `Ask ${at + 1}: look into the next part, please.`,
        messageId: `u${at}`,
      };
    case 1:
      return {
        type: "assistant_message",
        text: `Line ${at + 1}. ${said.repeat(6 + (at % 5) * 3)}\n\n- one point\n- ${said.repeat(2)}\n- a third\n\n${said.repeat(4)}`,
      };
    case 2:
    case 3:
    case 4:
      return {
        type: "tool_call",
        callId: `toolu_${at}`,
        name: "Bash",
        status: "completed",
        detail: { type: "shell", command: `bun run step-${at}`, output: "ok" },
        error: null,
      };
    default:
      // every other closing reply is only a screenshot the agent took (a picture of the app's own, loaded as
      // Paseo's kept pictures are: by a URL, with no size in the text)
      return at % 12 === 5
        ? { type: "assistant_message", text: `\n\n![Image](/brand/icon.svg?at=${at})\n\n` }
        : { type: "assistant_message", text: `Line ${at + 1}. ${said.repeat(3 + (at % 4) * 2)}` };
  }
};

/** The page of 60 items before `before` (the newest page when none), as the daemon gives it, a moment later. */
const pageBefore = (before = 601) =>
  new Promise((done) => setTimeout(done, 30)).then(() => {
    const from = Math.max(1, before - 60);
    return JSON.parse(
      JSON.stringify({
        entries: Array.from({ length: before - from }, (_, at) => ({
          seqStart: from + at,
          timestamp: `t${from + at}`,
          item: item(from + at - 1),
        })),
        endCursor: { epoch: "e1", seq: before - 1 },
        reset: false,
        hasOlder: from > 1,
      }),
    );
  });

/** Five frames: the page draws, and the hold looks. */
const settle = async () => {
  for (let at = 0; at < 5; at++) await frame();
};

/** One frame. */
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** What a layout shift's source moved, for a failure to name: its node, and its top and height before and after. */
function named(value: number, source: unknown) {
  const node: unknown = Reflect.get(Object(source), "node");
  const before: unknown = Reflect.get(Object(source), "previousRect");
  const after: unknown = Reflect.get(Object(source), "currentRect");
  if (!(node instanceof Element) || !(before instanceof DOMRectReadOnly)) return [];
  if (!(after instanceof DOMRectReadOnly)) return [];

  const at = node.getAttribute("data-at") ?? "";
  return [
    `${value.toFixed(3)} ${node.tagName} ${at}: top ${Math.round(before.y)} to ${Math.round(after.y)}, height ${Math.round(before.height)} to ${Math.round(after.height)}`,
  ];
}

/** A step of the scroll, for a failure to name when a shift came (b-blank-rows: seen once in a full check, never alone).
 *  It names the step a shift came in, not its cause (a picture asked for in one step can grow in the next); its
 *  scrollTop is the one before that step's scroll. */
type Step = { t: number; what: string };

/** The step a shift came in: the last one that began before it. */
const stepAt = (steps: Step[], t: number) =>
  steps.filter((one) => one.t <= t).at(-1)?.what ?? "before the scroll";

/** The layout shift the page sees, but for what a tap moved; and what moved, and in which step of the scroll. */
function shifts(steps: Step[] = []) {
  const seen = { total: 0, moved: [""] };
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      if (Reflect.get(one, "hadRecentInput")) continue;

      const value = Number(Reflect.get(one, "value"));
      const sources: unknown = Reflect.get(one, "sources");
      seen.total += value;
      if (value > 0) {
        seen.moved.push(`at ${Math.round(one.startTime)} ms, in ${stepAt(steps, one.startTime)}`);
      }
      seen.moved.push(
        ...(Array.isArray(sources) ? sources : []).flatMap((source) => named(value, source)),
      );
    }
  });
  watch.observe({ type: "layout-shift" });
  return { seen, stop: () => watch.disconnect() };
}

/**
 * The long chat on a page of this size and pixel density, under a screen's bar, scrolled as the sweep scrolls it: up a
 * screen and more at a time (older pages load as the top comes near), then back down to the newest line. The layout
 * shift the page saw, and what moved.
 */
async function scrollUpAndDown(width: number, height: number, scale: number) {
  await browser.viewport(width, height);
  // The sweep's phone draws three device pixels to a CSS pixel (its desktop two). Playwright's viewport is this same
  // override with a scale of 1: the page keeps its size, only the scale changes, and it goes back to Playwright's after
  // (a clear, or a size of 0, would drop the page to the window's size; the full check saw rows leave the view).
  const metrics = { width, height, mobile: false };
  await cdp().send("Emulation.setDeviceMetricsOverride", { ...metrics, deviceScaleFactor: scale });
  onTestFinished(async () => {
    await cdp().send("Emulation.setDeviceMetricsOverride", { ...metrics, deviceScaleFactor: 1 });
  });

  const backend = paseo({ store: localStorage, go: () => undefined });
  const link: Link = fakeLink([entry], false, {
    timeline: async (_agent, _limit, _after, before) => pageBefore(before?.seq),
  }).link;
  const live = await joined(link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <header className="h-40 shrink-0">The screen's bar and the mission's road</header>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.textContent).toContain("Line 600.");
  const scroller = host.querySelector<HTMLElement>("[data-scroller]");
  if (!scroller) throw new Error("no chat");

  // Let the deferred history paint separately. Chromium counts the first scroll as a shift
  // if it shares a paint with the prepend, even when each row moves exactly 1200 px.
  await expect.poll(() => scroller.querySelector('[data-at="541"]')).not.toBeNull();
  await settle();

  // each step: where the scroller is, the page's size and scale (a page that changed size moves every row)
  const steps: Step[] = [];
  const step = (what: string) =>
    steps.push({
      t: performance.now(),
      what: `${what} (scrollTop ${Math.round(scroller.scrollTop)}, page ${innerWidth}x${innerHeight}@${devicePixelRatio}, ${scroller.querySelectorAll("[data-at]").length} lines)`,
    });
  const seen = shifts(steps);
  for (let at = 0; at < 20; at++) {
    step(`up ${at + 1}`);
    scroller.scrollBy(0, -1200);
    await new Promise((done) => setTimeout(done, 200));
  }
  for (let at = 0; at < 40 && scroller.scrollTop < -1; at++) {
    step(`down ${at + 1}`);
    scroller.scrollBy(0, 1200);
    await new Promise((done) => setTimeout(done, 120));
  }
  const top = scroller.scrollTop;
  step("at the foot");
  for (let at = 0; at < 10; at++) await frame();
  // pictures did load and draw while the page was watched: a green is not a chat with none
  const loaded = [...host.querySelectorAll("img")].filter(
    (one) => one.complete && one.naturalWidth > 0,
  ).length;
  seen.stop();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
  return { shift: seen.seen.total, moved: seen.seen.moved.join("\n"), top, loaded };
}

test("a scroll up a long chat and back down on a phone moves nothing the reader sees", async () => {
  const after = await scrollUpAndDown(414, 896, 3);

  expect(after.top).toBeGreaterThan(-2);
  expect(after.loaded).toBeGreaterThan(0);
  expect(after.shift, after.moved).toBeLessThan(0.01);
}, 60_000);

test("a scroll up a long chat and back down on a desktop moves nothing the reader sees", async () => {
  const after = await scrollUpAndDown(1440, 900, 2);

  expect(after.top).toBeGreaterThan(-2);
  expect(after.loaded).toBeGreaterThan(0);
  expect(after.shift, after.moved).toBeLessThan(0.01);
}, 60_000);

/** A reply's pictures in a phone's column: each picture's box, and whether each has loaded. */
async function pictures(text: string) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;top:0;left:0;width:366px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Markdown>{text}</Markdown>));

  const all = [...host.querySelectorAll("img")];
  const boxes = () =>
    all.map((one) => {
      const box = one.getBoundingClientRect();
      return { width: Math.round(box.width * 2) / 2, height: Math.round(box.height * 2) / 2 };
    });
  const end = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { all, boxes, end };
}

test("a picture stands at its own size from its first draw: a small one small, a wide one at the column's width, a broken one a small square", async () => {
  await browser.viewport(414, 896);
  const text =
    "![Small](/tests/browser/pictures/small.svg)\n\n![Wide](/tests/browser/pictures/wide.svg)\n\n![Gone](/tests/browser/pictures/gone.svg)";

  // the reply comes into the chat: the pictures' sizes are read, and each box takes its size
  const first = await pictures(text);
  await expect.poll(() => first.boxes().map((one) => one.height)).not.toContain(386);
  await first.end();

  // the reply drawn again: each picture that loaded stands at its size before it loads, in its 1px border, and its
  // load moves nothing; the broken one is read again (the link may be back), and goes back to its small square
  const seen = shifts();
  const again = await pictures(text);
  const drawn = again.boxes().slice(0, 2);
  await expect
    .poll(() => again.all.slice(0, 2).every((one) => one.complete && one.naturalWidth > 0))
    .toBe(true);
  await expect.poll(() => again.boxes()[2]).toEqual({ width: 42, height: 42 });
  const after = again.boxes().slice(0, 2);
  seen.stop();
  await again.end();

  expect(drawn).toEqual([
    { width: 18, height: 18 },
    { width: 366, height: 93 },
  ]);
  expect(after).toEqual(drawn);
  expect(seen.seen.total, seen.seen.moved.join("\n")).toBeLessThan(0.001);
}, 30_000);

/**
 * b-blank-rows (12-22 21:30, a full check: three rows the reader saw at the top of the view went out of it, at a step
 * where an older page came): under load a frame is late, so the reader's scroll and a row that grows under the view
 * (a picture that came, a line drawn at its real size) land in the same frame. The hold saw the view moved since its
 * last look, took it for a jump and took its places again, so the growth was never scrolled back. Forced here: one
 * scroll up and one row under the view that grows by 400 px, in one task.
 */
test("a scroll and a row that grows under the view in the same frame: the reader's lines move only by the scroll", async () => {
  await browser.viewport(414, 896);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const link: Link = fakeLink([entry], false, {
    timeline: async (_agent, _limit, _after, before) => pageBefore(before?.seq),
  }).link;
  const live = await joined(link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("Line 600.");
  const scroller = host.querySelector<HTMLElement>("[data-scroller]");
  if (!scroller) throw new Error("no chat");

  // Line 600 appears in the fast first paint. Wait for the deferred page before moving its anchor.
  await expect.poll(() => scroller.querySelector('[data-at="541"]')).not.toBeNull();
  await settle();

  // Center a short prompt so the growing reply below it is not itself the scroll anchor.
  // A fixed pixel offset can land in the middle of that reply as the action bars change height.
  const prompt = () => scroller.querySelector('[data-at="583"]');
  await expect.poll(prompt).not.toBeNull();
  const seen = prompt();
  if (!seen) throw new Error("missing prompt");
  seen.scrollIntoView({ block: "center" });
  await settle();
  // The first reveal measures content-visibility rows. Center again against their actual sizes.
  seen.scrollIntoView({ block: "center" });
  await settle();

  const box = scroller.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  expect(seen.getBoundingClientRect().top).toBeLessThan(middle);
  expect(seen.getBoundingClientRect().bottom).toBeGreaterThan(middle);
  const rows = [...scroller.querySelectorAll("[data-at]")];
  // a row under it, drawn (in the view): a row the browser skips keeps its size whatever it holds
  const under = rows.find((one) => {
    const at = one.getBoundingClientRect();
    return at.top > seen.getBoundingClientRect().bottom && at.top < box.bottom - 20;
  });
  const newest = rows.at(-1);
  if (!under || !newest) throw new Error("no row in view, none under it, or no newest");

  // a row that grows alone: the hold keeps the reader's line where it was
  const alone = seen.getBoundingClientRect().top;
  const first = document.createElement("div");
  first.style.height = "400px";
  under.append(first);
  await settle();
  expect(Math.round(seen.getBoundingClientRect().top - alone)).toBe(0);

  // the same with a scroll in the same frame: the line moves by the scroll, and only by it
  const was = seen.getBoundingClientRect().top;
  scroller.scrollBy(0, -300);
  const grow = document.createElement("div");
  grow.style.height = "400px";
  under.append(grow);
  await settle();
  expect(Math.round(seen.getBoundingClientRect().top - was)).toBe(300);

  // to the newest line, with a row that grows in the same frame: the view stays at the newest line
  scroller.scrollTop = -300;
  await settle();
  scroller.scrollTop = 0;
  const last = document.createElement("div");
  last.style.height = "40px";
  newest.append(last);
  await settle();
  expect(scroller.scrollTop).toBeGreaterThan(-2);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
