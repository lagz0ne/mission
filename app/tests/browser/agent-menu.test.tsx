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

/** The menu of agent `id` drawn in a tab whose Paseo lists `rows`; `calls` gets each daemon call. */
async function menuOf(
  id: string,
  rows: Parameters<typeof fakeLink>[0],
  calls: string[],
  down: () => boolean = () => false,
) {
  const fake = fakeLink(rows, false, {
    call: async (method, args) => {
      if (down()) throw new Error("Paseo is down");
      calls.push(`${method} ${JSON.stringify(args)}`);
      return undefined;
    },
  });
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
        <AgentMenu agent={id} />
      </ScopeProvider>,
    ),
  );

  the(host, 'summary[aria-label="Agent"]', HTMLElement).click();
  return {
    host,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await live.close();
    },
  };
}

test("a chat on no mission gets what it is for from its menu, and loses it; a lead has no such box", async () => {
  const calls: string[] = [];
  const lead = JSON.parse(JSON.stringify(entry));
  lead.agent.id = "lead-1";
  lead.agent.title = "m: mission/app";
  lead.agent.labels = { role: "lead", project: "mission", mission: "app" };
  const chat = JSON.parse(JSON.stringify(entry));
  chat.agent.labels = { purpose: "notes" };
  let down = false;
  const { host, close } = await menuOf("a1", [chat, lead], calls, () => down);

  const box = () => the(host, 'input[name="purpose"]', HTMLInputElement);
  await expect.poll(() => box().value).toBe("notes");
  expect(
    [...host.querySelectorAll("datalist#chat-purposes option")].map((one) =>
      one.getAttribute("value"),
    ),
  ).toEqual(["notes"]);
  box().value = " research ";
  button(host, "Set").click();
  box().value = "";
  button(host, "Set").click();
  await expect
    .poll(() => calls)
    .toEqual([
      'updateAgent ["a1",{"labels":{"purpose":"research"}}]',
      'updateAgent ["a1",{"labels":{"purpose":""}}]',
    ]);

  // Paseo down: the purpose stays, and the menu says why
  down = true;
  box().value = "later";
  button(host, "Set").click();
  await expect.poll(() => host.querySelector('[role="alert"]')?.textContent).toBe("Paseo is down");
  await close();

  const other = await menuOf("lead-1", [chat, lead], calls);
  // the list is in (the lead's name shows) before the box is looked for: no box, as a lead is no chat
  await expect
    .poll(() => other.host.querySelector<HTMLInputElement>('input[name="name"]')?.value)
    .toBe("m: mission/app");
  expect(other.host.querySelector('input[name="purpose"]')).toBeNull();
  await other.close();
});
