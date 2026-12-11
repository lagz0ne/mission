import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { feeds, follow, order, say, screen, shown, type Screen } from "@/paseo/feed";
import type { Host } from "@/paseo/host";
import { running } from "@/paseo/state";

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

const timeline = (item: object) => ({ type: "timeline", provider: "claude", item });

/** A daemon with one agent; `emit` sends a stream event to whoever follows it. */
function fakeDaemon(down = false) {
  const listeners = new Set<(message: TimelineMessage) => void>();
  const sent: string[] = [];
  const reads = { timeline: 0 };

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
    agents: async () => (down ? fail() : [entry]),
    timeline: async () => {
      reads.timeline += 1;
      return down ? fail() : page;
    },
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (agent, text) => {
      if (text === "boom") throw new Error("agent a1 is closed");
      sent.push(`${agent}: ${text}`);
    },
  };
  const emit = (message: TimelineMessage) => listeners.forEach((listener) => listener(message));
  return { daemon, sent, reads, listeners, emit };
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

async function start(daemon: Daemon, tab = fakeScreen()) {
  const backend = paseo({
    url: "ws://test/paseo/ws",
    clientId: "test",
    store: { getItem: () => null, setItem: () => undefined },
    go: () => undefined,
  });
  const live = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), backend],
    presets: [
      preset(backend.daemon, async () => daemon),
      preset(backend.host, async () => noHost),
      preset(screen, () => tab.screen),
    ],
  }).ready;
  return { backend, live, tab };
}

/** Opens a chat as its screen does: reading the feed holds it. */
function openChat(live: Awaited<ReturnType<typeof start>>["live"]) {
  const held = live.resolve(follow({ agent: "a1" }));
  const release = held.watch(() => undefined);
  const ids = () => live.resolve(order({ agent: "a1" })).get();
  const line = (id: string) => live.resolve(shown({ agent: "a1", id })).get();
  return { release, order: ids, line };
}

test("the agents list comes from the daemon; out of reach, it says so", async () => {
  const { backend, live } = await start(fakeDaemon().daemon);
  expect(await live.run(backend.listAgents)).toEqual({ kind: "listed", agents: 1 });
  expect(live.resolve(backend.agents).get()).toEqual([
    {
      id: "a1",
      title: "m: mission/app",
      status: "running",
      provider: "claude",
      project: "mission",
      workspaceId: "w1",
      cwd: "/repo",
      model: "a-model",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      attention: false,
      labels: { role: "lead", project: "mission", mission: "app" },
    },
  ]);
  expect(live.resolve(backend.reach).get()).toBe("on");
  await live.close();

  const down = await start(fakeDaemon(true).daemon);
  const answer = await down.live.run(down.backend.listAgents);
  expect(answer.kind === "unreachable" && answer.error).toContain("ECONNREFUSED");
  expect(down.live.resolve(down.backend.reach).get()).toBe("out");
  await down.live.close();
});

test("a message goes to its agent; a refusal says why", async () => {
  const fake = fakeDaemon();
  const { live } = await start(fake.daemon);

  expect(await live.run(say, { input: { agent: "a1", text: "Go on" } })).toEqual({
    kind: "sent",
  });
  expect(fake.sent).toEqual(["a1: Go on"]);
  const refused = await live.run(say, { input: { agent: "a1", text: "boom" } });
  expect(refused.kind === "failed" && refused.error).toContain("agent a1 is closed");
  await live.close();
});

test("a chat reads the newest items, then draws streamed chunks once a frame", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake.daemon);
  const chat = openChat(live);

  // Nothing is read in the build itself: the first read waits for a frame.
  expect(chat.order()).toBe("");
  await tab.draw();
  expect(chat.order()).toBe("10 11");
  expect(live.resolve(feeds.of({ agent: "a1" })).get()).toEqual({
    agent: "a1",
    state: "live",
    error: "",
  });

  fake.emit(streamed(12, timeline({ type: "user_message", text: "More", messageId: "u2" })));
  fake.emit(streamed(13, timeline({ type: "assistant_message", text: "Hel", messageId: "m2" })));
  fake.emit(streamed(14, timeline({ type: "assistant_message", text: "lo", messageId: "m2" })));
  // An event the page had already: dropped.
  fake.emit(streamed(11, timeline({ type: "assistant_message", text: "Hello.", messageId: "m1" })));
  expect(chat.order()).toBe("10 11");
  expect(tab.pending()).toBe(1);

  await tab.draw();
  expect(chat.order()).toBe("10 11 12 13");
  expect(chat.line("13")).toMatchObject({
    kind: "plain",
    line: { item: { type: "assistant_message", text: "Hello" }, phase: "streaming" },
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
  await tab.draw();
  expect(chat.order()).toBe("10 11 12 13 15 17");
  expect(chat.line("15")).toMatchObject({
    line: { item: { status: "completed" }, phase: "complete" },
  });
  expect(chat.line("17")).toMatchObject({ line: { phase: "complete" } });

  chat.release();
  await live.close();
});

test("a hidden tab follows nothing; shown again, it reads the timeline again", async () => {
  const fake = fakeDaemon();
  const { live, tab } = await start(fake.daemon);
  const chat = openChat(live);
  await tab.draw();
  expect(fake.listeners.size).toBe(1);

  tab.hide();
  expect(fake.listeners.size).toBe(0);
  fake.emit(streamed(12, timeline({ type: "assistant_message", text: "unseen" })));
  expect(tab.pending()).toBe(0);

  tab.show();
  await tab.draw();
  expect(fake.listeners.size).toBe(1);
  expect(fake.reads.timeline).toBe(2);
  expect(chat.order()).toBe("10 11");

  chat.release();
  await live.close();
  expect(fake.listeners.size).toBe(0);
});

test("a chat out of reach says why", async () => {
  const { live, tab } = await start(fakeDaemon(true).daemon);
  const chat = openChat(live);
  await tab.draw();

  expect(live.resolve(feeds.of({ agent: "a1" })).get()).toMatchObject({ state: "out" });
  chat.release();
  await live.close();
});

test("a plugin's transformer turns a line into its blocks; a throw leaves the line as it was", async () => {
  const { live, tab } = await start(fakeDaemon().daemon);
  const chat = openChat(live);
  await tab.draw();

  const seen: object[] = [];
  live.controller(running).set({
    genui: {
      plugin: "genui",
      installation: JSON.parse("{}"),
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
  const { backend, live } = await start(fake.daemon);
  await live.run(backend.listAgents);

  const told: object[] = [];
  live.controller(running).set({
    genui: {
      plugin: "genui",
      installation: JSON.parse("{}"),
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

  // A slash that no plugin has is a message like any other.
  expect(await live.run(say, { input: { agent: "a1", text: "/compact" } })).toEqual({
    kind: "sent",
  });
  expect(fake.sent).toEqual(["a1: /compact"]);
  await live.close();
});
