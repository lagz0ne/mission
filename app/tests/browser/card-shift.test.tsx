import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import "@/style.css";

import { chatPage } from "./chat-page";
import { fakeLink, joined } from "./paseo-side";

// b-card-shift (sweep run 8, phone: CLS 0.127 as a sub-agent card opened). The chat is reversed, so a line that grows
// grows upward: a card the human taps over the middle of the view, scrolled up, moved up under the finger by all it
// opened to. A tap holds what it opens in place; what is newer moves down, as in any page.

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

/** Forty of the agent's words, and at the 20th an Agent call that launched a sub-agent. */
const page = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 40 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: `t${at + 1}`,
      item:
        at === 19
          ? {
              type: "tool_call",
              callId: "toolu_s1",
              name: "Agent",
              status: "completed",
              detail: {
                type: "sub_agent",
                subAgentType: "Explore",
                description: "Look for the config, in every folder of the repo and its worktrees",
                childSessionId: "s1",
              },
              error: null,
            }
          : {
              type: "assistant_message",
              text: `Line ${at + 1}, said at some length to fill the chat.`,
            },
    })),
    endCursor: { epoch: "e1", seq: 40 },
    reset: false,
    hasOlder: false,
  }),
);

/** Two frames: the hold marks its line a frame after a scroll. */
const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

test("a sub-agent card tapped over the middle of the view, scrolled up, opens in place: it and what is older stay", async () => {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fakeLink([entry], false, { timeline: async () => page }).link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:640px;width:390px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.textContent).toContain("Line 40");
  await chatPage(host);
  const scroller = host.querySelector<HTMLElement>("[data-scroller]");
  const card = host.querySelector("[data-subagent=toolu_s1]");
  const line = card?.querySelector("summary");
  const older = host.querySelector("[data-at='19']");
  if (!scroller || !(card instanceof HTMLDetailsElement) || !line || !older) {
    throw new Error("no chat with a card");
  }

  // scrolled up: the card's line a quarter down the view, over the middle the hold keeps
  const top = (one: Element) =>
    one.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  for (let at = 0; at < 3; at++) {
    scroller.scrollTop += top(line) - scroller.clientHeight / 4;
    await frames();
  }
  expect(scroller.scrollTop).toBeLessThan(-1);
  const before = { line: top(line), older: top(older) };
  expect(before.line).toBeGreaterThan(0);
  expect(before.line).toBeLessThan(scroller.clientHeight / 2);

  // the tap: the card opens to what it was asked and Open
  const height = card.getBoundingClientRect().height;
  await act(async () => line.click());
  await frames();
  expect(card.open).toBe(true);
  expect(card.getBoundingClientRect().height).toBeGreaterThan(height + 20);

  // under the finger: the card's line, and the line before it, where they were
  expect(Math.abs(top(line) - before.line)).toBeLessThan(1);
  expect(Math.abs(top(older) - before.older)).toBeLessThan(1);

  // shut again: still in place
  await act(async () => line.click());
  await frames();
  expect(card.open).toBe(false);
  expect(Math.abs(top(line) - before.line)).toBeLessThan(1);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
