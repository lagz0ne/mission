import { exits } from "@tinkered/cli/test";
import { data } from "@tinkered/core";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { expect, test, vi } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { farDoers, farLeads } from "@/paseo/far";
import { chatPlaces } from "@/paseo/far-homes";
import {
  feeds,
  firstPage,
  switchChat,
  follow,
  lines,
  outline,
  pictures,
  runs,
  say,
  shown,
  stepsOf,
} from "@/paseo/feed";
import { finds } from "@/paseo/find";
import { homes } from "@/paseo/homes";
import type { Host } from "@/paseo/host";
import { screen, type Screen } from "@/paseo/screen";
import { slashes, unslashed } from "@/paseo/slash";
import { running, type Seed } from "@/paseo/state";
import { subagents } from "@/paseo/subagents";
import { warmChat } from "@/paseo/warm";
import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { inOrder } from "./browser/in-order";
import { fakeLink, joining } from "./browser/paseo-side";

// The daemon's shapes, as JSON: a test gives the fields a chat reads, not all the daemon sends.
const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      model: "a-model",
      currentModeId: "plan",
      availableModes: [{ id: "plan", label: "Plan" }],
      thinkingOptionId: "high",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: { role: "lead", project: "mission", mission: "app" },
    },
    project: { projectName: "mission" },
  }),
);

const page = JSON.parse(
  JSON.stringify({
    entries: [
      {
        seqStart: 10,
        timestamp: "t10",
        item: { type: "user_message", text: "Hi", messageId: "u1" },
      },
      { seqStart: 11, timestamp: "t11", item: { type: "assistant_message", text: "Hello." } },
    ],
    endCursor: { epoch: "e1", seq: 11 },
    hasOlder: false,
  }),
);

/** A stream event as the daemon sends it while the tab follows the agent. */
function streamed(seq: number, event: object): TimelineMessage {
  return JSON.parse(
    JSON.stringify({
      type: "agent_stream",
      payload: { agentId: "a1", event, timestamp: `t${seq}`, seq, epoch: "e1" },
    }),
  );
}

const timeline = (item: object) => ({ type: "timeline", provider: "claude", turnId: "turn", item });

/** A daemon with one agent; `emit` sends a stream event to whoever follows it. */
function fakeDaemon(down = false) {
  // the daemon's timelines out of reach now; the test brings them back
  const reach = { down };
  const listeners = new Set<(message: TimelineMessage) => void>();
  const reads = { timeline: 0 };
  const limits: number[] = [];
  // what came while the tab hid, the cursors the chat read after, and whether the daemon lost that cursor
  const later: object[] = [];
  const asked: unknown[] = [];
  const lost = { reset: false };
  // the newest page, and the pages before a line, by that line's sequence number; the cursors the chat read before
  const head = { page };
  const before: Record<number, object> = {};
  const behind: unknown[] = [];
  // the server's link to it: the agents list and the messages
  const side = fakeLink([entry], down, {
    timeline: async (_agent, limit, after, earlier) => {
      reads.timeline += 1;
      limits.push(limit ?? 0);
      if (reach.down) return fail();
      if (earlier) {
        behind.push(earlier);
        return before[earlier.seq];
      }
      // a fresh copy each read, as a real daemon sends: the feed compares the lines, not the objects
      if (!after) return JSON.parse(JSON.stringify(head.page));

      asked.push(after);
      if (lost.reset) return JSON.parse(JSON.stringify({ ...page, reset: true }));
      return JSON.parse(
        JSON.stringify({
          entries: later,
          endCursor: { epoch: "e1", seq: 11 + later.length },
          reset: false,
          agent: { status: "idle" },
        }),
      );
    },
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });

  const fail = () => Promise.reject(new Error("connect ECONNREFUSED"));
  const daemon: Daemon = {
    catalog: async () => [],
    plugins: async () => [],
    invoke: async () => undefined,
    subscribe: () => () => {
      throw new Error("no subscriptions in this test");
    },
    api: () => {
      throw new Error("no Paseo API in this test");
    },
  };
  const emit = (message: TimelineMessage) => listeners.forEach((listener) => listener(message));
  return {
    daemon,
    sent: side.sent,
    reads,
    limits,
    reach,
    later,
    asked,
    lost,
    head,
    before,
    behind,
    listeners,
    emit,
    link: side.link,
    tell: side.tell,
  };
}

/** A tab whose frames run when the test draws, and that the test hides and shows. */
function fakeScreen() {
  const frames: (() => void)[] = [];
  const watchers = new Set<() => void>();
  let visible = true;

  const screen: Screen = {
    visible: () => visible,
    watch: (listener) => {
      watchers.add(listener);
      return () => void watchers.delete(listener);
    },
    frame: (task) => {
      frames.push(task);
      return () => void frames.splice(frames.indexOf(task) >>> 0, 1);
    },
  };
  const settle = () => new Promise((done) => setTimeout(done, 0));
  return {
    screen,
    pending: () => frames.length,
    /** Runs the frames that wait, and nothing after them. */
    step: () => {
      for (const task of frames.splice(0)) task();
    },
    draw: async () => {
      await settle();
      while (frames.length) {
        for (const task of frames.splice(0)) task();
        await settle();
      }
    },
    hide: () => {
      visible = false;
      watchers.forEach((listener) => listener());
    },
    show: () => {
      visible = true;
      watchers.forEach((listener) => listener());
    },
  };
}

const noHost: Host = {
  start: async (bundle) => ({ plugin: bundle.id }),
  stop: async () => undefined,
};

async function start(
  fake: ReturnType<typeof fakeDaemon>,
  tab = fakeScreen(),
  seeded?: Seed,
  observe?: Parameters<typeof joining>[1]["observe"],
  clock?: Parameters<typeof joining>[1]["clock"],
) {
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: () => undefined,
    seed: seeded ?? null,
  });
  const { live, server } = await joining(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    observe,
    clock,
    capsules: [backend],
    presets: [
      preset(backend.daemon, async (): Promise<Daemon> => fake.daemon),
      preset(backend.host, async () => noHost),
      preset(screen, () => tab.screen),
    ],
  });
  return { backend, live, tab, server };
}

/** What a live cell of the server says once it says `want`; reading it holds its stream open. */
async function says<T>(
  live: Awaited<ReturnType<typeof start>>["live"],
  cell: { get(): T; watch(listener: () => void): () => void },
  want: T,
) {
  const stop = cell.watch(() => undefined);
  await expect.poll(() => cell.get()).toEqual(want);
  stop();
  void live;
}

/** Opens a chat as its screen does: reading the feed holds it. */
function openChat(live: Awaited<ReturnType<typeof start>>["live"]) {
  const held = live.resolve(follow({ agent: "a1" }));
  const release = held.watch(() => undefined);
  const ids = () => inOrder(live.resolve(runs({ agent: "a1" })).get());
  const line = (id: string) => live.resolve(shown({ agent: "a1", id })).get();
  return { release, order: ids, line };
}

test("the agents come live from the server's link to the daemon; out of reach, it says so", async () => {
  const fake = fakeDaemon();
  const { backend, live } = await start(fake);
  const row = {
    id: "a1",
    title: "m: mission/app",
    status: "running",
    provider: "claude",
    project: "mission",
    workspaceId: "w1",
    cwd: "/repo",
    model: "a-model",
    mode: "plan",
    modes: [{ id: "plan", label: "Plan" }],
    thinking: "high",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    attention: false,
    labels: { role: "lead", project: "mission", mission: "app" },
    // the daemon gave no usage: no ring, no figures, no turn, nothing in the background
    context: null,
    metrics: [],
    turnSince: null,
    background: 0,
  };
  await expect.poll(() => live.resolve(backend.agents).get()).toEqual([row]);
  await says(live, live.resolve(bridge.live.reach), "on");

  // the daemon says an agent changed, then that one went
  fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "idle" } } });
  // its turn ended, and nothing says that it ended quiet: it counts as told
  await expect
    .poll(() => live.resolve(backend.agents).get())
    .toEqual([{ ...row, status: "idle", told: 1 }]);
  fake.tell({ kind: "remove", id: "a1" });
  await expect.poll(() => live.resolve(backend.agents).get()).toEqual([]);
  await live.close();

  const down = await start(fakeDaemon(true));
  await says(down.live, down.live.resolve(bridge.live.reach), "out");
  expect(down.live.resolve(down.backend.agents).get()).toEqual([]);
  await down.live.close();
});

test("a message goes to its agent; a refusal says why", async () => {
  const fake = fakeDaemon();
  const { backend, live } = await start(fake);
  await expect.poll(() => live.resolve(backend.agents).get().length).toBe(1);
  // an idle agent: its message goes as `mission send` sends it
  fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "idle" } } });
  await expect.poll(() => live.resolve(backend.agents).get()[0]?.status).toBe("idle");

  expect(await live.run(say, { input: { agent: "a1", text: "Go on" } })).toEqual({
    kind: "sent",
  });
  expect(fake.sent).toEqual(["a1: Go on"]);
  const refused = await live.run(say, { input: { agent: "a1", text: "boom" } });
  expect(refused.kind === "failed" && refused.error).toContain("agent a1 is closed");
  await live.close();
});

test("a chat's feed through the server: the newest items, then streamed chunks once a frame", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);

  // Nothing is read in the build itself: the first read waits for a frame.
  expect(chat.order()).toBe("");
  await tab.draw();
  expect(chat.order()).toBe("10 11");
  // the server follows the agent for this tab
  await expect.poll(() => fake.listeners.size).toBe(1);
  expect(live.resolve(feeds.of({ agent: "a1" })).get()).toEqual({
    agent: "a1",
    state: "live",
    error: "",
    older: "none",
    away: false,
  });

  fake.emit(streamed(12, timeline({ type: "user_message", text: "More", messageId: "u2" })));
  fake.emit(streamed(13, timeline({ type: "assistant_message", text: "Hel", messageId: "m2" })));
  fake.emit(streamed(14, timeline({ type: "assistant_message", text: "lo", messageId: "m2" })));
  // An event the page had already: dropped.
  fake.emit(streamed(11, timeline({ type: "assistant_message", text: "Hello.", messageId: "m1" })));
  expect(chat.order()).toBe("10 11");
  await expect.poll(() => tab.pending()).toBe(1);

  await tab.draw();
  expect(chat.order()).toBe("10 11 12 13");
  expect(chat.line("13")).toMatchObject({
    kind: "plain",
    line: { item: { type: "assistant_message", text: "Hello" }, phase: "streaming", time: "t13" },
  });

  // A tool call ends the reply's streaming; its second event changes its own line.
  fake.emit(
    streamed(
      15,
      timeline({
        type: "tool_call",
        callId: "c1",
        name: "Bash",
        status: "running",
        detail: {},
        error: null,
      }),
    ),
  );
  await expect.poll(() => tab.pending()).toBe(1);
  await tab.draw();
  expect(chat.line("13")).toMatchObject({ line: { phase: "complete" } });
  expect(chat.line("15")).toMatchObject({ line: { phase: "streaming" } });
  fake.emit(
    streamed(
      16,
      timeline({
        type: "tool_call",
        callId: "c1",
        name: "Bash",
        status: "completed",
        detail: {},
        error: null,
      }),
    ),
  );
  fake.emit(streamed(17, timeline({ type: "reasoning", text: "Next" })));
  fake.emit(streamed(18, { type: "turn_completed", provider: "claude" }));
  await expect.poll(() => tab.pending()).toBe(1);
  await tab.draw();
  // the tool call and the thinking after it: a run of steps, drawn as one line
  expect(chat.order()).toBe("10 11 12 13 15,17");
  expect(chat.line("15")).toMatchObject({
    line: { item: { status: "completed" }, phase: "complete" },
  });
  expect(chat.line("17")).toMatchObject({ line: { phase: "complete" } });

  chat.release();
  await live.close();
});

test("an answer without a turn stands alone even while the list still says running", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  try {
    await tab.draw();
    await expect.poll(() => fake.listeners.size).toBe(1);
    const item = { type: "assistant_message", text: "No current goal." };
    fake.emit(streamed(12, { type: "timeline", provider: "codex", item }));
    await expect.poll(() => tab.pending()).toBe(1);
    await tab.draw();

    expect(chat.order()).toBe("10 11 12");
    expect(chat.line("12")).toMatchObject({ line: { item, phase: "complete" } });
  } finally {
    chat.release();
    await live.close();
  }
});

const runningPage = {
  ...page,
  entries: [page.entries[0], { ...page.entries[1], turnId: "turn" }],
  agent: { status: "running", activeTurn: { turnId: "turn" } },
};

test("a running page and its replacement of the same reply on catch-up both keep it streaming", async () => {
  const fake = fakeDaemon();
  fake.head.page = runningPage;
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  try {
    await tab.draw();
    expect.soft(chat.line("11")).toMatchObject({ line: { phase: "streaming" } });

    tab.hide();
    const item = { type: "assistant_message", text: "Hello again." };
    fake.link.timeline = async () => ({
      ...runningPage,
      entries: [{ ...runningPage.entries[1], item }],
    });
    tab.show();
    await tab.draw();
    expect(chat.line("11")).toMatchObject({ line: { item, phase: "streaming" } });
  } finally {
    chat.release();
    await live.close();
  }
});

test("a stop while hidden also settles the last chunk from a catch-up with no agent", async () => {
  const fake = fakeDaemon();
  fake.head.page = runningPage;
  const { live, tab, backend } = await start(fake);
  const chat = openChat(live);
  try {
    await tab.draw();
    tab.hide();
    fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "idle" } } });
    await expect.poll(() => live.resolve(backend.agents).get()[0]?.status).toBe("idle");

    const item = { type: "assistant_message", text: " Bye." };
    fake.link.timeline = async () => ({
      ...page,
      entries: [{ seqStart: 12, turnId: "turn", timestamp: "t12", item }],
      endCursor: { epoch: "e1", seq: 12 },
    });
    tab.show();
    await tab.draw();
    expect(chat.line("11")).toMatchObject({
      line: { item: { text: "Hello. Bye." }, phase: "complete" },
    });
  } finally {
    chat.release();
    await live.close();
  }
});

test("a running page leaves the reply before a tool call complete", async () => {
  const fake = fakeDaemon();
  const item = { type: "tool_call", callId: "c", name: "Read", status: "running", detail: {} };
  fake.head.page = {
    ...runningPage,
    entries: [...runningPage.entries, { seqStart: 12, turnId: "turn", timestamp: "t12", item }],
    endCursor: { epoch: "e1", seq: 12 },
  };

  const { live, tab } = await start(fake);
  const chat = openChat(live);
  try {
    await tab.draw();
    expect(chat.line("11")).toMatchObject({ line: { phase: "complete" } });
  } finally {
    chat.release();
    await live.close();
  }
});

test("a stop while reading wins over the running page that arrives later", async () => {
  const fake = fakeDaemon();
  const held = Promise.withResolvers<typeof page>();
  fake.link.timeline = () => held.promise;

  const { live, tab, backend } = await start(fake);
  const chat = openChat(live);
  try {
    await tab.draw();
    await expect.poll(() => fake.listeners.size).toBe(1);
    fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "idle" } } });
    await expect.poll(() => live.resolve(backend.agents).get()[0]?.status).toBe("idle");

    held.resolve(runningPage);
    await expect.poll(() => chat.line("11")).toMatchObject({ line: { phase: "complete" } });
  } finally {
    chat.release();
    await live.close();
  }
});

test("a hidden tab follows nothing; shown again, it reads the timeline again", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => fake.listeners.size).toBe(1);

  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  fake.emit(streamed(12, timeline({ type: "assistant_message", text: "unseen" })));
  await expect.poll(() => tab.pending()).toBe(0);

  tab.show();
  await tab.draw();
  await expect.poll(() => fake.listeners.size).toBe(1);
  expect(fake.reads.timeline).toBe(2);
  expect(chat.order()).toBe("10 11");

  chat.release();
  await live.close();
  await expect.poll(() => fake.listeners.size).toBe(0);
});

test("shown again, the chat reads only what came while it hid, and draws only that", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11");
  const kept = chat.line("10");

  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  fake.later.push({
    seqStart: 12,
    timestamp: "t12",
    item: { type: "assistant_message", text: "unseen", messageId: "m2" },
  });

  tab.show();
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11 12");
  expect(fake.asked).toEqual([{ epoch: "e1", seq: 11 }]);
  expect(chat.line("10")).toBe(kept);
  expect(chat.line("12")).toMatchObject({ line: { item: { text: "unseen" }, phase: "complete" } });

  chat.release();
  await live.close();
});

test("shown again with a cursor the daemon lost, the chat reads the newest again", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11");
  const kept = chat.line("10");

  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  fake.lost.reset = true;

  tab.show();
  await tab.draw();
  await expect.poll(() => fake.asked.length).toBe(1);
  await expect.poll(() => fake.reads.timeline).toBe(3);
  expect(chat.order()).toBe("10 11");
  // the newest page brings the same lines: they stay as they were, drawn once
  expect(chat.line("10")).toBe(kept);

  chat.release();
  await live.close();
});

test("read again, a line that comes back the same stays the same row; only a line the page lost goes", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11");
  const row = (id: string) => live.resolve(lines.of({ agent: "a1", id })).get();
  const ten = row("10");
  const eleven = row("11");

  // the daemon lost the chat's cursor: the chat reads the newest page again, the same lines
  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  fake.lost.reset = true;
  tab.show();
  await tab.draw();
  await expect.poll(() => fake.reads.timeline).toBe(3);
  expect(chat.order()).toBe("10 11");
  expect(row("10")).toBe(ten);
  expect(row("11")).toBe(eleven);

  // read again with line 10 gone from the page: it goes, line 11 stays the same row
  fake.head.page = { ...page, entries: page.entries.slice(1) };
  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  tab.show();
  await tab.draw();
  await expect.poll(() => fake.reads.timeline).toBe(5);
  await expect.poll(() => chat.order()).toBe("11");
  expect(row("10")).toBeUndefined();
  expect(row("11")).toBe(eleven);

  // read again with line 11's text changed: it is a new row with the new text
  fake.head.page = {
    ...page,
    entries: [{ ...page.entries[1], item: { type: "assistant_message", text: "Hello again." } }],
  };
  tab.hide();
  await expect.poll(() => fake.listeners.size).toBe(0);
  tab.show();
  await tab.draw();
  await expect.poll(() => fake.reads.timeline).toBe(7);
  await expect.poll(() => row("11")).not.toBe(eleven);
  expect(JSON.stringify(row("11"))).toContain("Hello again.");

  chat.release();
  await live.close();
});

test("a chat the page brought draws at once, then reads only what came after it", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake, fakeScreen(), { agent: "a1", page });
  const chat = openChat(live);
  await tab.draw();

  expect(chat.order()).toBe("10 11");
  await expect.poll(() => fake.asked).toEqual([{ epoch: "e1", seq: 11 }]);
  expect(fake.reads.timeline).toBe(1);

  chat.release();
  await live.close();
});

test("a seed is not drawn for the same agent id on another server", async () => {
  const fake = fakeDaemon();
  const firstRead = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  fake.link.timeline = () => firstRead.promise;
  const farPage = pageOf(
    [
      [20, { type: "user_message", text: "Far question", messageId: "u20" }],
      [21, { type: "assistant_message", text: "Far answer." }],
    ],
    false,
  );
  const { live, tab } = await start(fake, fakeScreen(), { agent: "a1", page });
  live.resolve(chatPlaces).of([{ agent: "a1", server: "far-1" }])(null);
  await new Promise((done) => setTimeout(done, 20));
  const chat = openChat(live);
  await tab.draw();

  expect(chat.order()).toBe("");
  firstRead.resolve(farPage);
  await tab.draw();
  expect(chat.order()).toBe("20 21");

  chat.release();
  await live.close();
});

test("a frame that reads the chat again, then streams, keeps the lines that came after the read", async () => {
  const fake = fakeDaemon();
  // a page with no cursor: the chat reads its seed again when it opens again
  const loose = { ...page, endCursor: undefined };
  fake.head.page = loose;
  const { live, tab } = await start(fake, fakeScreen(), { agent: "a1", page: loose });
  const chat = openChat(live);
  await tab.draw();
  expect(chat.order()).toBe("10 11");
  const ids = () => [...live.resolve(lines.where({ agent: "a1" })).get()].map((line) => line.id);
  await expect.poll(() => fake.listeners.size).toBe(1);

  // a second follower of the agent, after the chat's: once it heard both events, the chat's stream brought them too
  const heard: unknown[] = [];
  const left = new AbortController();
  const events = await live.run(bridge.api["agent.follow"], {
    input: { agent: "a1" },
    signal: left.signal,
  });
  const listening = (async () => {
    for await (const message of events) heard.push(message);
  })();
  await expect.poll(() => fake.listeners.size).toBe(2);

  // one frame: the daemon restores the chat's stream, then the human says more
  fake.emit(
    JSON.parse(JSON.stringify({ type: "agent.timeline.subscription_restored", payload: {} })),
  );
  fake.emit(streamed(60, timeline({ type: "user_message", text: "After.", messageId: "u9" })));
  await expect.poll(() => heard.length).toBe(2);
  await expect.poll(() => tab.pending()).toBe(1);
  tab.step();

  // the seed's lines go first, as the read does, then the line that came after it
  expect(ids().sort()).toEqual(["10", "11", "60"]);

  left.abort();
  await listening.catch(() => undefined);
  await tab.draw();
  chat.release();
  await live.close();
});

test("a chat that closed reads and writes nothing: Show older and a find's match say no", async () => {
  const fake = fakeDaemon();
  fake.head.page = pageOf([[20, { type: "assistant_message", text: "Now." }]], true);
  fake.before[20] = pageOf([[19, { type: "user_message", text: "Go", messageId: "u1" }]], false);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("20");
  const feed = await live.resolve(follow({ agent: "a1" })).get();
  const row = live.resolve(feeds.of({ agent: "a1" }));
  // a place says in which numbering its number counts
  expect(await feed.jump(20)).toBe(true);
  expect(await feed.jump(20, "another epoch")).toBe(false);

  // the chat closes: its feed asks the daemon nothing more, and leaves the agent's row as it was
  chat.release();
  await tab.draw();
  const reads = fake.reads.timeline;
  const told = row.get();
  expect(await feed.back()).toBe(false);
  expect(await feed.jump(5)).toBe(false);
  expect(fake.reads.timeline).toBe(reads);
  expect(row.get()).toBe(told);

  await live.close();
});

test("a write that throws in a batch keeps the writes before it, told once, and its error goes to the writer", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11");
  const feed = await live.resolve(follow({ agent: "a1" })).get();

  // two writes, then a throw: both stay, the watcher hears once with the last, and the writer gets the error
  const heard: number[] = [];
  const poke = live.controller(poked);
  const stop = poke.watch(() => void heard.push(poke.get()));
  expect(() =>
    feed.together(() => {
      poke.set(1);
      poke.set(2);
      throw new Error("boom");
    }),
  ).toThrow("boom");
  expect(poke.get()).toBe(2);
  expect(heard).toEqual([2]);

  // the next batch still lands
  expect(feed.together(() => poke.set(3))).toBe(true);
  expect(heard).toEqual([2, 3]);

  stop();
  chat.release();
  await live.close();
});

test("a chat let go is forgotten after its gc time: lines, feed, find, commands and sub-agents go; back sooner, all is kept", async () => {
  const fake = fakeDaemon();
  const clock = makeTestClock({ now: 0 });
  const { live, tab } = await start(fake, fakeScreen(), undefined, undefined, clock);
  const kept = () => ({
    lines: [...live.resolve(lines.where({ agent: "a1" })).get()].length,
    feed: [...live.controller(feeds).get()].filter((one) => one.agent === "a1").length,
    find: [...live.controller(finds).get()].filter((one) => one.agent === "a1").length,
    slashes: Object.keys(live.controller(slashes).get()).length,
    unslashed: Object.keys(live.controller(unslashed).get()).length,
    subagents: [...live.controller(subagents).get()].filter((one) => one.agent === "a1").length,
    pictures: Object.keys(live.controller(pictures).get()).length,
  });
  const all = { lines: 2, feed: 1, find: 1, slashes: 1, unslashed: 1, subagents: 1, pictures: 1 };
  const none = { lines: 0, feed: 0, find: 0, slashes: 0, unslashed: 0, subagents: 0, pictures: 0 };

  const first = openChat(live);
  await tab.draw();
  await expect.poll(() => first.order()).toBe("10 11");
  live
    .controller(finds)
    .set({ agent: "a1", query: "", hits: [], at: -1, state: "open", error: "" });
  live.controller(slashes).set({ a1: [] });
  live.controller(unslashed).set({ a1: "none" });
  // the images of the next message, sent: an empty list
  live.controller(pictures).set({ a1: [] });
  live.controller(subagents).set({
    agent: "a1",
    id: "s1",
    callId: "",
    parent: "",
    provider: "claude",
    title: "",
    description: "",
    subtitle: "",
    status: "completed",
    cwd: "",
    createdAt: "",
    updatedAt: "",
  });
  expect(kept()).toEqual(all);
  const line10 = () => {
    const one = live.resolve(lines.of({ agent: "a1", id: "10" })).get();
    if (!one) throw new Error("no line 10");
    return one;
  };

  // let go, back before the gc time: all is kept, and the lines draw at once; the read replaces them, so a line
  // the daemon no longer gives (an older page read before) goes, and stays nowhere
  live.controller(lines).set({ ...line10(), id: "5", at: 5 });
  first.release();
  clock.advance(4 * 60_000);
  await tab.draw();
  expect(kept()).toEqual({ ...all, lines: 3 });
  const again = openChat(live);
  expect(again.order()).toBe("5 10 11");
  await tab.draw();
  await expect.poll(() => again.order()).toBe("10 11");

  // let go again: the wait starts over, and at its end the chat's members go
  again.release();
  clock.advance(4 * 60_000);
  await tab.draw();
  expect(kept()).toEqual(all);
  clock.advance(60_000);
  await expect.poll(kept).toEqual(none);

  // opened after that: it loads as a first visit does
  const reads = fake.reads.timeline;
  const back = openChat(live);
  await tab.draw();
  await expect.poll(() => back.order()).toBe("10 11");
  expect(fake.reads.timeline).toBe(reads + 1);

  back.release();
  await live.close();
});

test("a walk through 10 chats leaves no member once the gc time passes", async () => {
  const fake = fakeDaemon();
  const clock = makeTestClock({ now: 0 });
  const sleeps = vi.spyOn(clock, "sleep");
  const { live, tab } = await start(fake, fakeScreen(), undefined, undefined, clock);
  const count = () =>
    [...live.controller(lines).get()].length + [...live.controller(feeds).get()].length;

  for (let n = 1; n <= 10; n += 1) {
    const held = live.resolve(follow({ agent: `a${n}` })).watch(() => undefined);
    await tab.draw();
    await expect
      .poll(() => [...live.resolve(lines.where({ agent: `a${n}` })).get()].length)
      .toBe(2);
    held();
    clock.advance(10_000);
  }
  // each chat's two lines and its feed; one chat holds a draft of images for its next message
  expect(count()).toBe(30);
  const draft = { data: "aGk=", mimeType: "image/png" };
  live.controller(pictures).set({ a3: [draft], a4: [] });

  clock.advance(5 * 60_000);
  await expect.poll(count).toBe(0);
  // Successful expiry must also detach the old-browser abort listener from the tab.
  const waits = sleeps.mock.calls.filter(([ms]) => ms === 5 * 60_000);
  expect(waits).toHaveLength(10);
  expect(waits.every(([, signal]) => signal?.aborted)).toBe(true);

  // the draft stays; the empty list goes
  expect(live.controller(pictures).get()).toEqual({ a3: [draft] });

  await live.close();
});

test("a chat opened in the same tick its gc time ends keeps its members", async () => {
  const fake = fakeDaemon();
  const clock = makeTestClock({ now: 0 });
  const { live, tab } = await start(fake, fakeScreen(), undefined, undefined, clock);
  const count = () => [...live.resolve(lines.where({ agent: "a1" })).get()].length;

  const first = openChat(live);
  await tab.draw();
  await expect.poll(() => first.order()).toBe("10 11");
  first.release();

  // the wait ends, and before its end is told the chat opens again: the follow took the wait over
  clock.advance(5 * 60_000);
  const again = openChat(live);
  expect(again.order()).toBe("10 11");
  // after the wait's end is told, before the chat's first read (it waits for a frame): nothing went
  await new Promise((done) => setTimeout(done, 0));
  expect(count()).toBe(2);
  await tab.draw();
  expect(again.order()).toBe("10 11");

  again.release();
  await live.close();
});

test("a chat only warmed, never opened, is forgotten after the gc time; one opened meanwhile is kept", async () => {
  const fake = fakeDaemon();
  const clock = makeTestClock({ now: 0 });
  const { live, tab, backend } = await start(fake, fakeScreen(), undefined, undefined, clock);
  const read = () => ({
    ...live.controller(slashes).get(),
    ...live.controller(unslashed).get(),
  });
  const agents = live.resolve(backend.agents);
  const stop = agents.watch(() => undefined);
  await expect.poll(() => agents.get().length).toBe(1);

  // pointed at: the warm reads the agent's commands (or why there are none)
  expect(await live.run(warmChat, { input: { agent: "a1", project: "", slug: "" } })).toEqual({
    kind: "warmed",
    agent: "a1",
  });
  expect(Object.keys(read())).toEqual(["a1"]);
  clock.advance(5 * 60_000);
  await expect.poll(() => Object.keys(read())).toEqual([]);

  // warmed, then opened: the follow keeps it past the gc time
  await live.run(warmChat, { input: { agent: "a1", project: "", slug: "" } });
  const chat = openChat(live);
  await tab.draw();
  clock.advance(5 * 60_000);
  await tab.draw();
  expect(Object.keys(read())).toEqual(["a1"]);

  chat.release();
  stop();
  await live.close();
});

/** A cell only a test writes, in the feed's batches. */
const poked = data({ label: "chat.test.poked", initial: 0 });

/** A page of the agent's timeline as the daemon gives it: these items, and whether it has older ones. */
function pageOf(entries: [number, object][], hasOlder: boolean) {
  return JSON.parse(
    JSON.stringify({
      entries: entries.map(([seq, item]) => ({ seqStart: seq, timestamp: `t${seq}`, item })),
      endCursor: { epoch: "e1", seq: entries.at(-1)?.[0] ?? 0 },
      reset: false,
      hasOlder,
    }),
  );
}

const step = (seq: number) => ({
  type: "tool_call",
  callId: `c${seq}`,
  name: "Bash",
  status: "completed",
  detail: {},
  error: null,
});

test("a chat whose newest page has none of the agent's words reads back until it has; Show older reads the page before", async () => {
  const fake = fakeDaemon();
  fake.head.page = pageOf(
    [
      [20, step(20)],
      [21, step(21)],
    ],
    true,
  );
  fake.before[20] = pageOf(
    [
      [18, { type: "assistant_message", text: "Earlier." }],
      [19, step(19)],
    ],
    true,
  );
  fake.before[18] = pageOf([[17, { type: "user_message", text: "Go", messageId: "u1" }]], false);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  const state = () => live.resolve(feeds.of({ agent: "a1" })).get();
  await tab.draw();

  // the newest page is all steps: the chat reads the page before it, and stops at the agent's words
  await expect.poll(() => chat.order()).toBe("18 19,20,21");
  expect(fake.behind).toEqual([{ epoch: "e1", seq: 20 }]);
  expect(state()).toMatchObject({ older: "more" });

  // Show older: the page before the first line, until the daemon has no more
  const feed = await live.resolve(follow({ agent: "a1" })).get();
  expect(await feed.back()).toBe(true);
  expect(chat.order()).toBe("17 18 19,20,21");
  expect(state()).toMatchObject({ older: "none" });
  expect(await feed.back()).toBe(false);
  expect(fake.behind).toEqual([
    { epoch: "e1", seq: 20 },
    { epoch: "e1", seq: 18 },
  ]);

  chat.release();
  await live.close();
});

test("a first look without the agent's words stops at 400 lines", async () => {
  const user = (seq: number): [number, object] => [
    seq,
    { type: "user_message", text: `Line ${seq}`, messageId: `u${seq}` },
  ];
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, at) => user(from + at));
  const fake = fakeDaemon();
  fake.head.page = pageOf(range(401, 420), true);
  for (const [at, from, to] of [
    [401, 321, 400],
    [321, 241, 320],
    [241, 161, 240],
    [161, 81, 160],
  ] as const) {
    fake.before[at] = pageOf(range(from, to), true);
  }
  fake.before[21] = pageOf(range(1, 20), false);
  fake.before[22] = pageOf(range(1, 21), false);
  const readTimeline = fake.link.timeline.bind(fake.link);
  const held = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  fake.link.timeline = async (agent, limit, after, earlier, server) => {
    const got = await readTimeline(agent, limit, after, earlier, server);
    return earlier?.seq === 81 ? await held.promise : got;
  };
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  const state = () => live.resolve(feeds.of({ agent: "a1" })).get();
  await tab.draw();

  await expect.poll(() => state()?.older).toBe("reading");
  expect(fake.limits).toEqual([20, 80, 80, 80, 80, 60]);
  expect(fake.behind).toEqual([
    { epoch: "e1", seq: 401 },
    { epoch: "e1", seq: 321 },
    { epoch: "e1", seq: 241 },
    { epoch: "e1", seq: 161 },
    { epoch: "e1", seq: 81 },
  ]);
  fake.emit(streamed(421, timeline({ type: "user_message", text: "New", messageId: "u421" })));
  await expect.poll(() => tab.pending()).toBe(1);
  await tab.draw();
  held.resolve(pageOf(range(21, 80), true));
  await expect.poll(() => live.resolve(lines.where({ agent: "a1" })).get().length).toBe(400);
  const kept = [...live.resolve(lines.where({ agent: "a1" })).get()]
    .map((one) => Number(one.id))
    .sort((a, b) => a - b);
  expect(kept[0]).toBe(22);
  expect(kept.every((id, at) => at === 0 || id === (kept[at - 1] ?? 0) + 1)).toBe(true);
  const asks = fake.limits.length;
  await new Promise((done) => setTimeout(done, 50));
  expect(fake.limits.length).toBe(asks);
  expect(state()).toMatchObject({ older: "more" });

  const feed = await live.resolve(follow({ agent: "a1" })).get();
  expect(await feed.back()).toBe(true);
  expect(live.resolve(lines.where({ agent: "a1" })).get().length).toBe(421);
  expect(fake.limits).toEqual([20, 80, 80, 80, 80, 60, 80]);

  chat.release();
  await live.close();
});

test("a held older page is dropped when the stream trims the line it belongs to", async () => {
  const user = (seq: number): [number, object] => [
    seq,
    { type: "user_message", text: `Line ${seq}`, messageId: `u${seq}` },
  ];
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, at) => user(from + at));
  const fake = fakeDaemon();
  fake.head.page = pageOf(range(401, 420), true);

  for (const [at, from, to] of [
    [401, 321, 400],
    [321, 241, 320],
    [241, 161, 240],
    [161, 81, 160],
  ] as const) {
    fake.before[at] = pageOf(range(from, to), true);
  }
  fake.before[81] = pageOf(range(21, 80), true);
  fake.before[21] = pageOf(range(1, 20), false);
  fake.before[22] = pageOf(range(1, 21), false);

  const readTimeline = fake.link.timeline.bind(fake.link);
  const held = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  let hold = false;
  fake.link.timeline = async (agent, limit, after, earlier, server) => {
    if (hold && earlier?.seq === 21) return await held.promise;

    return await readTimeline(agent, limit, after, earlier, server);
  };

  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => live.resolve(lines.where({ agent: "a1" })).get().length).toBe(400);

  const feed = await live.resolve(follow({ agent: "a1" })).get();
  hold = true;
  const page = feed.back();
  fake.emit(streamed(421, timeline({ type: "user_message", text: "New", messageId: "u421" })));
  await expect.poll(() => tab.pending()).toBeGreaterThan(0);
  await tab.draw();

  held.resolve(pageOf(range(1, 20), false));
  expect(await page).toBe(false);

  const again = feed.back();
  await tab.draw();
  expect(await again).toBe(true);
  const after = [...live.resolve(lines.where({ agent: "a1" })).get()]
    .map((one) => Number(one.id))
    .sort((a, b) => a - b);
  expect(after[0]).toBe(1);
  expect(after.at(-1)).toBe(421);
  expect(after.every((id, at) => at === 0 || id === (after[at - 1] ?? 0) + 1)).toBe(true);
  expect(fake.behind.at(-1)).toEqual({ epoch: "e1", seq: 22 });

  chat.release();
  await live.close();
});

test("a page asked for before the chat opened again is dropped: Show older, and the page of a find's match", async () => {
  const said = (seq: number): [number, object] => [
    seq,
    { type: "assistant_message", text: `${seq}` },
  ];
  const fake = fakeDaemon();
  fake.head.page = pageOf([said(20), said(21)], true);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("20 21");
  const feed = await live.resolve(follow({ agent: "a1" })).get();
  const timeline = fake.link.timeline.bind(fake.link);

  /** Holds the page that `ask` reads, opens the chat again on a newer page, then lets it go. */
  const late = async (ask: () => Promise<boolean>, newest: [number, object][]) => {
    const held = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
    fake.link.timeline = () => held.promise;
    const asked = ask();
    await tab.draw();

    fake.link.timeline = timeline;
    fake.lost.reset = true;
    fake.head.page = pageOf(newest, true);
    tab.hide();
    await expect.poll(() => fake.listeners.size).toBe(0);
    tab.show();
    await tab.draw();
    await expect.poll(() => chat.order()).toBe(newest.map(([seq]) => seq).join(" "));

    held.resolve(pageOf([said(5), said(6)], true));
    expect(await asked).toBe(false);
    await tab.draw();
    return chat.order();
  };

  expect(await late(() => feed.back(), [said(40), said(41)])).toBe("40 41");
  expect(await late(() => feed.jump(5), [said(60), said(61)])).toBe("60 61");
  chat.release();
  await live.close();
});

test("a page of older items writes in one go: the outline builds once, a run already shown builds not at all", async () => {
  const fake = fakeDaemon();
  fake.head.page = pageOf(
    [
      [50, { type: "assistant_message", text: "Now." }],
      [51, step(51)],
      [52, step(52)],
    ],
    true,
  );
  const older = Array.from({ length: 20 }, (_, at): [number, object] => [
    30 + at,
    at % 2 ? step(30 + at) : { type: "assistant_message", text: `Said ${at}.` },
  ]);
  fake.before[50] = pageOf(older, false);
  // the spans of the tab, by name: each build of a resource is one
  const built: string[] = [];
  const { live, tab } = await start(fake, fakeScreen(), undefined, {
    export: (span) => void built.push(span.name),
  });
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("50 51,52");

  // the screen reads the outline and the run's few words
  const held = [
    live.resolve(outline({ agent: "a1" })).watch(() => undefined),
    live.resolve(stepsOf({ agent: "a1", ids: "51,52" })).watch(() => undefined),
  ];
  built.length = 0;

  const feed = await live.resolve(follow({ agent: "a1" })).get();
  expect(await feed.back()).toBe(true);
  expect(chat.order().split(" ")).toHaveLength(22);
  expect(built.filter((name) => name === "paseo.chat.outline")).toHaveLength(1);
  expect(built.filter((name) => name === "paseo.chat.steps")).toHaveLength(0);
  expect(live.resolve(stepsOf({ agent: "a1", ids: "51,52" })).get()).toBe("2 steps · Bash");

  held.forEach((stop) => stop());
  chat.release();
  await live.close();
});

test("a compaction that ended shows once; a call Paseo still marks running says so only in the newest run", async () => {
  const fake = fakeDaemon();
  const busy = (seq: number) => ({ ...step(seq), status: "running" });
  fake.head.page = pageOf(
    [
      [30, busy(30)],
      [31, { type: "compaction", status: "loading" }],
      [32, { type: "compaction", status: "completed", trigger: "auto", preTokens: 368000 }],
      [33, { type: "user_message", text: "Go on", messageId: "u2" }],
      [34, { type: "assistant_message", text: "On it." }],
      [35, busy(35)],
    ],
    false,
  );
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  // the compaction's end takes the place of its "Compacting…" line
  await expect.poll(() => chat.order()).toBe("30 31 33 34 35");
  const compaction = [...live.resolve(lines.where({ agent: "a1" })).get()].find(
    (line) => line.id === "31",
  );
  expect(compaction?.item).toMatchObject({ type: "compaction", status: "completed" });

  // the call before the compaction ended with its run; the one at the end still runs
  expect(live.resolve(stepsOf({ agent: "a1", ids: "30" })).get()).toBe("1 step · Bash");
  expect(live.resolve(stepsOf({ agent: "a1", ids: "35" })).get()).toBe("1 step · Bash · running");

  chat.release();
  await live.close();
});

test("a page of the chat loads in time linear in its rows: each line finds its twin without a scan of the lines before it", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const held = live.resolve(follow({ agent: "a1" }));
  const release = held.watch(() => undefined);
  await tab.draw();
  const feed = await held.get();

  // the reads of an item's type while a page of n rows replaces the chat's lines: a scan per row reads n * n
  const reads = (n: number) => {
    const count = { type: 0 };
    const counted = {
      get: (item: object, key: string | symbol, self: unknown) => {
        if (key === "type") count.type += 1;
        return Reflect.get(item, key, self);
      },
    };

    const kinds = (seq: number) =>
      [
        step(seq),
        { type: "user_message", text: `Go ${seq}`, messageId: `u${seq}` },
        { type: "assistant_message", text: `Said ${seq}.` },
      ][seq % 3];

    const big = pageOf(
      Array.from({ length: n }, (_, at): [number, object] => [100 + at, kinds(100 + at) ?? {}]),
      false,
    );
    big.entries = big.entries.map((one: { item: object }) => ({
      ...one,
      item: new Proxy(one.item, counted),
    }));

    expect(feed.replace(big)).toBe(true);
    return count.type;
  };

  const small = reads(300);
  const large = reads(1200);
  expect(large / small).toBeLessThan(8);
  expect([...live.resolve(lines.where({ agent: "a1" })).get()]).toHaveLength(1200);

  release();
  await live.close();
});

test("over the box, the sub-agents that run since the agent's last words", async () => {
  const fake = fakeDaemon();
  const helper = (seq: number, status: string) => ({
    ...step(seq),
    name: "Task",
    status,
    detail: { type: "sub_agent", subAgentType: "Explore", description: "Look" },
  });
  fake.head.page = pageOf(
    [
      [40, helper(40, "running")],
      [41, { type: "assistant_message", text: "Two more." }],
      [42, helper(42, "running")],
      [43, helper(43, "completed")],
      [44, helper(44, "running")],
    ],
    false,
  );
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  // each launch stays out of the fold
  await expect.poll(() => chat.order()).toBe("40 41 42 43 44");

  chat.release();
  await live.close();
});

test("Show older leaves out a Compacting… line whose end the chat shows", async () => {
  const fake = fakeDaemon();
  fake.head.page = pageOf(
    [
      [32, { type: "compaction", status: "completed", trigger: "auto", preTokens: 370000 }],
      [33, { type: "assistant_message", text: "On it." }],
    ],
    true,
  );
  fake.before[32] = pageOf(
    [
      [30, { type: "user_message", text: "Go", messageId: "u1" }],
      [31, { type: "compaction", status: "loading" }],
    ],
    false,
  );
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("32 33");

  // the page before brings the compaction's start: its end below already says it
  const feed = await live.resolve(follow({ agent: "a1" })).get();
  expect(await feed.back()).toBe(true);
  expect(chat.order()).toBe("30 32 33");

  chat.release();
  await live.close();
});

test("a chat out of reach says why", async () => {
  const { live, tab } = await start(fakeDaemon(true));
  const chat = openChat(live);
  await tab.draw();

  expect(live.resolve(feeds.of({ agent: "a1" })).get()).toMatchObject({ state: "out" });
  chat.release();
  await live.close();
});

test("reconnect wakes a waiting chat once, leaving live and hidden chats alone", async () => {
  const fake = fakeDaemon(true);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  const rounds = live.controller(linkRounds);
  await tab.draw();
  expect(fake.reads.timeline).toBe(1);

  fake.reach.down = false;
  rounds.set(1);
  await tab.draw();
  expect(chat.order()).toBe("10 11");
  expect(fake.listeners.size).toBe(1);
  rounds.set(2);
  await tab.draw();
  expect(fake.reads.timeline).toBe(2);

  tab.hide();
  rounds.set(3);
  await tab.draw();
  expect(fake.reads.timeline).toBe(2);
  expect(fake.listeners.size).toBe(0);

  chat.release();
  await live.close();
});

test("reconnect on pong precedes subscription recovery and both signals share one follow", async () => {
  const fake = fakeDaemon(true);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  fake.reach.down = false;
  live.controller(pongRounds).set(1);
  await tab.draw();
  expect(chat.order()).toBe("10 11");

  live.controller(pongRounds).set(2);
  live.controller(linkRounds).set(1);
  await tab.draw();
  expect(fake.reads.timeline).toBe(2);
  expect(fake.listeners.size).toBe(1);

  chat.release();
  await live.close();
});

test("reconnect starts at the shortest delay again after a quiet chat catches up", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const count of [1, 2]) {
      tab.hide();
      fake.reach.down = true;
      tab.show();
      await vi.advanceTimersByTimeAsync(240);
      expect(fake.asked).toHaveLength(count - 1);

      fake.reach.down = false;
      await vi.advanceTimersByTimeAsync(20);
      expect(fake.asked).toHaveLength(count);
      expect(fake.listeners.size).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
    }
  } finally {
    vi.useRealTimers();
    chat.release();
    await live.close();
  }
});

test("reconnect backs off when only the stream fails, even if each page succeeds", async () => {
  const fake = fakeDaemon();
  fake.link.follow = () => {
    throw new Error("stream down");
  };
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    tab.hide();
    tab.show();
    await vi.advanceTimersByTimeAsync(490);
    expect(fake.reads.timeline).toBe(2);

    await vi.advanceTimersByTimeAsync(20);
    expect(fake.reads.timeline).toBe(3);
    await vi.advanceTimersByTimeAsync(800);
    expect(fake.reads.timeline).toBe(3);
  } finally {
    tab.hide();
    vi.useRealTimers();
    chat.release();
    await live.close();
  }
});

test("reconnect backs off when each stream only says that it failed, then ends", async () => {
  const fake = fakeDaemon();
  // as a linked server's: the refused follow comes as a message, and the route's end ends the stream
  fake.link.follow = (agentId, listener, _server, ended) => {
    listener({
      type: "agent.timeline.error",
      payload: { agentId, error: "stream down" },
    });
    const end = setTimeout(() => ended?.(), 0);
    return () => clearTimeout(end);
  };
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    tab.hide();
    tab.show();
    const before = fake.reads.timeline;

    // its waits: 0.25, 0.5, 1, 2, 4, 8 s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.reads.timeline - before).toBeLessThanOrEqual(6);
    expect(fake.reads.timeline - before).toBeGreaterThanOrEqual(4);
  } finally {
    tab.hide();
    vi.useRealTimers();
    chat.release();
    await live.close();
  }
});

test("reconnect backs off while each read fails, whatever its stream says", async () => {
  const event = { type: "assistant_message", text: "Hi." } as const;
  const said: TimelineMessage[] = [
    { type: "agent.timeline.error", payload: { agentId: "a1", error: "stream down" } },
    {
      type: "agent_stream",
      payload: {
        agentId: "a1",
        seq: 12,
        timestamp: "t12",
        event: { type: "timeline", provider: "claude", item: event },
      },
    },
  ];
  for (const message of said) {
    const fake = fakeDaemon();
    const { live, tab } = await start(fake);
    const chat = openChat(live);
    await tab.draw();

    let follows = 0;
    fake.link.follow = (_agent, listener, _server, ended) => {
      follows += 1;
      listener(message);
      const end = setTimeout(() => ended?.(), 0);
      return () => clearTimeout(end);
    };
    fake.link.timeline = () => Promise.reject(new Error("page down"));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      tab.hide();
      tab.show();

      // its waits: 0.25, 0.5, 1, 2, 4, 8 s
      await vi.advanceTimersByTimeAsync(10_000);
      expect(follows, message.type).toBeLessThanOrEqual(6);
      expect(follows, message.type).toBeGreaterThanOrEqual(4);
    } finally {
      tab.hide();
      vi.useRealTimers();
      chat.release();
      await live.close();
    }
  }
});

test("reconnect never asks for a fallback page after a pending cursor read was abandoned", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();

  const held = Promise.withResolvers<never>();
  const timeline = fake.link.timeline.bind(fake.link);
  fake.link.timeline = (...args) => (args[2] ? held.promise : timeline(...args));
  tab.hide();
  tab.show();
  await tab.draw();

  tab.hide();
  held.reject(new Error("closed"));
  await tab.draw();
  expect(fake.reads.timeline).toBe(1);
  chat.release();
  await live.close();
});

test("a chat out of reach tries again by itself: back in reach, it reads and follows again", async () => {
  const fake = fakeDaemon(true);
  const { live, tab } = await start(fake);
  const chat = openChat(live);
  await tab.draw();
  const state = () => live.resolve(feeds.of({ agent: "a1" })).get();
  expect(state()).toMatchObject({ state: "out" });

  // the link comes back (a phone awake again): within a try or two the chat reads, with no hide and show
  fake.reach.down = false;
  await expect.poll(() => state()?.state, { timeout: 5_000 }).toBe("live");
  await expect.poll(() => chat.order(), { timeout: 5_000 }).toBe("10 11");

  chat.release();
  await live.close();
});

test("a linked server's chat is back 5 s after its server at most, however long it was away; home's waits longer", async () => {
  for (const [server, back] of [
    ["srv-far", "live"],
    ["", "out"],
  ] as const) {
    const fake = fakeDaemon();
    const { live, tab } = await start(fake);
    // its page, as a chat's page says whose agent it shows
    if (server) live.resolve(chatPlaces).of([{ agent: "a1", server }])(null);
    const chat = openChat(live);
    await tab.draw();
    const state = () => live.resolve(feeds.of({ agent: "a1" })).get()?.state;

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      tab.hide();
      fake.reach.down = true;
      tab.show();
      // its waits: 0.25, 0.5, 1, 2, 4 s, then the most it waits; it looks again at 40.25 s next, home's at 63.75 s
      await vi.advanceTimersByTimeAsync(37_000);
      expect(state()).toBe("out");
      expect(chat.order()).toBe("10 11");

      fake.reach.down = false;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(state()).toBe(back);
    } finally {
      vi.useRealTimers();
      chat.release();
      await live.close();
    }
  }
});

test("a plugin's transformer turns a line into its blocks; a throw leaves the line as it was", async () => {
  const { live, tab } = await start(fakeDaemon());
  const chat = openChat(live);
  await tab.draw();

  const seen: object[] = [];
  live.controller(running).set({
    genui: {
      plugin: "genui",
      installation: JSON.parse("{}"),
      Frame: () => null,
      capabilities: {},
      items: [
        {
          slot: "transformer",
          id: "genui-assistant",
          itemType: "assistant_message",
          transform: (input: object) => {
            seen.push(input);
            return {
              items: [{ type: "plugin", kind: "genui.text", version: 1, data: { text: "Hello." } }],
            };
          },
        },
        {
          slot: "transformer",
          id: "broken",
          itemType: "user_message",
          transform: () => {
            throw new Error("broken transformer");
          },
        },
      ],
    },
  });

  expect(chat.line("11")).toEqual({
    kind: "plugin",
    line: expect.objectContaining({ id: "11" }),
    blocks: [{ key: "11/0", kind: "genui.text", version: 1, data: { text: "Hello." } }],
  });
  expect(seen).toEqual([
    { item: { type: "assistant_message", text: "Hello." }, phase: "complete" },
  ]);
  expect(chat.line("10")).toMatchObject({ kind: "plain" });
  expect(chat.line("99")).toEqual({ kind: "gone" });

  chat.release();
  await live.close();
});

test("a slash command goes to its plugin, told of the agent; a throw says why", async () => {
  const fake = fakeDaemon();
  const { backend, live } = await start(fake);
  await expect.poll(() => live.resolve(backend.agents).get().length).toBe(1);

  const told: object[] = [];
  live.controller(running).set({
    genui: {
      plugin: "genui",
      installation: JSON.parse("{}"),
      Frame: () => null,
      capabilities: { rpc: "the plugin's rpc" },
      items: [
        {
          slot: "slash",
          name: "genui",
          description: "Ask for a UI block",
          argumentHint: "what to show",
          context: "agent",
          onSubmit: (context: object) => {
            told.push(context);
          },
        },
        {
          slot: "slash",
          name: "gallery",
          description: "Open the gallery",
          argumentHint: "",
          context: "workspace",
          onSubmit: (context: object) => {
            told.push(context);
          },
        },
        {
          slot: "slash",
          name: "broken",
          description: "Fails",
          argumentHint: "",
          context: "agent",
          onSubmit: () => {
            throw new Error("broken command");
          },
        },
      ],
    },
  });

  expect(await live.run(say, { input: { agent: "a1", text: "/genui a chart" } })).toEqual({
    kind: "command",
    plugin: "genui",
    name: "genui",
  });
  expect(told).toMatchObject([
    {
      rpc: "the plugin's rpc",
      context: "agent",
      args: "a chart",
      agent: {
        id: "a1",
        ref: { kind: "agent", id: "a1" },
        workspaceId: "w1",
        title: "m: mission/app",
      },
      workspace: { id: "w1", ref: { kind: "workspace", id: "w1" } },
    },
  ]);
  expect(fake.sent).toEqual([]);

  // A workspace command in an agent's chat: the agent's workspace, and no agent.
  expect(await live.run(say, { input: { agent: "a1", text: "/gallery" } })).toEqual({
    kind: "command",
    plugin: "genui",
    name: "gallery",
  });
  expect(told[1]).toMatchObject({ context: "workspace", args: "", workspace: { id: "w1" } });
  expect(told[1]).not.toHaveProperty("agent");

  const broken = await live.run(say, { input: { agent: "a1", text: "/broken" } });
  expect(broken.kind === "failed" && broken.error).toContain("broken command");

  // A slash that no plugin has is a message like any other: to an idle agent, as `mission send` sends it.
  fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "idle" } } });
  await expect.poll(() => live.resolve(backend.agents).get()[0]?.status).toBe("idle");
  expect(await live.run(say, { input: { agent: "a1", text: "/compact" } })).toEqual({
    kind: "sent",
  });
  expect(fake.sent).toEqual(["a1: /compact"]);
  await live.close();
});

// A switch to a mission waits for its chat's first page (src/routes.tsx), so its crossfade goes to the chat's lines (the
// human, 12-21: "On switching mission view, the genui content, or past content might have flash").
/** A switch to agent's chat, as the mission route makes it (src/routes.tsx). */
const switchTo = (scope: Awaited<ReturnType<typeof start>>["live"], agent: string) =>
  Promise.resolve(scope.run(switchChat, { input: { page: scope.resolve(firstPage({ agent })) } }));

test("a switch waits for a chat's first page, 600 ms at most; the follow it starts goes 5 s on unless a chat takes it", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  // the switch's timers are the test's from its first read on
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const chat: { release: () => void } = { release: () => undefined };
  try {
    // a first visit: true once the first read lands
    const first = switchTo(live, "a1");
    expect(first).toBeInstanceOf(Promise);
    tab.step();
    await vi.advanceTimersByTimeAsync(10);
    expect(await first).toBe(true);
    expect(fake.listeners.size).toBe(1);

    // the chat that shows takes the follow over: the switch's hold ends at 5 s, the stream stays
    chat.release = openChat(live).release;
    expect(await switchTo(live, "a1")).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.listeners.size).toBe(1);

    // the chat goes: so does the follow, with no hold left on it
    chat.release();
    await vi.advanceTimersByTimeAsync(10);
    expect(fake.listeners.size).toBe(0);
  } finally {
    vi.useRealTimers();
    await live.close();
  }

  // a read that lands late: the switch goes on after 600 ms; no chat took the follow, so it ends 5 s on
  const slow = fakeDaemon();
  const read = slow.link.timeline.bind(slow.link);
  // the page comes 1 s late
  slow.link.timeline = (...args) =>
    new Promise((done) => setTimeout(() => done(read(...args)), 1_000));

  const late = await start(slow);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = switchTo(late.live, "a1");
    late.tab.step();
    await vi.advanceTimersByTimeAsync(599);
    expect(slow.listeners.size).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(await page).toBe(false);

    // the hand-over ends 5 s after the switch, not sooner
    await vi.advanceTimersByTimeAsync(4_399);
    expect(slow.listeners.size).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(slow.listeners.size).toBe(0);
  } finally {
    vi.useRealTimers();
    await late.live.close();
  }
});

test("a switch's hold leaves nothing on the scope once it ends: many switches add no abort listeners", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake);
  const add = vi.spyOn(AbortSignal.prototype, "addEventListener");
  const remove = vi.spyOn(AbortSignal.prototype, "removeEventListener");
  // a switch's hold listener (it ends the hold, and so names the timer it clears): added less removed
  const holds = () => {
    const on = (spy: typeof add) =>
      spy.mock.calls.filter(([kind, fn]) => kind === "abort" && String(fn).includes("handed"))
        .length;
    return on(add) - on(remove);
  };

  // five switches between two chats, then the 5 s that ends every hold
  const round = async () => {
    for (const agent of ["a1", "a2", "a1", "a2", "a1"]) {
      const seen = switchTo(live, agent);
      tab.step();
      await vi.advanceTimersByTimeAsync(10);
      await seen;
    }
    await vi.advanceTimersByTimeAsync(5_000);
  };

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await round();
    await round();

    // ten holds were set on the scope's signal, and each took its listener off when it ended
    expect(
      add.mock.calls.filter(([kind, fn]) => kind === "abort" && String(fn).includes("handed")),
    ).toHaveLength(10);
    expect(holds()).toBe(0);
  } finally {
    add.mockRestore();
    remove.mockRestore();
    vi.useRealTimers();
    await live.close();
  }
});

test("a switch's page goes once its hold ends: it keeps no chat, and the chat's history goes after the gc time", async () => {
  const fake = fakeDaemon();
  const clock = makeTestClock({ now: 0 });
  const { live, tab } = await start(fake, fakeScreen(), undefined, undefined, clock);
  const kept = () => [...live.resolve(lines.where({ agent: "a1" })).get()].length;

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const page = live.resolve(firstPage({ agent: "a1" }));
    const first = switchTo(live, "a1");
    tab.step();
    await vi.advanceTimersByTimeAsync(10);
    expect(await first).toBe(true);
    expect(kept()).toBe(2);

    // held: the scope reads the same page
    expect(live.resolve(firstPage({ agent: "a1" }))).toBe(page);

    // no chat took the follow: at 5 s the hold ends, the follow and the page with it
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.listeners.size).toBe(0);
    expect(live.resolve(firstPage({ agent: "a1" }))).not.toBe(page);

    // the gc time on: the chat's lines and feed go
    clock.advance(5 * 60_000);
    await expect.poll(kept).toBe(0);
    expect(live.resolve(feeds.of({ agent: "a1" })).get()).toBeUndefined();

    // a switch to it is a first visit again
    const again = switchTo(live, "a1");
    tab.step();
    await vi.advanceTimersByTimeAsync(10);
    expect(await again).toBe(true);
    expect(kept()).toBe(2);
  } finally {
    vi.useRealTimers();
    await live.close();
  }
});

test("one bulk write replaces a chat page, retaining identical rows and the first position of each repeated item", async () => {
  const { live, tab } = await start(fakeDaemon());
  const held = live.resolve(follow({ agent: "a1" }));
  const release = held.watch(() => undefined);
  await tab.draw();
  const feed = await held.get();
  const rows = live.resolve(lines.where({ agent: "a1" }));
  const before = rows.get().find((row) => row.id === "11");

  const many = vi.spyOn(live.controller(lines), "setMany");
  const single = vi.spyOn(live.controller(lines), "set");
  const message = { type: "user_message", text: "Go", messageId: "u2" };
  const next = pageOf(
    [
      [11, { type: "assistant_message", text: "Hello." }],
      [12, message],
      [13, { ...step(13), status: "running" }],
      [14, { ...message, text: "Go now" }],
      [15, step(13)],
      [16, { type: "assistant_message", text: "Done." }],
    ],
    false,
  );
  try {
    expect(feed.replace(next)).toBe(true);
    expect(rows.get().map(({ id, time, item }) => [id, time, item])).toEqual([
      ["11", "t11", { type: "assistant_message", text: "Hello." }],
      ["12", "t12", { ...message, text: "Go now" }],
      ["13", "t15", step(13)],
      ["16", "t16", { type: "assistant_message", text: "Done." }],
    ]);

    expect(rows.get()[0]).toBe(before);
    expect(many).toHaveBeenCalledTimes(1);
    expect(many.mock.calls[0]?.[0].map((row) => row.id)).toEqual(["12", "13", "16"]);
    expect(feed.replace(structuredClone(next))).toBe(true);
    expect(many).toHaveBeenCalledTimes(1);
    expect(single).not.toHaveBeenCalled();
  } finally {
    single.mockRestore();
    many.mockRestore();
    release();
    await live.close();
  }
});

test("a chat's first answer is kept and drawn when its server becomes known as the same one and doers are told", async () => {
  const fake = fakeDaemon();
  const firstRead = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  const timeline = fake.link.timeline.bind(fake.link);
  let asks = 0;
  fake.link.timeline = (...args) => {
    asks += 1;
    return asks === 1 ? firstRead.promise : timeline(...args);
  };
  const { live, tab, server, backend } = await start(fake);
  await expect.poll(() => live.resolve(backend.agents).get().length).toBe(1);
  live.resolve(chatPlaces).of([{ agent: "a1", server: "srv-far" }])(null);
  const first = switchTo(live, "a1");
  tab.step();
  await expect.poll(() => asks).toBe(1);
  const chat = openChat(live);

  // the screen mounts, the chat's server is known as the same one, and the far doers change
  server.controller(farDoers).set({
    agent: { ...entry.agent, id: "d1", labels: { ...entry.agent.labels, role: "doer" } },
    server: "srv-far",
    host: "vibea",
    stale: false,
  });
  await new Promise((done) => setTimeout(done, 50));

  expect(asks).toBe(1);
  firstRead.resolve(JSON.parse(JSON.stringify(page)));
  expect(await first).toBe(true);
  await tab.draw();

  expect(asks).toBe(1);
  expect(chat.order()).toBe("10 11");
  chat.release();
  await live.close();
});

test("a chat's old answer in flight is not drawn when its server really differs", async () => {
  const fake = fakeDaemon();
  const firstRead = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  const timeline = fake.link.timeline.bind(fake.link);
  let asks = 0;
  const other = JSON.parse(JSON.stringify(page));
  other.entries = [
    {
      seqStart: 20,
      timestamp: "t20",
      item: { type: "user_message", text: "Other", messageId: "u20" },
    },
    { seqStart: 21, timestamp: "t21", item: { type: "assistant_message", text: "Server." } },
  ];
  other.endCursor = { epoch: "e2", seq: 21 };
  fake.link.timeline = (...args) => {
    asks += 1;
    return asks === 1 ? firstRead.promise : Promise.resolve(other);
  };
  const { live, tab } = await start(fake);
  const first = switchTo(live, "a1");
  tab.step();
  await expect.poll(() => asks).toBe(1);
  const chat = openChat(live);
  live.resolve(chatPlaces).of([{ agent: "a1", server: "srv-far" }])(null);
  await tab.draw();
  firstRead.resolve(JSON.parse(JSON.stringify(page)));
  await tab.draw();

  expect(asks).toBeGreaterThanOrEqual(2);
  expect(chat.order()).toBe("20 21");
  chat.release();
  await live.close();
});

test("a chat's first answer is kept when its server becomes known as the same one and far leads are told", async () => {
  const fake = fakeDaemon();
  const firstRead = Promise.withResolvers<Awaited<ReturnType<typeof fake.link.timeline>>>();
  const timeline = fake.link.timeline.bind(fake.link);
  let asks = 0;
  fake.link.timeline = (...args) => {
    asks += 1;
    return asks === 1 ? firstRead.promise : timeline(...args);
  };
  const { live, tab, server, backend } = await start(fake);
  await expect.poll(() => live.resolve(backend.agents).get().length).toBe(1);
  live.resolve(chatPlaces).of([{ agent: "a1", server: "srv-far" }])(null);
  const first = switchTo(live, "a1");
  tab.step();
  await expect.poll(() => asks).toBe(1);
  const chat = openChat(live);

  server.controller(farLeads).set({
    agent: entry.agent,
    server: "srv-far",
    host: "vibea",
    stale: false,
  });
  await new Promise((done) => setTimeout(done, 50));

  expect(asks).toBe(1);
  firstRead.resolve(JSON.parse(JSON.stringify(page)));
  expect(await first).toBe(true);
  await tab.draw();

  expect(asks).toBe(1);
  expect(chat.order()).toBe("10 11");
  chat.release();
  await live.close();
});

test("a far chat whose last line streams lists its idle row without throwing and settles the line", async () => {
  const fake = fakeDaemon();
  const { live, tab, server, backend } = await start(fake);
  await expect.poll(() => live.resolve(backend.agents).get().length).toBe(1);
  live.controller(homes).set({ a1: "srv-far" });
  await new Promise((done) => setTimeout(done, 20));
  const chat = openChat(live);
  await tab.draw();
  await expect.poll(() => chat.order()).toBe("10 11");

  fake.tell({ kind: "upsert", entry: { ...entry, agent: { ...entry.agent, status: "closed" } } });
  await expect.poll(() => live.resolve(backend.agents).get()[0]?.status).toBe("closed");
  server.controller(farDoers).set({
    agent: { ...entry.agent, status: "running", labels: { ...entry.agent.labels, role: "doer" } },
    server: "srv-far",
    host: "vibea",
    stale: false,
  });
  server.controller(farLeads).set({
    agent: { ...entry.agent, id: "lead1", status: "idle" },
    server: "srv-far",
    host: "vibea",
    stale: false,
  });
  await expect.poll(() => live.resolve(bridge.live.farDoers.where({})).get().length).toBe(1);
  await new Promise((done) => setTimeout(done, 50));

  fake.emit(streamed(12, timeline({ type: "assistant_message", text: "More", messageId: "m2" })));
  await expect.poll(() => tab.pending()).toBe(1);
  await tab.draw();
  expect(chat.line("12")).toMatchObject({ line: { phase: "streaming" } });

  // the far row turns idle and no further message comes: the list still settles the last line
  server.controller(farDoers).set({
    agent: { ...entry.agent, status: "idle", labels: { ...entry.agent.labels, role: "doer" } },
    server: "srv-far",
    host: "vibea",
    stale: false,
  });
  await expect.poll(() => chat.line("12")).toMatchObject({ line: { phase: "complete" } });

  chat.release();
  await live.close();
});
