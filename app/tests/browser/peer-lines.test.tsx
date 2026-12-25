import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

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

/** An agent of the daemon's list, by its id, with its mission's labels. */
const agentIn = (id: string, title: string, labels: Record<string, string>, metadata?: object) => ({
  ...entry,
  agent: { ...entry.agent, id, title, labels, ...(metadata ? { metadata } : {}) },
});

const ids = {
  lead: "11111111-1111-4111-8111-111111111111",
  reporter: "22222222-2222-4222-8222-222222222222",
  doer: "33333333-3333-4333-8333-333333333333",
  other: "7d3c41e8-4444-4444-8444-444444444444",
};

// The human's lead, 12-25: on a phone a sender with no name showed its whole id (36 signs), which ran out of its box.
test("at 390 px a sender with no name is who the app knows it is, else its short id; no name leaves its box", async () => {
  await page.viewport(390, 844);
  await import("@/style.css");
  const of = (role: string, mission: string) => ({ project: "create", mission, role });
  const fake = fakeLink(
    [
      entry,
      agentIn(ids.lead, "", of("lead", "gym")),
      agentIn(ids.reporter, "", of("lead", "reporter"), { mission: { key: "create/reporter", role: "lead" } }),
      agentIn(ids.doer, "", of("doer", "gym")),
    ],
    false,
  );
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const long = "a lead with a very long name that no phone has the room for on one line of a chat";
  const wrapped = `Look.\n\n<paseo-message kind="agent-message" source-agent-id="${ids.other}"/>`;
  const sent = [
    peer(1, "agent_message", ids.lead, "One", "message"),
    peer(2, "agent_message", ids.reporter, "Two", "message"),
    peer(3, "agent_finished", ids.doer, "Three"),
    peer(4, "agent_needs_permission", ids.other, "Four"),
    line(5, { type: "user_message", text: wrapped, messageId: "u5" }),
    peer(6, "agent_needs_permission", long, "Six ".repeat(40)),
  ];
  const write = live.controller(lines);
  sent.forEach((one) => write.set(one));

  const host = document.createElement("div");
  host.className = "px-4";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        {sent.map((one) => (
          <Row key={one.id} agent="a1" id={one.id} />
        ))}
      </ScopeProvider>,
    ),
  );

  try {
    const cards = () => [...host.querySelectorAll<HTMLDetailsElement>("details[data-peer]")];
    const from = (card: Element) => card.querySelector<HTMLElement>("[data-peer-from]")!;
    await expect
      .poll(() => cards().map((card) => from(card).textContent))
      .toEqual(["create/gym", "Project chat for create", "doer of create/gym", "7d3c41e", "7d3c41e", long]);
    if (import.meta.env.VITE_SHOT) await page.screenshot({ path: "zz-shots/peer-390.png" });

    for (const card of cards()) {
      const box = card.getBoundingClientRect();
      const row = [...card.querySelector("summary")!.children].map((one) => one.getBoundingClientRect().right);
      expect(Math.max(...row)).toBeLessThanOrEqual(box.right);
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    }

    // open, a long name shows whole, still in its box
    const last = cards().at(-1)!;
    expect(from(last).scrollWidth).toBeGreaterThan(from(last).clientWidth);
    await act(async () => last.querySelector("summary")?.click());
    expect(from(last).scrollWidth).toBeLessThanOrEqual(from(last).clientWidth);
    expect(last.scrollWidth).toBeLessThanOrEqual(last.clientWidth);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  }
});
