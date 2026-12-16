import type { Mission } from "@/board/contract";

import { leg, mission, openMission } from "./mission-screen";

// A long run on the mission screen, for the tests and shots of the brief (ux-detail): 25 of its 34 legs done, its lead at
// work, its worktree made, a workspace with changes; and a long run on the main checkout with no lead (solo).

const legs = [
  ...Array.from({ length: 25 }, (_, at) => leg(`done-${at}`, "done")),
  leg("build", "now"),
  ...Array.from({ length: 8 }, (_, at) => leg(`next-${at}`, "next")),
];

const space = JSON.parse(
  JSON.stringify({
    id: "w1",
    projectId: "p1",
    projectDisplayName: "mission",
    projectRootPath: "/repo",
    workspaceDirectory: "/repo/m-long",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "m-long",
    title: "m: mission/long",
    status: "idle",
    branch: "m-long",
    createdAt: "2026-12-13T08:00:00Z",
    updatedAt: "2026-12-13T09:00:00Z",
    diffStat: { additions: 12, deletions: 3 },
    labels: ["ui"],
    metadata: { mission: { key: "mission/long" } },
  }),
);

const long = (slug: string, more: Partial<Mission>): Mission => ({
  ...mission(slug, legs),
  long: true,
  ...more,
});

export const openDetail = (path: string, calls?: Parameters<typeof openMission>[1]["calls"]) =>
  openMission(path, {
    calls,
    missions: [long("long", {}), long("solo", { main: true })],
    leads: { long: "running" },
    made: { long: "m-long" },
    spaces: [space],
  });
