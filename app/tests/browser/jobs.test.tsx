import { exits } from "@tinkered/cli/test";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { jobs, loadJobs, reads as marks, stopJob } from "@/paseo/jobs";
import { SubagentList } from "@/paseo/subagent-list";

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
function daemon(items: object[], subagents: object[] = [], listed: object[] = []) {
  const asked: string[] = [];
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
    call: async (method, args) => {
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
  return { link: fake.link, tell: fake.tell, asked, items, now };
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

async function mount(items: object[], subagents: object[] = [], listed: object[] = []) {
  const fake = daemon(items, subagents, listed);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const clock = makeTestClock({ now: Date.parse("2026-12-16T10:05:00Z") });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    // the agents a1 is listed among (whether it works) come through the app's own Paseo side
    capsules: [backend],
    presets: [preset(backend.daemon, async () => plugins)],
    clock,
  });

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <SubagentList agent="a1" />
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
  return { fake, live, clock, host, close, end };
}

/** The list's one line, once it is drawn. */
async function line(host: HTMLElement) {
  await expect.poll(() => host.querySelector("[data-subagents] summary")).not.toBeNull();
  const summary = host.querySelector("[data-subagents] summary");
  if (!(summary instanceof HTMLElement)) throw new Error("no list line");
  return summary;
}

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>("[data-job]")];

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

  const summary = await line(host);
  // the count beside the sub-agents' count
  await expect.poll(() => summary.textContent).toBe("1 sub-agent running · 3 jobs");
  await act(async () => summary.click());

  const group = host.querySelector("[aria-label=Jobs]");
  if (!(group instanceof HTMLElement)) throw new Error("no Jobs group");
  expect(group.checkVisibility()).toBe(true);
  expect(host.textContent).toContain("Jobs");
  const [dev, tail, other] = rows(host);
  if (!dev || !tail || !other) throw new Error("no job rows");
  // its kind, as an icon; a kind Paseo has no icon for is "other"
  expect([dev, tail, other].map((one) => one.dataset.kind)).toEqual(["shell", "monitor", "other"]);
  expect(dev.querySelector("svg")).not.toBeNull();
  // its words, else its command, else "Job"
  expect(dev.textContent).toContain("Dev server");
  expect(tail.textContent).toContain("tail -f app.log");
  expect(other.textContent).toContain("Job");
  // how long it has run
  expect(dev.querySelector("[data-elapsed]")?.textContent).toMatch(/^\d+[hm] \d+[ms]$/);
  // Stop only where Paseo says it can stop
  const stops = rows(host).map((one) => one.querySelector("button")?.textContent ?? "");
  expect(stops).toEqual(["Stop", "", ""]);

  const stop = dev.querySelector("button");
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
  expect(summary.textContent).toBe("1 sub-agent running · 2 jobs");

  await end();
});

test("the jobs read again every 5 s while the list shows; a stop that fails says so", async () => {
  const { fake, live, clock, host, end } = await mount(
    [item("j1", { canStop: true, stopToken: "bad" })],
    [],
    [listedAs("idle")],
  );

  // jobs alone: the list is there, with their count
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");
  await act(async () => summary.click());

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
  expect(summary.textContent).toBe("2 jobs");

  // the stop fails: the row stays, and says why
  const [first] = rows(host);
  const stop = first?.querySelector("button");
  if (!stop) throw new Error("no Stop");
  await act(async () => stop.click());
  const confirm = () =>
    [...(document.querySelector("[role=alertdialog]")?.querySelectorAll("button") ?? [])].find(
      (one) => one.textContent === "Stop",
    );
  await expect.poll(confirm).toBeDefined();
  await act(async () => confirm()?.click());
  await expect
    .poll(() => host.querySelector("[data-jobs-error]")?.textContent)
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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");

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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("2 jobs");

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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");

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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");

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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");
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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");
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
  const summary = await line(host);
  await expect.poll(() => summary.textContent).toBe("1 job");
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
