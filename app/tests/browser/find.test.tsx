import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider, useData } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { ChatActions, FindBar, Newest, Row } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { feeds, runs } from "@/paseo/feed";
import { finds, step } from "@/paseo/find";

import { inOrder } from "./in-order";
import { fakeLink, joined } from "./paseo-side";

// Find in a chat, as Paseo's find does: the daemon says where the matches are (a page at a time), and the chat goes to
// the newest first, then the one before or after. A match the chat has scrolls into view and lights up; an older one
// reads the items from it on, away from the newest until "Back to newest".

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

/** A page of the timeline as the daemon gives it. */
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

const newest = pageOf(
  [
    [100, { type: "user_message", text: "Find me now", messageId: "u100" }],
    [101, { type: "assistant_message", text: "Found.", messageId: "m101" }],
  ],
  true,
);

const old = pageOf(
  [
    [10, { type: "user_message", text: "Find me then", messageId: "u10" }],
    [11, { type: "assistant_message", text: "Long ago.", messageId: "m11" }],
  ],
  true,
);

/** The chat's lines as its body draws them (in a box that names its agent, as ChatBody's), with the find bar over them and
 * "Back to newest" below. */
function Chat() {
  const ids = inOrder(useData(runs({ agent: "a1" })));
  const away = useData(feeds.of({ agent: "a1" }))?.away ?? false;
  return (
    <div data-chat-agent="a1">
      <ChatActions agent="a1" />
      <FindBar agent="a1" />
      {ids
        .split(" ")
        .filter(Boolean)
        .map((id) => (
          <Row key={id} agent="a1" id={id} />
        ))}
      <Newest agent="a1" away={away} />
    </div>
  );
}

/** The button `label` names in `host`. */
function button(host: Element, label: string) {
  const found = host.querySelector(`button[aria-label="${label}"]`);
  if (!(found instanceof HTMLButtonElement)) throw new Error(`no ${label}`);
  return found;
}

test("find goes to the newest match, then older ones; an old one reads its items, and Back to newest returns", async () => {
  const asked: unknown[] = [];
  const fake = fakeLink([], false, {
    timeline: async (_agent, _limit, after) => {
      asked.push(after ?? "tail");
      return after?.seq === 9 ? old : newest;
    },
    call: async (_method, args) => {
      const { query, cursor } = JSON.parse(JSON.stringify(args[0]));
      if (query === "down") throw new Error("Paseo is down");
      if (query !== "find me") return { locations: [], nextCursor: null };
      // two pages of matches, oldest first
      return cursor === undefined
        ? { locations: [{ seq: 10, role: "user" }], nextCursor: 10 }
        : { locations: [{ seq: 100, role: "user" }], nextCursor: null };
    },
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
        <Chat />
      </ScopeProvider>,
    ),
  );
  const ids = () => inOrder(live.resolve(runs({ agent: "a1" })).get());
  const count = () => host.querySelector("[data-count]")?.textContent;
  const lit = () => CSS.highlights.get("find")?.size ?? 0;
  const query = () => {
    const input = host.querySelector('input[name="query"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("no find bar");
    return input;
  };
  await expect.poll(ids).toBe("100 101");
  expect(host.querySelector("[data-find]")).toBeNull();

  // no matches yet: nothing to step to
  expect(await live.run(step, { input: { agent: "a1", by: 1 } })).toEqual({ kind: "none" });

  await act(async () => button(host, "Find in chat").click());
  // the keys go to the bar at once
  await expect.poll(() => document.activeElement === query()).toBe(true);
  await userEvent.fill(query(), "find me");
  await userEvent.keyboard("{Enter}");
  await expect.poll(count).toBe("2/2");
  // the newest match is a line the chat has: no read, its words light up
  await expect.poll(lit).toBe(1);
  expect(asked).toEqual(["tail"]);

  await userEvent.click(button(host, "Older match"));
  await expect.poll(count).toBe("1/2");
  await expect.poll(ids).toBe("10 11");
  expect(asked).toEqual(["tail", { epoch: "e1", seq: 9 }]);
  expect(live.resolve(feeds.of({ agent: "a1" })).get()?.away).toBe(true);
  await expect.poll(lit).toBe(1);
  expect(CSS.highlights.get("find")?.values().next().value?.toString()).toBe("Find me");

  const back = host.querySelector("[data-newest]");
  if (!(back instanceof HTMLButtonElement)) throw new Error("no Back to newest");
  await userEvent.click(back);
  await expect.poll(ids).toBe("100 101");
  expect(live.resolve(feeds.of({ agent: "a1" })).get()?.away).toBe(false);
  expect(lit()).toBe(0);

  // no match, and a daemon that fails, say so
  await userEvent.fill(query(), "nothing here");
  await userEvent.keyboard("{Enter}");
  await expect.poll(count).toBe("No match");
  await userEvent.fill(query(), "down");
  await userEvent.keyboard("{Enter}");
  await expect.poll(count).toContain("Paseo is down");

  await userEvent.click(button(host, "Close find"));
  await expect.poll(() => host.querySelector("[data-find]")).toBeNull();
  expect(live.resolve(finds.of({ agent: "a1" })).get()).toBeUndefined();

  // opened again, it takes the keys again
  await act(async () => button(host, "Find in chat").click());
  await expect.poll(() => document.activeElement === query()).toBe(true);
  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
