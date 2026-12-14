import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import type { Link } from "@/paseo/bridge.server";
import type { Line } from "@/paseo/feed";
import { SubagentPanel } from "@/paseo/subagent-panel";
import { subagentPanel, subagents, watchSubagents } from "@/paseo/subagents";
import { Tool } from "@/paseo/timeline";

import "@/style.css";

import { fakeLink, joined } from "./paseo-side";

// The human, 12-14: "Subagents dont seem to show up on chat view". Under the Agent call that launched it, each
// sub-agent has a card: its state, its title, its worktree, and Open, which shows its own timeline in a side panel,
// live while it runs.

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
          rows: [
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
          ],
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
  return { link: fake.link, emit };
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
  if (!card) throw new Error("no card under the call");
  const text = () => card.textContent;
  expect(text()).toContain("Config hunt");
  expect(text()).toContain("running");
  expect(text()).toContain("Explore · Look for the config");
  expect(text()).toContain("/wt/config-hunt");
  // the card is not inside the call's folded details: it shows with no tap
  expect(card.closest("details")).toBeNull();
  expect(document.querySelector("[data-subagent-panel]")).toBeNull();

  const open = [...card.querySelectorAll("button")].find((one) => one.textContent === "Open");
  if (!open) throw new Error("no Open button");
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

  // while it runs, what it does comes in as the watch tells it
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
