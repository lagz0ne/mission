import { exits } from "@tinkered/cli/test";
import { makeTestClock } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { jobs, loadJobs, stopJob } from "@/paseo/jobs";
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

/** A daemon whose agent a1 has these jobs and the sub-agents given; `asked` keeps each call; a stop of "bad" fails. */
function daemon(items: object[], subagents: object[] = []) {
  const asked: string[] = [];
  const answers: Record<string, (args: readonly unknown[]) => unknown> = {
    listProviderSubagents: (args) => ({ parentAgentId: args[0], subagents, error: null }),
    // a2 answers in a shape Mission does not read; a3 is out of reach
    listAgentBackgroundWork: (args) => {
      if (args[0] === "a3") throw new Error("Paseo is down");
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
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      asked.push(`${method} ${JSON.stringify(args)}`);
      const answer = answers[method];
      if (!answer) throw new Error(`no ${method} here`);
      return JSON.parse(JSON.stringify(answer(args) ?? null));
    },
    observe: (_method, _args, listener) => {
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => undefined;
    },
  });
  return { link: fake.link, asked, items };
}

async function mount(items: object[], subagents: object[] = []) {
  const fake = daemon(items, subagents);
  const clock = makeTestClock({ now: Date.parse("2026-12-16T10:05:00Z") });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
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
  const end = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { fake, live, clock, host, end };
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
  const { fake, live, clock, host, end } = await mount([
    item("j1", { canStop: true, stopToken: "bad" }),
  ]);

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
