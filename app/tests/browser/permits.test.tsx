import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { Permits } from "@/paseo/permits";

import { fakeLink, joined } from "./paseo-side";

// The permissions an agent waits on, as its chat shows them: a tool with what it runs, a question
// with its choices, a plan with its own answers. Each answer goes to the daemon through the server.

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

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

/** The button `label` of the permission `id`. */
function press(host: HTMLElement, id: string, label: string) {
  const button = [...host.querySelectorAll(`[data-permit="${id}"] button`)].find(
    (one) => one.textContent === label,
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`no ${label} on ${id}`);
  button.click();
}

test("a permission is answered from the chat: allow, deny, a choice, a plan's own answer", async () => {
  const fake = fakeLink([entry(asks)]);
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Permits agent="a1" />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.querySelectorAll("[data-permit]").length).toBe(4);
  expect(host.querySelector('[data-permit="p1"]')?.textContent).toContain("rm -rf dist");
  // the plan: as markdown once its code loads, as plain text until then
  await expect.poll(() => host.querySelector('[data-permit="p3"]')?.textContent).toContain("Build");

  press(host, "p1", "Deny");
  const choice = host.querySelector('[data-permit="p2"] input[value="5395"]');
  if (!(choice instanceof HTMLInputElement)) throw new Error("no choice 5395");
  choice.click();
  press(host, "p2", "Answer");
  press(host, "p3", "Implement");
  await expect
    .poll(() => [...fake.permits].sort())
    .toEqual([
      'a1 p1 {"behavior":"deny"}',
      'a1 p2 {"behavior":"allow","updatedInput":{"answers":{"Which port?":"5395"}}}',
      'a1 p3 {"behavior":"allow","selectedActionId":"implement"}',
    ]);

  press(host, "gone", "Allow");
  await expect
    .poll(() => host.querySelector('[data-permit="gone"]')?.textContent)
    .toContain("Not sent: agent a1 has no permission gone");

  // answered: the daemon lists none, and the asks go
  fake.tell({ kind: "upsert", entry: entry([]) });
  await expect.poll(() => host.querySelectorAll("[data-permit]").length).toBe(0);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
