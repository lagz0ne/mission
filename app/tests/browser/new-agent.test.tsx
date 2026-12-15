import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { NewAgent } from "@/paseo/new-agent";

import { fakeLink, joined } from "./paseo-side";

// A new agent from the agents' bar, as Paseo starts one: the providers that run here, a folder (the
// ones agents use now are offered), and what to do. Started, the tab opens its chat.

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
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

const listed = {
  providers: [
    { provider: "claude", available: true },
    { provider: "codex", available: true },
    { provider: "gemini", available: false, error: "not installed" },
  ],
  fetchedAt: "t1",
  requestId: "r1",
};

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

test("a new agent starts with a provider, a folder and a prompt, and its chat opens; a failure says why", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  let down = false;
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (down) throw new Error("Paseo is down");
      return method === "listAvailableProviders" ? listed : { id: "a9" };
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
        <NewAgent />
      </ScopeProvider>,
    ),
  );

  const open = the(host, 'summary[aria-label="New agent"]', HTMLElement);
  open.click();
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect
    .poll(() => [...provider.options].map((one) => one.value))
    .toEqual(["claude", "codex"]);
  await expect
    .poll(() =>
      [...host.querySelectorAll("datalist option")].map((one) => one.getAttribute("value")),
    )
    .toEqual(["/repo"]);

  await userEvent.selectOptions(provider, "codex");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/agents/a9"]);
  expect(calls).toEqual([
    "listAvailableProviders []",
    'createAgent [{"provider":"codex","cwd":"/repo","initialPrompt":"Fix the build"}]',
  ]);

  // open again: the providers are not read again; Paseo down, the start says why
  open.click();
  open.click();
  down = true;
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => host.querySelector('[role="alert"]')?.textContent).toBe("Paseo is down");
  expect(calls.filter((one) => one.startsWith("listAvailableProviders"))).toHaveLength(1);
  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a new chat from the chats: what it is for goes on it as its label, and its chat opens there", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      return method === "listAvailableProviders" ? listed : { id: "a9" };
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
        <NewAgent place="chats" />
      </ScopeProvider>,
    ),
  );

  the(host, 'summary[aria-label="New chat"]', HTMLElement).click();
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => provider.options.length).toBe(2);
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'input[name="purpose"]', HTMLInputElement).value = "research";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Why is it slow";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/chats/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Why is it slow","labels":{"purpose":"research"}}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("providers that do not come say why", async () => {
  const fake = fakeLink([entry], false, {
    call: async () => {
      throw new Error("Paseo is down");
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
        <NewAgent />
      </ScopeProvider>,
    ),
  );

  the(host, 'summary[aria-label="New agent"]', HTMLElement).click();
  await expect.poll(() => host.querySelector('[role="alert"]')?.textContent).toBe("Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
