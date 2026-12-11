import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { AgentMenu } from "@/paseo/agent-menu";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// The agent's menu on its chat: a new name, and archive, through Paseo's own calls. Archived, the
// tab goes back to the agents.

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "Old name",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: {},
      pendingPermissions: [],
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

/** The element `selector` finds in `host`, of type `kind`. */
function the<T extends Element>(host: Element, selector: string, kind: new () => T): T {
  const found = host.querySelector(selector);
  if (!(found instanceof kind)) throw new Error(`no ${selector}`);
  return found;
}

/** The button `label` in `host`. */
function button(host: Element, label: string) {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
  if (!found) throw new Error(`no ${label}`);
  return found;
}

test("an agent is renamed and archived from its menu; archived, the tab goes to the agents; a failure says why", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  let down = false;
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      if (down) throw new Error("Paseo is down");
      calls.push(`${method} ${JSON.stringify(args)}`);
      return method === "archiveAgent" ? { archivedAt: "t" } : undefined;
    },
  });
  const backend = paseo({ store: localStorage, go: (href) => went.push(href) });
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
        <AgentMenu agent="a1" />
      </ScopeProvider>,
    ),
  );

  the(host, 'summary[aria-label="Agent"]', HTMLElement).click();
  const name = the(host, 'input[name="name"]', HTMLInputElement);
  await expect.poll(() => name.value).toBe("Old name");
  name.value = "New name";
  button(host, "Rename").click();
  button(host, "Archive").click();
  await expect
    .poll(() => calls)
    .toEqual(['updateAgent ["a1",{"name":"New name"}]', 'archiveAgent ["a1"]']);
  await expect.poll(() => went).toEqual(["/agents"]);

  down = true;
  the(host, 'input[name="name"]', HTMLInputElement).value = "Third name";
  button(host, "Rename").click();
  button(host, "Archive").click();
  await expect.poll(() => host.querySelectorAll('[role="alert"]').length).toBe(2);
  expect(host.textContent).toContain("Paseo is down");
  expect(went).toEqual(["/agents"]);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
