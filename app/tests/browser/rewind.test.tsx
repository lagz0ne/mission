import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Rewind } from "@/paseo/agent-menu";
import type { Daemon } from "@/paseo/daemon";

import { fakeLink, joined } from "./paseo-side";

// Rewind to before one of the human's messages, as Paseo has it: the conversation, the files, or
// both. A rewind Paseo refuses, or one that does not reach it, says why.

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

/** The button `label` in `host`. */
function button(host: Element, label: string) {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
  if (!found) throw new Error(`no ${label}`);
  return found;
}

test("a rewind goes to Paseo with what goes back; a refusal or a failure says why", async () => {
  const calls: string[] = [];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (args[2] === "both") throw new Error("Paseo is down");
      return args[2] === "files"
        ? { ok: false, error: "no file snapshot for this message" }
        : { ok: true, error: null };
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
        <Rewind agent="a1" message="u1" />
      </ScopeProvider>,
    ),
  );
  const alert = () => host.querySelector('[role="alert"]')?.textContent ?? "";

  host.querySelector("summary")?.click();
  button(host, "Conversation").click();
  await expect.poll(() => calls).toEqual(['rewindAgent ["a1","u1","conversation"]']);
  expect(alert()).toBe("");

  button(host, "Files").click();
  await expect.poll(alert).toBe("no file snapshot for this message");
  button(host, "Both").click();
  await expect.poll(alert).toBe("Paseo is down");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
