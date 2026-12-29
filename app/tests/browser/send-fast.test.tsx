import { exits } from "@tinkered/cli/test";
import { makeTestClock, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { chatPlaces } from "@/paseo/far-homes";
import { deliver } from "@/paseo/feed";
import { outbox } from "@/paseo/outbox";
import { editBack, sendAgain, takeBack } from "@/paseo/sending";
import { running } from "@/paseo/state";
import { nextProfiles, pick, planProfile } from "@/paseo/tune";
import { leaving } from "@/shell/stale";
import { sendsHeld } from "@/shell/update";
import { pongRounds } from "@/shell/wake";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// Sending feels instant (the human, 12-24): the message stands in the chat at once, in the look its line will have, and
// the line takes its place by the id the tab gave it (sending.ts, outgoing.tsx). Messages to one agent go in the order
// sent; one that fails holds the ones after it, and nothing is sent again by itself.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("no subscriptions here");
  },
  api: () =>
    JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
};

const entry = (status: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "Builder",
        status,
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-24T10:00:00Z",
        updatedAt: "2026-12-24T10:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

const page = JSON.parse(
  JSON.stringify({
    entries: [
      {
        seqStart: 1,
        timestamp: "2026-12-24T10:00:00Z",
        item: { type: "user_message", text: "Start", messageId: "u1" },
      },
      {
        seqStart: 2,
        timestamp: "2026-12-24T10:00:01Z",
        item: { type: "assistant_message", text: "Ready." },
      },
    ],
    endCursor: { epoch: "e1", seq: 2 },
    reset: false,
    hasOlder: false,
  }),
);

/** One send the daemon got, held until the test answers it. */
type Held = { text: string; id?: string; answer: (failed?: Error) => void };

/**
 * The chat of agent a1 (`status`) on a fake daemon that holds each send until the test answers it; `line` streams the
 * message's line, with the id it was sent with. `unsentFirst`: the first send fails in the tab, sent nothing.
 */
async function open(
  o: {
    status?: string;
    unsentFirst?: boolean;
    offlineRetry?: boolean;
    link?: { down: boolean; tries?: number };
    clock?: ReturnType<typeof makeTestClock>;
    promote?: (args: readonly unknown[], server?: string) => Promise<unknown>;
    model?: Promise<void>;
    routes?: string[];
    width?: number;
  } = {},
) {
  const listeners = new Set<(message: TimelineMessage) => void>();
  const held: Held[] = [];
  const actions: string[] = [];
  const extra: unknown[] = [];
  const seq = { at: 2 };
  const follows: { ended?: () => void } = {};
  const hold = (text: string, id?: string) =>
    new Promise<void>((done, fail) => {
      held.push({ text, id, answer: (failed) => (failed ? fail(failed) : done()) });
    });
  const holdMessage = (args: readonly unknown[], via?: string) => {
    o.routes?.push(via ?? "home");
    const options = args[2];
    const id =
      options && typeof options === "object" && "messageId" in options
        ? options.messageId
        : undefined;
    return hold(String(args[1]), typeof id === "string" ? id : undefined);
  };
  const fake = fakeLink([entry(o.status ?? "idle")], false, {
    // a read of the whole chat brings the lines put in `extra` (a reconnect, a reload of the feed)
    timeline: async () =>
      extra.length
        ? {
            ...page,
            entries: [...page.entries, ...extra],
            endCursor: { epoch: "e1", seq: 2 + extra.length },
            reset: true,
          }
        : page,
    follow: (_agent, listener, _server, ended) => {
      follows.ended = ended;
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (_agent: string, text: string, _server?: string, id?: string) => hold(text, id),
    call: async (method, args, via) => {
      if (method === "promoteAgentQueueItem") return o.promote?.(args, via);
      if (method === "setAgentModel") return o.model;
      if (method === "sendAgentMessage") return holdMessage(args, via);

      const act = new Map([
        ["cancelAgent", () => "stop"],
        ["switchAgentProvider", () => "switch " + Reflect.get(Object(args[1]), "text")],
      ]).get(method);
      if (act) actions.push(act());
      if (method === "listProviderSubagents") return { subagents: [] };
      return [];
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  // the first send fails before it leaves the tab; the next ones are held as the fake daemon holds them
  const unsent = preset(deliver, async (_, { input }) => {
    if (held.length === (o.offlineRetry ? 1 : 0)) {
      held.push({ text: input.text, id: input.messageId, answer: () => undefined });
      throw Object.assign(bridge.api.fault.make("agent.send", "invalid", { sent: false }, "t1"), {
        sent: false,
      });
    }
    await hold(input.text, input.messageId);
    return { kind: "sent" } as const;
  });
  const linkWait = preset(deliver, async (_, { input }) => {
    if (o.link?.down) {
      o.link.tries = (o.link.tries ?? 0) + 1;
      throw Object.assign(bridge.api.fault.make("agent.send", "link", { sent: false }, "t1"), {
        sent: false,
      });
    }
    await hold(input.text, input.messageId);
    return { kind: "sent" } as const;
  });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [
      preset(backend.daemon, async () => daemon),
      ...(o.link ? [linkWait] : []),
      ...(o.unsentFirst || o.offlineRetry ? [unsent] : []),
    ],
    clock: o.clock,
  });
  const host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;height:700px;width:${o.width ?? 390}px`;
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );
  await expect.poll(() => host.textContent).toContain("Ready.");
  const field = host.querySelector("textarea");
  if (!field) throw new Error("no composer");

  const send = (text: string, queue = false) =>
    act(async () => {
      field.value = text;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: queue, bubbles: true }),
      );
    });
  // the daemon streams the line of held send `at`, with its id
  const line = (at: number) => {
    const one = held[at];
    if (!one) throw new Error(`no send ${at}`);
    seq.at += 1;
    const message: TimelineMessage = JSON.parse(
      JSON.stringify({
        type: "agent_stream",
        payload: {
          agentId: "a1",
          event: {
            type: "timeline",
            provider: "claude",
            item: { type: "user_message", text: one.text, messageId: one.id ?? `d${seq.at}` },
          },
          timestamp: "2026-12-24T10:01:00Z",
          seq: seq.at,
          epoch: "e1",
        },
      }),
    );
    return act(async () => listeners.forEach((listener) => listener(message)));
  };
  const answer = (at: number, failed?: Error) => act(async () => held[at]?.answer(failed));
  const said = (text: string) =>
    [...host.querySelectorAll("[data-chat-column] [data-said]")].filter(
      (one) => one.textContent === text,
    );
  const row = (text: string) => said(text)[0]?.closest<HTMLElement>("[data-outgoing], [data-at]");
  const must = (text: string) => {
    const found = row(text);
    if (!found) throw new Error(`no row for ${text}`);
    return found;
  };
  const close = async () => {
    held.forEach((one) => one.answer());
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  // the follow ends (a reconnect); the whole chat, read again, has the first send's line, by the daemon's id and the tab's
  const reload = () => {
    const first = held[0];
    if (!first || !follows.ended) throw new Error("no send or no follow");
    extra.push({
      seqStart: 3,
      timestamp: "2026-12-24T10:01:00Z",
      item: {
        type: "user_message",
        text: first.text,
        messageId: "daemon-3",
        clientMessageId: first.id,
      },
    });
    follows.ended();
  };
  return {
    reload,
    actions,
    extra,
    listeners,
    live,
    host,
    field,
    held,
    send,
    line,
    answer,
    said,
    row,
    must,
    close,
  };
}

test("the message stands in the chat at once; its line takes its place, one copy, the same height, then the mark goes", async () => {
  const ui = await open();
  try {
    await ui.send("Look at the send path and tell me where the time goes, then make it faster");
    // at once: in the chat, on its way, the box empty
    expect(
      ui
        .must("Look at the send path and tell me where the time goes, then make it faster")
        .matches("[data-outgoing]"),
    ).toBe(true);
    expect(
      ui
        .must("Look at the send path and tell me where the time goes, then make it faster")
        .querySelector("[data-sending]"),
    ).not.toBeNull();
    expect(ui.field.value).toBe("");
    await expect.poll(() => ui.held.length).toBe(1);
    expect(ui.held[0]?.id).toMatch(/^mission-human-[0-9a-f-]{36}$/);
    const before = ui
      .must("Look at the send path and tell me where the time goes, then make it faster")
      .getBoundingClientRect();
    const place = (box: DOMRect) => [box.top, box.height, box.width];

    // the line comes before the answer: it takes the place, and keeps the mark until the daemon answers
    await ui.line(0);
    await expect
      .poll(() =>
        ui
          .row("Look at the send path and tell me where the time goes, then make it faster")
          ?.matches("[data-at]"),
      )
      .toBe(true);
    expect(
      ui.said("Look at the send path and tell me where the time goes, then make it faster"),
    ).toHaveLength(1);
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    const after = ui
      .must("Look at the send path and tell me where the time goes, then make it faster")
      .getBoundingClientRect();
    expect(place(after)).toEqual(place(before));
    expect(
      ui
        .must("Look at the send path and tell me where the time goes, then make it faster")
        .querySelector("[data-sending]"),
    ).not.toBeNull();

    expect(ui.host.querySelector("[data-you]:has([data-sending]) [data-chat-time]")).toBeNull();
    await ui.answer(0);
    await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();
    expect(
      ui.said("Look at the send path and tell me where the time goes, then make it faster"),
    ).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("stale retry, edit and remove actions leave an in-flight send alone", async () => {
  const ui = await open();
  try {
    await ui.send("already going");
    await expect.poll(() => ui.held.length).toBe(1);
    const id = ui.held[0]?.id;
    if (!id) throw new Error("missing message id");

    const input = { agent: "a1", id };
    expect(await ui.live.run(sendAgain, { input })).toEqual({ kind: "gone" });
    expect(ui.live.run(editBack, { input })).toEqual({ kind: "kept" });
    expect(ui.live.run(takeBack, { input })).toEqual({ kind: "kept" });

    expect(ui.field.value).toBe("");
    expect(ui.held).toHaveLength(1);
    expect(ui.must("already going").querySelector("[data-sending]")).not.toBeNull();
  } finally {
    await ui.close();
  }
});

test("two equal messages in a row: both stand, the second goes after the first, each with its own id and line", async () => {
  const ui = await open();
  try {
    await ui.send("again");
    await ui.send("again");
    expect(ui.said("again")).toHaveLength(2);
    await expect.poll(() => ui.held.length).toBe(1);
    await new Promise((done) => setTimeout(done, 100));
    expect(ui.held).toHaveLength(1);

    await ui.answer(0);
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held[1]?.id).not.toBe(ui.held[0]?.id);
    await ui.answer(1);
    await ui.line(0);
    await ui.line(1);
    await expect.poll(() => ui.host.querySelector("[data-outgoing]")).toBeNull();
    expect(ui.said("again")).toHaveLength(2);
  } finally {
    await ui.close();
  }
});

test("could not confirm: the ones after it wait; Send again uses the same id; nothing goes by itself", async () => {
  const ui = await open();
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.send("second");
    await ui.answer(0, new Error("No reply"));

    await expect
      .poll(() => ui.row("first")?.querySelector("[data-trouble=unclear]"))
      .not.toBeNull();
    expect(ui.row("first")?.textContent).toContain("Look in the chat before you send it again");
    expect(ui.row("second")?.querySelector("[data-waits=blocked]")?.textContent).toBe(
      "Waits for the message above",
    );
    await new Promise((done) => setTimeout(done, 300));
    expect(ui.held).toHaveLength(1);

    await act(async () =>
      ui.row("first")?.querySelector<HTMLButtonElement>("[data-again]")?.click(),
    );
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held[1]).toEqual(expect.objectContaining({ text: "first", id: ui.held[0]?.id }));
    await ui.answer(1);
    await expect.poll(() => ui.held.length).toBe(3);
    expect(ui.held[2]?.text).toBe("second");
  } finally {
    await ui.close();
  }
});

test("its line comes after a failure: it went, and the ones after it go on", async () => {
  const ui = await open();
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.send("second");
    await ui.answer(0, new Error("No reply"));
    await expect.poll(() => ui.host.querySelector("[data-trouble]")).not.toBeNull();

    await ui.line(0);
    await expect.poll(() => ui.host.querySelector("[data-trouble]")).toBeNull();
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held[1]?.text).toBe("second");
  } finally {
    await ui.close();
  }
});

test("not sent: Remove lets the next go; Edit puts the words back in a clear box", async () => {
  const ui = await open({ unsentFirst: true });
  try {
    await ui.send("first");
    await expect.poll(() => ui.row("first")?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(ui.row("first")?.textContent).toContain("Not sent.");
    await ui.send("second");
    expect(ui.row("second")?.querySelector("[data-waits=blocked]")).not.toBeNull();

    await act(async () =>
      ui.row("second")?.querySelector<HTMLButtonElement>("[data-edit]")?.click(),
    );
    expect(ui.row("second")).toBeUndefined();
    expect(ui.field.value).toBe("second");
    expect(ui.row("first")?.querySelector<HTMLButtonElement>("[data-edit]")?.disabled).toBe(true);

    await act(async () =>
      ui.row("first")?.querySelector<HTMLButtonElement>("[data-remove]")?.click(),
    );
    expect(ui.row("first")).toBeUndefined();
    await ui.send("second");
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held[1]?.text).toBe("second");
  } finally {
    await ui.close();
  }
});

test("a message for after the running turn says so until its line comes", async () => {
  const ui = await open({ status: "running" });
  try {
    await ui.send("after this", true);
    await expect.poll(() => ui.held.length).toBe(1);

    await ui.answer(0);
    await expect
      .poll(() => ui.row("after this")?.querySelector("[data-waits=queued]")?.textContent)
      .toBe("Sends after this turn");

    await ui.line(0);
    await expect.poll(() => ui.host.querySelector("[data-waits]")).toBeNull();
    expect(ui.said("after this")).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("a plugin's slash command goes to the plugin and does not stand in the chat, nor hold the next message", async () => {
  const ui = await open();
  try {
    const told: object[] = [];
    const command = (name: string, onSubmit: (context: object) => void) => ({
      slot: "slash" as const,
      name,
      description: name,
      argumentHint: "",
      context: "agent" as const,
      onSubmit,
    });
    ui.live.controller(running).set({
      genui: {
        plugin: "genui",
        installation: JSON.parse("{}"),
        Frame: () => null,
        capabilities: {},
        items: [
          command("hello", (context) => void told.push(context)),
          command("broken", () => {
            throw new Error("broken command");
          }),
        ],
      },
    });

    await ui.send("/hello there");
    await ui.send("plain words");
    await expect.poll(() => told.length).toBe(1);
    expect(ui.said("/hello there")).toHaveLength(0);
    await expect.poll(() => ui.held.map((one) => one.text)).toEqual(["plain words"]);

    await ui.send("/broken");
    await expect
      .poll(() => ui.row("/broken")?.querySelector("[data-trouble]")?.textContent)
      .toContain("broken command");
  } finally {
    await ui.close();
  }
});

test("Stop returns while a send hangs", async () => {
  const ui = await open({ status: "running" });
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    await expect
      .poll(() => ui.host.querySelector('[aria-label="Stop"]')?.checkVisibility(), {
        timeout: 1600,
      })
      .toBe(true);
  } finally {
    await ui.close();
  }
});

test("a fast reply keeps a second tap on Send from stopping the turn", async () => {
  await browser.viewport(390, 844);
  const ui = await open({ status: "running" });
  try {
    const button = ui.host.querySelector<HTMLButtonElement>('[aria-label="Send"]');
    if (!button) throw new Error("no Send");
    await act(async () => {
      ui.field.value = "steer";
      ui.field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const box = button.getBoundingClientRect();
    const tap = () =>
      document
        .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
        ?.closest("button")
        ?.click();

    await act(async () => tap());
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.answer(0);
    await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();

    await act(async () => tap());
    await expect
      .poll(() => ui.host.querySelector('[aria-label="Stop"]')?.checkVisibility())
      .toBe(true);
    expect(ui.actions).toEqual([]);
    expect(ui.held).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("a profile picked after the second Send belongs to the third message", async () => {
  await browser.viewport(1400, 900);
  const ui = await open();
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.send("second");
    ui.live.run(planProfile, {
      input: {
        agent: "a1",
        choice: { provider: "other", mode: null, source: { provider: "claude", mode: null } },
      },
    });
    await ui.send("third");

    await ui.answer(0);
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held.map((one) => one.text)).toEqual(["first", "second"]);
    await ui.answer(1);
    await expect.poll(() => ui.actions).toEqual(["switch third"]);
  } finally {
    await ui.close();
  }
});

test("Edit gives a message's profile back to the box; Remove drops it", async () => {
  const ui = await open({ unsentFirst: true });
  const pick = () => ui.live.controller(nextProfiles).get().a1;
  try {
    await ui.send("first");
    await expect.poll(() => ui.row("first")?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    ui.live.run(planProfile, {
      input: {
        agent: "a1",
        choice: { provider: "kept", mode: null, source: { provider: "claude", mode: null } },
      },
    });
    await ui.send("second");
    ui.live.run(planProfile, {
      input: {
        agent: "a1",
        choice: { provider: "dropped", mode: null, source: { provider: "claude", mode: null } },
      },
    });
    await ui.send("third");
    expect(pick()).toBeUndefined();

    await act(async () =>
      ui.row("third")?.querySelector<HTMLButtonElement>("[data-remove]")?.click(),
    );
    expect(ui.row("third")).toBeUndefined();
    expect(pick()).toBeUndefined();

    await act(async () =>
      ui.row("second")?.querySelector<HTMLButtonElement>("[data-edit]")?.click(),
    );
    expect(ui.field.value).toBe("second");
    expect(pick()).toEqual({
      provider: "kept",
      mode: null,
      source: { provider: "claude", mode: null },
    });
  } finally {
    await ui.close();
  }
});

test("the browser asks before leaving only while a message waits, is on its way or was not sent; not for the app's own reload", async () => {
  const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const ui = await open({ unsentFirst: true });
  const held = () => ui.live.controller(sendsHeld).get();
  try {
    expect(leave()).toBe(true);
    await ui.send("first");
    await expect.poll(() => ui.host.querySelector("[data-trouble=unsent]")).not.toBeNull();
    // not sent: it asks
    expect(leave()).toBe(false);
    expect(held()).toBe(false);

    await ui.send("second");
    // waiting behind it: a self update waits
    expect(held()).toBe(true);
    await act(async () =>
      ui.row("first")?.querySelector<HTMLButtonElement>("[data-remove]")?.click(),
    );
    await expect.poll(() => ui.held.length).toBe(2);
    expect(leave()).toBe(false);
    // the app reloads for a new build: no question
    ui.live.controller(leaving).set(true);
    expect(leave()).toBe(true);
    ui.live.controller(leaving).set(false);

    // could not confirm: kept for after the reload, so no question
    await ui.answer(1, new Error("No reply"));
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();
    expect(leave()).toBe(true);
    expect(held()).toBe(false);
  } finally {
    await ui.close();
  }
});

test("a reload keeps the messages not done, shows them to send again, and sends none by itself", async () => {
  const first = await open({ unsentFirst: true });
  try {
    await first.send("A");
    await expect.poll(() => first.host.querySelector("[data-trouble=unsent]")).not.toBeNull();

    await first.send("B");
    await expect.poll(() => first.host.querySelector("[data-waits=blocked]")).not.toBeNull();
    expect(first.held).toHaveLength(1);
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
  } finally {
    await first.close();
  }

  const fresh = await open();
  try {
    expect(sessionStorage.getItem("mission.pending-sends")).toBeNull();
    expect(fresh.said("A")).toHaveLength(1);
    expect(fresh.said("B")).toHaveLength(1);
    // in plain words; the raw reason only in the title
    expect(fresh.row("B")?.querySelector("[data-trouble=unsent]")?.textContent).toContain(
      "Not sent. Page reloaded.",
    );
    await new Promise((done) => setTimeout(done, 200));
    expect(fresh.held).toHaveLength(0);

    await act(async () =>
      fresh.row("A")?.querySelector<HTMLButtonElement>("[data-again]")?.click(),
    );
    await expect.poll(() => fresh.held.map((one) => one.text)).toEqual(["A"]);
  } finally {
    await fresh.close();
  }
});

test("a restore reads each kept message on its own; one too big keeps its words and says so", async () => {
  const id = (n: number) => `mission-human-0b6c3f0e-5a1d-4c55-9f3a-2d8e7b1c4a9${n}`;
  const kept = (n: number, text: string) => ({
    id: id(n),
    agent: "a1",
    at: n,
    queue: false,
    command: false,
    text,
    images: [],
    uncertain: false,
  });
  sessionStorage.setItem(
    "mission.pending-sends",
    JSON.stringify([{ id: "not an id" }, kept(1, "good one"), kept(2, "after it")]),
  );
  const ui = await open();
  try {
    expect(ui.said("good one")).toHaveLength(1);
    expect(ui.said("after it")).toHaveLength(1);
    expect(sessionStorage.getItem("mission.pending-sends")).toBeNull();

    // the store refuses the pictures: the words are kept, without them
    const picture = { mimeType: "image/png", data: "A".repeat(64) };
    const store = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (value.includes(picture.data)) throw new DOMException("full", "QuotaExceededError");
      store.mockRestore();
      this.setItem(key, value);
    });
    ui.live.controller(outbox).set({
      agent: "a1",
      id: id(3),
      at: 3,
      stand: "unsent",
      queue: false,
      command: false,
      error: "",
      landed: false,
      took: 0,
      body: () => ({ text: "with a picture", images: [picture] }),
    });
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    store.mockRestore();
  } finally {
    await ui.close();
  }

  const fresh = await open();
  try {
    expect(fresh.row("with a picture")?.textContent).toContain(
      "Its pictures were too big to keep.",
    );
    expect(fresh.row("with a picture")?.querySelector("[data-sent-file]")).toBeNull();
  } finally {
    await fresh.close();
    sessionStorage.removeItem("mission.pending-sends");
  }
});

test("not sent says why in plain words; the raw reason is in the title", async () => {
  const ui = await open({ unsentFirst: true });
  try {
    await ui.send("first");
    const trouble = () => ui.row("first")?.querySelector<HTMLElement>("[data-trouble=unsent] p");
    await expect.poll(() => trouble()?.textContent).toBe("Not sent. The app could not read it.");
    expect(trouble()?.title).toContain("agent.send: invalid");
  } finally {
    await ui.close();
  }
});

test("a read of the whole chat again brings the line: it takes the message's place, no double", async () => {
  const ui = await open();
  try {
    await ui.send("comes back on a reload");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.answer(0);
    await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();
    expect(ui.row("comes back on a reload")?.matches("[data-outgoing]")).toBe(true);

    ui.extra.push({
      seqStart: 3,
      timestamp: "2026-12-24T10:01:00Z",
      item: { type: "user_message", text: "comes back on a reload", messageId: ui.held[0]?.id },
    });
    const restored: TimelineMessage = JSON.parse(
      JSON.stringify({ type: "agent.timeline.subscription_restored", payload: { agentId: "a1" } }),
    );
    await act(async () => ui.listeners.forEach((listener) => listener(restored)));
    await expect.poll(() => ui.row("comes back on a reload")?.matches("[data-at]")).toBe(true);
    expect(ui.said("comes back on a reload")).toHaveLength(1);
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
  } finally {
    await ui.close();
  }
});

for (const width of [390, 1280]) {
  test(`a long message keeps its box and its copy button in place at ${width}: on its way, as its line, and done`, async () => {
    await browser.viewport(width, 844);
    const ui = await open({ width });
    const text =
      "Do the same for the page of one mission: first the road, then the chat, and keep the place where I was reading when I come back to it from another page.";
    const controls = () =>
      [
        ...ui
          .must(text)
          .querySelectorAll("[data-chat-time], [aria-label='Copy message'], [aria-label^=Rewind]"),
      ].filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
        .length;

    const boxes = () =>
      ["[data-said]", "[aria-label='Copy message']"].map((part) => {
        const box = ui.must(text).querySelector(part)?.getBoundingClientRect();
        return [box?.left, box?.top, box?.width, box?.height];
      });
    try {
      await ui.send(text);
      await expect.poll(() => ui.held.length).toBe(1);
      const going = boxes();
      expect(controls()).toBe(0);
      expect(ui.must(text).querySelector("[data-sending]")).not.toBeNull();
      expect(going[0]?.[2]).toBeGreaterThan(0.93 * ui.must(text).getBoundingClientRect().width);

      await ui.line(0);
      await expect.poll(() => ui.row(text)?.matches("[data-at]")).toBe(true);
      expect(ui.must(text).querySelector("[aria-label^=Rewind]")).not.toBeNull();
      expect(boxes()).toEqual(going);
      expect(controls()).toBe(0);

      await ui.answer(0);
      await expect.poll(() => ui.must(text).querySelector("[data-sending]")).toBeNull();
      expect(boxes()).toEqual(going);
      expect(controls()).toBe(3);
    } finally {
      await ui.close();
    }
  });
}

test("a message that was not sent keeps the width it had on its way", async () => {
  const ui = await open({ unsentFirst: true });
  const text =
    "Do the same for the page of one mission: first the road, then the chat, and keep the place where I was reading.";
  try {
    await ui.send(text);
    await expect.poll(() => ui.host.querySelector("[data-trouble=unsent]")).not.toBeNull();

    const row = ui.must(text).getBoundingClientRect();
    const said = ui.said(text)[0]?.getBoundingClientRect();
    expect(said?.right).toBeCloseTo(row.right, 0);
    expect(said?.width).toBeCloseTo(0.94 * row.width, 0);
  } finally {
    await ui.close();
  }
});

test("a full feed reload confirms the original id after a failed reply and releases the next send", async () => {
  const ui = await open();
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    expect(ui.must("first").querySelector("[aria-label^=Rewind]")).toBeNull();
    await ui.send("second");
    await ui.answer(0, new Error("No reply"));
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();

    ui.reload();
    await expect.poll(() => ui.row("first")?.matches("[data-at]")).toBe(true);
    await expect.poll(() => ui.held.map((one) => one.text)).toEqual(["first", "second"]);
    expect(ui.said("first")).toHaveLength(1);
    expect(ui.must("first").querySelector("[aria-label^=Rewind]")).not.toBeNull();
    expect(ui.host.querySelector("[data-trouble]")).toBeNull();
  } finally {
    await ui.close();
  }
});

test("an offline retry cannot overrule the original send's line on reconnect", async () => {
  const ui = await open({ offlineRetry: true });
  try {
    await ui.send("first");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.answer(0, new Error("Lost reply"));
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();
    await act(async () =>
      ui.must("first").querySelector<HTMLButtonElement>("[data-again]")?.click(),
    );
    await expect.poll(() => ui.held.length).toBe(2);
    expect(ui.held[1]?.id).toBe(ui.held[0]?.id);

    await ui.send("second");
    await expect.poll(() => ui.host.querySelector("[data-trouble]")).not.toBeNull();
    const status = ui.host.querySelector("[data-trouble]")?.getAttribute("data-trouble");

    ui.reload();
    await expect.poll(() => ui.row("first")?.matches("[data-at]")).toBe(true);
    expect(ui.said("first")).toHaveLength(1);
    await expect.poll(() => ui.held[2]?.text).toBe("second");
    expect(ui.host.querySelector("[data-trouble]")).toBeNull();
    expect(status).toBe("unclear");
  } finally {
    await ui.close();
  }
});

test("a matching line wins when the daemon later reports a failure", async () => {
  const ui = await open();
  try {
    await ui.send("line first");
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.line(0);
    await expect.poll(() => ui.row("line first")?.matches("[data-at]")).toBe(true);

    await ui.answer(0, new Error("Refused"));
    await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();
    expect(ui.host.querySelector("[data-trouble]")).toBeNull();
    expect(ui.said("line first")).toHaveLength(1);
  } finally {
    await ui.close();
  }
});

test("a message stays put if its route changes during a model pick", async () => {
  const gate = Promise.withResolvers<void>();
  const routes: string[] = [];
  const ui = await open({ model: gate.promise, routes });
  try {
    // home lists the id too: the page on screen says whose it is
    const goes = (server: string) =>
      ui.live.resolve(chatPlaces).of([{ agent: "a1", server }])(null);
    goes("srv-first");
    const picked = ui.live.run(pick, {
      input: { agent: "a1", provider: "claude", sets: [{ control: "model", value: "m1" }] },
    });
    await ui.send("private");
    await expect.poll(() => ui.live.controller(outbox).get()[0]?.stand).toBe("sending");
    goes("srv-other");
    gate.resolve();
    await picked;

    const trouble = () => ui.row("private")?.querySelector("[data-trouble=unsent]");
    await expect.poll(() => trouble()?.textContent).toContain("Its server is not the one");
    expect(routes).toEqual([]);
    expect(ui.held).toHaveLength(0);

    // A retry keeps the original destination. Edit and a fresh Send choose the current chat.
    await act(async () => trouble()?.querySelector<HTMLButtonElement>("[data-again]")?.click());
    await expect.poll(() => trouble()?.textContent).toContain("Its server is not the one");
    expect(routes).toEqual([]);
    expect(ui.held).toHaveLength(0);

    await act(async () => trouble()?.querySelector<HTMLButtonElement>("[data-edit]")?.click());
    await expect.poll(() => ui.host.querySelector("textarea")?.value).toBe("private");
    await act(async () => ui.host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click());
    await expect.poll(() => routes).toEqual(["srv-other"]);
    expect(ui.held.map((one) => one.text)).toEqual(["private"]);
  } finally {
    gate.resolve();
    await ui.close();
  }
});

test.each(["Send twice", "Enter then Send", "Queue twice", "Enter then Queue"])(
  "%s in one tick uses the draft only once",
  async (gesture) => {
    await browser.viewport(390, 844);
    const ui = await open({ status: "running" });
    try {
      const selector = gesture.includes("Queue") ? '[name="queue"]' : '[aria-label="Send"]';
      const button = ui.host.querySelector<HTMLButtonElement>(selector);
      if (!button) throw new Error("missing submit button");
      await act(async () => {
        ui.field.value = "once";
        ui.field.dispatchEvent(new Event("input", { bubbles: true }));
      });

      if (gesture.startsWith("Enter")) {
        ui.field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      } else {
        button.click();
      }
      button.click();

      await expect.poll(() => ui.held.length).toBe(1);
      const sent = ui.live.controller(outbox).get();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.queue).toBe(gesture === "Queue twice");
      expect(ui.field.value).toBe("");
      await ui.answer(0);
      await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();
      expect(ui.held).toHaveLength(1);
      expect(ui.actions).toEqual([]);
    } finally {
      await ui.close();
    }
  },
);

test("a refused whitespace-only submission leaves the box untouched", async () => {
  const ui = await open();
  try {
    await ui.send("   ");
    expect(ui.field.value).toBe("   ");
    expect(ui.live.controller(outbox).get()).toHaveLength(0);
    expect(ui.held).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test("Send now promotes the queued row once and a late answer never brings it back", async () => {
  const response = Promise.withResolvers<unknown>();
  const promote = vi.fn(() => response.promise);
  const ui = await open({ status: "running", promote });
  try {
    await ui.send("Bring the review forward", true);
    await expect.poll(() => ui.held.length).toBe(1);
    const button = () =>
      Array.from(ui.must("Bring the review forward").querySelectorAll("button")).find(
        (b) => b.textContent === "Send now",
      );
    expect(button()).toBeUndefined();

    await ui.answer(0);
    await expect.poll(() => button()).toBeDefined();
    const tap = button();
    await act(async () => {
      tap?.click();
      tap?.click();
    });

    expect(promote).toHaveBeenCalledExactlyOnceWith(["a1", ui.held[0]?.id, "steer"], undefined);
    expect(ui.said("Bring the review forward")).toHaveLength(1);
    await ui.line(0);
    await act(async () => response.resolve({ promoted: true }));

    expect(ui.held).toHaveLength(1);
    expect(ui.said("Bring the review forward")).toHaveLength(1);
    expect(button()).toBeUndefined();
  } finally {
    response.resolve({ promoted: true });
    await ui.close();
  }
});

test.each([
  ["refused", { promoted: false, reason: "not_found" }, "This message is no longer in the queue."],
  ["dispatching", { promoted: false, reason: "already_dispatching" }, "Already sending."],
  ["lost", null, "The server didn’t confirm Send now. Check the chat."],
  ["accepted", { promoted: true }, ""],
] as const)("Send now: %s keeps one message until its line arrives", async (_, answer, words) => {
  const ui = await open({
    status: "running",
    promote: async () => {
      if (!answer) throw Error("lost");
      return answer;
    },
  });
  try {
    await ui.send("After this turn", true);
    await expect.poll(() => ui.held.length).toBe(1);
    await ui.answer(0);
    const row = () => ui.must("After this turn");

    const action = () =>
      Array.from(row().querySelectorAll("button")).find((b) => b.textContent === "Send now");
    await expect.poll(() => action()).toBeDefined();
    await act(async () => action()?.click());
    if (words) await expect.poll(() => row().textContent).toContain(words);
    else await expect.poll(() => row().querySelector("[data-waits]")).toBeNull();

    expect(ui.said("After this turn")).toHaveLength(1);
    await ui.line(0);
    expect(ui.said("After this turn")).toHaveLength(1);
    expect(ui.held).toHaveLength(1);

    await expect.poll(() => row().querySelector("[data-waits]")).toBeNull();
  } finally {
    await ui.close();
  }
});

test("a send that never left waits for the connection and goes by itself once, with the same id", async () => {
  const link = { down: true };
  const ui = await open({ link });
  try {
    await ui.send("waiting one");
    const row = () => ui.row("waiting one");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    expect(row()?.textContent).not.toContain("Not sent");
    expect(row()?.textContent).not.toContain("Could not confirm");
    const id = row()?.getAttribute("data-outgoing");
    expect(id).toMatch(/^mission-human-/);
    expect(ui.held).toHaveLength(0);

    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await expect.poll(() => ui.held.length, { timeout: 3000 }).toBe(1);
    expect(ui.held[0]?.text).toBe("waiting one");
    expect(ui.held[0]?.id).toBe(id);
    await new Promise((done) => setTimeout(done, 500));
    expect(ui.held).toHaveLength(1);
    await ui.answer(0);
    await expect.poll(() => ui.host.querySelector("[data-waits=link]")).toBeNull();
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("two messages waiting for the connection keep their order", async () => {
  const link = { down: true };
  const ui = await open({ link });
  try {
    await ui.send("first waiting");
    await ui.send("second waiting");
    await expect
      .poll(() => ui.row("first waiting")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const rows = ui.live
      .controller(outbox)
      .where({ agent: "a1" })
      .get()
      .toSorted((a, b) => a.at - b.at);
    expect(rows.map((one) => one.body().text)).toEqual(["first waiting", "second waiting"]);

    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await expect
      .poll(() => ui.held.map((one) => one.text), { timeout: 3000 })
      .toEqual(["first waiting"]);
    expect(ui.held[0]?.id).toBe(rows[0]?.id);

    await ui.answer(0);
    await expect
      .poll(() => ui.held.map((one) => one.text), { timeout: 3000 })
      .toEqual(["first waiting", "second waiting"]);
    expect(ui.held.map((one) => one.id)).toEqual(rows.map((one) => one.id));
    await new Promise((done) => setTimeout(done, 400));
    expect(ui.held).toHaveLength(2);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("a send that left without an answer is not sent again by itself", async () => {
  const ui = await open();
  try {
    await ui.send("left once");
    await expect.poll(() => ui.held.length).toBe(1);

    await ui.answer(0, new Error("No reply"));
    await expect.poll(() => ui.host.querySelector("[data-trouble=unclear]")).not.toBeNull();

    await act(async () => ui.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 600));
    expect(ui.held).toHaveLength(1);
    expect(ui.host.querySelector("[data-trouble=unclear]")?.textContent).toContain(
      "Could not confirm",
    );
  } finally {
    await ui.close();
  }
});

test("Edit or Remove while waiting for the connection sends nothing", async () => {
  const link = { down: true };
  const ui = await open({ link });
  try {
    await ui.send("wait edit");
    await expect
      .poll(() => ui.row("wait edit")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    await act(async () =>
      ui.row("wait edit")?.querySelector<HTMLButtonElement>("[data-edit]")?.click(),
    );
    expect(ui.row("wait edit")).toBeUndefined();
    expect(ui.field.value).toBe("wait edit");
    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 600));
    expect(ui.held).toHaveLength(0);

    link.down = true;
    await act(async () => {
      ui.field.value = "wait remove";
      ui.field.dispatchEvent(new Event("input", { bubbles: true }));
      ui.field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect
      .poll(() => ui.row("wait remove")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    await act(async () =>
      ui.row("wait remove")?.querySelector<HTMLButtonElement>("[data-remove]")?.click(),
    );
    expect(ui.row("wait remove")).toBeUndefined();
    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 600));
    expect(ui.held).toHaveLength(0);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("a message waiting for the connection says Not sent after a reload and does not send by itself", async () => {
  const link = { down: true };
  const first = await open({ link });
  try {
    await first.send("wait reload");
    await expect
      .poll(() => first.row("wait reload")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
  } finally {
    link.down = false;
    await first.close();
  }
  const fresh = await open();
  try {
    const row = () => fresh.row("wait reload");
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();

    expect(row()?.textContent).toContain("Not sent.");
    expect(row()?.querySelector("[data-again]")).not.toBeNull();

    await act(async () => fresh.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 600));
    expect(fresh.held).toHaveLength(0);
  } finally {
    await fresh.close();
    sessionStorage.removeItem("mission.pending-sends");
  }
});

test("a message waiting more than two minutes for the connection becomes Not sent and does not go by itself", async () => {
  const clock = makeTestClock({ now: 1_000 });
  const link: { down: boolean; tries?: number } = { down: true };
  const ui = await open({ link, clock });
  try {
    await ui.send("too late");
    const row = () => ui.row("too late");
    await expect
      .poll(() => row()?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    expect(ui.live.controller(outbox).where({ agent: "a1" }).get()).toHaveLength(1);

    for (let at = 0; at < 31; at++) await act(async () => clock.advance(4_000));
    await expect.poll(() => row()?.querySelector("[data-trouble=unsent]")).not.toBeNull();
    expect(link.tries).toBeGreaterThan(1);
    expect(row()?.textContent).toContain("Not sent.");
    expect(row()?.querySelector("[data-again]")).not.toBeNull();
    expect(ui.held).toHaveLength(0);

    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 600));
    expect(ui.held).toHaveLength(0);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("a waiting message takes no fallback look while the page is hidden, and sends when shown", async () => {
  const clock = makeTestClock({ now: 1_000 });
  const link = { down: true };
  const ui = await open({ link, clock });
  const visible = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    await ui.send("hidden wait");
    await expect
      .poll(() => ui.row("hidden wait")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    link.down = false;
    await act(async () => clock.advance(10_000));
    await new Promise((done) => setTimeout(done, 200));
    expect(ui.held).toHaveLength(0);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => ui.held.length, { timeout: 3000 }).toBe(1);
  } finally {
    if (visible) Object.defineProperty(document, "visibilityState", visible);
    link.down = false;
    await ui.close();
  }
});

test("a waiting message goes at the next slow look without a signal, once", async () => {
  const clock = makeTestClock({ now: 1_000 });
  const link: { down: boolean } = { down: true };
  const ui = await open({ link, clock });
  try {
    await ui.send("look later");
    await expect
      .poll(() => ui.row("look later")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");

    link.down = false;
    await act(async () => clock.advance(3_000));
    await expect.poll(() => ui.held.length, { timeout: 3000 }).toBe(1);
    expect(ui.held[0]?.text).toBe("look later");

    await act(async () => clock.advance(12_000));
    expect(ui.held).toHaveLength(1);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("a message waiting across a hidden sleep past two minutes is Not sent on show", async () => {
  const clock = makeTestClock({ now: 1_000 });
  const link: { down: boolean } = { down: true };
  const ui = await open({ link, clock });
  const visible = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    await ui.send("slept too long");
    await expect
      .poll(() => ui.row("slept too long")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));

    link.down = false;
    await act(async () => clock.advance(121_000));
    await new Promise((done) => setTimeout(done, 200));
    expect(ui.held).toHaveLength(0);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await expect
      .poll(() => ui.row("slept too long")?.querySelector("[data-trouble=unsent]"))
      .not.toBeNull();
    expect(ui.row("slept too long")?.textContent).toContain("Not sent.");
    await act(async () => ui.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 500));
    expect(ui.held).toHaveLength(0);
  } finally {
    if (visible) Object.defineProperty(document, "visibilityState", visible);
    link.down = false;
    await ui.close();
  }
});

test("Remove while waiting, the same words again at once, link back: exactly one arrives, the second id", async () => {
  const link = { down: true };
  const ui = await open({ link });
  try {
    await ui.send("same again");
    await expect
      .poll(() => ui.row("same again")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const first = ui.row("same again")?.getAttribute("data-outgoing");

    await act(async () =>
      ui.row("same again")?.querySelector<HTMLButtonElement>("[data-remove]")?.click(),
    );
    expect(ui.row("same again")).toBeUndefined();

    await ui.send("same again");
    await expect
      .poll(() => ui.row("same again")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    const second = ui.row("same again")?.getAttribute("data-outgoing");
    expect(second).not.toBe(first);

    link.down = false;
    await act(async () => ui.live.controller(pongRounds).set(1));
    await expect
      .poll(() => ui.held.map((one) => one.text), { timeout: 3000 })
      .toEqual(["same again"]);
    expect(ui.held).toHaveLength(1);
    expect(ui.held[0]?.id).toBe(second);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("Send again of a plain message left Not sent goes", async () => {
  const clock = makeTestClock({ now: 1_000 });
  const link = { down: true };
  const ui = await open({ link, clock });
  try {
    await ui.send("plain again");
    await expect
      .poll(() => ui.row("plain again")?.querySelector("[data-waits=link]")?.textContent)
      .toBe("Waiting for the connection");
    await act(async () => clock.advance(121_000));
    await expect
      .poll(() => ui.row("plain again")?.querySelector("[data-trouble=unsent]"))
      .not.toBeNull();

    link.down = false;
    await act(async () =>
      ui.row("plain again")?.querySelector<HTMLButtonElement>("[data-again]")?.click(),
    );
    await expect
      .poll(() => ui.held.map((one) => one.text), { timeout: 3000 })
      .toEqual(["plain again"]);
    expect(ui.held).toHaveLength(1);
  } finally {
    link.down = false;
    await ui.close();
  }
});

test("a restored unclear row stays unclear across reload; link return sends nothing; explicit retry keeps id", async () => {
  sessionStorage.removeItem("mission.pending-sends");
  const id = "mission-human-" + crypto.randomUUID();
  const overId = "mission-human-" + crypto.randomUUID();
  const first = await open();
  try {
    first.live.controller(outbox).set({
      agent: "a1",
      id,
      at: 1,
      stand: "unclear",
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "No reply",
      body: () => ({ text: "still unsure", images: [] }),
    });
    first.live.controller(outbox).set({
      agent: "a1",
      id: overId,
      at: 2,
      stand: "unclear",
      queue: false,
      command: false,
      landed: false,
      took: 0,
      error: "The question changed.",
      over: true,
      body: () => ({ text: "changed unsure", images: [] }),
    });
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
  } finally {
    await first.close();
  }

  const fresh = await open();
  try {
    const row = (text: string) => fresh.row(text);
    await expect
      .poll(() => row("still unsure")?.querySelector("[data-trouble=unclear]"))
      .not.toBeNull();
    expect(row("still unsure")?.textContent).toContain("Could not confirm");
    expect(row("still unsure")?.textContent).toContain("Page reloaded.");
    await expect
      .poll(() => row("changed unsure")?.querySelector("[data-trouble=unclear]"))
      .not.toBeNull();
    expect(row("changed unsure")?.textContent).toContain("The question changed.");
    expect(row("changed unsure")?.querySelector("[data-again]")).toBeNull();

    await act(async () => fresh.live.controller(pongRounds).set(1));
    await new Promise((done) => setTimeout(done, 100));
    expect(fresh.held).toHaveLength(0);

    await act(async () =>
      row("still unsure")?.querySelector<HTMLButtonElement>("[data-again]")?.click(),
    );
    await expect
      .poll(() => fresh.held.map((one) => one.text), { timeout: 3000 })
      .toEqual(["still unsure"]);
    expect(fresh.held[0]?.id).toBe(id);
    await fresh.answer(0);
    await expect.poll(() => row("still unsure")?.querySelector("[data-trouble]")).toBeNull();
  } finally {
    await fresh.close();
    sessionStorage.removeItem("mission.pending-sends");
  }
});
