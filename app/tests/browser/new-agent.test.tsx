import { exits } from "@tinkered/cli/test";
import { operation } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import { NewScratch } from "@/chats/new-scratch";
import { paseo } from "@/paseo";
import type { HarnessRead, HarnessServer } from "@/paseo/account-contract";
import type { Daemon } from "@/paseo/daemon";
import { defaultProvider, harnessError, harnessRows, readHarnesses } from "@/paseo/harness";
import { harnessRead } from "@/paseo/harness.server";
import { NewAgent } from "@/paseo/new-agent";
import { loadProviders, providers } from "@/paseo/start-agent";
import { draftModel, openPicker } from "@/paseo/tune";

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

  const permission = () => the(host, 'select[name="mode"]', HTMLSelectElement);
  expect(permission().value).toBe("auto");
  await userEvent.selectOptions(provider, "codex");
  expect(permission().value).toBe("auto-review");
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
    'createAgent [{"provider":"codex","cwd":"/repo","initialPrompt":"Fix the build","modeId":"auto-review"}]',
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
                modeId: "plan",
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
  const book = readOf([]);
  if (book.kind !== "read") throw Error("missing profile");
  book.harnesses[0]!.servers[0]!.permissions = [
    { provider: "claude", saved: "plan", modes: [{ id: "auto" }, { id: "plan" }] },
  ];
  live.run(keep, { input: book });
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
  expect(the(host, 'select[name="mode"]', HTMLSelectElement).value).toBe("plan");
  the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
  the(host, 'input[name="purpose"]', HTMLInputElement).value = "research";
  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Why is it slow";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/chats/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Why is it slow","labels":{"purpose":"research"},"model":"chosen","thinkingOptionId":"high","modeId":"plan"}]',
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
      if (method === "listProviderModels") {
        // claude here lacks the first pin: a model of another server
        return { provider: "claude", models: [{ id: "other" }, { id: "pinned-two" }] };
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
  // the first pin claude lists for the folder
  expect(calls).toContain('listProviderModels ["claude",{"cwd":"/repo"}]');
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Why is it slow","labels":{"purpose":"research"},"model":"pinned-two","modeId":"auto"}]',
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
  const choices = () => {
    const book = readOf([]);
    if (book.kind === "read") {
      book.harnesses[0]!.servers[0]!.permissions = [
        { provider: "claude", modes: [{ id: "auto" }, { id: "plan" }] },
      ];
    }
    live.run(keep, { input: book });
  };
  choices();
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
  const permission = picker()!.querySelector<HTMLSelectElement>('select[aria-label="Permission"]');
  await userEvent.selectOptions(permission!, "plan");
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
  expect(the(host, 'select[name="mode"]', HTMLSelectElement).value).toBe("plan");

  the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
  the(host, 'button[type="submit"]', HTMLButtonElement).click();
  await expect.poll(() => went).toEqual(["/agents/a9"]);
  expect(calls.at(-1)).toBe(
    'createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Fix the build","model":"m1","thinkingOptionId":"low","modeId":"plan"}]',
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
    .toBe(
      'createAgent [{"provider":"codex","cwd":"/repo","initialPrompt":"Fix the build","modeId":"auto-review"}]',
    );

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
    .toBe('createAgent [{"provider":"claude","cwd":"/repo","initialPrompt":"Go","modeId":"auto"}]');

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

/** Puts a harness read in the tab, as the last one Engines > Harnesses kept. */
const keep = operation({
  label: "test.new-agent.keep",
  input: z.custom<HarnessRead>(),
  depends: { rows: harnessRows.controller },
  run: ({ rows }, { input }) => rows.set(input),
});

/** The providers the daemon last listed, as the tab holds them. */
const pickable = operation({
  label: "test.new-agent.pickable",
  depends: { providers: providers.controller },
  run: ({ providers }) => providers.get(),
});

/** The harnesses as the tab holds them. */
const rowsNow = operation({
  label: "test.new-agent.rows",
  depends: { rows: harnessRows.controller },
  run: ({ rows }) => rows.get(),
});

/** One harness at one server: `ids` its providers there; `signed` those of them that are accounts. */
const at = (server: string, home: boolean, ids: string[], signed: string[] = []) => ({
  server,
  name: server,
  home,
  providers: ids,
  on: true,
  accounts: signed.map((id) => ({ id, label: id })),
  unknown: [],
  pins: [],
  compact: { window: null, pct: null, off: false },
});

/** A harness, in use or not, at these servers. */
const harnessAt = (id: string, inUse: boolean, servers: HarnessServer[]) => ({
  id,
  label: id,
  inUse,
  pins: [],
  compact: { window: null, pct: null, off: false },
  compacts: false,
  models: [],
  servers,
});

/** A harness read of this server: claude and codex, each its own provider here; those in `unused` have no account. */
const readOf = (unused: readonly string[]): HarnessRead => ({
  kind: "read",
  offline: [],
  harnesses: ["claude", "codex"].map((id) =>
    harnessAt(id, !unused.includes(id), [at("home", true, [id], unused.includes(id) ? [] : [id])]),
  ),
});

/** A tab whose harness reads answer when the test says: each read waits in `reads`, in the order begun. */
async function heldReads(call: (method: string, args: readonly unknown[]) => Promise<unknown>) {
  const reads: ((said: HarnessRead) => void)[] = [];
  const fake = fakeLink([entry], false, { call });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
    // the server's harness read, held until the test answers it
    server: [preset(harnessRead, () => new Promise<HarnessRead>((done) => reads.push(done)))],
  });
  return { live, reads };
}

/** NewAgent in the page, on this tab. */
async function form(live: Awaited<ReturnType<typeof heldReads>>["live"]) {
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

  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, close };
}

test("the form leaves out providers by this server's harnesses, from the last read; a slow host holds nothing up", async () => {
  const { live, reads } = await heldReads(async (method) =>
    method === "listAvailableProviders" ? listed : null,
  );
  // here claude is in use; codex is not, and on another server a profile named claude is on codex
  const last: HarnessRead = {
    kind: "read",
    offline: [],
    harnesses: [
      harnessAt("claude", true, [at("home", true, ["claude"])]),
      harnessAt("codex", false, [at("home", true, ["codex"]), at("box", false, ["claude"])]),
    ],
  };
  live.run(keep, { input: last });
  const { host, close } = await form(live);

  try {
    await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
    const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
    // the harness read the form began has not answered: the list shows from the last one
    await expect.poll(() => [...provider.options].map((one) => one.value)).toEqual(["claude"]);
    expect(reads).toHaveLength(1);
  } finally {
    for (const done of reads) done(last);
    await close();
    await live.close();
  }
});

test("an older harness read that ends last does not write over a newer one", async () => {
  const { live, reads } = await heldReads(async () => null);

  try {
    const older = live.run(readHarnesses, { input: {} });
    const newer = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(2);

    reads[1]?.(readOf(["codex"]));
    await newer;
    reads[0]?.(readOf([]));
    await older;
    expect(live.run(rowsNow, { input: undefined })).toEqual(readOf(["codex"]));
  } finally {
    await live.close();
  }
});

test("an older provider read that ends last does not write over a newer one", async () => {
  const answers: ((value: unknown) => void)[] = [];
  const { live } = await heldReads(
    (method) =>
      new Promise((done) =>
        method === "listAvailableProviders" ? answers.push(done) : done(null),
      ),
  );

  try {
    // the form opened, closed and opened again before the daemon answered: two reads, both begun on no list
    const older = live.run(loadProviders, { input: undefined });
    const newer = live.run(loadProviders, { input: undefined });
    await expect.poll(() => answers.length).toBe(2);

    answers[1]?.(listed);
    expect(await newer).toEqual({ kind: "read" });
    answers[0]?.({ providers: [{ provider: "claude", available: true }] });
    expect(await older).toEqual({ kind: "kept" });
    expect(live.run(pickable, { input: undefined })).toEqual(["claude", "codex"]);
  } finally {
    await live.close();
  }
});

test("a provider read that fails leaves a good harness read in place: each read writes its own cell", async () => {
  const { live, reads } = await heldReads(async (method) => {
    throw new Error(method + ": Paseo is down");
  });

  try {
    const harnesses = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(1);
    expect(await live.run(loadProviders, { input: undefined })).toEqual({
      kind: "failed",
      error: "listAvailableProviders: Paseo is down",
    });

    reads[0]?.(readOf(["codex"]));
    await harnesses;
    expect(live.run(rowsNow, { input: undefined })).toEqual(readOf(["codex"]));
  } finally {
    await live.close();
  }
});

test("a harness read that is lost is no error, also when the providers cannot be read", async () => {
  const lost: unknown[] = [];
  const note = (event: PromiseRejectionEvent) => lost.push(event.reason);
  window.addEventListener("unhandledrejection", note);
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
    server: [preset(harnessRead, () => Promise.reject(new Error("wire gone")))],
  });

  try {
    expect(await live.run(readHarnesses, { input: {} })).toMatchObject({ kind: "failed" });
    expect(await live.run(loadProviders, { input: undefined })).toMatchObject({
      kind: "failed",
    });
    await new Promise((done) => setTimeout(done, 50));
    expect(lost).toEqual([]);
  } finally {
    window.removeEventListener("unhandledrejection", note);
    await live.close();
  }
});

test("a provider a background read takes away stays chosen, not available now, and the start asks for another", async () => {
  const calls: string[] = [];
  const { live, reads } = await heldReads(async (method) => {
    calls.push(method);
    return method === "listAvailableProviders" ? listed : { id: "a9" };
  });
  const { host, close } = await form(live);

  try {
    await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
    const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
    await expect.poll(() => provider.options.length).toBe(2);
    await userEvent.selectOptions(provider, "codex");

    // the read in the background: codex has no account
    await expect.poll(() => reads.length).toBe(1);
    await act(async () => reads[0]?.(readOf(["codex"])));
    await expect
      .poll(() => [...provider.options].map((one) => [one.textContent, one.disabled]))
      .toEqual([
        ["claude", false],
        ["codex (not available now)", true],
      ]);
    expect(provider.value).toBe("codex");

    the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
    the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
    the(host, 'button[type="submit"]', HTMLButtonElement).click();
    await expect.poll(() => provider.validationMessage).toContain("not available now");
    expect(calls).not.toContain("createAgent");

    await userEvent.selectOptions(provider, "claude");
    expect(provider.validationMessage).toBe("");
    the(host, 'button[type="submit"]', HTMLButtonElement).click();
    await expect.poll(() => calls).toContain("createAgent");
  } finally {
    await close();
    await live.close();
  }
});

/** Why the last harness read failed, as the tab holds it. */
const errorNow = operation({
  label: "test.new-agent.error",
  depends: { error: harnessError.controller },
  run: ({ error }) => error.get(),
});

test("a harness read that fails keeps the last good one: what it left out stays out, and the failure is said", async () => {
  const { live, reads } = await heldReads(async () => null);

  try {
    const good = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(1);
    reads[0]?.(readOf(["codex"]));
    await good;

    const again = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(2);
    reads[1]?.({ kind: "failed", error: "box is gone" });
    expect(await again).toEqual({ kind: "failed", error: "box is gone" });
    expect(live.run(rowsNow, { input: undefined })).toEqual(readOf(["codex"]));
    expect(live.run(errorNow, { input: undefined })).toBe("box is gone");
  } finally {
    await live.close();
  }
});

test("a model picked for the first provider makes it a choice: when its harness leaves use, it stays and stops the start", async () => {
  const calls: string[] = [];
  const { live, reads } = await heldReads(async (method) => {
    calls.push(method);
    return method === "listAvailableProviders" ? listed : { id: "a9" };
  });
  const { host, close } = await form(live);

  try {
    await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
    const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
    await expect.poll(() => provider.options.length).toBe(2);
    // the provider is left as it came (claude), and a model is picked for it
    await act(async () => {
      await live.run(openPicker, {
        input: { for: "new-agents", provider: "claude", cwd: "/repo" },
      });
      live.run(draftModel, { input: { for: "new-agents", model: "m1" } });
    });

    await expect.poll(() => reads.length).toBe(1);
    await act(async () => reads[0]?.(readOf(["claude"])));
    await expect
      .poll(() => [...provider.options].map((one) => [one.textContent, one.disabled]))
      .toEqual([
        ["claude (not available now)", true],
        ["codex", false],
      ]);
    expect(provider.value).toBe("claude");

    the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
    the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
    the(host, 'button[type="submit"]', HTMLButtonElement).click();
    expect(provider.validationMessage).toContain("not available now");
    expect(calls).not.toContain("createAgent");
  } finally {
    await close();
    await live.close();
  }
});

test("a scratch chat keeps the provider chosen when its harness leaves use, and does not start until another is chosen", async () => {
  const calls: string[] = [];
  const { live, reads } = await heldReads(async (method) => {
    calls.push(method);
    return method === "listAvailableProviders" ? listed : { id: "a9" };
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <NewScratch />
      </ScopeProvider>,
    ),
  );

  try {
    await userEvent.click(the(host, 'button[aria-label="New scratch chat"]', HTMLElement));
    const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
    await expect.poll(() => provider.options.length).toBe(2);
    await userEvent.selectOptions(provider, "codex");

    await expect.poll(() => reads.length).toBe(1);
    await act(async () => reads[0]?.(readOf(["codex"])));
    await expect
      .poll(() => [...provider.options].map((one) => [one.textContent, one.disabled]))
      .toEqual([
        ["claude", false],
        ["codex (not available now)", true],
      ]);
    expect(provider.value).toBe("codex");

    the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Try a thing";
    the(host, 'button[type="submit"]', HTMLButtonElement).click();
    expect(provider.validationMessage).toContain("not available now");
    expect(calls).not.toContain("createAgent");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  }
});

test("the provider is the form's own choice: a refresh while the model picker is open never switches it", async () => {
  const calls: string[] = [];
  const { live, reads } = await heldReads(async (method) => {
    calls.push(method);
    return method === "listAvailableProviders" ? listed : { id: "a9" };
  });
  const { host, close } = await form(live);

  try {
    await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
    const provider = the(host, 'select[name="provider"]', HTMLSelectElement);
    // set once the providers come: the first in use
    await expect.poll(() => provider.value).toBe("claude");

    // the model picker opens for claude; then a refresh takes claude out of use; then a model is chosen
    await act(async () => {
      await live.run(openPicker, {
        input: { for: "new-agents", provider: "claude", cwd: "/repo" },
      });
    });
    await expect.poll(() => reads.length).toBe(1);
    await act(async () => reads[0]?.(readOf(["claude"])));
    await act(async () => {
      live.run(draftModel, { input: { for: "new-agents", model: "m1" } });
    });

    expect(provider.value).toBe("claude");
    expect([...provider.options].map((one) => [one.textContent, one.disabled])).toEqual([
      ["claude (not available now)", true],
      ["codex", false],
    ]);
    the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
    the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
    the(host, 'button[type="submit"]', HTMLButtonElement).click();
    expect(provider.validationMessage).toContain("not available now");
    expect(calls).not.toContain("createAgent");

    // a form's default is set once: one there is kept; none in use, none set
    expect(live.run(defaultProvider, { input: { form: "new-agents" } })).toEqual({ kind: "kept" });
    expect(live.run(defaultProvider, { input: { form: "elsewhere" } })).toEqual({ kind: "set" });
  } finally {
    await close();
    await live.close();
  }
});

test("a form opens on no provider in use: none is set, and the field asks for one", async () => {
  const { live, reads } = await heldReads(async (method) =>
    method === "listAvailableProviders" ? listed : null,
  );

  try {
    const first = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(1);
    reads[0]?.(readOf(["claude", "codex"]));
    await first;

    await live.run(loadProviders, { input: undefined });
    expect(live.run(defaultProvider, { input: { form: "new-agents" } })).toEqual({ kind: "none" });
  } finally {
    await live.close();
  }
});

test("a server that does not answer a read keeps its rows from the last one, marked stale: what it left out stays out", async () => {
  const { live, reads } = await heldReads(async () => null);

  try {
    const good = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(1);
    reads[0]?.(readOf(["codex"]));
    await good;

    // this server times out: the read answers, with it offline and none of its rows
    const again = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(2);
    reads[1]?.({ kind: "read", offline: [{ server: "home", name: "This server" }], harnesses: [] });
    await again;

    const rows = live.run(rowsNow, { input: undefined });
    if (rows.kind !== "read") throw new Error("no rows");
    expect(
      rows.harnesses.map((one) => [one.id, one.inUse, one.servers.map((at) => at.stale)]),
    ).toEqual([
      ["claude", true, [true]],
      ["codex", false, [true]],
    ]);
  } finally {
    await live.close();
  }
});

test("a harness kept only on a server that did not answer is in use as that server's rows say, never by the old flag", async () => {
  const { live, reads } = await heldReads(async () => null);
  // here claude has no account; its one account is on box
  const first: HarnessRead = {
    kind: "read",
    offline: [],
    harnesses: [
      harnessAt("claude", true, [
        at("home", true, ["claude"]),
        at("box", false, ["claude"], ["claude"]),
      ]),
    ],
  };

  try {
    const good = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(1);
    reads[0]?.(first);
    await good;

    // this server times out, and box answers with no claude at all
    const again = live.run(readHarnesses, { input: {} });
    await expect.poll(() => reads.length).toBe(2);
    reads[1]?.({ kind: "read", offline: [{ server: "home", name: "home" }], harnesses: [] });
    await again;

    const rows = live.run(rowsNow, { input: undefined });
    if (rows.kind !== "read") throw new Error("no rows");
    expect(
      rows.harnesses.map((one) => [one.id, one.inUse, one.servers.map((at) => at.server)]),
    ).toEqual([["claude", false, ["home"]]]);
  } finally {
    await live.close();
  }
});

test("a provider switch keeps a restriction within a family and asks for read only across tools", async () => {
  const { live, reads } = await heldReads(async (method) =>
    method === "listAvailableProviders"
      ? {
          providers: ["claude", "second", "codex", "other"].map((provider) => ({
            provider,
            available: true,
          })),
        }
      : null,
  );
  const { host, close } = await form(live);
  const choices = (id: string, ids: string[], modes: string[]) =>
    harnessAt(id, true, [
      {
        ...at("home", true, ids, ids),
        permissions: ids.map((provider) => ({ provider, modes: modes.map((id) => ({ id })) })),
      },
    ]);
  try {
    await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
    await expect.poll(() => reads.length).toBe(1);
    await act(async () =>
      reads[0]!({
        kind: "read",
        offline: [],
        harnesses: [
          choices("claude", ["claude", "second"], ["auto", "plan"]),
          choices("codex", ["codex"], ["auto-review", "read-only"]),
          choices("other", ["other"], ["ask", "allow"]),
        ],
      }),
    );

    const provider = the(host, "[name=provider]", HTMLSelectElement);
    const mode = the(host, "[name=mode]", HTMLSelectElement);
    await userEvent.selectOptions(mode, "plan");
    await userEvent.selectOptions(provider, "second");
    expect(mode.value).toBe("plan");
    await userEvent.selectOptions(provider, "codex");
    expect(mode.value).toBe("read-only");

    await userEvent.selectOptions(provider, "other");
    expect(mode.value).toBe("");
    expect(mode.validity.valueMissing).toBe(true);
    await userEvent.selectOptions(provider, "claude");
    expect(mode.value).toBe("plan");
  } finally {
    await close();
    await live.close();
  }
});

test.each([
  ["codex", "read-only"],
  ["opencode", "plan"],
  ["omp", ""],
  ["custom", ""],
  ["safe", "ask"],
  ["pi", undefined],
] as const)(
  "permission at start with %s respects the choice in the form",
  async (target, expected) => {
    const created: unknown[] = [];
    const defaults: Record<string, string> = { omp: "full", custom: "always", safe: "ask" };
    const tools = {
      claude: ["auto", "plan"],
      codex: ["auto-review", "read-only", "full-access"],
      opencode: ["build", "plan"],
      omp: ["full", "ask"],
      custom: ["ask", "always"],
      safe: ["always", "ask"],
      pi: [],
    };

    const { live, reads } = await heldReads(async (method, args) => {
      if (method === "createAgent") created.push(args[0]);
      if (method === "getDaemonConfig") {
        return {
          config: {
            agentProfiles: [{ provider: "codex", id: "mission-codex", modeId: "full-access" }],
          },
        };
      }
      if (method === "listAvailableProviders") {
        return { providers: Object.keys(tools).map((provider) => ({ provider, available: true })) };
      }
      return { id: "a9" };
    });
    const { host, close } = await form(live);
    try {
      await userEvent.click(the(host, 'button[aria-label="New agent"]', HTMLElement));
      await expect.poll(() => reads.length).toBe(1);
      await act(async () =>
        reads[0]!({
          kind: "read",
          offline: [],
          harnesses: Object.entries(tools).map(([provider, modes]) =>
            harnessAt(provider, true, [
              {
                ...at("home", true, [provider], [provider]),
                permissions: [
                  {
                    provider,
                    defaultModeId: defaults[provider],
                    modes: modes.map((id) => ({ id, isUnattended: id === "always" })),
                    saved: provider === "codex" ? "full-access" : undefined,
                  },
                ],
              },
            ]),
          ),
        }),
      );

      const provider = the(host, "[name=provider]", HTMLSelectElement);
      const pick = () => the(host, "[name=mode]", HTMLSelectElement);
      const text = () => document.querySelector("[data-create]")?.textContent;
      if (target === "pi") {
        await userEvent.selectOptions(provider, "pi");
        expect(text()).toContain("No permissions in this tool");
        expect(text()).not.toContain("Plan won’t apply");
      }
      if (["codex", "opencode", "pi"].includes(target)) {
        await userEvent.selectOptions(provider, "codex");
        expect(pick().value).toBe("full-access");
        await userEvent.selectOptions(provider, "claude");
        await userEvent.selectOptions(pick(), "plan");
      }

      await userEvent.selectOptions(provider, target);
      the(host, 'input[name="cwd"]', HTMLInputElement).value = "/repo";
      the(host, 'textarea[name="prompt"]', HTMLTextAreaElement).value = "Fix the build";
      const submit = the(host, 'button[type="submit"]', HTMLButtonElement);
      if (expected === "") {
        expect(pick().value).toBe("");
        expect(pick().validity.valueMissing).toBe(true);
        submit.click();
        expect(created).toEqual([]);
        return;
      }

      if (!expected) {
        expect.soft(text()).toContain("Plan won’t apply");
      }
      submit.click();
      await expect.poll(() => created.length).toBe(1);
      if (expected) expect(created[0]).toMatchObject({ provider: target, modeId: expected });
      else expect(created[0]).not.toHaveProperty("modeId");
    } finally {
      await close();
      await live.close();
    }
  },
);
