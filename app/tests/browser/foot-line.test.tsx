import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser";

import { paseo } from "@/paseo";
import type { Link } from "@/paseo/bridge.server";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";

import { leg, mission, openMission } from "./mission-screen";
import { fakeLink, joined } from "./paseo-side";

// b-foot-line (sweep run 19, a phone at 414x896): over the composer of a mission's chat, "ask-proof waits on you ·
// Answer" and "› 4 sub-agents done" were drawn on top of each other. The working line floats from the composer over
// what lies just above it, the room at the chat's foot; the ask bar sits there too. Both are drawn, one over the
// other, and neither hides the other.

const done = (id: string, minute: number) => ({
  id,
  parentAgentId: "lead-app",
  parentSubagentId: null,
  provider: "claude",
  title: `Done ${id}`,
  description: "A cross-review",
  status: "completed",
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: `2026-12-14T10:${minute}:00Z`,
  toolCallId: `toolu_${id}`,
  cwd: "/wt/review",
  subtitle: null,
});

/** The box `one` draws in, as the page shows it. */
const box = (one: Element) => one.getBoundingClientRect();

test("an ask and finished sub-agents over the composer: one line, neither over the other", async () => {
  await browser.viewport(414, 896);
  const { element, close } = await openMission("/m/mission/app", {
    fill: true,
    missions: [mission("app", [leg("plan", "done"), leg("ask-proof", "ask", "Proof?")])],
    leads: { app: "idle" },
    subagents: [done("d1", 11), done("d2", 12), done("d3", 13), done("d4", 14)],
  });
  await expect
    .poll(
      () => element.querySelector("[data-chat-pane] [data-work-line] [data-subagent-history]"),
      {
        timeout: 10_000,
      },
    )
    .not.toBeNull();
  const ask = element.querySelector("[data-chat-pane] [data-ask='ask-proof'] button");
  const work = element.querySelector("[data-chat-pane] [data-work-line]");
  const facet = element.querySelector("[data-chat-pane] [data-work-line] [data-subagent-history]");
  if (!(ask instanceof HTMLElement) || !(work instanceof HTMLElement)) throw new Error("no lines");
  if (!(facet instanceof HTMLButtonElement)) throw new Error("no sub-agents facet");
  expect(ask.textContent).toBe("ask-proof waits on you · Answer");
  expect(facet.textContent).toBe("History (4)");
  const [above, under] = [box(ask), box(work)];
  expect(box(facet).top).toBe(above.top);
  expect(box(facet).left).toBeGreaterThan(above.right);
  await userEvent.click(facet);
  const history = () => document.querySelector('[aria-label="Sub-agent history"]');
  await expect.poll(history).not.toBeNull();
  expect(work.contains(history())).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.poll(history).toBeNull();
  await userEvent.click(facet);
  await expect.poll(history).not.toBeNull();
  await userEvent.click(element.querySelector("[data-chat-pane] [data-composer] textarea") ?? ask);
  await expect.poll(history).toBeNull();
  expect(ask.checkVisibility()).toBe(true);
  expect(work.checkVisibility()).toBe(true);
  const composer = element.querySelector("[data-chat-pane] [data-composer]");
  if (!composer) throw new Error("no composer");
  expect(box(composer).top).toBeGreaterThanOrEqual(under.bottom - 8);
  // nothing lies over the ask: a tap at its words lands on it
  const hit = document.elementFromPoint(above.left + 40, above.top + above.height / 2);
  expect(hit && ask.contains(hit)).toBe(true);

  await close();
});

/** A lead whose chat is long text and whose sub-agents are done, in the chat's own screen (no mission, no ask). */
async function longChat() {
  const said = "Said at some length to fill the chat, and then some more of it. ";
  const entry = JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "m: create/zero-issues",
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
      project: { projectName: "create" },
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
  const link: Link = fakeLink([entry], false, {
    timeline: async () =>
      JSON.parse(
        JSON.stringify({
          entries: Array.from({ length: 12 }, (_, at) => ({
            seqStart: at + 1,
            timestamp: `t${at + 1}`,
            item: { type: "assistant_message", text: `Line ${at + 1}. ${said.repeat(5)}` },
          })),
          endCursor: { epoch: "e1", seq: 12 },
          reset: false,
          hasOlder: false,
        }),
      ),
    call: async (_method, args) =>
      JSON.parse(
        JSON.stringify({
          parentAgentId: args[0],
          subagents: [11, 12, 13].map((minute) => ({
            ...done(`d${minute}`, minute),
            parentAgentId: "a1",
          })),
          error: null,
        }),
      ),
    observe: (_method, _args, listener) => {
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => undefined;
    },
  }).link;

  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });

  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <header className="h-12 shrink-0">create/zero-issues</header>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  const end = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  return { host, end };
}

/** Where a tap along the line's middle, from the chat column's left edge to its right, lands on a row of the chat. */
function under(line: Element, column: Element) {
  const [band, edges] = [box(line), box(column)];
  const y = band.top + band.height / 2;
  const hits: string[] = [];
  for (let x = edges.left + 4; x < edges.right - 4; x += 16) {
    const hit = document.elementFromPoint(x, y);
    // the chat's own foot, its empty room, is no text: a row of the chat is
    const row = hit?.closest("[data-scroller] [data-chat-column] > *");
    if (row) hits.push(`${Math.round(x)}: ${row.textContent?.slice(0, 20)}`);
  }
  return hits;
}

test("no ask: the working line never shows the chat's text through it, at the chat's foot or scrolled up", async () => {
  await browser.viewport(414, 896);
  const { host, end } = await longChat();
  await expect
    .poll(() => host.querySelector("[data-work-line] [data-subagent-history]")?.textContent, {
      timeout: 10_000,
    })
    .toBe("History (3)");
  await expect.poll(() => host.textContent).toContain("Line 12.");
  const line = host.querySelector("[data-work-line]");
  const column = host.querySelector("[data-chat-column]");
  const scroller = host.querySelector("[data-scroller]");
  if (!line || !column || !(scroller instanceof HTMLElement)) throw new Error("no chat or line");
  const last = [...column.querySelectorAll("p")].findLast((one) =>
    one.textContent?.startsWith("Line 12."),
  );
  if (!last) throw new Error("no last line of text");

  // at the foot: the last row, its whole box (a bordered card's border too), lies wholly over the line
  const row = last.closest("[data-chat-column] > *");
  if (!row) throw new Error("no last row");
  expect(box(line).top).toBeGreaterThanOrEqual(box(row).bottom);
  // the line is what a tap at its middle lands on, and across the chat's width nothing of the chat is under it
  const middle = box(line);
  const hit = document.elementFromPoint(middle.left + 20, middle.top + middle.height / 2);
  expect(line.contains(hit)).toBe(true);
  expect(under(line, column)).toEqual([]);

  // scrolled up, as the sweep's screen was: the chat's text passes under the line, and does not show through it
  scroller.scrollBy(0, -150);
  await new Promise((done) => requestAnimationFrame(done));
  expect(under(line, column)).toEqual([]);
  expect(getComputedStyle(line).backgroundColor).toBe(
    getComputedStyle(document.body).backgroundColor,
  );

  // scrolled up a screen and more: "Go to the newest" shows, clear of the line, and a tap at it lands on it
  scroller.scrollBy(0, -2 * scroller.clientHeight);
  const newest = host.querySelector("[aria-label='Go to the newest']");
  if (!(newest instanceof HTMLElement)) throw new Error("no Go to the newest");
  await expect.poll(() => newest.checkVisibility()).toBe(true);
  const button = box(newest);
  expect(button.bottom).toBeLessThanOrEqual(box(line).top);
  const tapped = document.elementFromPoint(
    button.left + button.width / 2,
    button.top + button.height / 2,
  );
  expect(newest.contains(tapped)).toBe(true);

  await end();
});
