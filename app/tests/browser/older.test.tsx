import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { Older } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { order } from "@/paseo/feed";

import { fakeLink, joined } from "./paseo-side";

// A chat whose newest page is all steps reads back to the agent's words; "Show older" at the top reads the page
// before, and goes once the daemon has no more.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions in this test");
  },
  api: () => {
    throw new Error("no Paseo API in this test");
  },
};

/** A page of the timeline as the daemon gives it: these items, and whether it has older ones. */
function pageOf(entries: [number, object][], hasOlder: boolean) {
  return JSON.parse(
    JSON.stringify({
      entries: entries.map(([seq, item]) => ({ seqStart: seq, timestamp: `t${seq}`, item })),
      endCursor: { epoch: "e1", seq: entries.at(-1)?.[0] ?? 0 },
      reset: false,
      hasOlder,
    }),
  );
}

const step = (seq: number) => ({
  type: "tool_call",
  callId: `c${seq}`,
  name: "Bash",
  status: "completed",
  detail: {},
  error: null,
});

const pages: Record<number, unknown> = {
  20: pageOf(
    [
      [18, { type: "assistant_message", text: "Earlier." }],
      [19, step(19)],
    ],
    true,
  ),
  18: pageOf([[17, { type: "user_message", text: "Go", messageId: "u1" }]], false),
};

test("Show older reads the page before the first line, and goes when there is no more", async () => {
  const fake = fakeLink([], false, {
    timeline: async (_agent, _limit, _after, before) =>
      before
        ? pages[before.seq]
        : pageOf(
            [
              [20, step(20)],
              [21, step(21)],
            ],
            true,
          ),
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <Older agent="a1" />
      </ScopeProvider>,
    ),
  );
  const ids = () => live.resolve(order({ agent: "a1" })).get();

  // the newest page is all steps: the chat read back to the agent's words, and more wait above
  await expect.poll(ids).toBe("18 19,20,21");
  await expect.poll(() => host.querySelector("[data-older]")?.textContent).toBe("Show older");

  await act(async () => host.querySelector<HTMLElement>("[data-older]")?.click());
  await expect.poll(ids).toBe("17 18 19,20,21");
  await expect.poll(() => host.querySelector("[data-older]")).toBeNull();

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
