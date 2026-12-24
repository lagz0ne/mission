import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import "@/style.css";

import { chatPage } from "./chat-page";
import { fakeLink, joined } from "./paseo-side";

// b-find-hold-52 (the sweep's subagent-find on a desktop: 52 px). Scrolled up, the line in the middle of the view was
// still skipped (content-visibility) the frame after the scroll, at a remembered height that was wrong; the next frame
// the browser drew it at its real height, and the scroll hold kept its top, so every line under it moved down. A held
// line that grows goes up instead, and the lines under it stay.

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

/** The newest page: forty replies, each a few lines, more than a screen holds. */
const page = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 40 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: `t${at + 1}`,
      item: { type: "assistant_message", text: `Line ${at + 1}. ${said.repeat(4)}` },
    })),
    endCursor: { epoch: "e1", seq: 40 },
    reset: false,
    hasOlder: false,
  }),
);

/** Two frames: the hold marks its places a frame after a scroll. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** The chat on a desktop-sized page, with the app's stylesheet. */
async function mount() {
  const fake = fakeLink([entry], false, {
    timeline: async () => page,
    follow: () => () => undefined,
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;height:${Math.min(800, innerHeight)}px;width:${Math.min(900, innerWidth)}px`;
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  });
  await expect.poll(() => host.textContent).toContain("Line 40.");
  await chatPage(host);
  const scroller = host.querySelector("[data-scroller]");
  if (!(scroller instanceof HTMLElement)) throw new Error("no chat");

  return scroller;
}

/** The chat's line in the middle of the view. */
function middleLine(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  const lines = [...scroller.querySelectorAll("[data-at]")];
  return (
    lines.find((one) => {
      const at = one.getBoundingClientRect();
      return at.top <= middle && at.bottom >= middle;
    }) ?? null
  );
}

test("scrolled up, a line in the middle drawn 130 px taller than it was held moves no line under it", async () => {
  const scroller = await mount();
  scroller.scrollTop = -1500;
  await frames();
  await frames();

  const line = middleLine(scroller);
  const under = line?.nextElementSibling;
  if (!(line instanceof HTMLElement) || !under) throw new Error("no line in the middle");
  const before = under.getBoundingClientRect().top;

  // as the browser draws a skipped line at last, at its real height: 130 px more than the height it held
  line.style.paddingBottom = "130px";
  await frames();

  expect(line.getBoundingClientRect().height).toBeGreaterThan(130);
  expect(under.getBoundingClientRect().top - before).toBe(0);

  // the next resize (a line over it grows): the growth that came before is not scrolled back
  const over = line.previousElementSibling;
  if (!(over instanceof HTMLElement)) throw new Error("no line over it");
  over.style.paddingBottom = "40px";
  await frames();

  expect(under.getBoundingClientRect().top - before).toBe(0);
});

test("scrolled up, the middle line and the lines on both sides of it all drawn taller at once move no line under them", async () => {
  const scroller = await mount();
  scroller.scrollTop = -1500;
  await frames();
  await frames();

  // after a jump, each line the hold took was still skipped (content-visibility): the browser draws all three at last,
  // in one frame, each at its real height (live: keep scrolled 2.7k-3.2k px, and the lines in the view left it)
  const line = middleLine(scroller);
  const lines = [line?.previousElementSibling, line, line?.nextElementSibling].filter(
    (one): one is HTMLElement => one instanceof HTMLElement,
  );
  const under = line?.nextElementSibling?.nextElementSibling;
  if (lines.length < 3 || !under) throw new Error("no lines in the middle");
  const before = under.getBoundingClientRect().top;

  for (const one of lines) one.style.paddingBottom = "300px";
  await frames();

  expect(lines.map((one) => one.getBoundingClientRect().height > 300)).toEqual([true, true, true]);
  expect(under.getBoundingClientRect().top - before).toBe(0);
});

test("scrolled up, the middle line and the line under it drawn taller at once move no line under them", async () => {
  const scroller = await mount();
  scroller.scrollTop = -1500;
  await frames();
  await frames();

  // only some of the held lines drawn at last: the line over them kept its height
  const line = middleLine(scroller);
  const lower = line?.nextElementSibling;
  if (!(line instanceof HTMLElement) || !(lower instanceof HTMLElement)) {
    throw new Error("no lines in the middle");
  }
  const under = lower.nextElementSibling;
  if (!under) throw new Error("no line under them");
  const before = under.getBoundingClientRect().top;

  line.style.paddingBottom = "300px";
  lower.style.paddingBottom = "300px";
  await frames();

  expect(lower.getBoundingClientRect().height).toBeGreaterThan(300);
  expect(under.getBoundingClientRect().top - before).toBe(0);
});

test("scrolled up a little, the newest line in the middle grows as its reply streams: the line over it does not move", async () => {
  const scroller = await mount();
  const lines = scroller.querySelectorAll("[data-at]");
  const newest = lines[lines.length - 1];
  const over = newest?.previousElementSibling;
  if (!(newest instanceof HTMLElement) || !over) throw new Error("no newest line");

  // a long reply, the reader a little up into it: the newest line is the one at the middle of the view
  newest.style.paddingBottom = "700px";
  await frames();
  scroller.scrollTop = -60;
  await frames();
  await frames();
  expect(middleLine(scroller)).toBe(newest);
  const before = over.getBoundingClientRect().top;

  // more of the reply comes: it goes in at the foot, and what the reader reads stays
  newest.style.paddingBottom = "900px";
  await frames();

  expect(over.getBoundingClientRect().top - before).toBe(0);
});
