import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import type { Agent } from "@/paseo/contract";
import { leadOf } from "@/paseo/lead-of";

// The one picker of a mission's lead (bugee xr2 item 4): one, none, many, unknown.

const agent = (
  id: string,
  status: string,
  updatedAt = "2026-12-12T10:00:00Z",
  slug = "app",
): Agent => ({
  id,
  title: "m: mission/" + slug,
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
  createdAt: "2026-12-12T10:00:00Z",
  updatedAt,
  attention: false,
  labels: { role: "lead", project: "mission", mission: slug },
  asks: [],
  terminal: null,
});

const far = (one: Agent, stale = false) => ({ agent: one, server: "srv_b", host: "b", stale });

test("an old closed lead here never takes the page from the running one on a host", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const pick = scope.resolve(leadOf);
  const base = { project: "mission", slug: "app", reach: "on" as const };

  const moved = pick.of({
    ...base,
    agents: [agent("old", "closed")],
    far: [far(agent("new", "running"))],
  });
  expect(moved.kind === "one" && [moved.lead.agent.id, moved.lead.server]).toEqual([
    "new",
    "srv_b",
  ]);

  // two that are not closed: many, never the first one found
  const two = pick.of({ ...base, agents: [agent("a", "idle")], far: [far(agent("b", "running"))] });
  expect(two.kind === "many" && two.leads.map((one) => one.agent.id)).toEqual(["a", "b"]);

  // none open: the newest closed (a lead that sleeps); another mission's lead is not this one
  const ended = pick.of({
    ...base,
    agents: [
      agent("x", "closed", "2026-12-12T10:00:00Z"),
      agent("y", "closed", "2026-12-13T10:00:00Z"),
      agent("z", "running", "2026-12-14T10:00:00Z", "other"),
    ],
    far: [],
  });
  expect(ended.kind === "one" && ended.lead.agent.id).toBe("y");
  expect(pick.of({ ...base, agents: [], far: [] })).toEqual({ kind: "none" });

  // the home daemon not read yet or out of reach, and no host shows one: not known
  expect(pick.of({ ...base, reach: "out", agents: [], far: [] })).toEqual({ kind: "unknown" });
  expect(pick.of({ ...base, reach: "unknown", agents: [], far: [] })).toEqual({ kind: "unknown" });

  // a host out of reach keeps its last row: still the lead, marked stale
  const stale = pick.of({
    ...base,
    reach: "out",
    agents: [],
    far: [far(agent("s", "running"), true)],
  });
  expect(stale.kind === "one" && stale.lead.stale).toBe(true);

  // a lead that comes to wait in a terminal is a new pick for a screen, though its status and time stay
  const calm = pick.of({ ...base, agents: [agent("t", "idle")], far: [] });
  const waits = pick.of({
    ...base,
    agents: [{ ...agent("t", "idle"), terminal: { id: "t1", workspace: "w1", name: "lead" } }],
    far: [],
  });
  expect(pick.same(calm, calm)).toBe(true);
  expect(pick.same(calm, waits)).toBe(false);
  const next = pick.of({
    ...base,
    agents: [{ ...agent("t", "idle"), terminal: { id: "t2", workspace: "w1", name: "next" } }],
    far: [],
  });
  expect(pick.same(waits, next)).toBe(false);
  expect(pick.said(next).terminal).toBe("t2");

  // a retire's lead (retiring) shows over none and over an older closed one; never over an open lead or many
  const none = pick.of({ ...base, agents: [], far: [] });
  expect(pick.heldOver(none, "far-1")).toBe(true);
  expect(pick.heldOver(none, "")).toBe(false);
  expect(
    pick.heldOver(pick.of({ ...base, agents: [agent("old", "closed")], far: [] }), "far-1"),
  ).toBe(true);
  expect(pick.heldOver(calm, "far-1")).toBe(false);
  expect(pick.heldOver(two, "far-1")).toBe(false);
  await scope.close();
});

test("a mission whose ledger names a host: its lead is not known while that host's leads are not, never none", async () => {
  // bugee xr2 item 8: after a restart, or with its host off, a far mission read "No lead" and offered Start
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const pick = scope.resolve(leadOf);
  const base = {
    project: "mission",
    slug: "app",
    reach: "on" as const,
    agents: [],
    far: [],
    host: "b",
  };

  // each host by its name as mission start --host takes it (joinHosts), with its server id
  const b = (reach: "unread" | "on" | "out") => ({ b: { server: "srv_b", listed: true, reach } });
  expect(pick.of(base)).toEqual({ kind: "unknown" });
  expect(pick.of({ ...base, hosts: {} })).toEqual({ kind: "unknown" });
  expect(pick.of({ ...base, hosts: b("unread") })).toEqual({ kind: "unknown" });
  const c = { server: "srv-c", listed: true, reach: "on" as const };
  expect(pick.of({ ...base, hosts: { ...b("out"), c } })).toEqual({ kind: "unknown" });
  expect(pick.of({ ...base, hosts: b("on") })).toEqual({ kind: "none" });
  // named by its server id: the same host
  expect(pick.of({ ...base, host: "srv_b", hosts: b("on") })).toEqual({ kind: "none" });
  // a name first, as findHost: a host whose server id is another's name never stands in for it
  expect(
    pick.of({
      ...base,
      host: "srv-x",
      hosts: {
        ...b("out"),
        "srv-x": { server: "srv-y", listed: true, reach: "out" },
        x: { server: "srv-x", listed: true, reach: "on" },
      },
    }),
  ).toEqual({
    kind: "unknown",
  });
  // the lead its host showed last is still the lead
  expect(pick.of({ ...base, hosts: b("out"), far: [far(agent("s", "running"), true)] }).kind).toBe(
    "one",
  );
  // its host renamed: a new pick for a screen, so the foot says the new name
  const renamed = pick.of({ ...base, far: [{ ...far(agent("r", "running")), host: "b2" }] });
  expect(pick.same(pick.of({ ...base, far: [far(agent("r", "running"))] }), renamed)).toBe(false);
  // an old closed lead here, from before the move, is not its lead while its host is not read
  const old = { ...base, agents: [agent("old", "closed")], far: [] };
  expect(pick.of({ ...old, hosts: b("out") })).toEqual({ kind: "unknown" });
  expect(pick.of({ ...old, host: null, hosts: b("on") })).toEqual({ kind: "unknown" });
  // its host read: the old one sleeps, still its lead; a closed one its host showed last stands either way
  expect(pick.of({ ...old, hosts: b("on") }).kind).toBe("one");
  const sleeps = pick.of({ ...old, hosts: b("out"), far: [far(agent("there", "closed"), true)] });
  expect(sleeps.kind === "one" && sleeps.lead.agent.id).toBe("there");
  // an open lead stands, read or not
  expect(pick.of({ ...old, agents: [agent("open", "idle")], hosts: b("out") }).kind).toBe("one");
  // its ledger not read yet: not known, though every host is read
  expect(pick.of({ ...base, host: null, hosts: b("on") })).toEqual({ kind: "unknown" });
  // no host named: none, as before
  expect(pick.of({ ...base, host: undefined, hosts: {} })).toEqual({ kind: "none" });
  await scope.close();
});

test("the same agent here and as a far row (a linked host that is the daemon beside home): one lead, the here row, not many", async () => {
  // live 12-22 02:09: Mission's own daemon links host smith, the daemon the server also lists here, so each smith lead
  // came twice and its page said "2 leads run (here, smith)" and refused send, start and retire
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  const pick = scope.resolve(leadOf);
  const lead = agent("a1", "idle");

  const base = { project: "mission", slug: "app", agents: [lead], reach: "on" } as const;
  const both = pick.of({ ...base, far: [far(lead)] });
  expect(both.kind).toBe("one");
  expect(pick.farOf(both)).toBeUndefined();
  expect(pick.homeOf(both)?.id).toBe("a1");

  // a far row of another agent still counts: two open leads are many
  const other = agent("a2", "running");
  const two = pick.of({ ...base, far: [far(lead), far(other)] });
  expect(two.kind).toBe("many");

  // one watch says closed, the other running: the running row counts, so with another open lead it is many (codex)
  const lagging = pick.of({
    ...base,
    agents: [agent("a1", "closed")],
    far: [far(agent("a1", "running")), far(other)],
  });
  expect(lagging.kind).toBe("many");

  // a closed lead here and far, its ledger's host out of reach: the far row that host showed last is its lead (codex)
  const slept = agent("a3", "closed");
  const out = { b: { server: "srv_b", listed: true, reach: "out" } } as const;
  const sleeping = pick.of({
    ...base,
    agents: [slept],
    far: [far(slept, true)],
    host: "b",
    hosts: out,
  });
  expect(sleeping.kind).toBe("one");
  expect(pick.farOf(sleeping)?.agent.id).toBe("a3");
  await scope.close();
});
