import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// The agent's mode, model and thinking, set from its chat as in Paseo's composer: a chip under the
// words ("Model One High") that opens the agent's settings. The models are read when it first opens.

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

/** The button in `host` whose words are `label`. */
function button(host: Element, label: string) {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

test("mode, model and thinking are set from the chat's settings; the models are read once; a failure says why", async () => {
  const calls: string[] = [];
  let down = false;
  const fake = fakeLink([entry("a1", "claude"), entry("a2", "codex")], false, {
    call: async (method, args) => {
      if (down || args[0] === "codex") throw new Error("Paseo is down");
      // the chat's sub-agents, read for the strip over the box: none here, and not a call this test checks
      if (method === "listProviderSubagents") return { subagents: [] };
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
  expect(calls).toEqual(['listProviderModels ["claude",{"cwd":"/repo"}]']);
  const sheet = the(chat, '[data-controls] [role="dialog"]', HTMLDivElement);
  expect(
    sheet.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label"),
  ).toBe("High");
  expect(button(sheet, "Default").getAttribute("aria-pressed")).toBe("true");

  button(sheet, "Plan").click();
  button(sheet, "Model Two").click();
  the(sheet, '[role="radio"][aria-label="Low"]', HTMLButtonElement).click();
  await expect
    .poll(() => calls.slice(1))
    .toEqual([
      'setAgentMode ["a1","plan",{"expectedProvider":"claude"}]',
      'setAgentModel ["a1","m2",{"expectedProvider":"claude"}]',
      'setAgentThinkingOption ["a1","low",{"expectedProvider":"claude"}]',
    ]);

  // the daemon says what changed; closed and open again, the models are not read again
  fake.tell({
    kind: "upsert",
    entry: entry("a1", "claude", { currentModeId: "plan", model: "m2" }),
  });
  await expect.poll(chip).toBe("Model Two");
  expect(button(sheet, "Plan").getAttribute("aria-pressed")).toBe("true");
  the(sheet, 'button[aria-label="Close"]', HTMLButtonElement).click();
  expect(the(chat, "[data-controls]", HTMLDetailsElement).open).toBe(false);
  the(chat, "[data-controls] > summary", HTMLElement).click();
  await expect.poll(() => the(chat, "[data-controls]", HTMLDetailsElement).open).toBe(true);
  expect(calls.filter((one) => one.startsWith("listProviderModels"))).toHaveLength(1);

  // Paseo down: the change says so; a provider whose models do not come says why
  down = true;
  button(sheet, "Default").click();
  await expect.poll(() => chat.textContent).toContain("Not changed: Paseo is down");
  const other = the(host, '[data-chat="a2"]', HTMLDivElement);
  the(other, "[data-controls] > summary", HTMLElement).click();
  await expect.poll(() => other.textContent).toContain("Models: Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
