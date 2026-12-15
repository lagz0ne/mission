import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page as browser } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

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
      return { type: "user_message", text: `Ask ${at + 1}: look into the next part, please.`, messageId: `u${at}` };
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

/** The layout shift the page sees, but for what a tap moved; and what moved. */
function shifts() {
  const seen = { total: 0, moved: [""] };
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      if (Reflect.get(one, "hadRecentInput")) continue;

      const value = Number(Reflect.get(one, "value"));
      const sources: unknown = Reflect.get(one, "sources");
      seen.total += value;
      seen.moved.push(...(Array.isArray(sources) ? sources : []).flatMap((source) => named(value, source)));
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
  // the sweep's phone draws three device pixels to a CSS pixel: the scroll lands on parts of a pixel
  await cdp().send("Emulation.setDeviceMetricsOverride", {
    width: 0,
    height: 0,
    deviceScaleFactor: scale,
    mobile: false,
  });
  onTestFinished(async () => {
    await cdp().send("Emulation.clearDeviceMetricsOverride", {});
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
  for (let at = 0; at < 10; at++) await frame();

  const seen = shifts();
  for (const by of [...Array.from({ length: 20 }, () => -1200), ...Array.from({ length: 20 }, () => 1200)]) {
    scroller.scrollBy(0, by);
    await new Promise((done) => setTimeout(done, by < 0 ? 200 : 120));
  }
  const top = scroller.scrollTop;
  for (let at = 0; at < 10; at++) await frame();
  seen.stop();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
  return { shift: seen.seen.total, moved: seen.seen.moved.join("\n"), top };
}

test("a scroll up a long chat and back down on a phone moves nothing the reader sees", async () => {
  const after = await scrollUpAndDown(414, 896, 3);

  expect(after.top).toBeGreaterThan(-2);
  expect(after.shift, after.moved).toBeLessThan(0.01);
});

test("a scroll up a long chat and back down on a desktop moves nothing the reader sees", async () => {
  const after = await scrollUpAndDown(1440, 900, 2);

  expect(after.top).toBeGreaterThan(-2);
  expect(after.shift, after.moved).toBeLessThan(0.01);
});
