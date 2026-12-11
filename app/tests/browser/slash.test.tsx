import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Composer } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// The agent's own slash commands and skills in its chat, as Paseo's composer lists them: read when
// the list first opens, and a click puts one in the box.

/** An agent as the daemon lists it. */
const entry = (id: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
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
  agentId: "a1",
  commands: [
    { name: "compact", description: "Compact the context", argumentHint: "" },
    { name: "review", description: "Review a pull request", argumentHint: "<pr>", kind: "skill" },
  ],
  error: null,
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

test("the agent's commands are read when the list opens, once; a click puts one in the box; a failure says why", async () => {
  const calls: string[] = [];
  const fake = fakeLink([entry("a1"), entry("a2")], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (JSON.stringify(args).includes("a2")) throw new Error("Paseo is down");
      return listed;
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
  const open = the(chat, 'summary[aria-label="Commands"]', HTMLElement);

  open.click();
  await expect
    .poll(() => [...chat.querySelectorAll("details[open] button")].map((one) => one.textContent))
    .toEqual(["/compact Compact the context", "/review <pr>Review a pull request"]);
  expect(calls).toEqual(['listCommands [{"agentId":"a1"}]']);

  the(chat, "details[open] button:nth-of-type(2)", HTMLButtonElement).click();
  expect(the(chat, "textarea", HTMLTextAreaElement).value).toBe("/review ");
  expect(chat.querySelector("details[open]")).toBeNull();

  // open again: not read again
  open.click();
  await expect.poll(() => chat.querySelector("details[open]")).not.toBeNull();
  expect(calls).toHaveLength(1);

  const other = the(host, '[data-chat="a2"]', HTMLDivElement);
  the(other, 'summary[aria-label="Commands"]', HTMLElement).click();
  await expect.poll(() => other.textContent).toContain("Commands: Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
