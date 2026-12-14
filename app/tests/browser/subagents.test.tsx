import { exits } from "@tinkered/cli/test";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import type { Line } from "@/paseo/feed";
import { subagents, watchSubagents } from "@/paseo/subagents";
import { Tool } from "@/paseo/timeline";

import { fakeLink, joined } from "./paseo-side";

// The human, 12-14: "Subagents dont seem to show up on chat view". Under the Agent call that launched it, each
// sub-agent has a card: its state, its title, its worktree, and Open, which shows its own timeline in place.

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

const described = {
  id: "s1",
  parentAgentId: "a1",
  parentSubagentId: null,
  provider: "claude",
  title: "Config hunt",
  description: "Look for the config",
  status: "running",
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:01:00Z",
  toolCallId: "toolu_s1",
  cwd: "/wt/config-hunt",
  subtitle: null,
};

test("an Agent call shows its sub-agent's card; Open shows the sub-agent's timeline in place", async () => {
  const fake = fakeLink([], false, {
    call: async (method) => {
      if (method === "listProviderSubagents") {
        return JSON.parse(
          JSON.stringify({ parentAgentId: "a1", subagents: [described], error: null }),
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
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [],
  });
  const held = live.resolve(watchSubagents({ agent: "a1" })).watch(() => undefined);
  await expect.poll(() => live.resolve(subagents.where({ agent: "a1" })).get().length).toBe(1);

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Tool line={launch} />
      </ScopeProvider>,
    ),
  );

  const card = host.querySelector("[data-subagent=toolu_s1]");
  expect(card?.textContent).toContain("Config hunt");
  expect(card?.textContent).toContain("running");
  expect(card?.textContent).toContain("Explore · Look for the config");
  expect(card?.textContent).toContain("/wt/config-hunt");
  // the card is not inside the call's folded details: it shows with no tap
  expect(card?.closest("details")).toBeNull();

  const open = [...host.querySelectorAll("button")].find((one) => one.textContent === "Open");
  if (!open) throw new Error("no Open button");
  await act(async () => open.click());
  await expect.poll(() => card?.textContent ?? "").toContain("Found it in app/.");
  // a sub-agent's own Agent call shows as a call, with no card of its own yet
  expect(card?.textContent).toContain("Agent");
  expect(card?.querySelectorAll("[data-subagent]")).toHaveLength(0);

  const close = [...host.querySelectorAll("button")].find((one) => one.textContent === "Close");
  if (!close) throw new Error("no Close button");
  await act(async () => close.click());
  await expect.poll(() => card?.textContent ?? "").not.toContain("Found it in app/.");

  await act(async () => root.unmount());
  host.remove();
  held();
  await live.close();
});
