import { exits } from "@tinkered/cli/test";
import { makeTestClock } from "@tinkered/core/testing";
import { expect, test, vi } from "vite-plus/test";

import type { Link } from "@/paseo/bridge.server";
import { helpersOf, lines, order, type Line } from "@/paseo/feed";
import {
  closeSubagent,
  loadSubagents,
  openSubagent,
  takeSubagent,
  subagentList,
  subagentOf,
  subagentPanel,
  subagents,
  subagentViews,
  watchSubagents,
} from "@/paseo/subagents";
import { linkRounds } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { fakeLink, joined } from "./browser/paseo-side";

// A lead's sub-agents, as Paseo's own track has them: the daemon lists them, then tells each change; each is keyed by
// the Agent call that launched it, so the chat draws a card under that call and counts the ones that still run.

/** A sub-agent as the daemon describes it. */
const described = (id: string, status: string, more: object = {}) => ({
  id,
  parentAgentId: "a1",
  parentSubagentId: null,
  provider: "claude",
  title: `Helper ${id}`,
  description: "find the config",
  status,
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:01:00Z",
  toolCallId: `toolu_${id}`,
  cwd: `/wt/${id}`,
  subtitle: "Explore",
  ...more,
});

/** What the store keeps of it. */
const kept = (id: string, status: string) => ({
  agent: "a1",
  id,
  callId: `toolu_${id}`,
  parent: "",
  provider: "claude",
  title: `Helper ${id}`,
  description: "find the config",
  subtitle: "Explore",
  status,
  cwd: `/wt/${id}`,
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:01:00Z",
});

const line = (at: number, item: object): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }),
  );

const call = (at: number, name: string, callId: string, detail: object, status = "completed") =>
  line(at, { type: "tool_call", callId, name, status, detail, error: null });

const launch = (at: number, id: string, status = "completed") =>
  call(
    at,
    "Agent",
    `toolu_${id}`,
    { type: "sub_agent", subAgentType: "Explore", description: "Look" },
    status,
  );

const shell = (at: number) =>
  call(at, "Bash", `c${at}`, { type: "shell", command: `step ${at}`, output: "" });

/**
 * A daemon whose lead a1 has these sub-agents; `emit` sends a watch what the daemon tells it, `fail` its error. The
 * timeline of s3 comes once the test `release`s it.
 */
function fakeDaemon(listed: object[], automatic = true) {
  const watchers = new Set<Parameters<Link["observe"]>[2]>();
  const asked: string[] = [];
  const gate = Promise.withResolvers<void>();
  // a list is made when it is asked; with `hold`, its answer waits until the test lets it go
  const lists = { held: Promise.resolve() };

  // what the daemon answers, by sub-agent (its tail, projected as Paseo does); none: it refuses
  const tails: Record<string, object[]> = {
    s1: [
      { seq: 1, timestamp: "t1", item: { type: "user_message", text: "Find the config" } },
      { seq: 2, timestamp: "t2", item: { type: "assistant_message", text: "Found it." } },
    ],
    s3: [],
  };
  const timelines: Record<string, () => Promise<object>> = {
    s1: async () => ({ subagentId: "s1", rows: tails.s1, error: null }),
    s3: async () => {
      await gate.promise;
      return { subagentId: "s3", rows: tails.s3, error: null };
    },
  };
  const answers: Record<string, (args: readonly unknown[]) => Promise<object | undefined>> = {
    listProviderSubagents: async (args) => {
      const made = JSON.stringify(listed);
      await lists.held;
      return args[0] === "a1"
        ? { parentAgentId: "a1", subagents: JSON.parse(made), error: null }
        : undefined;
    },
    fetchProviderSubagentTimeline: async (args) => timelines[String(args[1])]?.(),
  };

  const snapshot = (listener: Parameters<Link["observe"]>[2]) =>
    listener({ kind: "snapshot", value: { subscriptionId: "s" } });
  const side = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      const answer = await answers[method]?.(args);
      if (answer === undefined) throw new Error(`no ${method} here`);
      return JSON.parse(JSON.stringify(answer));
    },
    observe: (method, args, listener) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      watchers.add(listener);
      if (automatic) setTimeout(() => snapshot(listener), 0);
      return () => void watchers.delete(listener);
    },
  });

  const emit = (payload: object) =>
    watchers.forEach((listener) =>
      listener({
        kind: "update",
        message: JSON.parse(JSON.stringify({ type: "agent.provider_subagents.update", payload })),
      }),
    );
  const fail = (error: string) =>
    watchers.forEach((listener) => listener({ kind: "error", error }));
  const hold = () => {
    const held = Promise.withResolvers<void>();
    lists.held = held.promise;
    return () => held.resolve();
  };
  return {
    link: side.link,
    snapshot: () => watchers.forEach(snapshot),
    asked,
    tails,
    timelines,
    emit,
    fail,
    hold,
    release: () => gate.resolve(),
  };
}

/**
 * A live chat on the fake daemon with s1 and s3, its watch held, on a clock the test moves: how many reads of a timeline,
 * a raw word, and `later`, which moves the clock past the wait after a read until the reads come to `count`.
 */
async function panelSide() {
  const fake = fakeDaemon([described("s1", "running"), described("s3", "running")]);
  const clock = makeTestClock();
  const live = await start(fake, clock);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(2);

  const reads = (id: string) =>
    fake.asked.filter((ask) => ask.startsWith(`fetchProviderSubagentTimeline ["a1","${id}"`))
      .length;
  const raw = (id: string, seq: number) =>
    fake.emit({
      kind: "timeline",
      parentAgentId: "a1",
      subagentId: id,
      provider: "claude",
      item: { type: "assistant_message", text: `word ${seq}` },
      timestamp: `t${seq}`,
      seq,
      epoch: "e",
    });
  const later = (id: string, count: number) =>
    expect
      .poll(() => {
        clock.advance(settle);
        return reads(id);
      })
      .toBe(count);
  const end = async () => {
    held();
    await live.close();
  };

  return { fake, live, reads, raw, clock, later, end };
}

/** The wait after a read, in the store. */
const settle = 250;

const start = (
  fake: ReturnType<typeof fakeDaemon>,
  clock?: ReturnType<typeof makeTestClock>,
  observe?: Parameters<typeof joined>[1]["observe"],
) =>
  joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
    clock,
    observe,
  });

test("a sub-agent's change builds no other call's card again", async () => {
  const fake = fakeDaemon([described("s1", "running"), described("s2", "running")]);
  // the spans of the tab, by name: each build of a resource is one
  const built: string[] = [];
  const live = await start(fake, undefined, { export: (span) => void built.push(span.name) });
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const mine = live.resolve(subagents.where({ agent: "a1" }));
  await expect.poll(() => mine.get().length).toBe(2);

  // the card under s1's call reads it
  const card = live.resolve(subagentOf({ agent: "a1", call: "toolu_s1" })).watch(() => undefined);
  built.length = 0;

  // s2 ends: s1's card builds not again, and still shows s1 as it is
  fake.emit({ kind: "upsert", subagent: described("s2", "completed") });
  await expect
    .poll(() => live.resolve(subagents.of({ agent: "a1", id: "s2" })).get()?.status)
    .toBe("completed");
  expect(built.filter((name) => name === "paseo.subagents.launched")).toEqual([]);
  expect(live.resolve(subagents.of({ agent: "a1", id: "s1" })).get()?.status).toBe("running");
  const launched = (call: string) => live.resolve(subagentOf({ agent: "a1", call })).get();
  expect(launched("toolu_s2")).toBe("s2");

  // a second sub-agent on s2's call: the call's card stays with the first
  fake.emit({ kind: "upsert", subagent: described("s4", "running", { toolCallId: "toolu_s2" }) });
  await expect.poll(() => mine.get().length).toBe(3);
  expect(launched("toolu_s2")).toBe("s2");

  // s1 is forgotten: its call launched none now
  fake.emit({ kind: "remove", parentAgentId: "a1", subagentId: "s1" });
  await expect.poll(() => launched("toolu_s1")).toBe("");

  card();
  held();
  await live.close();
});

test("a lead's sub-agents come from the daemon: listed at first, then each change", async () => {
  const fake = fakeDaemon([described("s1", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const mine = live.resolve(subagents.where({ agent: "a1" }));

  await expect.poll(() => [...mine.get()]).toEqual([kept("s1", "running")]);
  expect(fake.asked).toContain('observeEvents [["agent.provider_subagents.update"]]');
  expect(live.resolve(subagentOf({ agent: "a1", call: "toolu_s1" })).get()).toBe("s1");
  expect(live.resolve(subagentOf({ agent: "a1", call: "toolu_none" })).get()).toBe("");

  // a second one starts, the first ends; another lead's, and a sub-agent's own timeline, are not this lead's
  fake.emit({ kind: "upsert", subagent: described("s2", "running") });
  fake.emit({ kind: "upsert", subagent: described("s1", "completed") });
  fake.emit({ kind: "upsert", subagent: described("x9", "running", { parentAgentId: "a2" }) });
  fake.emit({
    kind: "timeline",
    parentAgentId: "a1",
    subagentId: "s1",
    provider: "claude",
    item: { type: "assistant_message", text: "hi" },
    timestamp: "t",
    seq: 3,
    epoch: "e",
  });
  await expect
    .poll(() => [...mine.get()].map((one) => `${one.id} ${one.status}`).sort())
    .toEqual(["s1 completed", "s2 running"]);
  expect([...live.resolve(subagents.where({ agent: "a2" })).get()]).toEqual([]);

  held();
  await live.close();
});

test("a list the daemon refuses leaves the store as it was, and says why", async () => {
  const live = await start(fakeDaemon([]));
  expect(await live.run(loadSubagents, { input: { agent: "a2" } })).toEqual({
    kind: "failed",
    error: "no listProviderSubagents here",
  });
  expect(await live.run(loadSubagents, { input: { agent: "a1" } })).toEqual({
    kind: "read",
    count: 0,
  });
  await live.close();
});

test("an Agent call that launched a sub-agent stays out of the folded steps", async () => {
  const fake = fakeDaemon([described("s1", "running"), described("c9", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(2);

  const write = live.controller(lines);
  [
    line(1, { type: "user_message", text: "Go", messageId: "u1" }),
    shell(2),
    launch(3, "s1"),
    shell(4),
    shell(5),
    // a call of another provider's shape, known only by the store
    call(6, "spawn", "toolu_c9", { type: "plain_text", text: "spawned" }),
    shell(7),
  ].forEach((one) => write.set(one));

  expect(live.resolve(order({ agent: "a1" })).get()).toBe("1 2 3 4,5 6 7");

  held();
  await live.close();
});

test("the sub-agents that run count, also those sent to the background", async () => {
  const fake = fakeDaemon([described("s1", "running"), described("s2", "completed")]);
  const live = await start(fake);
  const write = live.controller(lines);
  // both launches returned at once (background); a third call still runs, and the daemon does not list it
  [launch(1, "s1"), launch(2, "s2"), launch(3, "s3", "running")].forEach((one) => write.set(one));

  const count = live.resolve(helpersOf({ agent: "a1" }));
  const held = count.watch(() => undefined);
  await expect.poll(() => count.get()).toBe(2);

  fake.emit({ kind: "upsert", subagent: described("s1", "completed") });
  await expect.poll(() => count.get()).toBe(1);

  held();
  await live.close();
});

test("Open shows the sub-agent's timeline in the panel, read now; Close hides it; a refusal says why", async () => {
  const live = await start(fakeDaemon([described("s1", "running")]));
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s1" }));
  const panel = () => live.resolve(subagentPanel);

  expect(await live.run(closeSubagent)).toEqual({ kind: "none" });
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });
  expect(panel()).toEqual({ agent: "a1", id: "s1", open: true });
  expect(view.get()?.state).toBe("read");
  expect(view.get()?.lines.map((one) => `${one.agent} ${one.id} ${one.item.type}`)).toEqual([
    "s1 1 user_message",
    "s1 2 assistant_message",
  ]);
  // shown already: it stays as it is
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "shown",
  });

  expect(await live.run(closeSubagent)).toEqual({ kind: "closed" });
  expect(panel()).toEqual({ agent: "a1", id: "s1", open: false });
  // open again: read again
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });

  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s2" } })).toEqual({
    kind: "failed",
    error: "no fetchProviderSubagentTimeline here",
  });
  expect(panel()).toEqual({ agent: "a1", id: "s2", open: true });
  expect(view.get()).toBeUndefined();
  expect(live.resolve(subagentViews.of({ agent: "a1", id: "s2" })).get()).toMatchObject({
    state: "failed",
    error: "no fetchProviderSubagentTimeline here",
  });
  await live.close();
});

test("a sub-agent the daemon removes leaves the store, and its open card closes", async () => {
  const listed = [described("s1", "running"), described("s2", "running")];
  const fake = fakeDaemon(listed);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const mine = live.resolve(subagents.where({ agent: "a1" }));
  await expect.poll(() => mine.get().length).toBe(2);
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });

  // a rewind past its Agent call: the daemon forgets s1; another lead's remove is not this lead's
  listed.splice(0, 1);
  fake.emit({ kind: "remove", parentAgentId: "a2", subagentId: "s2" });
  fake.emit({ kind: "remove", parentAgentId: "a1", subagentId: "s1" });
  await expect.poll(() => [...mine.get()].map((one) => one.id)).toEqual(["s2"]);
  expect(live.resolve(subagentViews.of({ agent: "a1", id: "s1" })).get()).toBeUndefined();
  expect(live.resolve(subagentPanel)).toEqual({ agent: "a1", id: "s1", open: false });

  held();
  await live.close();
});

test("each word of the daemon on a sub-agent: kept, removed, older than what is kept, or not this lead's", async () => {
  const live = await start(fakeDaemon([]));
  const said = (payload: object) =>
    live.run(takeSubagent, {
      input: { agent: "a1", message: { type: "agent.provider_subagents.update", payload } },
    });
  const newer = { updatedAt: "2026-12-14T10:05:00Z" };

  expect(await said({ kind: "upsert", subagent: described("s1", "completed", newer) })).toEqual({
    kind: "taken",
    id: "s1",
  });
  expect(await said({ kind: "upsert", subagent: described("s1", "running") })).toEqual({
    kind: "stale",
    id: "s1",
  });
  expect(live.resolve(subagents.of({ agent: "a1", id: "s1" })).get()?.status).toBe("completed");
  expect(await said({ kind: "remove", parentAgentId: "a1", subagentId: "s1" })).toEqual({
    kind: "removed",
    id: "s1",
  });
  expect(live.resolve(subagents.of({ agent: "a1", id: "s1" })).get()).toBeUndefined();
  expect(await said({ kind: "remove", parentAgentId: "a2", subagentId: "s9" })).toEqual({
    kind: "other",
  });
  expect(
    await said({
      kind: "timeline",
      parentAgentId: "a1",
      subagentId: "s9",
      provider: "claude",
      item: { type: "assistant_message", text: "hi" },
      timestamp: "t1",
      seq: 1,
      epoch: "e",
    }),
  ).toEqual({ kind: "timeline", id: "s9", shown: false });
  expect(
    await said({
      kind: "timeline",
      parentAgentId: "a2",
      subagentId: "s9",
      provider: "claude",
      item: { type: "assistant_message", text: "hi" },
      timestamp: "t1",
      seq: 1,
      epoch: "e",
    }),
  ).toEqual({ kind: "other" });
  await live.close();
});

/** Start with no automatic snapshot. Each test controls when the watch is ready. */
async function startupSide() {
  const listed = [described("s1", "running")];
  const fake = fakeDaemon(listed, false);
  const live = await start(fake);

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const release = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const lists = () => fake.asked.filter((ask) => ask.startsWith("listProviderSubagents")).length;
  const mine = live.resolve(subagents.where({ agent: "a1" }));

  const end = async () => {
    vi.useRealTimers();
    await live.close();
  };
  return { fake, listed, lists, mine, release, end };
}

test("a prompt sub-agent watch makes just one startup list request", async () => {
  const { fake, lists, mine, end } = await startupSide();
  try {
    await vi.advanceTimersByTimeAsync(50);
    expect(lists()).toBe(0);

    fake.snapshot();
    await vi.advanceTimersByTimeAsync(50);
    expect(lists()).toBe(1);
    expect(mine.get()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(lists()).toBe(1);
  } finally {
    await end();
  }
});

test("a watch with no snapshot still lists once, even if the daemon rejects the subscription", async () => {
  const { fake, lists, mine, end } = await startupSide();
  try {
    await vi.advanceTimersByTimeAsync(50);
    fake.fail("unsupported");
    await vi.advanceTimersByTimeAsync(140);
    expect(lists()).toBe(0);

    await vi.advanceTimersByTimeAsync(30);
    expect(mine.get()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lists()).toBe(1);
  } finally {
    await end();
  }
});

test("a late snapshot catches up after the speculative list already in flight", async () => {
  const { fake, listed, lists, mine, end } = await startupSide();
  try {
    const answer = fake.hold();
    await vi.advanceTimersByTimeAsync(250);
    expect(lists()).toBe(1);

    listed.push(described("s2", "running"));
    fake.snapshot();
    await vi.advanceTimersByTimeAsync(50);
    expect(lists()).toBe(1);

    answer();
    await vi.advanceTimersByTimeAsync(50);
    expect(lists()).toBe(2);
    expect(mine.get().map((one) => one.id)).toEqual(["s1", "s2"]);
  } finally {
    await end();
  }
});

test("leaving before a sub-agent watch comes in cancels the fallback read", async () => {
  const { fake, lists, release, end } = await startupSide();
  try {
    await vi.advanceTimersByTimeAsync(50);
    release();
    await vi.advanceTimersByTimeAsync(1_000);

    fake.snapshot();
    await vi.advanceTimersByTimeAsync(50);
    expect(lists()).toBe(0);
  } finally {
    await end();
  }
});

test("a watch that fails opens again by itself, and reads the list again", async () => {
  const fake = fakeDaemon([described("s1", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const count = (method: string) => fake.asked.filter((one) => one.startsWith(method)).length;
  await expect.poll(() => count("listProviderSubagents")).toBe(1);
  expect(count("observeEvents")).toBe(1);

  // the server lost the daemon (a sleep, a restart): the watch opens again after a second, then the list is read
  fake.fail("socket closed");
  await expect.poll(() => count("observeEvents"), { timeout: 4000 }).toBe(2);
  await expect.poll(() => count("listProviderSubagents")).toBe(2);

  held();
  await live.close();
});

test("reconnect wakes a pending sub-agent watch once, never a healthy or released watch", async () => {
  const fake = fakeDaemon([described("s1", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const count = (method: string) => fake.asked.filter((one) => one.startsWith(method)).length;
  const pongs = live.controller(pongRounds);
  const rounds = live.controller(linkRounds);
  await expect.poll(() => count("listProviderSubagents")).toBe(1);

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fake.fail("socket closed");
    await vi.advanceTimersByTimeAsync(20);
    expect(count("observeEvents")).toBe(1);
    pongs.set(1);
    rounds.set(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(count("observeEvents")).toBe(2);
    expect(count("listProviderSubagents")).toBe(2);

    // A second recovery signal and the old timer leave the live watch alone.
    pongs.set(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(count("observeEvents")).toBe(2);

    // The subscription can recover before the next ping.
    fake.fail("socket closed");
    await vi.advanceTimersByTimeAsync(20);
    rounds.set(2);
    await vi.advanceTimersByTimeAsync(20);
    expect(count("observeEvents")).toBe(3);
    expect(count("listProviderSubagents")).toBe(3);

    fake.fail("socket closed");
    await vi.advanceTimersByTimeAsync(20);
    held();
    await vi.advanceTimersByTimeAsync(20);
    pongs.set(3);
    rounds.set(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(count("observeEvents")).toBe(3);
  } finally {
    vi.useRealTimers();
    await live.close();
  }
});

test("a list in flight does not undo what the watch told meanwhile; the rest is as the list says", async () => {
  const listed = [described("s1", "running"), described("s2", "running")];
  const fake = fakeDaemon(listed);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const lists = () => fake.asked.filter((ask) => ask.startsWith("listProviderSubagents")).length;
  const mine = live.resolve(subagents.where({ agent: "a1" }));
  await expect.poll(lists).toBe(1);
  await expect.poll(() => mine.get().length).toBe(2);

  // the watch is lost and in again: its list is made now, and comes late
  const late = fake.hold();
  fake.fail("socket closed");
  await expect.poll(lists, { timeout: 4000 }).toBe(2);
  // meanwhile s3 starts, s1 is removed, and s2 ends: each told newer than the list
  fake.emit({ kind: "upsert", subagent: described("s3", "running") });
  fake.emit({ kind: "remove", parentAgentId: "a1", subagentId: "s1" });
  fake.emit({ kind: "upsert", subagent: described("s2", "completed") });
  late();
  await new Promise((done) => setTimeout(done, 50));
  expect([...mine.get()].map((one) => `${one.id} ${one.status}`).sort()).toEqual([
    "s2 completed",
    "s3 running",
  ]);

  held();
  await live.close();
});

test("a list wins over what the chat kept, whatever its time (a daemon that restarted)", async () => {
  const live = await start(fakeDaemon([described("s1", "running")]));
  const one = live.resolve(subagents.of({ agent: "a1", id: "s1" }));
  await live.run(takeSubagent, {
    input: {
      agent: "a1",
      message: {
        type: "agent.provider_subagents.update",
        payload: {
          kind: "upsert",
          subagent: described("s1", "completed", { updatedAt: "2026-12-14T10:05:00Z" }),
        },
      },
    },
  });
  expect(one.get()?.status).toBe("completed");

  // the list says running, as of 10:01: it is the daemon's word now
  expect(await live.run(loadSubagents, { input: { agent: "a1" } })).toEqual({
    kind: "read",
    count: 1,
  });
  expect(one.get()).toMatchObject({ status: "running", updatedAt: "2026-12-14T10:01:00Z" });
  await live.close();
});

test("a panel closed while its timeline is read stays closed, and keeps what the read gave", async () => {
  const fake = fakeDaemon([described("s3", "running")]);
  const live = await start(fake);
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s3" }));

  const reading = live.run(openSubagent, { input: { agent: "a1", id: "s3" } });
  await expect.poll(() => view.get()?.state).toBe("reading");
  expect(await live.run(closeSubagent)).toEqual({ kind: "closed" });
  fake.release();
  expect(await reading).toEqual({ kind: "closed" });
  // what it read stays, for the panel as it goes and as it opens again
  expect(view.get()).toMatchObject({ state: "read", busy: false, lines: [] });
  expect(live.resolve(subagentPanel)).toMatchObject({ id: "s3", open: false });
  await live.close();
});

test("a running sub-agent the daemon ties to no call counts once", async () => {
  const fake = fakeDaemon([described("s1", "running", { toolCallId: null })]);
  const live = await start(fake);
  live.controller(lines).set(launch(1, "s1", "running"));

  const count = live.resolve(helpersOf({ agent: "a1" }));
  const held = count.watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);
  expect(count.get()).toBe(1);

  held();
  await live.close();
});

test("each running sub-agent tied to no call stands for one running call, not all of them", async () => {
  const fake = fakeDaemon([described("s1", "running", { toolCallId: null })]);
  const live = await start(fake);
  const write = live.controller(lines);
  [launch(1, "s1", "running"), launch(2, "s4", "running")].forEach((one) => write.set(one));

  const count = live.resolve(helpersOf({ agent: "a1" }));
  const held = count.watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);
  expect(count.get()).toBe(2);

  held();
  await live.close();
});

test("an old word on a sub-agent leaves the list in flight free to set it", async () => {
  const listed = [described("s1", "running")];
  const fake = fakeDaemon(listed);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const lists = () => fake.asked.filter((ask) => ask.startsWith("listProviderSubagents")).length;
  const one = live.resolve(subagents.of({ agent: "a1", id: "s1" }));
  await expect.poll(lists).toBe(1);
  await expect.poll(() => one.get()?.status).toBe("running");

  // the watch tells s1 ended at 10:05; then it is lost, and the list made on its return says s1 failed at 10:06
  fake.emit({
    kind: "upsert",
    subagent: described("s1", "completed", { updatedAt: "2026-12-14T10:05:00Z" }),
  });
  await expect.poll(() => one.get()?.status).toBe("completed");
  listed.splice(0, 1, described("s1", "failed", { updatedAt: "2026-12-14T10:06:00Z" }));
  const late = fake.hold();
  fake.fail("socket closed");
  await expect.poll(lists, { timeout: 4000 }).toBe(2);
  // meanwhile an older word on s1 comes: it stays out, and does not keep the list off s1
  fake.emit({
    kind: "upsert",
    subagent: described("s1", "running", { updatedAt: "2026-12-14T10:02:00Z" }),
  });
  late();
  await expect.poll(() => one.get()?.status).toBe("failed");

  held();
  await live.close();
});

test("a sub-agent's own sub-agent, tied to no call, does not stand for the lead's running calls", async () => {
  const fake = fakeDaemon([
    described("s5", "running", { toolCallId: null, parentSubagentId: "s0" }),
  ]);
  const live = await start(fake);
  live.controller(lines).set(launch(1, "s4", "running"));

  const count = live.resolve(helpersOf({ agent: "a1" }));
  const held = count.watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);
  // s5 runs, and so does the lead's own call for s4, which the daemon does not list
  await expect.poll(() => count.get()).toBe(2);

  held();
  await live.close();
});

test("a list the daemon does not answer by its deadline is given up, and asked once more a second later", async () => {
  const fake = fakeDaemon([described("s1", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const lists = () => fake.asked.filter((ask) => ask.startsWith("listProviderSubagents")).length;
  await expect.poll(lists).toBe(1);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // the watch is lost and in again after 1 s; the list it asks then hangs
    const hang = fake.hold();
    fake.fail("socket closed");
    for (let step = 0; step < 300 && lists() < 2; step += 1) await vi.advanceTimersByTimeAsync(10);
    expect(lists()).toBe(2);

    // 14 s on: still waiting on it; past the 15 s deadline, then 1 s (the lost watch's first wait), asked again
    await vi.advanceTimersByTimeAsync(14_000);
    expect(lists()).toBe(2);
    for (let step = 0; step < 300 && lists() < 3; step += 1) await vi.advanceTimersByTimeAsync(10);
    expect(lists()).toBe(3);

    // that one hangs too: given up, and no more until a watch comes in again
    await vi.advanceTimersByTimeAsync(40_000);
    expect(lists()).toBe(3);
    hang();
  } finally {
    vi.useRealTimers();
  }

  held();
  await live.close();
});

test("while a sub-agent's panel shows, each word of its timeline reads the tail again, as Paseo projects it", async () => {
  const fake = fakeDaemon([described("s1", "running"), described("s3", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(2);
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s1" }));
  const reads = (id: string) =>
    fake.asked.filter((ask) => ask.startsWith(`fetchProviderSubagentTimeline ["a1","${id}"`))
      .length;
  const raw = (id: string, seq: number, item: object) =>
    fake.emit({
      kind: "timeline",
      parentAgentId: "a1",
      subagentId: id,
      provider: "claude",
      item,
      timestamp: `t${seq}`,
      seq,
      epoch: "e",
    });
  const grep = {
    type: "tool_call",
    callId: "c2",
    name: "Grep",
    detail: { type: "unknown" },
    error: null,
  };
  const shown = () =>
    view.get()?.lines.map((one) => `${one.id} ${one.item.type} ${JSON.stringify(one.item).length}`);

  fake.tails.s1 = [
    {
      seq: 1,
      seqStart: 1,
      seqEnd: 1,
      timestamp: "t1",
      item: { type: "user_message", text: "Find it" },
    },
    { seq: 2, seqStart: 2, seqEnd: 2, timestamp: "t2", item: { ...grep, status: "running" } },
  ];
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });
  expect(view.get()?.lines.map((one) => one.id)).toEqual(["1", "2"]);

  // raw rows, each a new seq: the call ends, then its words come in two chunks; the tail joins them
  fake.tails.s1 = [
    {
      seq: 1,
      seqStart: 1,
      seqEnd: 1,
      timestamp: "t1",
      item: { type: "user_message", text: "Find it" },
    },
    { seq: 3, seqStart: 2, seqEnd: 3, timestamp: "t3", item: { ...grep, status: "completed" } },
    {
      seq: 5,
      seqStart: 4,
      seqEnd: 5,
      timestamp: "t5",
      item: { type: "assistant_message", text: "Found it." },
    },
  ];
  raw("s1", 3, { ...grep, status: "completed" });
  raw("s1", 4, { type: "assistant_message", text: "Found" });
  raw("s1", 5, { type: "assistant_message", text: " it." });
  await expect.poll(() => view.get()?.lines.map((one) => one.id)).toEqual(["1", "2", "4"]);
  expect(view.get()?.lines[1]?.item).toMatchObject({ type: "tool_call", status: "completed" });
  expect(view.get()?.lines[2]?.item).toMatchObject({ text: "Found it." });
  expect(view.get()?.lines.map((one) => one.time)).toEqual(["t1", "t3", "t5"]);
  // one read in flight, the rest coalesced: no read for each word
  await expect.poll(() => view.get()?.busy).toBe(false);
  expect(reads("s1")).toBeLessThanOrEqual(3);
  expect(shown()).toHaveLength(3);

  // a watch in again (its snapshot) reads the shown tail again
  const watches = () => fake.asked.filter((ask) => ask.startsWith("observeEvents")).length;
  const before = reads("s1");
  fake.fail("socket closed");
  await expect.poll(watches, { timeout: 4000 }).toBe(2);
  await expect.poll(() => reads("s1")).toBe(before + 1);
  await expect.poll(() => view.get()?.busy).toBe(false);

  // a raw row while the first read is out: the read comes back, then the tail is read again, its projection whole
  const s3 = live.resolve(subagentViews.of({ agent: "a1", id: "s3" }));
  const reading = live.run(openSubagent, { input: { agent: "a1", id: "s3" } });
  await expect.poll(() => s3.get()?.state).toBe("reading");
  raw("s3", 1, { type: "assistant_message", text: "Begun" });
  fake.tails.s3 = [
    {
      seq: 2,
      seqStart: 1,
      seqEnd: 2,
      timestamp: "t2",
      item: { type: "assistant_message", text: "Begun, and more" },
    },
  ];
  // the word reaches the watch before the read comes back
  await new Promise((done) => setTimeout(done, 50));
  fake.release();
  expect(await reading).toEqual({ kind: "opened", count: 1 });
  expect(reads("s3")).toBe(2);
  expect(s3.get()?.lines.map((one) => `${one.id} ${JSON.stringify(one.item)}`)).toEqual([
    '1 {"type":"assistant_message","text":"Begun, and more"}',
  ]);
  // the panel shows one sub-agent: s1's timeline went when s3's opened
  expect(view.get()).toBeUndefined();

  held();
  await live.close();
});

test("the list over the composer: only running, by when they began, with finished and failed counts", async () => {
  const at = (minute: number) => `2026-12-14T10:${String(minute).padStart(2, "0")}:00Z`;
  const fake = fakeDaemon([
    described("d1", "completed", { updatedAt: at(10) }),
    described("r2", "running", { createdAt: at(5), updatedAt: at(30) }),
    described("d2", "failed", { updatedAt: at(20) }),
    described("r1", "running", { createdAt: at(1), updatedAt: at(31) }),
    described("d3", "completed", { updatedAt: at(15) }),
    described("d4", "canceled", { updatedAt: at(12) }),
  ]);
  const live = await start(fake);
  const list = live.resolve(subagentList({ agent: "a1" }));
  const held = list.watch(() => undefined);
  await expect.poll(() => list.get().shown.map((one) => one.id)).toEqual(["r1", "r2"]);
  expect(list.get()).toMatchObject({ done: 4, failed: 1 });
  expect(list.get().shown[0]).toMatchObject({ createdAt: at(1), status: "running" });
  expect(live.resolve(subagentList({ agent: "a2" })).get()).toEqual({
    shown: [],
    done: 0,
    failed: 0,
  });

  held();
  await live.close();
});

test("every active helper remains reachable and a resumed helper leaves history", async () => {
  const agents = Array.from({ length: 9 }, (_, n) => described(`s${n}`, "running"));
  const fake = fakeDaemon(agents);
  const live = await start(fake);
  const list = live.resolve(subagentList({ agent: "a1" }));
  const held = list.watch(() => undefined);
  await expect.poll(() => list.get().shown.length).toBe(9);

  fake.emit({ kind: "upsert", subagent: described("s1", "failed") });
  await expect.poll(() => list.get().done).toBe(1);
  expect(list.get().shown).toHaveLength(8);
  expect(list.get().failed).toBe(1);
  expect(live.resolve(subagentOf({ agent: "a1", call: "toolu_s1" })).get()).toBe("s1");
  fake.emit({
    kind: "upsert",
    subagent: described("s1", "running", { updatedAt: "2026-12-14T10:02:00Z" }),
  });
  await expect.poll(() => list.get().shown.length).toBe(9);
  expect(list.get()).toMatchObject({ done: 0, failed: 0 });
  expect(fake.asked.some((one) => one.startsWith("fetchProviderSubagentTimeline"))).toBe(false);

  held();
  await live.close();
});

test("a closed history panel retains only the requested tail and opening another drops it", async () => {
  const fake = fakeDaemon([described("s1", "completed"), described("s3", "completed")]);
  fake.tails.s1 = Array.from({ length: 120 }, (_, seq) => ({
    seq,
    timestamp: "t1",
    item: { type: "assistant_message", text: String(seq) },
  }));
  const live = await start(fake);
  const first = { agent: "a1", id: "s1" };
  const view = live.resolve(subagentViews.of(first));
  expect(await live.run(openSubagent, { input: first })).toEqual({ kind: "opened", count: 80 });
  expect(live.run(closeSubagent)).toEqual({ kind: "closed" });
  expect(view.get()?.lines.at(0)?.at).toBe(40);
  expect(view.get()?.lines.at(-1)?.at).toBe(119);
  fake.release();
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s3" } })).toEqual({
    kind: "opened",
    count: 0,
  });
  expect(view.get()).toBeUndefined();

  await live.close();
});

test("a chat's watch let go closes its sub-agent panel, and its timeline goes", async () => {
  const fake = fakeDaemon([described("s1", "running")]);
  const live = await start(fake);
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });

  held();
  await expect
    .poll(() => live.resolve(subagentPanel))
    .toEqual({ agent: "a1", id: "s1", open: false });
  expect(live.resolve(subagentViews.of({ agent: "a1", id: "s1" })).get()).toBeUndefined();
  await live.close();
});

test("a sub-agent the list no longer has leaves as a removed one does: its panel closes, its timeline goes", async () => {
  const listed = [described("s1", "running")];
  const live = await start(fakeDaemon(listed));
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });
  expect(await live.run(loadSubagents, { input: { agent: "a1" } })).toEqual({
    kind: "read",
    count: 1,
  });

  listed.splice(0, 1);
  expect(await live.run(loadSubagents, { input: { agent: "a1" } })).toEqual({
    kind: "read",
    count: 0,
  });
  expect(live.resolve(subagentViews.of({ agent: "a1", id: "s1" })).get()).toBeUndefined();
  expect(live.resolve(subagentPanel)).toEqual({ agent: "a1", id: "s1", open: false });
  await live.close();
});

test("a sub-agent that streams is read again a moment after a read, and rows that did not change stay as they were", async () => {
  const { fake, live, reads, raw, later, end } = await panelSide();
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s1" }));
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });
  // the read has a deadline of its own
  expect(fake.asked).toContain(
    'fetchProviderSubagentTimeline ["a1","s1",{"direction":"tail","limit":80,"timeout":15000}]',
  );
  const [asked, said] = view.get()?.lines ?? [];

  // two words at once: one read now; the second waits a moment after it, so a stream does not read on and on
  fake.tails.s1 = [
    { seq: 1, timestamp: "t1", item: { type: "user_message", text: "Find the config" } },
    {
      seq: 3,
      seqStart: 2,
      timestamp: "t3",
      item: { type: "assistant_message", text: "Found it, in app/." },
    },
  ];
  const gate = Promise.withResolvers<void>();
  const answer = fake.timelines.s1;
  if (!answer) throw new Error("no timeline for s1");
  fake.timelines.s1 = async () => {
    fake.timelines.s1 = answer;
    await gate.promise;
    return answer();
  };
  raw("s1", 3);
  await expect.poll(() => reads("s1")).toBe(2);
  raw("s1", 4);
  await new Promise((done) => setTimeout(done, 50));
  gate.resolve();
  await expect
    .poll(() => view.get()?.lines.at(-1)?.item)
    .toMatchObject({ text: "Found it, in app/." });
  expect(reads("s1")).toBe(2);
  await later("s1", 3);
  await expect.poll(() => view.get()?.busy).toBe(false);

  // the row that did not change is the same line: its row draws nothing again
  const [first, second] = view.get()?.lines ?? [];
  expect(first).toBe(asked);
  expect(second).not.toBe(said);
  expect(second?.item).toMatchObject({ text: "Found it, in app/." });
  await end();
});

test("closed and opened again while its timeline is read, a sub-agent's panel waits for that read, and reads once more", async () => {
  const { fake, live, reads, later, end } = await panelSide();
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s3" }));
  const reading = live.run(openSubagent, { input: { agent: "a1", id: "s3" } });
  await expect.poll(() => view.get()?.state).toBe("reading");

  expect(await live.run(closeSubagent)).toEqual({ kind: "closed" });
  // a read is out: no second one alongside it
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s3" } })).toEqual({
    kind: "shown",
  });
  expect(reads("s3")).toBe(1);

  fake.tails.s3 = [{ seq: 1, timestamp: "t1", item: { type: "assistant_message", text: "Begun" } }];
  fake.release();
  await later("s3", 2);
  expect(await reading).toEqual({ kind: "opened", count: 1 });
  expect(reads("s3")).toBe(2);
  expect(view.get()).toMatchObject({ state: "read", busy: false });
  await end();
});

test("closed while it waits to read again, a sub-agent's panel is not left busy: opened again, it reads", async () => {
  const { fake, live, reads, raw, clock, end } = await panelSide();
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s1" }));
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });

  // a word, then a second while the read is out: after the read, the panel waits to read again
  const gate = Promise.withResolvers<void>();
  const answer = fake.timelines.s1;
  if (!answer) throw new Error("no timeline for s1");
  fake.timelines.s1 = async () => {
    fake.timelines.s1 = answer;
    await gate.promise;
    return answer();
  };
  fake.tails.s1 = [{ seq: 5, timestamp: "t5", item: { type: "assistant_message", text: "On" } }];
  raw("s1", 5);
  await expect.poll(() => reads("s1")).toBe(2);
  raw("s1", 6);
  await new Promise((done) => setTimeout(done, 50));
  gate.resolve();
  await expect.poll(() => view.get()?.lines.map((one) => one.id)).toEqual(["5"]);
  expect(view.get()?.busy).toBe(true);

  // shut inside that wait: the wait ends with no read, and the view is not busy
  expect(await live.run(closeSubagent)).toEqual({ kind: "closed" });
  clock.advance(300);
  await expect.poll(() => view.get()?.busy).toBe(false);
  expect(reads("s1")).toBe(2);

  // opened again: a new read
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 1,
  });
  expect(reads("s1")).toBe(3);
  expect(view.get()).toMatchObject({ state: "read", busy: false });
  await end();
});

test("a word that comes while a read fails is not lost: the tail is read once more", async () => {
  const { fake, live, reads, raw, later, end } = await panelSide();
  const view = live.resolve(subagentViews.of({ agent: "a1", id: "s1" }));
  expect(await live.run(openSubagent, { input: { agent: "a1", id: "s1" } })).toEqual({
    kind: "opened",
    count: 2,
  });

  // the next read fails once the test lets it go; a word comes while it is out
  const gate = Promise.withResolvers<void>();
  const answer = fake.timelines.s1;
  if (!answer) throw new Error("no timeline for s1");
  fake.timelines.s1 = async () => {
    fake.timelines.s1 = answer;
    await gate.promise;
    throw new Error("daemon busy");
  };
  fake.tails.s1 = [{ seq: 7, timestamp: "t7", item: { type: "assistant_message", text: "Later" } }];
  raw("s1", 6);
  await expect.poll(() => reads("s1")).toBe(2);
  raw("s1", 7);
  gate.resolve();

  await later("s1", 3);
  await expect.poll(() => view.get()?.lines.map((one) => one.id)).toEqual(["7"]);
  expect(view.get()).toMatchObject({ state: "read", error: "", busy: false });
  await end();
});
