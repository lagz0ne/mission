import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act, Profiler } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import { openItems } from "@/paseo/contract";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";

import { chatPage } from "./chat-page";
import { fakeLink, joined } from "./paseo-side";

// While an agent runs, its tool calls and its reply stream in (the human, 12-14: "When the tool call growing, the
// running can be stuttle, and causing layout shift"). Nothing the human reads may move: not at the bottom, not
// scrolled up, not when a step joins the run before it, not when the turn starts or ends.

/** The agent as the daemon lists it: running since `since`, or idle. */
const entry = (status: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "m: mission/app",
        status,
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
        activeTurn:
          status === "running" ? { turnId: "t1", startedAt: "2026-12-11T12:00:00Z" } : null,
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

/** The newest page: forty of the agent's words, more than a screen holds. */
const page = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 40 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: `t${at + 1}`,
      item: {
        type: "assistant_message",
        text: `Line ${at + 1}, said at some length to fill the chat.`,
      },
    })),
    endCursor: { epoch: "e1", seq: 40 },
    reset: false,
    hasOlder: false,
  }),
);

const call = (id: string, name: string, status: string, output = "") => ({
  type: "tool_call",
  callId: id,
  name,
  status,
  detail: { type: "shell", command: `run ${id}`, output },
  error: null,
});

/** What style.css gives the chat (no stylesheet in a test): the classes its layout stands on. */
const css = `
.flex { display: flex } .grid { display: grid } .hidden { display: none }
.flex-col { flex-direction: column } .flex-col-reverse { flex-direction: column-reverse }
.flex-1 { flex: 1 1 0% } .grow { flex-grow: 1 } .shrink-0 { flex-shrink: 0 } .min-h-0 { min-height: 0 }
.justify-end { justify-content: flex-end } .items-center { align-items: center }
.overflow-auto { overflow: auto } .gap-3 { gap: 0.75rem } .gap-2 { gap: 0.5rem } .gap-1\\.5 { gap: 0.375rem }
.relative { position: relative } .absolute { position: absolute } .h-0 { height: 0 } .-mb-1\\.5 { margin-bottom: -0.375rem }
.bottom-0 { bottom: 0 } .left-0 { left: 0 } .inset-x-0 { left: 0; right: 0 }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.py-4 { padding-block: 1rem } .px-6 { padding-inline: 1.5rem } .pt-1 { padding-top: 0.25rem } .pb-3 { padding-bottom: 0.75rem }
.text-xs { font-size: 0.75rem; line-height: 1rem } .font-mono { font-family: monospace }
`;

/** Two frames: the feed draws stream events once a frame. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** A daemon whose agent streams: `emit` sends the next item, then waits for the chat to draw it. */
function streaming() {
  const listeners = new Set<(message: TimelineMessage) => void>();
  const fake = fakeLink([entry("idle")], false, {
    timeline: async () => page,
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });

  const at = { seq: 40 };
  const emit = async (item: object) => {
    at.seq += 1;
    const message: TimelineMessage = JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: "a1",
          event: { type: "timeline", provider: "claude", turnId: "t1", item },
          timestamp: new Date(Date.UTC(2025, 0, 1, 23, at.seq + 10)).toISOString(),
          seq: at.seq,
          epoch: "e1",
        },
      }),
    );
    listeners.forEach((listener) => listener(message));
    await frames();
  };

  const turn = async (status: string) => {
    fake.tell({ kind: "all", entries: [entry(status)] });
    await frames();
  };
  return { fake, listeners, emit, turn };
}

/** The chat on a phone-sized page with the stylesheet's layout, React's commits counted. */
async function mount(
  side: Pick<ReturnType<typeof streaming>, "fake" | "listeners">,
  newest = "Line 40",
  first = 1,
) {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(side.fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);

  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:480px;width:390px";
  document.body.append(host);
  const root = createRoot(host);

  const drawn = { commits: 0, ms: 0 };
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Profiler
          id="chat"
          onRender={(_id, _phase, ms) => {
            drawn.commits += 1;
            drawn.ms += ms;
          }}
        >
          <ChatBody agent="a1" />
        </Profiler>
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.textContent).toContain(newest);
  await expect.poll(() => side.listeners.size).toBe(1);
  const scroller = host.querySelector("[data-scroller]");
  const column = host.querySelector("[data-chat-column]");
  if (!(scroller instanceof HTMLElement) || !(column instanceof HTMLElement)) {
    throw new Error("no chat");
  }

  await chatPage(scroller, first);
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    style.remove();
    await live.close();
  };
  return { host, scroller, column, drawn, close };
}

/** The layout shift the page sees, but for what a tap moved. */
function shifts() {
  const seen = { total: 0 };
  const watch = new PerformanceObserver((list) => {
    for (const one of list.getEntries()) {
      if (!Reflect.get(one, "hadRecentInput")) seen.total += Number(Reflect.get(one, "value"));
    }
  });
  watch.observe({ type: "layout-shift" });
  return { seen, stop: () => watch.disconnect() };
}

/** The chat's line that holds a step: the run it is in, as the column's child. */
function runOf(column: HTMLElement, id: string) {
  let node = column.querySelector(`[data-at="${id}"]`);
  while (node && node.parentElement !== column) node = node.parentElement;
  return node;
}

/** The first fold in a run's line: the run itself, or the line of its one step. */
function fold(run: Element | null) {
  if (run instanceof HTMLDetailsElement) return run;
  const inner = run ? run.querySelector("details") : null;
  return inner;
}

/** Taps the summary of a run's first fold. */
function tap(run: Element | null) {
  const summary = fold(run)?.querySelector("summary");
  summary?.click();
}

/** Whether a run's first fold is open. */
function isOpen(run: Element | null) {
  return fold(run)?.open === true;
}

/** Where an element's top is in the view; none: 0. */
function topOf(one: Element | null) {
  return one ? one.getBoundingClientRect().top : 0;
}

/** The middle of the chat's view. */
function middle(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/** Scrolls up until the middle of the view falls in a gap between the chat's lines. */
async function toGap(scroller: HTMLElement, column: HTMLElement) {
  for (let step = 0; step < 80; step++) {
    const { x, y } = middle(scroller);
    if (document.elementFromPoint(x, y) === column) return true;
    scroller.scrollTop -= 7;
    await frames();
  }

  return false;
}

/** The chat's line just over the middle of the view. */
function lineOver(scroller: HTMLElement, column: HTMLElement) {
  const { y } = middle(scroller);
  return [...column.children].findLast((one) => one.getBoundingClientRect().bottom <= y) ?? null;
}

/** The text of a chunk of the reply: words, a paragraph's end now and then, a code block once. */
function chunk(at: number) {
  if (at === 12) return "\n\n```ts\nconst a = 1;\n```\n\n";
  return at % 6 === 5 ? "\n\n" : `word ${at} `;
}

/** A long reply so far: each chunk after it shows what a chunk costs late in a reply. */
const long = Array.from({ length: 30 }, (_, at) =>
  at % 5 === 4
    ? `\`\`\`ts\nconst line${at} = ${at};\nexport { line${at} };\n\`\`\`\n\n`
    : `Paragraph ${at}: **some** words, a [link](https://example.com) and \`code\`.\n\n`,
).join("");

test("a run of steps and a reply stream in with no layout shift, at the bottom and scrolled up", async () => {
  const side = streaming();
  const chat = await mount(side);
  const shift = shifts();

  // at the bottom: the turn starts, a step comes, the human opens its line; two more steps join it
  await side.turn("running");
  await expect.poll(() => chat.host.querySelector("[data-working]")).not.toBeNull();
  await side.emit({ type: "user_message", text: "Go", messageId: "u1" });
  await side.emit(call("c1", "Bash", "running"));
  const run = runOf(chat.column, "42");
  tap(run);
  await frames();
  expect(isOpen(run)).toBe(true);
  await side.emit(call("c1", "Bash", "completed", "one\ntwo\nthree"));
  await side.emit(call("c2", "Read", "running"));
  await side.emit(call("c2", "Read", "completed", "a file"));
  await side.emit({ type: "reasoning", text: "Next, the edit." });
  await side.emit(call("c3", "Edit", "running"));

  // the run is the same line from one step to three, and stays open
  const same = runOf(chat.column, "42") === run && runOf(chat.column, "47") === run;
  const open = isOpen(runOf(chat.column, "47"));

  // the reply streams in, chunk by chunk, after a long start
  await side.emit(call("c3", "Edit", "completed"));
  await side.emit({ type: "assistant_message", text: long });
  const reply = () => chat.column.querySelector("[data-item=assistant_message] time");
  expect(reply()?.getAttribute("datetime")).toBe("2025-01-01T23:59:00.000Z");
  const before = { ...chat.drawn };
  const chunks = 24;
  for (let at = 0; at < chunks; at++) {
    await side.emit({ type: "assistant_message", text: chunk(at) });
  }
  expect(reply()?.getAttribute("datetime")).toBe("2025-01-01T23:59:00.000Z");
  expect(chat.column.querySelectorAll("[data-chat-time]")).toHaveLength(2);
  expect(chat.column.querySelectorAll("[data-chat-day]")).toHaveLength(1);
  const perChunk = (chat.drawn.commits - before.commits) / chunks;
  const msPerChunk = (chat.drawn.ms - before.ms) / chunks;

  // the turn ends: the strip over the box goes
  await side.turn("idle");
  await expect.poll(() => chat.host.querySelector("[data-working]")).toBeNull();
  await frames();
  const atBottom = shift.seen.total;

  // scrolled up: what the human reads stays where it is while more comes below
  chat.scroller.scrollTop = -240;
  await frames();
  const box = chat.scroller.getBoundingClientRect();
  const read = document.elementFromPoint(box.left + box.width / 2, box.top + 40);
  const top = topOf(read);
  shift.seen.total = 0;
  await side.turn("running");
  await side.emit({ type: "user_message", text: "More", messageId: "u2" });
  await side.emit(call("c4", "Bash", "running"));
  await side.emit(call("c4", "Bash", "completed", "out"));
  await side.emit(call("c5", "Grep", "running"));
  for (let at = 0; at < 12; at++) {
    await side.emit({ type: "assistant_message", text: chunk(at) });
  }
  await side.turn("idle");
  await frames();
  const scrolledUp = shift.seen.total;
  const moved = Math.abs(topOf(read) - top);
  shift.stop();

  console.info(
    "stream-shift",
    JSON.stringify({ atBottom, scrolledUp, moved, perChunk, msPerChunk }),
  );
  expect({
    same,
    open,
    atBottom: atBottom < 0.01,
    scrolledUp: scrolledUp < 0.01,
    moved: moved < 1,
  }).toEqual({ same: true, open: true, atBottom: true, scrolledUp: true, moved: true });
  await chat.close();
});

test("scrolled up with the view's middle in a gap between lines, what the human reads stays", async () => {
  const side = streaming();
  const chat = await mount(side);
  // wide gaps between the lines, so the middle of the view can fall between two of them
  chat.column.style.gap = "120px";
  chat.scroller.scrollTop = -600;
  await frames();
  expect(await toGap(chat.scroller, chat.column)).toBe(true);

  const read = lineOver(chat.scroller, chat.column);
  const top = topOf(read);
  await side.turn("running");
  await side.emit({ type: "user_message", text: "More", messageId: "u2" });
  await side.emit(call("c4", "Bash", "running"));
  for (let at = 0; at < 8; at++) {
    await side.emit({ type: "assistant_message", text: chunk(at) });
  }
  await side.turn("idle");
  await frames();

  expect(read).not.toBeNull();
  expect(Math.abs(topOf(read) - top)).toBeLessThan(1);
  await chat.close();
});

/** What style.css gives a line off screen (no stylesheet in a test): the browser skips it, held at a guess of its size. */
const skips = [
  ...["auto_1rem", "auto_3rem", "auto_6rem"].map(
    (size) =>
      `.${CSS.escape(`[contain-intrinsic-size:${size}]`)} { contain-intrinsic-size: ${size.replace("_", " ")} }`,
  ),
  `.${CSS.escape("has-[[data-subagent]]:[contain-intrinsic-size:auto_3.5rem]")}:has([data-subagent]) { contain-intrinsic-size: auto 3.5rem }`,
  `.${CSS.escape("[content-visibility:auto]")} { content-visibility: auto }`,
  `.${CSS.escape("has-[details[open]]:[content-visibility:visible]")}:has(details[open]) { content-visibility: visible }`,
].join("\n");

/** A long chat's item at `seq`: a word, a step, a question, or a reply of a few lines to some screens. */
function said(seq: number) {
  if (seq % 7 === 0) return call(`h${seq}`, "Bash", "completed", "out\n".repeat(seq % 13));
  if (seq % 11 === 0) {
    return { type: "user_message", text: `Question ${seq}?`, messageId: `u${seq}` };
  }
  const paragraphs = [1, 2, 6, 12, 3][seq % 5] ?? 1;
  const text = Array.from(
    { length: paragraphs },
    (_, at) => `Line ${seq}, paragraph ${at}: said at some length, so that it wraps on a phone.`,
  ).join("\n\n");
  return { type: "assistant_message", text };
}

/** A daemon with a long chat: pages of it, older ones read as the human scrolls up; `hold` keeps the next one back. */
function history(count: number, item = said) {
  const entries = Array.from({ length: count }, (_, at) => ({
    seqStart: at + 1,
    timestamp: `t${at + 1}`,
    item: item(at + 1),
  }));
  const limits: number[] = [];
  const listeners = new Set<(message: TimelineMessage) => void>();
  const gate = { shut: Promise.resolve() };
  const fake = fakeLink([entry("idle")], false, {
    timeline: async (_agent, limit, _after, before) => {
      limits.push(limit ?? 0);
      if (before) await gate.shut;
      const upTo = before ? before.seq - 1 : count;
      const from = Math.max(0, upTo - (limit ?? 40));
      return JSON.parse(
        JSON.stringify({
          entries: entries.slice(from, upTo),
          endCursor: { epoch: "e1", seq: upTo },
          reset: false,
          hasOlder: from > 0,
        }),
      );
    },
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });

  // the older page read next waits until the call it gives back
  const hold = () => {
    const open: { now: () => void } = { now: () => undefined };
    gate.shut = new Promise((done) => {
      open.now = () => done(undefined);
    });
    return () => open.now();
  };
  return { fake, listeners, hold, limits };
}

test("scrolling up through a long chat, older pages coming in, moves nothing the human reads", async () => {
  // the live sweep (12-14): about 30 shifts and a total of 1.3 to 3.5 on a scroll up, when an older page came in.
  // The browser's own scroll anchoring is left as it is (Chrome has it): the chat's hold must be the only anchor.
  const side = history(400);
  const chat = await mount(side, "Line 400", 401 - openItems);
  const style = document.createElement("style");
  style.textContent = skips;
  document.head.append(style);
  onTestFinished(async () => {
    style.remove();
    await chat.close();
  });
  await frames();
  const first = chat.column.querySelectorAll("[data-at]").length;
  const skipped = [...chat.column.querySelectorAll("[data-at]")].filter(
    (one) => getComputedStyle(one).contentVisibility === "auto",
  ).length;

  // a fling's steps, up past where an older page comes in, then back down
  const shift = shifts();
  for (let at = 0; at < 20; at++) {
    chat.scroller.scrollBy(0, -1200);
    await frames();
    await new Promise((done) => setTimeout(done, at % 2 ? 200 : 0));
  }
  const up = -chat.scroller.scrollTop;

  // at the top an older page is read; a line the human reads, a little lower, stays where it is when it comes in
  const release = side.hold();
  chat.scroller.scrollTop = -chat.scroller.scrollHeight;
  await expect
    .poll(() => chat.host.querySelector("[data-older]")?.textContent)
    .toContain("Reading");
  chat.scroller.scrollBy(0, 600);
  await frames();
  const read = lineOver(chat.scroller, chat.column);
  const top = topOf(read);
  const before = chat.column.querySelectorAll("[data-at]").length;
  release();
  await expect.poll(() => chat.column.querySelectorAll("[data-at]").length).toBeGreaterThan(before);
  await frames();
  const moved = Math.abs(topOf(read) - top);

  for (let at = 0; at < 20; at++) {
    chat.scroller.scrollBy(0, 1200);
    await new Promise((done) => setTimeout(done, 120));
  }
  await frames();
  shift.stop();

  const rows = chat.column.querySelectorAll("[data-at]").length;
  console.info(
    "scroll-up-shift",
    JSON.stringify({ total: shift.seen.total, up, first, rows, moved }),
  );
  expect({
    first: first > 0,
    skipped: skipped === first,
    older: rows > first,
    up: up > 12000,
    read: read !== null,
    moved: moved < 1,
  }).toEqual({ first: true, skipped: true, older: true, up: true, read: true, moved: true });
  expect(shift.seen.total).toBeLessThan(0.01);
  // ~13 s alone on a free box (main, 12-15), past the 15 s default when a full check shares it: room for that.
}, 60_000);


test("opening a long chat asks once for 20 items and draws the last line", async () => {
  const side = history(400);
  const chat = await mount(side, "Line 400", 401 - openItems);
  onTestFinished(async () => chat.close());
  expect(side.limits).toEqual([20]);
  expect(chat.host.textContent).toContain("Line 400");
});

test("when 20 newest items fold short, older ones come by themselves and the last line stays", async () => {
  const short = (seq: number) => {
    if (seq === 400) return { type: "assistant_message", text: "Line 400" };
    if (seq === 381) return { type: "assistant_message", text: "Line 381" };
    if (seq > 220) return call(`c${seq}`, "Read", "completed", "");
    return said(seq);
  };
  const side = history(400, short);
  const chat = await mount(side, "Line 400", 401 - openItems);
  onTestFinished(async () => chat.close());
  await frames();
  const last = chat.column.querySelector('[data-at="400"]');
  const top = topOf(last);

  // no scroll and no tap: the visible older observer keeps reading while the button stays in view
  await expect
    .poll(() => chat.column.querySelectorAll("[data-at]").length, { timeout: 5000 })
    .toBeGreaterThan(100);
  await frames();
  expect(Math.abs(topOf(chat.column.querySelector('[data-at="400"]')) - top)).toBeLessThan(1);
});
