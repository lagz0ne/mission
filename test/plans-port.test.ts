// The schedule words of the daemon port (server/daemon-port.ts portOn plans, setPlan, makePlan) on a made-up client
// with Paseo 0.22's shapes: the list gives summaries with no runs, so a schedule with a cap is read whole for its runs.
import { expect, test } from "bun:test";

import { portOn } from "../server/daemon-port.ts";

const summary = (id: string, maxRuns: number | null) => ({ id, name: `m: far · ${id}`, prompt: "go", status: "active", cadence: { type: "every", everyMs: 60_000 },
  target: { type: "agent", agentId: "00000000-0000-4000-8000-000000000001" }, createdAt: "", updatedAt: "", nextRunAt: null, lastRunAt: null, pausedAt: null, expiresAt: null, maxRuns });

test("plans: a capped schedule gets its runs from inspect; an open one is not read again; pause, resume and make go to Paseo", async () => {
  const asked: string[] = [];
  const c = {
    scheduleList: async () => ({ schedules: [summary("capped", 5), summary("open", null)], error: null }),
    scheduleInspect: async ({ id }: { id: string }) => { asked.push(`inspect ${id}`); return { schedule: { ...summary(id, 5), runs: [{}, {}, {}, {}] }, error: null }; },
    schedulePause: async ({ id }: { id: string }) => { asked.push(`pause ${id}`); return { schedule: summary(id, null), error: null }; },
    scheduleResume: async ({ id }: { id: string }) => { asked.push(`resume ${id}`); return { schedule: summary(id, null), error: null }; },
    scheduleCreate: async (o: unknown) => { asked.push(`create ${JSON.stringify(o)}`); return { schedule: { id: "new-1" }, error: null }; },
  };
  const p = portOn(c);
  const plans = await p.plans?.();
  expect(plans?.map((x) => [x.id, x.maxRuns, x.ran])).toEqual([["capped", 5, 4], ["open", null, 0]]);
  expect(asked).toEqual(["inspect capped"]);
  await p.setPlan?.("capped", "pause");
  await p.setPlan?.("capped", "resume");
  expect(await p.makePlan?.({ name: "m: far · x", prompt: "go", cadence: { type: "every", everyMs: 60_000 }, target: { type: "agent", agentId: "a" }, maxRuns: 1, expiresAt: null })).toBe("new-1");
  expect(asked.slice(1)).toEqual(["pause capped", "resume capped", 'create {"prompt":"go","name":"m: far · x","cadence":{"type":"every","everyMs":60000},"target":{"type":"agent","agentId":"a"},"maxRuns":1}']);
});

test("plans: a capped schedule whose inspect fails has no run count; the others are read", async () => {
  const c = {
    scheduleList: async () => ({ schedules: [summary("gone", 5), summary("open", null)], error: null }),
    scheduleInspect: async () => ({ schedule: null, error: "Schedule not found: gone" }),
  };
  const plans = await portOn(c).plans?.();
  expect(plans?.map((x) => [x.id, "ran" in x ? x.ran : "unknown"])).toEqual([["gone", "unknown"], ["open", 0]]);
});

for (const type of ["self", "agent"]) test(`retire: pause a schedule targeting ${type} only while it targets the exact lead`, async () => {
  const paused: string[] = [];
  const row = { ...summary("watch", null), target: { type, agentId: "same-id-lead" } };
  const p = portOn({
    scheduleList: async () => ({ schedules: [row], error: null }),
    scheduleInspect: async () => ({ schedule: row, error: null }),
    schedulePause: async ({ id }: { id: string }) => { paused.push(id); return { schedule: row, error: null }; },
  });
  const [listed] = await p.schedules();
  expect(listed?.agentId).toBe("same-id-lead");
  await p.pauseSchedule("watch", listed!.agentId);
  row.target.agentId = "same-id-elsewhere";
  await expect(p.pauseSchedule("watch", listed!.agentId)).rejects.toThrow();
  expect(paused).toEqual(["watch"]);
});
