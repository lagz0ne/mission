import { exits } from "@tinkered/cli/test";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Told } from "@/paseo/bridge.server";
import type { Daemon } from "@/paseo/daemon";
import { chatOnHost, chatPlaces } from "@/paseo/far-homes";
import { homes } from "@/paseo/homes";
import { jobs, loadJobs, reads as marks, stopJob } from "@/paseo/jobs";
import { Working } from "@/paseo/working";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// An agent's jobs in the background, as Paseo's app lists them (listAgentBackgroundWork): beside the sub-agents, in
// the same list over the composer. Each shows its kind, its words, how long it has run, and Stop where it can stop;
// Stop asks first. The list reads again every 5 s while it shows.

const item = (id: string, more: object = {}) => ({
  id,
  kind: "shell",
  description: `Job ${id}`,
  command: `run ${id}`,
  startedAt: "2026-12-16T10:00:00Z",
  ...more,
});

/**
 * A daemon whose agent a1 has these jobs and the sub-agents given; `asked` keeps each call; a stop of "bad" fails.
 * `now.down`: a1's list fails, as when Paseo is down; `now.held`: a1's list is read at once, its answer sent when it
 * settles, as over a slow link.
 */
function daemon(items: object[], subagents: object[] = [], listed: object[] = [], far?: object) {
  const asked: string[] = [];
  const servers: (string | undefined)[] = [];
  const stops: (string | undefined)[] = [];
  const watchers = new Set<(told: Told) => void>();

  const now: { down: boolean; held: Promise<void> | null } = { down: false, held: null };
  const answers: Record<string, (args: readonly unknown[]) => unknown> = {
    listProviderSubagents: (args) => ({ parentAgentId: args[0], subagents, error: null }),
    // a2 answers in a shape Mission does not read; a3 is out of reach
    listAgentBackgroundWork: (args) => {
      if (args[0] === "a3" || (args[0] === "a1" && now.down)) throw new Error("Paseo is down");
      return args[0] === "a1" ? items : { items: "no" };
    },
    stopAgentBackgroundWork: ([, one]) => {
      const token =
        typeof one === "object" && one !== null && "stopToken" in one ? one.stopToken : "";
      if (token === "bad") throw new Error("the job would not stop");

      items.splice(
        items.findIndex((each) => "stopToken" in each && each.stopToken === token),
        1,
      );
      return null;
    },
  };
  const fake = fakeLink(JSON.parse(JSON.stringify(listed)), false, {
    hosts: async () => ({
      self: { label: "home" },
      hosts: far
        ? [
            {
              serverId: "srv-far",
              label: "far",
              targetDescription: "ssh://far",
              status: "online",
              enabled: true,
            },
          ]
        : [],
    }),
    watchHost: (_server, listener) => {
      watchers.add(listener);
      const first = setTimeout(
        () => listener({ kind: "all", entries: JSON.parse(JSON.stringify([far])) }),
        0,
      );
      return () => {
        clearTimeout(first);
        watchers.delete(listener);
      };
    },
    call: async (method, args, server) => {
      if (method === "listAgentBackgroundWork") servers.push(server);
      if (method === "stopAgentBackgroundWork") stops.push(server);
      asked.push(`${method} ${JSON.stringify(args)}`);
      const answer = answers[method];
      if (!answer) throw new Error(`no ${method} here`);

      const value: unknown = JSON.parse(JSON.stringify(answer(args) ?? null));
      const held = method === "listAgentBackgroundWork" && args[0] === "a1" ? now.held : null;
      if (held) await held;
      return value;
    },
    observe: (_method, _args, listener) => {
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => undefined;
    },
  });
  return { link: fake.link, tell: fake.tell, asked, items, now, servers, watchers, stops };
}

/** A daemon with no plugins. */
const plugins: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** Agent a1 as the daemon lists it: `running` (its jobs are read every 5 s while it works) or idle; no count of jobs. */
const listedAs = (status: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "a1",
        status,
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-16T10:00:00Z",
        updatedAt: "2026-12-16T10:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

const working = listedAs("running");

async function mount(
  items: object[],
  subagents: object[] = [],
  listed: object[] = [],
  failWait = false,
  far?: object,
) {
  const fake = daemon(items, subagents, listed, far);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const clock = makeTestClock({ now: Date.parse("2026-12-16T10:05:00Z") });
  const naps: (string | undefined)[] = [];
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    // the agents a1 is listed among (whether it works) come through the app's own Paseo side
    capsules: [backend],
    presets: [preset(backend.daemon, async () => plugins)],
    clock: failWait
      ? {
          ...clock,
          sleep: async () => {
            throw new Error("clock failed");
          },
        }
      : clock,
    observe: {
      export: (span) => {
        if (span.name === "paseo.jobs.nap") naps.push(span.status);
      },
    },
  });

  // home lists the id too: the page on screen is the far one's
  if (far && listed.length) live.resolve(chatPlaces).of([{ agent: "a1", server: "srv-far" }])(null);
  if (far) await expect.poll(() => live.controller(homes).get().a1).toBe("srv-far");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Working agent="a1" since={null} />
      </ScopeProvider>,
    ),
  );
  // the list closes: the user leaves the agent; the scope stays
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  const end = async () => {
    await close();
    await live.close();
  };
  return { fake, live, clock, host, close, end, naps };
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("[data-job]")];

const detail = (id: string) => document.querySelector(`[data-job-detail="${id}"]`);
const stopButton = (id: string) => detail(id)?.querySelector("button");

test("an agent's jobs show beside its sub-agents: kind, words, time, and Stop that asks first", async () => {
  const { fake, host, end } = await mount(
    [
      item("j1", { description: "Dev server", canStop: true, stopToken: "t1" }),
      item("j2", { kind: "monitor", description: null, command: "tail -f app.log" }),
      item("j3", { kind: "agent_task", description: null, command: undefined }),
    ],
    [
      {
        id: "s1",
        parentAgentId: "a1",
        parentSubagentId: null,
        provider: "claude",
        title: "Config hunt",
        description: null,
        status: "running",
        createdAt: "2026-12-16T10:00:00Z",
        updatedAt: "2026-12-16T10:00:00Z",
        toolCallId: "toolu_s1",
      },
    ],
  );

  await expect.poll(() => rows(host)).toHaveLength(3);
  expect(host.querySelector("[data-entry=s1]")?.textContent).toContain("Config hunt");
  const [dev, tail, other] = rows(host);
  if (!dev || !tail || !other) throw new Error("no job chips");
  expect([dev, tail, other].map((one) => one.dataset.kind)).toEqual(["shell", "monitor", "other"]);
  expect(dev.querySelector("svg")).not.toBeNull();
  expect(dev.textContent).toContain("Dev server");
  expect(dev.querySelector("[data-elapsed]")?.textContent).toMatch(/^\d+[hm] \d+[ms]$/);

  expect(tail.textContent).toContain("Monitor");
  expect(other.textContent).toContain("Background task");
  expect(host.innerHTML).not.toContain("tail -f app.log");
  expect(host.innerHTML).not.toContain("run j1");
  await act(async () => tail.click());

  await expect.poll(() => detail("j2")?.textContent).toContain("tail -f app.log");
  expect(stopButton("j2")).toBeNull();

  await act(async () => tail.click());
  await act(async () => other.click());
  await expect.poll(() => detail("j3")).not.toBeNull();
  expect(stopButton("j3")).toBeNull();
  await act(async () => other.click());
  await act(async () => dev.click());
  await expect.poll(() => detail("j1")?.textContent).toContain("run j1");

  const stop = stopButton("j1");
  if (!stop) throw new Error("no Stop");
  // it asks first: Keep leaves it running
  await act(async () => stop.click());
  const dialog = () => document.querySelector("[role=alertdialog]");
  await expect.poll(() => dialog()?.textContent).toContain("Dev server");
  const button = (name: string) =>
    [...(dialog()?.querySelectorAll("button") ?? [])].find((one) => one.textContent === name);
  await act(async () => button("Keep")?.click());
  await expect.poll(dialog).toBeNull();
  expect(fake.asked.filter((one) => one.startsWith("stopAgentBackgroundWork"))).toEqual([]);

  // Stop, then Stop again: Paseo stops it, and the list reads again
  await act(async () => stop.click());
  await expect.poll(() => button("Stop")).toBeDefined();
  await act(async () => button("Stop")?.click());
  await expect
    .poll(() => fake.asked.filter((one) => one.startsWith("stopAgentBackgroundWork")))
    .toEqual([
      'stopAgentBackgroundWork ["a1",{"id":"j1","kind":"shell","description":"Dev server","command":"run j1","startedAt":"2026-12-16T10:00:00Z","canStop":true,"stopToken":"t1"}]',
    ]);
  await expect.poll(() => rows(host).length).toBe(2);
  expect(host.querySelector("[data-entry=s1]")).not.toBeNull();

  await end();
});

test("the jobs read again every 5 s while the list shows; a stop that fails says so", async () => {
  const { fake, live, clock, host, end } = await mount(
    [item("j1", { canStop: true, stopToken: "bad" })],
    [],
    [listedAs("idle")],
  );

  // The running task opens its own stop confirmation.
  await expect.poll(() => rows(host)).toHaveLength(1);
  await act(async () => rows(host)[0]?.click());

  // a job comes: the next read, 5 s on, shows it
  fake.items.push(item("j2"));
  await act(async () => clock.advance(4_000));
  expect(rows(host)).toHaveLength(1);
  await expect
    .poll(async () => {
      await act(async () => clock.advance(1_000));
      return rows(host).length;
    })
    .toBe(2);
  expect(rows(host)[1]?.textContent).toContain("Job j2");

  // the stop fails: the row stays, and says why
  const stop = document.querySelector<HTMLButtonElement>("[data-job-detail=j1] button");
  if (!stop) throw new Error("no Stop");
  await act(async () => stop.click());
  const confirm = () =>
    [...(document.querySelector("[role=alertdialog]")?.querySelectorAll("button") ?? [])].find(
      (one) => one.textContent === "Stop",
    );
  await expect.poll(confirm).toBeDefined();
  await act(async () => confirm()?.click());
  await expect
    .poll(() => document.querySelector("[data-jobs-error]")?.textContent)
    .toContain("the job would not stop");
  expect(rows(host)).toHaveLength(2);

  // one that cannot stop, or is gone, is not asked
  const out = await live.run(stopJob, { input: { agent: "a1", id: "j2" } });
  expect(out).toEqual({ kind: "unstoppable" });
  const gone = await live.run(stopJob, { input: { agent: "a1", id: "nope" } });
  expect(gone).toEqual({ kind: "unstoppable" });

  // a list in a shape Mission does not read keeps what it has
  const odd = await live.run(loadJobs, { input: { agent: "a2" } });
  expect(odd).toEqual({
    kind: "failed",
    error: "Paseo listed jobs in a shape Mission does not read",
  });
  // a daemon that fails: its error, and the jobs kept stay
  const lost = await live.run(loadJobs, { input: { agent: "a3" } });
  expect(lost.kind).toBe("failed");
  fake.items.length = 0;
  expect(live.resolve(jobs.where({ agent: "a1" })).get()).toHaveLength(2);
  const read = await live.run(loadJobs, { input: { agent: "a1" } });
  expect(read).toEqual({ kind: "read", count: 0 });
  expect(live.resolve(jobs.where({ agent: "a1" })).get()).toHaveLength(0);

  await end();
});

test("a list that fails shows no job as current; the reads come slower while they fail, at 5 s again once one is read", async () => {
  const { fake, clock, host, end } = await mount([item("j1")], [], [working]);
  await expect.poll(() => rows(host)).toHaveLength(1);

  const reads = () => fake.asked.filter((one) => one.startsWith("listAgentBackgroundWork")).length;
  // the clock a second at a time; the second of each read
  const times: number[] = [];
  const pass = async (seconds: number) => {
    for (let at = 0; at < seconds; at++) {
      const was = reads();
      await act(async () => clock.advance(1_000));
      await new Promise((done) => setTimeout(done, 30));
      if (reads() > was) times.push(clock.currentTimeMillis() / 1_000);
    }
  };

  // while the agent works: a read each 5 s
  await pass(10);
  expect(times.slice(-2).map((one, at, all) => one - (all[at - 1] ?? one))).toEqual([0, 5]);

  // Paseo goes down: the next read fails, and the job it listed is not shown as if it ran now
  fake.now.down = true;
  times.length = 0;
  await pass(5);
  expect(times).toHaveLength(1);
  await expect.poll(() => rows(host).length).toBe(0);

  // while it fails, each wait is twice the last: 10 s, then 20 s
  await pass(30);
  expect(times.map((one) => one - (times[0] ?? 0))).toEqual([0, 10, 30]);

  // Paseo is back: the read after the last wait shows the job, and the next comes 5 s on
  fake.now.down = false;
  times.length = 0;
  await pass(60);
  expect(times.map((one) => one - (times[0] ?? 0)).slice(0, 3)).toEqual([0, 5, 10]);
  await expect.poll(() => rows(host).length).toBe(1);

  await end();
});

test("a slow read that lands after a newer one (Stop's) is dropped: the stopped job does not come back", async () => {
  const { fake, live, host, end } = await mount([
    item("j1", { canStop: true, stopToken: "t1" }),
    item("j2"),
  ]);
  await expect.poll(() => rows(host)).toHaveLength(2);

  // a read goes out and its answer (j1 and j2) is slow to come
  const gate: { open: () => void } = { open: () => undefined };
  fake.now.held = new Promise<void>((done) => {
    gate.open = done;
  });
  const slow = live.run(loadJobs, { input: { agent: "a1" } });
  await expect
    .poll(() => fake.asked.filter((one) => one.startsWith("listAgentBackgroundWork")).length)
    .toBe(2);
  fake.now.held = null;

  // Stop: Paseo stops j1, and the list reads again: j2 alone
  const out = await live.run(stopJob, { input: { agent: "a1", id: "j1" } });
  expect(out).toEqual({ kind: "stopped" });
  await expect.poll(() => rows(host).map((one) => one.dataset.job)).toEqual(["j2"]);

  // the slow answer lands last: it is older than Stop's read, so it is dropped
  gate.open();
  expect(await slow).toEqual({ kind: "stale" });
  expect(
    live
      .resolve(jobs.where({ agent: "a1" }))
      .get()
      .map((one) => one.id),
  ).toEqual(["j2"]);
  expect(rows(host).map((one) => one.dataset.job)).toEqual(["j2"]);

  await end();
});

test("an idle agent's list that fails once reads again until one is read: its job comes back", async () => {
  const { fake, clock, host, end } = await mount([item("j1")], [], [listedAs("idle")]);
  await expect.poll(() => rows(host)).toHaveLength(1);

  const step = async (seconds: number) => {
    for (let at = 0; at < seconds; at++) {
      await act(async () => clock.advance(1_000));
      await new Promise((done) => setTimeout(done, 30));
    }
  };

  // Paseo fails one read: the job is not shown as if it ran now
  fake.now.down = true;
  await step(5);
  await expect.poll(() => rows(host).length).toBe(0);

  // Paseo is back: the agent is idle and says no count of jobs, yet the list reads again, and the job is back
  fake.now.down = false;
  await step(20);
  await expect.poll(() => rows(host).length).toBe(1);

  await end();
});

test("a read given up at the deadline does not leave the next wait long once the list is idle: a turn shows its jobs in 5 s", async () => {
  const { fake, clock, host, end } = await mount([item("j1")], [], [listedAs("idle")]);
  await expect.poll(() => rows(host)).toHaveLength(1);

  const reads = () => fake.asked.filter((one) => one.startsWith("listAgentBackgroundWork")).length;
  // the clock a second at a time; the second of each read
  const times: number[] = [];
  const pass = async (seconds: number) => {
    for (let at = 0; at < seconds; at++) {
      const was = reads();
      await act(async () => clock.advance(1_000));
      await new Promise((done) => setTimeout(done, 30));
      if (reads() > was) times.push(clock.currentTimeMillis() / 1_000);
    }
  };

  // the job ends, and the next read is slow: the list gives it up at the deadline, 15 s on, and waits longer
  fake.items.length = 0;
  const gate: { open: () => void } = { open: () => undefined };
  fake.now.held = new Promise<void>((done) => {
    gate.open = done;
  });
  await pass(5);
  expect(times).toHaveLength(1);
  fake.now.held = null;
  await pass(15);

  // its answer comes at last: no jobs, and the idle agent is not read again
  gate.open();
  await expect.poll(() => rows(host).length).toBe(0);
  await pass(11);
  expect(times).toHaveLength(1);

  // a turn starts: its jobs are read within 5 s of the last check, not after the long wait
  fake.tell({ kind: "all", entries: [working] });
  await pass(14);
  expect(times.map((one) => one - (times[0] ?? 0)).slice(0, 2)).toEqual([0, 30]);

  await end();
});

/** The reads of a1's jobs so far, and a pass of the clock a second at a time. */
const counted = (fake: { asked: string[] }, clock: { advance: (ms: number) => void }) => {
  const reads = () => fake.asked.filter((one) => one.startsWith("listAgentBackgroundWork")).length;
  const pass = async (seconds: number) => {
    for (let at = 0; at < seconds; at++) {
      await act(async () => clock.advance(1_000));
      await new Promise((done) => setTimeout(done, 30));
    }
  };
  return { reads, pass };
};

test("an agent gone from Paseo is not read again; its failed read is kept, so it is read once when it comes back", async () => {
  const { fake, clock, host, end } = await mount([item("j1")], [], [listedAs("idle")]);
  await expect.poll(() => rows(host)).toHaveLength(1);
  const { reads, pass } = counted(fake, clock);

  // a read fails, so the list would read again with a longer wait
  fake.now.down = true;
  await pass(5);
  await expect.poll(() => rows(host).length).toBe(0);

  // the agent leaves Paseo's list: a read that can never succeed is not tried again
  fake.tell({ kind: "all", entries: [] });
  const was = reads();
  await pass(130);
  expect(reads()).toBe(was);

  // it comes back, idle, with no count of jobs (its daemon was out of reach): its failed read is kept, so it is read
  // once, and its job shows again
  fake.now.down = false;
  fake.tell({ kind: "all", entries: [listedAs("idle")] });
  await pass(5);
  expect(reads()).toBe(was + 1);
  await expect.poll(() => rows(host).length).toBe(1);

  await end();
});

test("an agent gone from Paseo longer than 10 min: its failed read is forgotten, so it is not read when it comes back", async () => {
  const { fake, clock, host, end } = await mount([], [], [listedAs("idle")]);
  const { reads, pass } = counted(fake, clock);
  await pass(1);

  // a read fails, then the agent leaves Paseo's list for 11 min
  fake.now.down = true;
  fake.tell({ kind: "all", entries: [listedAs("running")] });
  await pass(5);
  fake.tell({ kind: "all", entries: [] });
  const was = reads();
  await pass(660);
  expect(reads()).toBe(was);

  // it comes back, idle, with no jobs: its old failed read is gone, so it is not read
  fake.now.down = false;
  fake.tell({ kind: "all", entries: [listedAs("idle")] });
  await pass(70);
  expect(reads()).toBe(was);
  expect(rows(host)).toHaveLength(0);

  await end();
});

test("a read never answered counts as failed: an idle agent with no jobs is read again", async () => {
  const { fake, clock, host, end } = await mount([item("j1")], [], [working]);
  await expect.poll(() => rows(host)).toHaveLength(1);
  const { reads, pass } = counted(fake, clock);

  // the job ends: the next read shows none
  fake.items.length = 0;
  await pass(5);
  await expect.poll(() => rows(host).length).toBe(0);

  // the next read is never answered, and the agent goes idle
  const gate: { open: () => void } = { open: () => undefined };
  fake.now.held = new Promise<void>((done) => {
    gate.open = done;
  });
  const was = reads();
  await pass(5);
  expect(reads()).toBe(was + 1);
  fake.now.held = null;
  fake.tell({ kind: "all", entries: [listedAs("idle")] });

  // the list gives it up at the deadline and reads again, after a longer wait
  await pass(30);
  expect(reads()).toBeGreaterThan(was + 1);

  gate.open();
  await end();
});

test("an agent listed whose read failed: its failed mark goes when its list closes, so the marks do not grow", async () => {
  const { fake, live, clock, host, close, end } = await mount([item("j1")], [], [listedAs("idle")]);
  await expect.poll(() => rows(host)).toHaveLength(1);
  const { pass } = counted(fake, clock);

  // a read fails while Paseo lists the agent: it is marked, so the list reads it again
  fake.now.down = true;
  await pass(5);
  await expect.poll(() => rows(host).length).toBe(0);
  const read = live.resolve(marks);
  expect(read.marked("a1")).toBe(true);

  // the user closes its list: nothing reads it now, so its mark goes
  await close();
  await pass(5);
  expect(read.marked("a1")).toBe(false);

  await end();
});

test("a tab hidden while the agent was gone longer than 10 min: its failed read is forgotten when it comes back", async () => {
  const { fake, clock, host, end } = await mount([], [], [listedAs("idle")]);
  const { reads, pass } = counted(fake, clock);
  await pass(1);

  // a read fails, then the agent leaves Paseo's list, and the list sees it gone at its next check (the wait after a
  // failed read is longer)
  fake.now.down = true;
  fake.tell({ kind: "all", entries: [listedAs("running")] });
  await pass(5);
  fake.tell({ kind: "all", entries: [] });
  await pass(25);
  const was = reads();

  // the tab hides for 11 min: the list checks nothing while it hides
  let hidden = true;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  try {
    await pass(660);

    // it comes back, idle, with no jobs, and the tab shows again: its old failed read is gone, so it is not read
    fake.now.down = false;
    fake.tell({ kind: "all", entries: [listedAs("idle")] });
    hidden = false;
    await pass(70);
    expect(reads()).toBe(was);
    expect(rows(host)).toHaveLength(0);
  } finally {
    Reflect.deleteProperty(document, "hidden");
  }

  await end();
});

test("an agent back from gone with no jobs is read once: then, idle with none, it is not read again", async () => {
  const { fake, clock, host, end } = await mount([], [], [listedAs("idle")]);
  const { reads, pass } = counted(fake, clock);
  await pass(1);

  // a read fails, then the agent leaves Paseo's list for a minute
  fake.now.down = true;
  fake.tell({ kind: "all", entries: [listedAs("running")] });
  await pass(5);
  fake.tell({ kind: "all", entries: [] });
  const was = reads();
  await pass(60);
  expect(reads()).toBe(was);

  // it comes back, idle, with no jobs: its failed read is kept, so it is read once, and only once
  fake.now.down = false;
  fake.tell({ kind: "all", entries: [listedAs("idle")] });
  await pass(70);
  expect(reads()).toBe(was + 1);
  expect(rows(host)).toHaveLength(0);

  await end();
});

test("leaving a chat cancels both pending job waits without reporting a failure", async () => {
  const { host, close, live, naps } = await mount([item("j1")], [], [working]);
  try {
    await expect.poll(() => rows(host).length).toBe(1);
    await close();

    await expect.poll(() => naps.length).toBe(2);
    expect(naps).toEqual(["ok", "ok"]);
  } finally {
    await live.close();
  }
});

test("a broken clock still reports a failed job wait", async () => {
  const { end, naps } = await mount([], [], [working], true);
  try {
    await expect.poll(() => naps).toContain("failed");
  } finally {
    await end();
  }
});

for (const role of ["lead", "doer"]) {
  test(
    "a far " + role + " reads jobs on its own server and keeps stale rows when away",
    async () => {
      const far = listedAs("running");
      far.agent.labels = { project: "mission", mission: "other", role };
      const { fake, clock, host, live, close } = await mount(
        [],
        [],
        [listedAs("idle")],
        false,
        far,
      );
      const { reads, pass } = counted(fake, clock);

      const stale = () => host.querySelector("[data-work-stale]")?.textContent;
      try {
        await expect.poll(() => fake.servers).toEqual(["srv-far"]);
        fake.items.push(item("remote"));
        await pass(5);
        await expect.poll(() => rows(host)[0]?.textContent).toContain("Job remote");
        expect(fake.servers).toEqual(["srv-far", "srv-far"]);

        fake.now.down = true;
        await pass(5);
        await expect.poll(stale).toContain("Stale");
        expect(rows(host)).toHaveLength(1);

        fake.now.down = false;
        await pass(10);
        await expect.poll(stale).toBeUndefined();
        expect(rows(host)).toHaveLength(1);

        fake.tell({ kind: "all", entries: [working] });
        fake.watchers.forEach((listener) => listener({ kind: "reach", reach: "out" }));
        await expect.poll(stale).toContain("Stale");
        const before = reads();
        await pass(10);
        expect(reads()).toBe(before);
        expect(rows(host)).toHaveLength(1);
        expect(new Set(fake.servers)).toEqual(new Set(["srv-far"]));
      } finally {
        await close();
        await live.close();
      }
    },
  );
}

test("a second host with the same agent id never gets the first host's job or Stop token", async () => {
  const far = listedAs("running");
  far.agent.labels = { project: "mission", mission: "other", role: "lead" };
  const { fake, live, host, end } = await mount(
    [item("private", { canStop: true, stopToken: "first-only" })],
    [],
    [],
    false,
    far,
  );
  try {
    await expect.poll(() => rows(host)[0]?.textContent).toContain("Job private");
    expect(fake.servers).toEqual(["srv-far"]);
    fake.now.down = true;
    await act(async () => {
      live.run(chatOnHost, { input: { agent: "a1", server: "srv-other" } });
    });

    expect(live.controller(homes).get().a1).toBe("srv-other");
    const leaked = rows(host).map((row) => row.dataset.job);
    const result = await live.run(stopJob, { input: { agent: "a1", id: "private" } });

    expect({ leaked, sentTo: fake.stops, result: result.kind }).toEqual({
      leaked: [],
      sentTo: [],
      result: "unstoppable",
    });
    await expect.poll(() => fake.servers.at(-1)).toBe("srv-other");
  } finally {
    await end();
  }
});

test("an idle remote chat with no cached work shows the stale notice when its host drops", async () => {
  const far = listedAs("idle");
  far.agent.labels = { project: "mission", mission: "other", role: "doer" };
  const { fake, host, end } = await mount([], [], [], false, far);
  try {
    await expect.poll(() => fake.servers).toEqual(["srv-far"]);
    fake.watchers.forEach((listener) => listener({ kind: "reach", reach: "out" }));
    const notice = () => host.querySelector<HTMLElement>("[data-work-stale]");
    await expect.poll(() => notice()?.textContent).toContain("Stale");
    expect(notice()?.getBoundingClientRect().height).toBeGreaterThan(0);
  } finally {
    await end();
  }
});
