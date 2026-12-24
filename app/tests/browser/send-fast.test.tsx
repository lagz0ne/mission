import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { ChatBody } from "@/paseo/chat-screen";
import type { Daemon, TimelineMessage } from "@/paseo/daemon";
import { deliver } from "@/paseo/feed";
import { running } from "@/paseo/state";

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
async function open(o: { status?: string; unsentFirst?: boolean } = {}) {
  const listeners = new Set<(message: TimelineMessage) => void>();
  const held: Held[] = [];
  const seq = { at: 2 };
  const hold = (text: string, id?: string) =>
    new Promise<void>((done, fail) => {
      held.push({ text, id, answer: (failed) => (failed ? fail(failed) : done()) });
    });
  const fake = fakeLink([entry(o.status ?? "idle")], false, {
    timeline: async () => page,
    follow: (_agent, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    send: async (_agent: string, text: string, _server?: string, id?: string) => hold(text, id),
    call: async (method, args) => {
      if (method === "sendAgentMessage") {
        const options: unknown = args[2];
        const id =
          options && typeof options === "object" && "messageId" in options
            ? options.messageId
            : undefined;
        return hold(String(args[1]), typeof id === "string" ? id : undefined);
      }
      if (method === "listProviderSubagents") return { subagents: [] };
      return [];
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  // the first send fails before it leaves the tab; the next ones are held as the fake daemon holds them
  const unsent = preset(deliver, async (_, { input }) => {
    if (!held.length) {
      held.push({ text: input.text, id: input.messageId, answer: () => undefined });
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
    presets: [preset(backend.daemon, async () => daemon), ...(o.unsentFirst ? [unsent] : [])],
  });
  const host = document.createElement("div");
  host.style.cssText = "display:flex;flex-direction:column;height:700px;width:390px";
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
  return { live, host, field, held, send, line, answer, said, row, must, close };
}

test("the message stands in the chat at once; its line takes its place, one copy, the same height, then the mark goes", async () => {
  const ui = await open();
  try {
    await ui.send("Look at the send path and tell me where the time goes, then make it faster");
    // at once: in the chat, on its way, the box empty
    expect(ui.must("Look at the send path and tell me where the time goes, then make it faster").matches("[data-outgoing]")).toBe(true);
    expect(ui.must("Look at the send path and tell me where the time goes, then make it faster").querySelector("[data-sending]")).not.toBeNull();
    expect(ui.field.value).toBe("");
    await expect.poll(() => ui.held.length).toBe(1);
    expect(ui.held[0]?.id).toMatch(/^mission-human-[0-9a-f-]{36}$/);
    const before = ui.must("Look at the send path and tell me where the time goes, then make it faster").getBoundingClientRect();
    const place = (box: DOMRect) => [box.top, box.height, box.width];

    // the line comes before the answer: it takes the place, and keeps the mark until the daemon answers
    await ui.line(0);
    await expect.poll(() => ui.row("Look at the send path and tell me where the time goes, then make it faster")?.matches("[data-at]")).toBe(true);
    expect(ui.said("Look at the send path and tell me where the time goes, then make it faster")).toHaveLength(1);
    expect(ui.host.querySelector("[data-outgoing]")).toBeNull();
    const after = ui.must("Look at the send path and tell me where the time goes, then make it faster").getBoundingClientRect();
    expect(place(after)).toEqual(place(before));
    expect(ui.must("Look at the send path and tell me where the time goes, then make it faster").querySelector("[data-sending]")).not.toBeNull();

    await ui.answer(0);
    await expect.poll(() => ui.host.querySelector("[data-sending]")).toBeNull();
    expect(ui.said("Look at the send path and tell me where the time goes, then make it faster")).toHaveLength(1);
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
