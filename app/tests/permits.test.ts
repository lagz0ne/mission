import { exits } from "@tinkered/cli/test";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";

import { fakeLink, joined } from "./browser/paseo-side";

// A permission an agent waits on: the server mirrors it on the agent's row, and passes the human's
// answer to the daemon. Only the daemon link is fake.

const asks = [
  {
    id: "p1",
    provider: "claude",
    name: "Bash",
    kind: "tool",
    title: "Run a command",
    detail: { type: "shell", command: "rm -rf dist" },
  },
  {
    id: "p2",
    provider: "claude",
    name: "AskUserQuestion",
    kind: "question",
    input: {
      questions: [
        {
          question: "Which port?",
          header: "Port",
          options: [{ label: "5393" }, { label: "5395", description: "the built one" }],
        },
      ],
    },
  },
  {
    id: "p3",
    provider: "claude",
    name: "ExitPlanMode",
    kind: "plan",
    input: { plan: "1. Build\n2. Ship" },
    actions: [
      { id: "implement", label: "Implement", behavior: "allow", variant: "primary" },
      { id: "dismiss", label: "Keep planning", behavior: "deny" },
    ],
  },
  {
    id: "gone",
    provider: "claude",
    name: "Edit",
    kind: "tool",
    detail: { type: "edit", filePath: "/repo/a.ts" },
  },
];

/** The agent as the daemon lists it, waiting on `pending`. */
const entry = (pending: readonly object[]) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "m: mission/app",
        status: "running",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: true,
        labels: {},
        pendingPermissions: pending,
      },
      project: { projectName: "mission" },
    }),
  );

test("an agent's permissions reach the tab, and an answer goes to the daemon or says why not", async () => {
  const fake = fakeLink([entry(asks)]);
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: () => undefined,
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [backend],
  });

  const rows = live.resolve(backend.agents);
  await expect
    .poll(() => rows.get()[0]?.asks.map((one) => one.id))
    .toEqual(["p1", "p2", "p3", "gone"]);

  const permit = bridge.api["agent.permit"];
  expect(
    await live.run(permit, {
      input: { agent: "a1", request: "p1", answer: { behavior: "allow" } },
    }),
  ).toEqual({ kind: "sent" });
  expect(fake.permits).toEqual(['a1 p1 {"behavior":"allow"}']);

  expect(
    await live.run(permit, {
      input: { agent: "a1", request: "gone", answer: { behavior: "deny" } },
    }),
  ).toEqual({ kind: "failed", error: "agent a1 has no permission gone" });

  // the daemon says the agent waits on nothing: the asks leave its row
  fake.tell({ kind: "upsert", entry: entry([]) });
  await expect.poll(() => rows.get()[0]?.asks).toEqual([]);

  await live.close();
});
