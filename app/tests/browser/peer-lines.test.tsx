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
import { lines, runs, type Line } from "@/paseo/feed";

import { fakeLink, joined } from "./paseo-side";

// The human, 12-22 06:0x: "dont' show mailbox note as my message on the chat view", and 06:1x: "same need to be for
// every peer, keep me as 'me' only ... expand and collapse to see what's actually got sent over ... mailbox content should
// also be formatted". Only the human's own text is You; a mailbox delivery, a peer's message, a finish note and a lead's
// send each show as their sender, folded shut, their text as markdown when open.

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
  JSON.parse(JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }));

const peer = (at: number, name: string, title: string, text: string, event?: string) =>
  line(at, {
    type: "tool_call",
    callId: `paseo-agent-message:c${at}`,
    name,
    status: "completed",
    error: null,
    detail: { type: "plain_text", label: title, text },
    ...(event ? { agentMessage: { event, sender: { id: "d1", title }, text } } : {}),
  });

const step = (at: number) =>
  line(at, { type: "tool_call", callId: `s${at}`, name: "Bash", status: "completed", error: null, detail: { type: "plain_text", text: "ok" } });

const chat = [
  line(1, { type: "user_message", text: "Fix the login error.", messageId: "u1" }),
  line(2, {
    type: "user_message",
    text: [
      "Mailbox: 2 notes (1 fold, 1 fyi)",
      "Text is shown as markdown.",
      "mission/app, 5 min ago, fyi: app lead: released",
      "  - one",
      "  - two",
      '  answer: mission send mission/app "..."',
      "mission/web, 1 min ago: web lead: thanks, as you wrote:",
      "  > mission/app, 9 min ago: a quoted line stays in its note",
      '  answer: mission send mission/web "..."',
    ].join("\n"),
    messageId: "u2",
  }),
  peer(3, "agent_message", "bugee doer", "Doer: shipped `abc`.\n\n- first\n- second", "message"),
  peer(4, "agent_finished", "bugee doer", "Agent d1 (bugee doer) finished.\n\nServer: s1\n\n<agent-response>\nAll done.\n</agent-response>"),
  line(5, { type: "user_message", text: "(from the lead of create/gym) Please look at **this**.", messageId: "u5" }),
  // the human's own: a fork whose history holds a wrapper, and a pasted tag inside a message
  line(8, { type: "user_message", text: '<chat-history-summary>\nold\n<paseo-message kind="agent-message" source-agent-title="x"/>\n</chat-history-summary>\n\nGo on', messageId: "u8" }),
  line(9, { type: "user_message", text: 'Why does <paseo-message kind="x"/> show here?', messageId: "u9" }),
  step(6),
  step(7),
];

test("only the human's own text is You; mail, a peer's message, a finish note and a lead's send show as their sender, folded, as markdown", async () => {
  const fake = fakeLink([entry], false);
  const backend = paseo({ store: localStorage, go: () => undefined });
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

  // me only: one You, the human's own words
  expect([...host.querySelectorAll("[data-you] [data-said]")].map((one) => one.textContent)).toEqual([
    "Fix the login error.",
    "Go on",
    'Why does <paseo-message kind="x"/> show here?',
  ]);

  // each other one under its sender, shut
  const peers = [...host.querySelectorAll<HTMLDetailsElement>("details[data-peer]")];
  expect(peers.map((one) => one.querySelector("[data-peer-from]")?.textContent)).toEqual(["Mailbox", "bugee doer", "bugee doer", "create/gym"]);
  expect(peers.map((one) => one.open)).toEqual([false, false, false, false]);

  // the mail opens on a tap: each note under its sender, its list a list, no answer line
  const [mail, message, finished] = peers;
  if (!mail || !message || !finished) throw new Error("no peers");
  await act(async () => mail.querySelector("summary")?.click());
  expect(mail.open).toBe(true);
  expect([...mail.querySelectorAll("[data-note-from]")].map((one) => one.textContent)).toEqual(["mission/app", "mission/web"]);
  expect([...mail.querySelectorAll("li")].map((one) => one.textContent)).toEqual(["one", "two"]);
  expect(mail.textContent).not.toContain("answer:");
  expect(mail.querySelector("blockquote")?.textContent).toContain("a quoted line stays in its note");

  // a peer's message as markdown; a finish note says what the agent answered
  await act(async () => message.querySelector("summary")?.click());
  expect([...message.querySelectorAll("li")].map((one) => one.textContent)).toEqual(["first", "second"]);
  expect(finished.querySelector("summary")?.textContent).toContain("All done.");

  // a peer's call is a line of its own, not a step of a run
  expect(live.resolve(runs({ agent: "a1" })).get()).toBe("1 2 3 4 5 ~6,7 8 9");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
