import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import type { Link } from "@/paseo/bridge.server";
import { chatOnHost } from "@/paseo/far-homes";
import type { Line } from "@/paseo/feed";
import { homes } from "@/paseo/homes";
import { SubagentList } from "@/paseo/subagent-list";
import { SubagentPanel } from "@/paseo/subagent-panel";
import { subagentPanel, subagents, watchSubagents } from "@/paseo/subagents";
import { Tool } from "@/paseo/timeline";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// The human, 12-14: "Subagents dont seem to show up on chat view". Under the Agent call that launched it, each
// sub-agent has a card: its state, its title, its worktree, and Open, which shows its own timeline in a side panel,
// live while it runs. Over the composer, a list of them links to the cards.

const launch: Line = JSON.parse(
  JSON.stringify({
    agent: "a1",
    id: "3",
    at: 3,
    phase: "complete",
    time: "t3",
    item: {
      type: "tool_call",
      callId: "toolu_s1",
      name: "Agent",
      // sent to the background: the call ends at once, the sub-agent runs on
      status: "completed",
      detail: { type: "sub_agent", subAgentType: "Explore", description: "Look for the config" },
      error: null,
    },
  }),
);

const described = (id: string, status: string, more: object = {}) => ({
  id,
  parentAgentId: "a1",
  parentSubagentId: null,
  provider: "claude",
  title: "Config hunt",
  description: "Look for the config",
  status,
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:01:00Z",
  toolCallId: `toolu_${id}`,
  cwd: "/wt/config-hunt",
  subtitle: null,
  ...more,
});

/** A daemon whose lead a1 has these sub-agents; `emit` tells the watch a change. */
function daemon(listed: object[]) {
  const watchers = new Set<Parameters<Link["observe"]>[2]>();
  // s1's tail, as Paseo projects it; a test adds what comes
  const tail: object[] = [
    {
      seq: 1,
      timestamp: "t1",
      item: { type: "assistant_message", text: "Found it in app/." },
    },
    {
      seq: 2,
      timestamp: "t2",
      item: {
        type: "tool_call",
        callId: "toolu_inner",
        name: "Agent",
        status: "running",
        detail: { type: "sub_agent", description: "Look deeper" },
        error: null,
      },
    },
  ];
  const fake = fakeLink([], false, {
    call: async (method, args) => {
      if (method === "listProviderSubagents") {
        return JSON.parse(
          JSON.stringify({
            parentAgentId: args[0],
            subagents: args[0] === "a1" ? listed : [],
            error: null,
          }),
        );
      }
      return JSON.parse(
        JSON.stringify({
          subagentId: "s1",
          rows: tail,
          error: null,
        }),
      );
    },
    observe: (_method, _args, listener) => {
      watchers.add(listener);
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => void watchers.delete(listener);
    },
  });
  const emit = (payload: object) =>
    watchers.forEach((listener) =>
      listener({
        kind: "update",
        message: JSON.parse(JSON.stringify({ type: "agent.provider_subagents.update", payload })),
      }),
    );
  return { link: fake.link, emit, tail };
}

/** A tap on a line that opens what it heads: its chevron, still before, turns a quarter. */
async function opens(line: HTMLElement) {
  const chevron = line.querySelector("svg[data-chevron]");
  if (!chevron) throw new Error("no chevron on the line");
  expect(getComputedStyle(chevron).rotate).not.toBe("90deg");
  await act(async () => line.click());
  await expect.poll(() => getComputedStyle(chevron).rotate).toBe("90deg");
}

async function mount(listed: object[], count: number) {
  const fake = daemon(listed);
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(count);

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);

  const end = async () => {
    await act(async () => root.unmount());
    host.remove();
    held();
    await live.close();
  };

  return { fake, live, host, root, end };
}

test("an Agent call shows its sub-agent's card; Open shows its timeline in a side panel, live while it runs", async () => {
  const { fake, live, host, root, end } = await mount([described("s1", "running")], 1);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Tool line={launch} />
        <SubagentPanel agent="a1" />
      </ScopeProvider>,
    ),
  );

  const card = host.querySelector("[data-subagent=toolu_s1]");
  if (!(card instanceof HTMLDetailsElement)) throw new Error("no card under the call");
  const text = () => card.textContent;
  // the human, 12-14: "Subagent should not showing too much space, only show when expand". One line at first: its
  // state, its title, how long it runs; not inside the call's folded details, so it shows with no tap
  expect(card.parentElement?.closest("details")).toBeNull();
  expect(card.open).toBe(false);
  expect(card.innerText).toContain("Config hunt");
  expect(card.innerText).toMatch(/\d+[hm] \d+[ms]/);
  expect(card.innerText).not.toContain("Look for the config");
  expect(card.innerText).not.toContain("/wt/config-hunt");
  expect(card.getBoundingClientRect().height).toBeLessThan(40);
  const open = [...card.querySelectorAll("button")].find((one) => one.textContent === "Open");
  if (!open) throw new Error("no Open button");
  expect(open.checkVisibility()).toBe(false);

  // a tap on the line opens it: what it was asked, where it works, and Open
  const line = card.querySelector("summary");
  if (!line) throw new Error("no line to open");
  // a chevron says it opens, and turns when it does
  await opens(line);
  expect(card.open).toBe(true);
  expect(card.innerText).toContain("Explore · Look for the config");
  expect(card.innerText).toContain("/wt/config-hunt");
  expect(open.checkVisibility()).toBe(true);
  expect(document.querySelector("[data-subagent-panel]")).toBeNull();

  await act(async () => open.click());
  const panel = () => document.querySelector("[data-subagent-panel]");
  await expect.poll(() => panel()?.textContent).toContain("Found it in app/.");
  const said = () => panel()?.textContent ?? "";
  expect(said()).toContain("Config hunt");
  expect(said()).toContain("running");
  expect(said()).toContain("/wt/config-hunt");
  // a sub-agent's own Agent call shows as a call, with no card of its own yet
  expect(panel()?.querySelectorAll("[data-subagent]")).toHaveLength(0);
  // not in place: the card stays as it was
  expect(text()).not.toContain("Found it in app/.");

  // while it runs, what it does comes in as the watch tells it: the tail is read again
  fake.tail.push({
    seq: 3,
    timestamp: "t3",
    item: { type: "assistant_message", text: "Now in tests/." },
  });
  fake.emit({
    kind: "timeline",
    parentAgentId: "a1",
    subagentId: "s1",
    provider: "claude",
    item: { type: "assistant_message", text: "Now in tests/." },
    timestamp: "t3",
    seq: 3,
    epoch: "e",
  });
  await expect.poll(said).toContain("Now in tests/.");
  fake.emit({
    kind: "upsert",
    subagent: described("s1", "completed", { updatedAt: "2026-12-14T10:09:00Z" }),
  });
  await expect.poll(said).toContain("done");

  const close = panel()?.querySelector("[data-slot=sheet-close]");
  if (!(close instanceof HTMLElement)) throw new Error("no Close in the panel");
  expect(close.textContent).toBe("Close");
  await act(async () => close.click());
  await expect.poll(panel).toBeNull();
  expect(live.resolve(subagentPanel)).toMatchObject({ id: "s1", open: false });

  await end();
});

function control(parent: Element, selector: string) {
  const button = parent.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error("no control " + selector);
  return button;
}

test("a finished-only list stays compact until requested and a resumed helper leaves history", async () => {
  const done = Array.from({ length: 100 }, (_, n) => described(`s${n}`, "completed"));
  const { fake, live, host, root, end } = await mount(done, done.length);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <SubagentList agent="a1" />
      </ScopeProvider>,
    ),
  );
  const history = control(host, "[data-subagent-history]");
  expect(history.getAttribute("aria-expanded")).toBe("false");
  expect(history.textContent).toContain("History (100)");
  expect(host.querySelector("[data-entry]")).toBeNull();
  await act(async () => history.click());
  const archived = () =>
    document.querySelectorAll('[aria-label="Sub-agent history"] [data-entry]').length;
  await expect.poll(archived).toBe(100);

  fake.emit({
    kind: "upsert",
    subagent: described("s1", "running", { updatedAt: "2026-12-14T10:02:00Z" }),
  });
  await expect.poll(archived).toBe(99);
  expect(host.querySelectorAll("[data-entry=s1]")).toHaveLength(1);
  await act(async () => history.click());
  await expect.poll(archived).toBe(0);
  expect(control(host, "[data-entry=s1]").textContent).toContain("running");
  await end();
});

test("over the composer, a list of the sub-agents links to their cards; one with no card opens the panel", async () => {
  const done = (id: string, minute: number) =>
    described(id, "completed", { title: `Done ${id}`, updatedAt: `2026-12-14T10:${minute}:00Z` });
  const { live, host, root, end } = await mount(
    [
      described("s1", "running", { title: "Config hunt" }),
      described("s2", "failed", { title: "Lost one", updatedAt: "2026-12-14T10:30:00Z" }),
      done("d1", 11),
      done("d2", 12),
      done("d3", 13),
    ],
    5,
  );
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <div>
          <div data-scroller>
            <div data-subagent="toolu_s1">
              the card <button type="button">Open</button>
            </div>
          </div>
          <SubagentList agent="a1" />
          <SubagentList agent="a2" />
        </div>
      </ScopeProvider>,
    ),
  );

  const lists = host.querySelectorAll("[data-subagents]");
  // a lead with none: no list
  expect(lists).toHaveLength(1);
  const list = lists.item(0);
  const first = control(list, "[data-entry]");
  expect(first.checkVisibility()).toBe(true);
  expect(first.className).toContain("focus-visible:outline-2");
  // No finished rows until history opens, failures stay visible in the count.
  expect(list.querySelectorAll("[data-entry]")).toHaveLength(1);
  const history = control(list, "[data-subagent-history]");
  expect(first.querySelector("svg.lucide-bot")).not.toBeNull();
  expect(history.querySelector("svg.lucide-history")).not.toBeNull();
  expect(history.textContent).toContain("1 failed");
  await act(async () => history.click());
  const entries = () =>
    [
      ...document.querySelectorAll<HTMLElement>('[aria-label="Sub-agent history"] [data-entry]'),
    ].map((one) => one.dataset.entry);
  await expect.poll(entries).toEqual(["s2", "d3", "d2", "d1"]);
  const second = control(document.body, "[data-entry=s2]");
  expect(first.textContent).toContain("Config hunt");
  // a screen reader hears it runs; the eye sees the dot and the time
  expect(first.querySelector(".sr-only")?.textContent).toBe("running");
  expect(first.querySelector("[data-elapsed]")?.textContent).toMatch(/^\d+[hm] \d+[ms]$/);
  expect(second.textContent).toContain("failed");
  // its height is capped: on a phone the chat keeps its room
  const rows = second.closest("ul");
  if (!rows) throw new Error("no rows");
  expect(getComputedStyle(rows).maxHeight).not.toBe("none");

  // The oldest finished helper is reachable even when its card is outside the loaded chat.
  const oldest = control(document.body, "[data-entry=d1]");
  await act(async () => oldest.click());
  await expect.poll(() => history.getAttribute("aria-expanded")).toBe("false");
  await expect
    .poll(() => live.resolve(subagentPanel))
    .toEqual({ agent: "a1", id: "d1", open: true });
  await expect.poll(entries).toEqual([]);
  expect(control(list, "[data-entry=s1]")).toBe(first);

  await end();
});

test("a tap on a row scrolls to its card, lights it a moment and hands it the keys", async () => {
  const { live, host, root, end } = await mount([described("s1", "running")], 1);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <div>
          <div data-scroller>
            <details data-subagent="toolu_s1">
              <summary>the card</summary>
              <button type="button">Open</button>
            </details>
          </div>
          <SubagentList agent="a1" />
        </div>
      </ScopeProvider>,
    ),
  );

  const first = host.querySelector("[data-entry=s1]");
  if (!(first instanceof HTMLElement)) throw new Error("no row");
  // its card is in the chat: it opens, scrolls there and lights up a moment
  const card = host.querySelector("[data-subagent=toolu_s1]");
  if (!(card instanceof HTMLDetailsElement)) throw new Error("no card");
  expect(card.open).toBe(false);
  await act(async () => first.click());
  expect(card.open).toBe(true);
  expect(card.hasAttribute("data-flash")).toBe(true);
  // the keys go on from the card: its Open has the focus
  expect(document.activeElement?.textContent).toBe("Open");
  expect(card.contains(document.activeElement)).toBe(true);
  // a second tap lights it again: the first one's end does not cut it short
  await new Promise((done) => setTimeout(done, 1000));
  await act(async () => first.click());
  await new Promise((done) => setTimeout(done, 800));
  expect(card.hasAttribute("data-flash")).toBe(true);
  await expect.poll(() => card.hasAttribute("data-flash"), { timeout: 3000 }).toBe(false);
  expect(live.resolve(subagentPanel)).toBeNull();

  await end();
});

test("a running sub-agent with a start time that does not read says it runs, in words", async () => {
  const { live, host, root, end } = await mount(
    [described("s1", "running", { createdAt: "bad" })],
    1,
  );
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Tool line={launch} />
        <SubagentList agent="a1" />
      </ScopeProvider>,
    ),
  );

  const line = host.querySelector("[data-subagent=toolu_s1] summary");
  if (!(line instanceof HTMLElement)) throw new Error("no card line");
  // the word itself, to the eye too: no clock that cannot count
  expect(line.querySelector(".sr-only")).toBeNull();
  expect(line.innerText).toContain("running");
  expect(line.querySelector("[data-elapsed]")).toBeNull();
  // so does its row in the list
  const row = host.querySelector("[data-entry=s1]");
  if (!(row instanceof HTMLElement)) throw new Error("no row");
  expect(row.querySelector(".sr-only")).toBeNull();
  expect(row.textContent).toContain("running");

  await end();
});

test("a lead on a linked host: its sub-agents are watched and listed on its host, and a lost route opens the watch again", async () => {
  // bugee xr2 item 9: daemon.observe dropped the host, so a far lead's sub-agents were watched on home and never changed
  const watched: string[] = [];
  const listedOn: string[] = [];
  const watchers = new Set<Parameters<Link["observe"]>[2]>();
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      if (method === "listProviderSubagents") listedOn.push(server ?? "home");
      return JSON.parse(JSON.stringify({ parentAgentId: args[0], subagents: [], error: null }));
    },
    observe: (_method, _args, listener, server) => {
      watched.push(server ?? "home");
      watchers.add(listener);
      setTimeout(() => listener({ kind: "snapshot", value: { subscriptionId: "s" } }), 0);
      return () => void watchers.delete(listener);
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  // the lead runs on host srv-far (farHomes puts a far lead's host here)
  live.controller(homes).set({ a1: "srv-far" });
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);

  await expect.poll(() => watched).toEqual(["srv-far"]);
  await expect.poll(() => listedOn.at(-1)).toBe("srv-far");
  const tell = (seen: Parameters<Parameters<Link["observe"]>[2]>[0]) =>
    watchers.forEach((listener) => listener(seen));
  tell({
    kind: "update",
    message: JSON.parse(
      JSON.stringify({
        type: "agent.provider_subagents.update",
        payload: { kind: "upsert", subagent: described("s1", "running") },
      }),
    ),
  });
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);

  // the host's route drops: the server ends the watch with why, and the chat watches again, on the host
  tell({ kind: "error", error: "Host srv-far out of reach: its route dropped" });
  await expect.poll(() => watched, { timeout: 5_000 }).toEqual(["srv-far", "srv-far"]);

  await expect.poll(() => watchers.size).toBe(1);
  held();
  await expect.poll(() => watchers.size).toBe(0);
  await live.close();
});

test("changing hosts with the same agent id releases the previous watch and replaces its helpers", async () => {
  const active = new Map<string, Parameters<Link["observe"]>[2]>();
  const fake = fakeLink([], false, {
    call: async (_method, args, server) => ({
      parentAgentId: args[0],
      subagents: [described(server ?? "home", "running")],
      error: null,
    }),
    observe: (_method, _args, listener, server) => {
      const key = server ?? "home";
      active.set(key, listener);
      queueMicrotask(() => listener({ kind: "snapshot", value: { subscriptionId: key } }));
      return () => void active.delete(key);
    },
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });

  const visit = (server: string) => live.run(chatOnHost, { input: { server, agent: "a1" } });
  visit("srv-a");
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  const ids = () => [...live.resolve(subagents.where({ agent: "a1" })).get()].map((one) => one.id);
  try {
    await expect.poll(ids).toEqual(["srv-a"]);
    visit("srv-b");
    active.get("srv-a")?.({
      kind: "update",
      message: JSON.parse(
        JSON.stringify({
          type: "agent.provider_subagents.update",
          payload: { kind: "upsert", subagent: described("late-a", "running") },
        }),
      ),
    });

    await expect
      .poll(() => ({ watches: [...active.keys()], helpers: ids() }))
      .toEqual({
        watches: ["srv-b"],
        helpers: ["srv-b"],
      });
    held();
    await expect.poll(() => active.size).toBe(0);
  } finally {
    await live.close();
  }
});
