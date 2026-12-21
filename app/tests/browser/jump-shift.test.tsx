import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import type { Link } from "@/paseo/bridge.server";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { marks } from "@/paseo/find";
import { SubagentList } from "@/paseo/subagent-list";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// b-jump-shift (sweep run 11, phone: CLS 0.625 in one frame). A jump in a long chat scrolls a row far away to the
// middle of the view: Find in chat (its marks, in a frame after the feed's jump) and a tap on a sub-agent's row (to its
// card). The rows on the way were never drawn: each stands at its content-visibility placeholder (3rem) and grows as
// it comes into view, while the hold (reading in chat-screen) keeps a line in its place. A jump lands where it was
// sent: the row at the middle of the view, and it and the line under it stay.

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

/**
 * Two hundred of the agent's words, each many lines long: far taller than the 3rem a row stands at undrawn. The 60th
 * is an Agent call that launched sub-agent s1.
 */
const page = JSON.parse(
  JSON.stringify({
    entries: Array.from({ length: 200 }, (_, at) => ({
      seqStart: at + 1,
      timestamp: `t${at + 1}`,
      item:
        at === 59
          ? {
              type: "tool_call",
              callId: "toolu_s1",
              name: "Agent",
              status: "completed",
              detail: {
                type: "sub_agent",
                subAgentType: "Explore",
                description: "Look for the config",
              },
              error: null,
            }
          : {
              type: "assistant_message",
              text: `Line ${at + 1}. ${"Said at some length to fill the chat, and then some more. ".repeat(8)}`,
            },
    })),
    endCursor: { epoch: "e1", seq: 200 },
    reset: false,
    hasOlder: false,
  }),
);

/** The lead's sub-agent s1, done, as Paseo lists it. */
const listed = JSON.parse(
  JSON.stringify({
    parentAgentId: "a1",
    subagents: [
      {
        id: "s1",
        parentAgentId: "a1",
        parentSubagentId: null,
        provider: "claude",
        title: "Config hunt",
        description: "Look for the config",
        status: "completed",
        createdAt: "2026-12-14T10:00:00Z",
        updatedAt: "2026-12-14T10:01:00Z",
        toolCallId: "toolu_s1",
        cwd: "/wt/config-hunt",
        subtitle: null,
      },
    ],
    error: null,
  }),
);

/** One frame. */
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** The long chat on a phone's view and the sub-agents over it, scrolled up a little: the hold holds a line. */
async function mount(row: string) {
  const backend = paseo({ store: localStorage, go: () => undefined });
  const link: Link = fakeLink([entry], false, {
    timeline: async () => page,
    call: async () => listed,
    observe: (_method, _args, listener) => {
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => undefined;
    },
  }).link;
  const live = await joined(link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:640px;width:393px";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
        <SubagentList agent="a1" />
      </ScopeProvider>,
    ),
  );

  await expect.poll(() => host.textContent).toContain("Line 200.");
  const scroller = host.querySelector<HTMLElement>("[data-scroller]");
  const line = host.querySelector<HTMLElement>(`[data-at='${row}']`);
  const under = line?.nextElementSibling;
  if (!scroller || !line || !under) throw new Error("no long chat");

  // the reader has scrolled up a little: the hold holds the line at the middle; row 60 is far above, never drawn
  scroller.scrollTop = -1500;
  for (let at = 0; at < 4; at++) await frame();
  expect(line.getBoundingClientRect().height).toBeLessThan(60);

  const end = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { live, host, scroller, line, under, end };
}

/**
 * Where a jump leaves a line and the one under it: once the view has moved and stopped, the line's middle from the
 * view's middle, and the most each moved from there over the next half second.
 */
async function lands(scroller: HTMLElement, line: Element, under: Element) {
  const top = (one: Element) =>
    one.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const from = scroller.scrollTop;
  for (let at = 0; at < 60 && scroller.scrollTop === from; at++) await frame();
  // a smooth scroll runs until the view stops
  let was = Number.NaN;
  for (let at = 0; at < 200 && scroller.scrollTop !== was; at++) {
    was = scroller.scrollTop;
    await frame();
    await frame();
  }

  const landed = { line: top(line), under: top(under) };
  const off = landed.line + line.getBoundingClientRect().height / 2 - scroller.clientHeight / 2;
  const moved = { line: 0, under: 0 };
  for (let at = 0; at < 30; at++) {
    await frame();
    moved.line = Math.max(moved.line, Math.abs(top(line) - landed.line));
    moved.under = Math.max(moved.under, Math.abs(top(under) - landed.under));
  }
  return { off, ...moved };
}

test("Find in chat jumps to a row never drawn: it lands at the middle of the view, and it and the line under it stay", async () => {
  const { live, scroller, line, under, end } = await mount("61");

  // a match the chat has: find's marks scroll its row to the middle two frames after the feed's jump
  const mark = await live.resolve(marks);
  mark.go(Promise.resolve({ jump: async () => true }), { kind: "found", seq: 61 }, "Line 61", "a1");
  const after = await lands(scroller, line, under);
  await end();

  expect(Math.abs(after.off)).toBeLessThan(1);
  expect(after.line).toBeLessThan(1);
  expect(after.under).toBeLessThan(1);
});

test("a tap on a sub-agent's row jumps to its card, never drawn: it lands at the middle, and it and the line under it stay", async () => {
  const { host, scroller, under, end } = await mount("60");
  const card = host.querySelector("[data-at='60'] [data-subagent=toolu_s1]");
  if (!card) throw new Error("no card in the chat");

  const summary = host.querySelector<HTMLElement>("[data-subagents] > summary");
  if (!summary) throw new Error("no sub-agents");
  await act(async () => summary.click());
  const history = host.querySelector<HTMLElement>("[data-subagent-history]");
  if (!history) throw new Error("no history");
  await act(async () => history.click());
  await expect.poll(() => host.querySelector("[data-entry=s1]")).toBeInstanceOf(HTMLButtonElement);
  const row = host.querySelector<HTMLButtonElement>("[data-entry=s1]");
  if (!row) throw new Error("no sub-agent row");
  await act(async () => row.click());
  const after = await lands(scroller, card, under);
  await end();

  expect(Math.abs(after.off)).toBeLessThan(1);
  expect(after.line).toBeLessThan(1);
  expect(after.under).toBeLessThan(1);
});
