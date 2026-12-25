import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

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

/** The chat's line in the middle of the view; a middle in the gap between two lines: the nearest one. */
function middleLine(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect();
  const middle = box.top + box.height / 2;
  const far = (line: Element) => {
    const at = line.getBoundingClientRect();
    return Math.max(at.top - middle, middle - at.bottom, 0);
  };
  const lines = [...scroller.querySelectorAll("[data-at]")];
  return lines.sort((a, b) => far(a) - far(b))[0] ?? null;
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

/** The newest line grows by a line every 40 ms, as a reply that streams; it stops at the test's end. */
function streams(scroller: HTMLElement) {
  const newest = [...scroller.querySelectorAll("[data-at]")].at(-1);
  if (!(newest instanceof HTMLElement)) throw new Error("no newest line");

  const line = { grown: 0, paused: false };
  const timer = setInterval(() => {
    if (line.paused) return;

    line.grown += 1;
    newest.style.paddingBottom = `${line.grown * 20}px`;
  }, 40);

  onTestFinished(() => clearInterval(timer));
  return line;
}

/** The button that goes down to the newest, once the chat is far enough up to show it. */
async function toNewest(scroller: HTMLElement) {
  await expect.poll(() => scroller.parentElement?.hasAttribute("data-away")).toBe(true);
  const button = scroller.parentElement?.querySelector("[aria-label='Go to the newest']");
  if (!(button instanceof HTMLElement)) throw new Error("no button");
  return button;
}

test("while a reply streams, the button still goes all the way down to the newest, and stays there", async () => {
  const scroller = await mount();
  scroller.scrollTop = -1500;
  await frames();
  const line = streams(scroller);
  const button = await toNewest(scroller);
  await expect.poll(() => line.grown).toBeGreaterThan(2);

  button.click();
  await expect.poll(() => scroller.scrollTop, { timeout: 3_000 }).toBeGreaterThan(-2);
  const then = line.grown;
  await expect.poll(() => line.grown).toBeGreaterThan(then + 4);
  expect(scroller.scrollTop).toBeGreaterThan(-2);
});

test("a reader who scrolls up while the button's run goes down keeps their place as the reply streams on", async () => {
  const scroller = await mount();
  scroller.scrollTop = -4000;
  await frames();
  const line = streams(scroller);
  const button = await toNewest(scroller);

  button.click();
  await expect.poll(() => scroller.scrollTop, { interval: 10 }).toBeGreaterThan(-3000);
  await userEvent.wheel(scroller, { delta: { y: -300 } });
  await expect.poll(() => scroller.scrollTop).toBeLessThan(-100);
  // the wheel's own scroll is over
  await new Promise((done) => setTimeout(done, 400));

  // measured with the stream at rest: between a growth and the hold's answer to it, the place is not drawn yet
  line.paused = true;
  await frames();
  const read = middleLine(scroller);
  if (!read) throw new Error("no line in the middle");
  const before = read.getBoundingClientRect().top;
  const then = line.grown;

  line.paused = false;
  await expect.poll(() => line.grown).toBeGreaterThan(then + 6);
  line.paused = true;
  await frames();
  expect(Math.abs(read.getBoundingClientRect().top - before)).toBeLessThan(1);
});
