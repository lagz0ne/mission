import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";

import { fakeLink, joined } from "./browser/paseo-side";

// Paseo's workspaces and their labels, as Mission's server keeps them for each tab (P2: workspaces with their labels).

/** A workspace as the daemon lists it: the fields a row reads, and `more`. */
const space = (id: string, more: object = {}) =>
  JSON.parse(
    JSON.stringify({
      id,
      projectId: "p1",
      projectDisplayName: "mission",
      projectRootPath: "/repo",
      workspaceDirectory: `/repo/${id}`,
      projectKind: "git",
      workspaceKind: "directory",
      name: id,
      status: "idle",
      createdAt: "2026-12-13T08:00:00Z",
      ...more,
    }),
  );

test("the server keeps Paseo's workspaces as rows, with their git, pull request, labels and mission; and each change", async () => {
  const lead = space("w1", {
    title: "m: mission/app",
    workspaceKind: "worktree",
    status: "running",
    gitRuntime: { currentBranch: "feat", isDirty: true },
    diffStat: { additions: 5, deletions: 2 },
    githubRuntime: {
      pullRequest: { number: 7, title: "Spaces", url: "https://example.com/pr/7", state: "open" },
    },
    labels: ["ui"],
    metadata: { mission: { key: "mission/app" } },
    updatedAt: "2026-12-13T09:00:00Z",
  });
  const plain = space("w2", { branch: "main", metadata: { mission: "no key" } });
  const fake = fakeLink([], false, {}, [lead, plain]);
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });
  // reading a live cell holds its stream open, as a screen does
  const spaces = live.resolve(bridge.live.workspaces.where({}));
  const labels = live.resolve(bridge.live.labels.where({}));
  const held = [spaces.watch(() => undefined), labels.watch(() => undefined)];
  const rows = () => [...spaces.get()];
  const named = () => [...labels.get()];

  // a mission's lead's worktree, with all a row shows; a bare folder, with none of it
  await expect.poll(() => rows().length).toBe(2);
  expect(rows().find((one) => one.id === "w1")).toEqual({
    id: "w1",
    project: "mission",
    name: "m: mission/app",
    kind: "worktree",
    dir: "/repo/w1",
    status: "running",
    branch: "feat",
    dirty: true,
    additions: 5,
    deletions: 2,
    pr: { number: 7, title: "Spaces", url: "https://example.com/pr/7", state: "open" },
    labels: ["ui"],
    mission: "mission/app",
    updatedAt: "2026-12-13T09:00:00Z",
  });
  expect(rows().find((one) => one.id === "w2")).toMatchObject({
    name: "w2",
    branch: "main",
    dirty: false,
    additions: 0,
    deletions: 0,
    pr: null,
    labels: [],
    mission: null,
    updatedAt: "2026-12-13T08:00:00Z",
  });

  fake.tellSpaces({ kind: "space", entry: space("w1", { archivingAt: "2026-12-13T09:01:00Z" }) });
  await expect.poll(() => rows().find((one) => one.id === "w1")?.archiving).toBe(true);

  // a label comes, a workspace changes, then each goes
  fake.tellSpaces({ kind: "label", label: { name: "ui", color: "sky" } });
  await expect.poll(named).toEqual([{ name: "ui", color: "sky" }]);
  fake.tellSpaces({ kind: "space", entry: space("w2", { status: "attention" }) });
  await expect.poll(() => rows().find((one) => one.id === "w2")?.status).toBe("attention");
  fake.tellSpaces({ kind: "space-gone", id: "w1" });
  await expect.poll(() => rows().map((one) => one.id)).toEqual(["w2"]);
  fake.tellSpaces({ kind: "label-gone", name: "ui" });
  await expect.poll(named).toEqual([]);

  for (const stop of held) stop();
  await live.close();
});
