import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The agent's mode, model and thinking, set from its chat as in Paseo's composer: a chip under the
// words ("Model One High") that opens the agent's settings. The models are read when it first opens. The
// settings' Model row opens the model picker, as Paseo's: a dialog over the page that searches the models by name,
// marks the one now, and shows each model's thinking options.

/** An agent as the daemon lists it. */
const entry = (id: string, provider: string, agent: object = {}) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title: "m: mission/app",
        status: "idle",
        provider,
        workspaceId: "w1",
        cwd: "/repo",
        model: "m1",
        currentModeId: "default",
        availableModes: [
          { id: "default", label: "Default" },
          { id: "plan", label: "Plan" },
        ],
        thinkingOptionId: "high",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
        ...agent,
      },
      project: { projectName: "mission" },
    }),
  );

const listed = {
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
    },
    { provider: "claude", id: "m2", label: "Model Two" },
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

/** The model picker, open over the page. */
function picker() {
  const found = document.querySelector('[role="dialog"][aria-label="Model"]');
  if (!(found instanceof HTMLElement)) throw new Error("no model picker");
  return found;
}

/** The names of the models the picker lists. */
const names = () =>
  [...picker().querySelectorAll("[data-model] > button")].map((one) =>
    one.getAttribute("aria-label"),
  );

/** The button in `host` whose words are `label`. */
function button(host: Element, label: string) {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

test("mode, model and thinking are set from the chat's settings; the models are read once; a failure says why", async () => {
  await page.viewport(390, 720);
  const calls: string[] = [];
  let down = false;
  const fake = fakeLink([entry("a1", "claude"), entry("a2", "codex")], false, {
    call: async (method, args) => {
      if (down || args[0] === "codex") throw new Error("Paseo is down");
      // the chat's sub-agents, read for the strip over the box: none here, and not a call this test checks
      if (method === "listProviderSubagents") return { subagents: [] };
      // the jobs list reads its jobs while it shows (p-jobs): not what this test counts
      if (method === "listAgentBackgroundWork") return [];
      calls.push(`${method} ${JSON.stringify(args)}`);
      return method === "listProviderModels" ? listed : null;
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
        <div data-chat="a1">
          <Composer agent="a1" />
        </div>
        <div data-chat="a2">
          <Composer agent="a2" />
        </div>
      </ScopeProvider>,
    ),
  );
  const chat = the(host, '[data-chat="a1"]', HTMLDivElement);
  const chip = () => chat.querySelector("[data-controls] > summary")?.textContent;

  // closed: the model's id; open: the models come, by name, with how hard it thinks
  await expect.poll(chip).toBe("m1");
  the(chat, "[data-controls] > summary", HTMLElement).click();
  // it rises from the bottom on a phone, grows from the chip on a wide screen: a transition from its starting style
  await expect
    .poll(() => the(chat, '[data-controls] [role="dialog"]', HTMLDivElement).getAnimations().length)
    .toBeGreaterThan(0);
  await expect.poll(chip).toBe("Model One High");
  // the config comes with the models: its pins put them in order
  expect(calls).toEqual(["getDaemonConfig []", 'listProviderModels ["claude",{"cwd":"/repo"}]']);
  const sheet = the(chat, '[data-controls] [role="dialog"]', HTMLDivElement);
  expect(the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).offsetHeight).toBe(36);
  expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth);

  expect(
    sheet.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label"),
  ).toBe("High");
  expect(button(sheet, "Default").getAttribute("aria-pressed")).toBe("true");

  button(sheet, "Plan").click();
  await expect.poll(() => calls.length).toBe(2);

  // the Model row opens the picker: every model, the one now marked, each one's thinking options
  the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(names).toEqual(["Model One", "Model Two"]);
  const current = () =>
    picker()
      .querySelector('[data-model] > button[aria-current="true"]')
      ?.getAttribute("aria-label");
  expect(current()).toBe("Model One");
  expect(
    [...picker().querySelectorAll('[data-model] [role="radio"]')].map(
      (one) => `${one.getAttribute("aria-label")} ${one.getAttribute("aria-checked")}`,
    ),
  ).toEqual(["Model One Low false", "Model One High true"]);

  // a search keeps the models whose names hold it; none: it says so
  const search = the(picker(), 'input[aria-label="Search models"]', HTMLInputElement);
  expect(search.offsetHeight).toBe(28);
  await userEvent.fill(search, "two");
  await expect.poll(names).toEqual(["Model Two"]);
  await userEvent.fill(search, "nine");
  await expect.poll(() => picker().textContent).toContain("No model matches");
  await userEvent.fill(search, "");
  await expect.poll(names).toEqual(["Model One", "Model Two"]);

  // how hard it thinks, on the model now; then a model with no thinking options: only the model is set, the
  // picker shuts, and it shows at once (b-model-touch), so its thinking track goes with it
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull();
  the(sheet, '[role="radio"][aria-label="Low"]', HTMLButtonElement).click();
  the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(names).toEqual(["Model One", "Model Two"]);
  button(picker(), "Model Two").click();
  await expect.poll(() => document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull();
  expect(chip()).toBe("Model Two");
  expect(sheet.querySelector('[role="radio"][aria-label="Low"]')).toBeNull();
  await expect
    .poll(() => calls.slice(2))
    .toEqual([
      'setAgentMode ["a1","plan",{"expectedProvider":"claude"}]',
      'setAgentThinkingOption ["a1","low",{"expectedProvider":"claude"}]',
      'setAgentModel ["a1","m2",{"expectedProvider":"claude"}]',
    ]);

  // the daemon says what changed; closed and open again, the models are not read again
  fake.tell({
    kind: "upsert",
    entry: entry("a1", "claude", { currentModeId: "plan", model: "m2" }),
  });
  await expect.poll(chip).toBe("Model Two");
  expect(button(sheet, "Plan").getAttribute("aria-pressed")).toBe("true");

  // a model with thinking options: the model, then how hard it thinks (the one picked, here Low)
  the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(names).toEqual(["Model One", "Model Two"]);
  the(picker(), '[role="radio"][aria-label="Model One Low"]', HTMLButtonElement).click();
  await expect
    .poll(() => calls.slice(5))
    .toEqual([
      'setAgentModel ["a1","m1",{"expectedProvider":"claude"}]',
      'setAgentThinkingOption ["a1","low",{"expectedProvider":"claude"}]',
    ]);
  // the daemon says it; the model alone: how hard it thinks stays (here Low), when the model has it
  fake.tell({
    kind: "upsert",
    entry: entry("a1", "claude", { currentModeId: "plan", model: "m1", thinkingOptionId: "low" }),
  });
  await expect.poll(chip).toBe("Model One Low");
  await expect.poll(() => document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull();
  the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(names).toEqual(["Model One", "Model Two"]);
  button(picker(), "Model One").click();
  await expect
    .poll(() => calls.slice(7))
    .toEqual([
      'setAgentModel ["a1","m1",{"expectedProvider":"claude"}]',
      'setAgentThinkingOption ["a1","low",{"expectedProvider":"claude"}]',
    ]);

  the(sheet, 'button[aria-label="Close"]', HTMLButtonElement).click();
  expect(the(chat, "[data-controls]", HTMLDetailsElement).open).toBe(false);
  the(chat, "[data-controls] > summary", HTMLElement).click();
  await expect.poll(() => the(chat, "[data-controls]", HTMLDetailsElement).open).toBe(true);
  expect(calls.filter((one) => one.startsWith("listProviderModels"))).toHaveLength(1);

  // Paseo down: the change says so; a provider whose models do not come says why
  down = true;
  button(sheet, "Default").click();
  await expect.poll(() => chat.textContent).toContain("Not changed: Paseo is down");
  // a model not set: the picker shuts on the pick, and the settings say why, where the human is (b-model-touch)
  the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).click();
  await expect.poll(names).toEqual(["Model One", "Model Two"]);
  button(picker(), "Model Two").click();
  await expect.poll(() => document.querySelector('[role="dialog"][aria-label="Model"]')).toBeNull();
  await expect
    .poll(
      () =>
        the(sheet, 'button[aria-label="Model"]', HTMLButtonElement).nextElementSibling?.textContent,
    )
    .toBe("Not changed: Paseo is down");
  const other = the(host, '[data-chat="a2"]', HTMLDivElement);
  // a tap outside the open settings only shuts them (b-model-touch); the next tap opens the other chat's
  the(other, "[data-controls] > summary", HTMLElement).click();
  expect(the(chat, "[data-controls]", HTMLDetailsElement).open).toBe(false);
  the(other, "[data-controls] > summary", HTMLElement).click();
  await expect.poll(() => other.textContent).toContain("Models: Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
