import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// A running agent, as Paseo's composer treats it: a message steers its turn, Ctrl+Enter (or ⌘+Enter)
// queues one after it. And the provider's features, set from the same controls as the model.

/** The agent as the daemon lists it, running, with two features. */
const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "running",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      model: "m1",
      features: [
        { type: "toggle", id: "fast", label: "Fast", value: false },
        {
          type: "select",
          id: "effort",
          label: "Effort",
          value: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
          ],
        },
      ],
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

test("to a running agent a message steers, Ctrl+Enter queues, on a phone Enter is a new line; its features are set from the controls", async () => {
  const calls: string[] = [];
  const first = Promise.withResolvers<void>();
  let down = false;
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      if (down) throw new Error("Paseo is down");
      // the chat's sub-agents, read for the strip over the box: none here, and not a call this test checks
      if (method === "listProviderSubagents") return { subagents: [] };
      // the jobs list reads its jobs while it shows (p-jobs): not what this test counts
      if (method === "listAgentBackgroundWork") return [];

      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "sendAgentMessage" && args[1] === "Look at the tests too") await first.promise;
      return method === "listProviderModels" ? { provider: "claude", models: [] } : null;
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
        <Composer agent="a1" />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.querySelector('[aria-label="Stop"]')).not.toBeNull();
  const text = the(host, "textarea", HTMLTextAreaElement);

  const edit = (value: string) => {
    text.value = value;
    text.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const enter = (ctrlKey: boolean) =>
    text.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true }));
  const locked = () => the(host, '[aria-label="Send"]', HTMLButtonElement).disabled;

  // The first send stays in flight while a second message is written and queued with Ctrl+Enter: the box takes it at
  // once, and it goes only after the first, in the order sent.
  try {
    edit("Look at the tests too");
    enter(false);
    await expect.poll(() => calls.length).toBe(1);
    expect(text.value).toBe("");
    expect(locked()).toBe(false);

    await act(async () => {
      edit("Then ship it");
      enter(true);
    });
    expect(text.value).toBe("");
    await new Promise((done) => setTimeout(done, 50));
    expect(calls).toHaveLength(1);
  } finally {
    first.resolve();
  }

  await expect
    .poll(() => calls.map((one) => one.replace(/,"messageId":"mission-human-[0-9a-f-]{36}"/, "")))
    .toEqual([
      'sendAgentMessage ["a1","Look at the tests too",{"images":[],"activeTurnBehavior":"steer"}]',
      'sendAgentMessage ["a1","Then ship it",{"images":[],"activeTurnBehavior":"queue"}]',
    ]);
  // each with its own id
  expect(new Set(calls.map((one) => /mission-human-[0-9a-f-]{36}/.exec(one)?.[0])).size).toBe(2);

  await expect.poll(locked).toBe(false);

  // on a phone (a coarse pointer), Enter is the keyboard's own: a new line; nothing is sent
  const real = window.matchMedia.bind(window);
  window.matchMedia = (query) => real(query === "(pointer: coarse)" ? "(min-width: 0px)" : query);
  edit("One line");
  const typed = text.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  window.matchMedia = real;
  expect(typed).toBe(true);
  expect(locked()).toBe(false);
  expect(text.value).toBe("One line");
  expect(calls.filter((one) => one.startsWith("sendAgentMessage"))).toHaveLength(2);

  the(host, "[data-controls] > summary", HTMLElement).click();
  const fast = the(host, '[data-controls] input[type="checkbox"]', HTMLInputElement);
  fast.click();
  const effort = [...host.querySelectorAll("[data-controls] label")].find((one) =>
    one.textContent?.startsWith("Effort"),
  );
  const choice = effort?.querySelector("select");
  if (!choice) throw new Error("no Effort");
  await userEvent.selectOptions(choice, "low");
  await expect
    .poll(() => calls.filter((one) => one.startsWith("setAgentFeature")))
    .toEqual([
      'setAgentFeature ["a1","fast",true,{"expectedProvider":"claude"}]',
      'setAgentFeature ["a1","effort","low",{"expectedProvider":"claude"}]',
    ]);

  // Paseo down: the feature says so
  down = true;
  fast.click();
  await expect.poll(() => host.textContent).toContain("Not changed: Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
