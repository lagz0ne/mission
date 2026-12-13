import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Row } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { lines, type Line } from "@/paseo/feed";

import { fakeLink, joined } from "./paseo-side";

// Fork from the agent's reply: the reply offers it, a prompt starts the fork, and its chat opens. A fork's first
// message carries the chat so far (Paseo puts it in the text): the chat folds it, and the bubble says only the prompt.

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

const line = (at: number, item: object): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }),
  );

const chat = [
  line(1, {
    type: "user_message",
    text: "<chat-history-summary>\nChat history from a previous Paseo agent.\n[Assistant] Done.\n</chat-history-summary>\n\nTry the other way",
    messageId: "u1",
  }),
  line(2, { type: "assistant_message", text: "On it.", messageId: "m2" }),
  line(3, { type: "assistant_message", text: "No id yet." }),
];

test("a reply forks with a prompt and the fork's chat opens; a fork's history folds above its prompt", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args[0])}`);
      return method === "buildAgentForkContext"
        ? { attachment: { type: "text", mimeType: "text/plain", text: "history" }, itemCount: 2 }
        : { id: "a9" };
    },
  });
  const backend = paseo({ store: localStorage, go: (href) => went.push(href) });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const write = live.controller(lines);
  chat.forEach((one) => write.set(one));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        {chat.map((one) => (
          <Row key={one.id} agent="a1" id={one.id} />
        ))}
      </ScopeProvider>,
    ),
  );

  const history = host.querySelector("details[data-history]");
  expect(history?.querySelector("summary")?.textContent).toBe(
    "Forked with the chat so far · 2 lines",
  );
  expect(history?.hasAttribute("open")).toBe(false);
  expect([...host.querySelectorAll("[data-said]")].map((one) => one.textContent)).toEqual([
    "Try the other way",
  ]);

  // only a reply Paseo gave an id can be a fork's boundary
  const forks = host.querySelectorAll('summary[aria-label="Fork from here"]');
  expect(forks.length).toBe(1);
  const open = forks[0];
  if (!(open instanceof HTMLElement)) throw new Error("no fork");
  await act(async () => open.click());
  // the open menu is not painted over: its line drops the off-screen skip while it is open
  const row = open.closest("[data-at]");
  if (!(row instanceof HTMLElement)) throw new Error("no line");
  expect(getComputedStyle(row).contentVisibility).toBe("visible");
  const prompt = host.querySelector('textarea[name="prompt"]');
  if (!(prompt instanceof HTMLTextAreaElement)) throw new Error("no prompt");
  await userEvent.fill(prompt, "Try the other way");
  const go = [...host.querySelectorAll("button")].find((one) => one.textContent === "Fork");
  if (!go) throw new Error("no Fork button");
  await userEvent.click(go);

  await expect.poll(() => went).toEqual(["/agents/a9"]);
  expect(calls[0]).toBe('buildAgentForkContext "a1"');
  expect(calls[1]).toContain('"initialPrompt":"Try the other way"');

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
