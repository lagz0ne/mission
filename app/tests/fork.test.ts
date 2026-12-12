import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { fork } from "@/paseo/manage";

import { fakeLink, joined } from "./browser/paseo-side";

// A fork after the agent's reply, as Paseo's own app does it: the daemon gives the chat up to that reply as one
// attachment, and a new agent with the source's provider, folder, workspace, mode, model and thinking gets it with
// what to do. Its chat opens. A source no longer listed, no chat, or a daemon that fails says why.

const entry = JSON.parse(
  JSON.stringify({
    agent: {
      id: "a1",
      title: "m: mission/app",
      status: "idle",
      provider: "claude",
      workspaceId: "w1",
      cwd: "/repo",
      model: "a-model",
      currentModeId: "plan",
      thinkingOptionId: null,
      createdAt: "2026-12-11T10:00:00Z",
      updatedAt: "2026-12-11T12:00:00Z",
      requiresAttention: false,
      labels: {},
      pendingPermissions: [],
    },
    project: { projectName: "mission" },
  }),
);

const history = {
  type: "text",
  mimeType: "text/plain",
  contextKind: "chat_history",
  title: "Chat history",
  text: "<chat-history-summary>...",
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

test("a fork reads the chat up to the reply and starts an agent like its source with it; each failure says why", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const daemonSays = { context: "history", create: "made" };
  const fake = fakeLink([entry], false, {
    call: async (method, args) => {
      calls.push(`${method} ${JSON.stringify(args)}`);
      if (method === "buildAgentForkContext") {
        if (daemonSays.context === "down") {
          throw new Error("Selected assistant message is no longer available.");
        }
        return { attachment: daemonSays.context === "none" ? null : history, itemCount: 12 };
      }
      if (daemonSays.create === "down") throw new Error("Paseo is down");
      return { id: "a9" };
    },
  });
  const backend = paseo({
    store: { getItem: () => null, setItem: () => undefined },
    go: (href) => went.push(href),
  });
  const live = await joined(fake.link, {
    first: () => exits({ file: process.env.TINKER_EXITS }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const stop = live.resolve(backend.agents).watch(() => undefined);
  await expect
    .poll(() =>
      live
        .resolve(backend.agents)
        .get()
        .map((one) => one.id),
    )
    .toEqual(["a1"]);

  const forked = await live.run(fork, {
    input: { agent: "a1", message: "m7", prompt: "Try the other way" },
  });
  expect(forked).toEqual({ kind: "forked", id: "a9" });
  expect(calls).toEqual([
    'buildAgentForkContext ["a1",{"boundaryMessageId":"m7"}]',
    `createAgent [${JSON.stringify({ workspaceId: "w1", modeId: "plan", model: "a-model", provider: "claude", cwd: "/repo", initialPrompt: "Try the other way", attachments: [history] })}]`,
  ]);
  expect(went).toEqual(["/agents/a9"]);

  const gone = await live.run(fork, { input: { agent: "a2", message: "m7", prompt: "Go" } });
  expect(gone).toEqual({ kind: "failed", error: "This agent is no longer listed" });

  daemonSays.context = "none";
  expect(await live.run(fork, { input: { agent: "a1", message: "m7", prompt: "Go" } })).toEqual({
    kind: "failed",
    error: "Paseo gave no chat to fork",
  });

  daemonSays.context = "down";
  const lost = await live.run(fork, { input: { agent: "a1", message: "m7", prompt: "Go" } });
  expect(lost.kind === "failed" && lost.error).toContain("no longer available");

  daemonSays.context = "history";
  daemonSays.create = "down";
  const refused = await live.run(fork, { input: { agent: "a1", message: "m7", prompt: "Go" } });
  expect(refused.kind === "failed" && refused.error).toContain("Paseo is down");
  expect(went).toEqual(["/agents/a9"]);

  stop();
  await live.close();
});
