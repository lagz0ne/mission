import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { keyedRuns, lines, runs, type Line } from "@/paseo/feed";

import { inOrder } from "./in-order";
import { fakeLink, joined } from "./paseo-side";

// b-agents-move (the live sweep, agents-list on a busy codex agent: a line the reader saw moved 674-864 px while
// scrolled up). The chat's top is a run of steps, and the page before it, read back as the top comes in sight, ends in
// steps too: they join that run at its front. The run was keyed by its first step, so the join drew it as a new line,
// shut: a run the reader had opened closed under them, and all below it moved by its height. Now the run keeps its line.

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
  detail: { type: "shell", command: `step ${seq}`, output: "ok" },
  error: null,
});

test("an open run of steps at the chat's top stays open, the same line, when the page before ends in steps", async () => {
  const before = Promise.withResolvers<void>();
  const fake = fakeLink([], false, {
    timeline: async (_agent, _limit, _after, older) => {
      if (!older) {
        return pageOf(
          [
            [20, step(20)],
            [21, step(21)],
            [22, { type: "assistant_message", text: "Done." }],
          ],
          true,
        );
      }

      // the page before comes once the run is open
      await before.promise;
      return pageOf(
        [
          [18, { type: "assistant_message", text: "Earlier." }],
          [19, step(19)],
        ],
        false,
      );
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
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
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  const ids = () => inOrder(live.resolve(runs({ agent: "a1" })).get());

  await expect.poll(ids).toBe("20,21 22");
  const fold = host.querySelector("details[data-steps]");
  await act(async () => fold?.querySelector("summary")?.click());
  expect(fold?.hasAttribute("open")).toBe(true);

  await act(async () => before.resolve());
  await expect.poll(ids).toBe("18 19,20,21 22");
  // the same line, still open, now with the step that joined it
  expect(host.querySelector("details[data-steps]")).toBe(fold);
  expect(fold?.hasAttribute("open")).toBe(true);
  expect(fold?.textContent).toContain("step 19");

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

test("an open run of steps in a long chat stays open, the same line, as new lines come under it", async () => {
  const listeners = new Set<(message: TimelineMessage) => void>();
  // 23 lines: more than the newest 16, which draw first
  const rounds = Array.from({ length: 8 }, (_, at): [number, object][] => [
    [at * 3 + 1, { type: "user_message", text: `Q${at}`, messageId: `u${at}` }],
    [at * 3 + 2, step(at * 3 + 2)],
    [at * 3 + 3, { type: "assistant_message", text: `A${at} ${"word ".repeat(60)}` }],
  ]).flat();
  const fake = fakeLink([], false, {
    timeline: async () => pageOf(rounds.slice(0, -1), false),
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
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
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  const folds = () => [...host.querySelectorAll("details[data-steps]")];
  await expect.poll(() => folds().length).toBe(8);

  // each run opened, so the one at the edge of the newest 16 is among them as each line comes
  const opened = folds();
  await act(async () => opened.forEach((one) => one.querySelector("summary")?.click()));
  await expect.poll(() => opened.every((one) => one.hasAttribute("open"))).toBe(true);

  for (const seq of [24, 25, 26]) {
    const item = { type: "assistant_message", text: `New ${seq}`, messageId: `n${seq}` };
    const message: TimelineMessage = JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: "a1",
          event: { type: "timeline", provider: "claude", item },
          timestamp: "t24",
          seq,
          epoch: "e1",
        },
      }),
    );

    await act(async () => listeners.forEach((listener) => listener(message)));
    await expect.poll(() => host.textContent).toContain(`New ${seq}`);

    expect(folds().map((one) => opened.indexOf(one))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(opened.every((one) => one.hasAttribute("open"))).toBe(true);
  }

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});

const line = (at: number, item: object): Line =>
  JSON.parse(
    JSON.stringify({ agent: "a1", id: String(at), at, item, phase: "complete", time: `t${at}` }),
  );

test("a run split in two keeps its key on the part that holds its first step, and no two runs share a key", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const write = scope.controller(lines);
  const keyed = () => scope.resolve(keyedRuns({ agent: "a1" })).get();
  [20, 21].forEach((at) => write.set(line(at, step(at))));
  write.set(line(22, { type: "assistant_message", text: "Done." }));
  expect(keyed()).toBe("~20:20,21 22");

  // the page before ends in steps: they join the run, which keeps its key
  write.set(line(18, step(18)));
  write.set(line(19, step(19)));
  expect(keyed()).toBe("~20:18,19,20,21 22");

  // 19 turns out to launch a sub-agent: no step, so the run splits around it; the part with step 20 keeps its key
  write.set(line(19, { ...step(19), detail: { type: "sub_agent" } }));
  expect(keyed()).toBe("~18:18 19 ~20:20,21 22");

  await scope.close();
});
