import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { bridge } from "@/paseo/bridge";

import { fakeLink, joined } from "./browser/paseo-side";

// A host added to the daemon, read through Mission's server: its workspaces and agents come as the rows show them
// (the same mapping as this daemon's own), and a host the daemon cannot reach says why.

const space = JSON.parse(
  JSON.stringify({
    id: "rw1",
    projectDisplayName: "site",
    name: "site",
    title: "Site",
    workspaceKind: "directory",
    workspaceDirectory: "/srv/site",
    projectRootPath: "/srv/site",
    status: "idle",
    labels: [],
    metadata: {},
    createdAt: "2026-12-14T08:00:00Z",
    updatedAt: "2026-12-14T09:00:00Z",
  }),
);

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "ra1",
      title: "deploy check",
      status: "running",
      provider: "claude",
      workspaceId: "rw1",
      cwd: "/srv/site",
      createdAt: "2026-12-14T08:00:00Z",
      updatedAt: "2026-12-14T08:00:00Z",
      requiresAttention: false,
      labels: {},
      pendingPermissions: [],
    },
    project: { projectName: "site" },
  }),
);

test("a host's workspaces and agents come mapped as rows; a host not reached says why", async () => {
  const asked: string[] = [];
  const fake = fakeLink([], false, {
    host: async (server) => {
      asked.push(server);
      if (server !== "srv-b") throw new Error(`Host ${server} is offline`);

      return { spaces: [space], entries: [entry] };
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [],
  });

  const read = await live.run(bridge.api["host.read"], { input: { server: "srv-b" } });
  expect(read.kind).toBe("read");
  if (read.kind !== "read") throw new Error(read.error);

  expect(read.workspaces.map((one) => [one.id, one.name, one.dir, one.project])).toEqual([
    ["rw1", "Site", "/srv/site", "site"],
  ]);
  expect(read.agents.map((one) => [one.id, one.title, one.status, one.workspaceId])).toEqual([
    ["ra1", "deploy check", "running", "rw1"],
  ]);

  expect(await live.run(bridge.api["host.read"], { input: { server: "srv-x" } })).toEqual({
    kind: "failed",
    error: "Host srv-x is offline",
  });
  expect(asked).toEqual(["srv-b", "srv-x"]);
  await live.close();
});
