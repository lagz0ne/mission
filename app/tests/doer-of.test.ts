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
