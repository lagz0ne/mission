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
  const found = (
    selector.includes("New ") ? host : document.querySelector("[data-create]")
  )?.querySelector(selector);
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

  const open = the(host, 'button[aria-label="New agent"]', HTMLElement);
  await userEvent.click(open);
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect
    .poll(() => [...provider.options].map((one) => one.value))
    .toEqual(["claude", "codex"]);
  await expect
    .poll(() =>
      [...document.querySelectorAll("[data-create] datalist option")].map((one) =>
        one.getAttribute("value"),
      ),
    )
    .toEqual(["/repo"]);

  await userEvent.selectOptions(provider, "codex");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/agents/a9"]);
  // the harnesses are read too (a provider on a harness not in use leaves the list); here that read fails, and
  // every provider stays
  const harness = ["getLastServerInfoMessage []", "listHosts []"];
  expect(calls.filter((one) => harness.includes(one)).sort()).toEqual(harness);
  expect(calls.filter((one) => !harness.includes(one))).toEqual([
    "listAvailableProviders []",
    "getDaemonConfig []",
    'createAgent [{"provider":"codex","cwd":"/repo","initialPrompt":"Fix the build"}]',
  ]);

  await expect.poll(() => document.querySelector("[data-create]")).toBeNull();
  await userEvent.click(open);
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Try again";
  down = true;
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect
    .poll(() => document.querySelector('[data-create] [role="alert"]')?.textContent)
    .toBe("Paseo is down");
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
      if (method === "getDaemonConfig") {
        return {
          config: {
            agentProfiles: [
              {
                id: "mission-claude",
                provider: "claude",
                model: "chosen",
                thinkingOptionId: "high",
              },
            ],
          },
        };
      }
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

  await userEvent.click(the(host, 'button[aria-label="New chat"]', HTMLElement));
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => provider.options.length).toBe(2);
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'input[name="purpose"]', HTMLInputElement).value = "research";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Why is it slow";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/chats/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Why is it slow","labels":{"purpose":"research"},"model":"chosen","thinkingOptionId":"high"}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("with no model picked and no account default, a new chat runs on the harness's first pin", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "getDaemonConfig") {
        return {
          config: {
            // the profile's pins: the first is the harness's default model
            providers: { claude: { shownModels: ["pinned-one", "pinned-two"] } },
          },
        };
      }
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

  await userEvent.click(the(host, 'button[aria-label="New chat"]', HTMLElement));
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => provider.options.length).toBe(2);
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'input[name="purpose"]', HTMLInputElement).value = "research";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Why is it slow";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/chats/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Why is it slow","labels":{"purpose":"research"},"model":"pinned-one"}]',
  );

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

const models = {
  provider: "claude",
  models: [
    {
      provider: "claude",
      id: "m1",
      label: "Model One",
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      defaultThinkingOptionId: "high",
    },
    { provider: "claude", id: "m2", label: "Model Two" },
  ],
  fetchedAt: "t1",
  requestId: "r1",
};

/** The model picker, open over the page, or `null`. */
const picker = () => document.querySelector('[role="dialog"][aria-label="Model"]');

test("a new agent's model comes from the model picker, as in Paseo, and goes with the start", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "getDaemonConfig") {
        return {
          config: {
            agentProfiles: [
              {
                id: "mission-claude",
                provider: "claude",
                model: "chosen",
                thinkingOptionId: "high",
              },
            ],
          },
        };
      }
      if (method === "listAvailableProviders") return listed;
      if (method === "listProviderModels" && args[0] === "codex") throw new Error("Paseo is down");
      return method === "listProviderModels" ? models : { id: "a9" };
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

  await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => provider.options.length).toBe(2);
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  const model = the(host, 'button[aria-label="Model"]', HTMLButtonElement);
  expect(model.textContent).toBe("Default model");

  // the picker reads the provider's models for the folder; the model alone takes its own default thinking
  model.click();
  await expect
    .poll(() => [...(picker()?.querySelectorAll("[data-model] > button") ?? [])].length)
    .toBe(2);
  expect(calls.at(-1)).toBe('listProviderModels ["claude",{"cwd":"/repo"}]');
  const one = [...(picker()?.querySelectorAll("[data-model] > button") ?? [])].find(
    (each) => each.textContent === "Model One",
  );
  if (!(one instanceof HTMLButtonElement)) throw new Error("no Model One");
  one.click();
  await expect.poll(() => model.textContent).toBe("Model One High");

  // a model's thinking option picks both
  model.click();
  await expect.poll(() => picker()?.querySelectorAll("[data-model] > button").length).toBe(2);
  expect(
    picker()?.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label"),
  ).toBe("Model One High");
  const low = picker()?.querySelector('[role="radio"][aria-label="Model One Low"]');
  if (!(low instanceof HTMLButtonElement)) throw new Error("no Low");
  low.click();
  await expect.poll(picker).toBeNull();
  await expect.poll(() => model.textContent).toBe("Model One Low");

  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/agents/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Fix the build","model":"m1","thinkingOptionId":"low"}]',
  );

  await expect.poll(() => document.querySelector("[data-create]")).toBeNull();
  await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
  await userEvent.selectOptions(the(host, 'select[name="provider"]', HTMLSelectElement), "codex");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  const next = the(host, 'button[aria-label="Model"]', HTMLButtonElement);
  expect(next.textContent).toBe("Default model");
  next.click();
  await expect.poll(() => picker()?.textContent).toContain("Models: Paseo is down");
  await userEvent.keyboard("{Escape}");
  await expect.poll(picker).toBeNull();
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect
    .poll(() => calls.at(-1))
    .toBe('createAgent [{"provider":"codex","cwd":"/repo","initialPrompt":"Fix the build"}]');

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("a model picked for one provider never goes with another, also after the form is drawn again", async () => {
  const calls: string[] = [];
  const codex = {
    ...models,
    provider: "codex",
    models: [{ provider: "codex", id: "c9", label: "Codex Nine" }],
  };
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "listAvailableProviders") return listed;
      if (method === "listProviderModels") return args[0] === "codex" ? codex : models;
      return { id: "a9" };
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
  const draw = () =>
    act(async () =>
      root.render(
        <ScopeProvider scope={live}>
          <NewAgent key={String(Math.random())} />
        </ScopeProvider>,
      ),
    );
  await draw();

  await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
  const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => provider.options.length).toBe(2);
  await userEvent.selectOptions(provider, "codex");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(() => picker()?.querySelectorAll("[data-model] > button").length).toBe(1);
  const nine = picker()?.querySelector("[data-model] > button");
  if (!(nine instanceof HTMLButtonElement)) throw new Error("no Codex Nine");
  nine.click();
  await expect.poll(picker).toBeNull();

  // the form drawn again starts on the first provider and its default model: the codex model never goes with it
  await draw();
  await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
  const again = the(host, 'select[name="provider"]', HTMLSelectElement);
  await expect.poll(() => again.options.length).toBe(2);
  expect(again.value).toBe("claude");
  await expect
    .poll(() => the(host, 'button[aria-label="Model"]', HTMLButtonElement).textContent)
    .toBe("Default model");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Go";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect
    .poll(() => calls.at(-1))
    .toBe('createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Go"}]');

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

  await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
  await expect
    .poll(() => document.querySelector('[data-create] [role="alert"]')?.textContent)
    .toBe("Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
