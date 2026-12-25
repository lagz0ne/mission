import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { Agent } from "@/paseo/contract";
import { doerOf } from "@/paseo/doer-of";

// The one picker of a mission's doer (pair.4): as the CLI picks it (server/core/pair.ts doerOf), the newest by its start.

const agent = (
  id: string,
  status: string,
  createdAt: string,
  role = "doer",
  slug = "app",
): Agent => ({
  id,
  title: "doer: mission/" + slug,
  status,
  provider: "claude",
  project: "mission",
  workspaceId: "w1",
  cwd: "/repo",
  model: null,
  mode: "plan",
  modes: [],
  thinking: null,
  features: [],
  createdAt,
  updatedAt: createdAt,
  attention: false,
  labels: { role, project: "mission", mission: slug },
  asks: [],
  terminal: null,
});

const base = { project: "mission", slug: "app", reach: "on" as const };

test("the newest doer by its start, in time and not as text, closed or not, as the CLI picks it", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const pick = scope.resolve(doerOf);

  // 12:00+01:00 is 11:00Z: older than 11:30Z, though its text sorts after it
  const two = pick.of({
    ...base,
    agents: [
      agent("old", "running", "2026-12-11T12:00:00+01:00"),
      agent("new", "idle", "2026-12-11T11:30:00Z"),
    ],
  });
  expect(pick.agentOf(two)?.id).toBe("new");
  expect(pick.said(two)).toBe("idle");

  // a newer doer that is closed took over: the older one open is not the doer
  const closed = pick.of({
    ...base,
    agents: [
      agent("old", "running", "2026-12-11T10:00:00Z"),
      agent("new", "closed", "2026-12-11T11:00:00Z"),
    ],
  });
  expect(pick.agentOf(closed)?.id).toBe("new");

  // a lead, another mission's doer: no doer of this one
  const none = pick.of({
    ...base,
    agents: [
      agent("lead", "running", "2026-12-11T10:00:00Z", "lead"),
      agent("other", "running", "2026-12-11T10:00:00Z", "doer", "web"),
    ],
  });
  expect(none).toEqual({ kind: "none" });
  expect(pick.said(none)).toBe("");
  expect(pick.agentOf(none)).toBeUndefined();

  // none while the daemon is not read: not known
  expect(pick.of({ ...base, reach: "unknown", agents: [] })).toEqual({ kind: "unknown" });

  // the same pick for a screen: by id, change time and status
  expect(
    pick.same(two, pick.of({ ...base, agents: [agent("new", "idle", "2026-12-11T11:30:00Z")] })),
  ).toBe(true);
  expect(pick.same(two, closed)).toBe(false);
  expect(pick.same(none, pick.of({ ...base, agents: [] }))).toBe(true);
  await scope.close();
});

const far = (one: Agent, stale = false) => ({ agent: one, server: "srv_b", host: "b", stale });

test("a far mission's doer (its host linked, as farMirror keeps it) is its doer as one here is; the same agent here and far counts once, the here row", async () => {
  // the human, 12-22 04:2x: design-from-app runs its lead and doer on a linked host; mission status saw the doer, the
  // app none, as doerOf read this box's agents only
  const scope = await createScope({ capsules: [] }).ready;
  const pick = scope.resolve(doerOf);

  const there = pick.of({ ...base, agents: [], far: [far(agent("d1", "running", "2026-12-11T10:00:00Z"))] });
  expect(pick.agentOf(there)?.id).toBe("d1");
  expect(pick.said(there)).toBe("running");
  expect(there.kind === "one" && there.server).toBe("srv_b");

  // a linked host that is the daemon beside home lists the same agents here and far: one doer, the here row
  const both = agent("d2", "idle", "2026-12-11T11:00:00Z");
  const twice = pick.of({ ...base, agents: [both], far: [far(both)] });
  expect(twice.kind === "one" && twice.server).toBe("");

  // the newest by its start, here or far
  const newer = pick.of({ ...base, agents: [both], far: [far(agent("d3", "running", "2026-12-11T12:00:00Z"))] });
  expect(pick.agentOf(newer)?.id).toBe("d3");

  // its host out of reach: the row is the last seen; the mission's row says no doer it is not sure of
  const stale = pick.of({ ...base, reach: "unknown", agents: [], far: [far(agent("d4", "running", "2026-12-11T10:00:00Z"), true)] });
  expect(pick.agentOf(stale)?.id).toBe("d4");
  expect(pick.said(stale)).toBe("");

  // a newer row whose host is out of reach does not win over one in reach (a mission moved home)
  const moved = pick.of({ ...base, agents: [both], far: [far(agent("d5", "running", "2026-12-11T13:00:00Z"), true)] });
  expect(pick.agentOf(moved)?.id).toBe("d2");

  // another mission's doer, or a lead, far: no doer of this one
  const none = pick.of({
    ...base,
    agents: [],
    far: [far(agent("l1", "running", "2026-12-11T10:00:00Z", "lead")), far(agent("w1", "running", "2026-12-11T10:00:00Z", "doer", "web"))],
  });
  expect(none).toEqual({ kind: "none" });
  await scope.close();
});

test("a doer at rest is still the doer, as the command line's liveDoers counts it (doer-rest): only archived is none", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const pick = scope.resolve(doerOf);
  const resting = [agent("new", "closed", "2026-12-11T11:00:00Z")];

  // Paseo lists no archived agent: a closed one is at rest, there to set, end or wake
  expect(pick.agentOf(pick.of({ ...base, agents: resting }))?.id).toBe("new");
  expect(pick.of({ ...base, agents: [] })).toEqual({ kind: "none" });
  await scope.close();
});

test("chat slots follow creation time then id, independent of reach, status and the admin default", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const pick = scope.resolve(doerOf);
  const closed = agent("eb9d32da", "closed", "2026-12-22T02:00:00Z");
  const gym = agent("gym", "running", "2026-12-23T14:03:45Z");
  const tools = agent("tools", "idle", "2026-12-23T15:03:45+01:00");
  const input = { ...base, agents: [tools, gym], far: [far(gym), far(closed, true)] };
  const all = pick.list(input);

  expect(all.map(({ slot, agent, server }) => [slot, agent.id, server])).toEqual([
    [1, "eb9d32da", "srv_b"],
    [2, "gym", ""],
    [3, "tools", ""],
  ]);
  expect(all[0]?.stale).toBe(true);
  expect(pick.agentOf(pick.of(input))?.id).toBe("tools");
  expect(
    pick.list({ ...input, agents: [{ ...gym, status: "closed" }, tools] }).map((x) => x.agent.id),
  ).toEqual(["eb9d32da", "gym", "tools"]);
  await scope.close();
});

test("a doer that moved to a linked host is the one there: its closed copy here is not its chat", async () => {
  const scope = await createScope({ capsules: [] }).ready;
  const roster = scope.resolve(doerOf);
  const at = "2026-12-11T10:00:00Z";
  const far = (status: string, updatedAt = at) => [
    { agent: { ...agent("d1", status, at), updatedAt }, server: "srv-a", host: "a", stale: false },
  ];
  const servers = (here: string, there: ReturnType<typeof far>) =>
    roster.list({ ...base, agents: [agent("d1", here, at)], far: there }).map((one) => one.server);

  expect(servers("closed", far("idle"))).toEqual(["srv-a"]);
  expect(servers("closed", far("closed", "2026-12-11T11:00:00Z"))).toEqual(["srv-a"]);
  // the same agent listed twice: the one here
  expect(servers("closed", far("closed"))).toEqual([""]);
  expect(servers("idle", far("running", "2026-12-11T11:00:00Z"))).toEqual([""]);
  await scope.close();
});
