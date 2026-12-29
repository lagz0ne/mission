import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { deliver, feeds, forget, lines } from "@/paseo/feed";
import { outbox } from "@/paseo/outbox";
import { OutgoingRows } from "@/paseo/outgoing";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// mission/bugee b-send-unconfirmed: the human's two sends to mission/mediator-2 (12-22 04:33, 04:34) reached its chat, but
// the app said "Delivery unconfirmed ... agent.send: link": the link dropped while the answer was on its way. A send the
// agent took is read back from its chat before the human is warned. The tab gives each send its id (sending.ts), and the
// daemon keeps it on the line: the chat is read for that id, not the text.

const daemon: Daemon = {
  catalog: async () => [],
  plugins: async () => [],
  invoke: async () => undefined,
  subscribe: () => () => {
    throw new Error("No subscriptions here");
  },
  api: () => JSON.parse("{}"),
};

/**
 * A composer on agent a1, idle; its chat on screen shows items up to seq 5 (`shown`: none). Its timeline holds the user
 * messages in `chat`, each with its seq, all put there now; `mine` is this send, with the id the tab gave it.
 */
async function open(o: {
  chat: { text: string; seq: number; clientMessageId?: string; mine?: boolean }[];
  lost: boolean;
  shown?: boolean;
  unsent?: boolean;
  away?: boolean;
}) {
  const reads: number[] = [];
  const entry = JSON.parse(
    JSON.stringify({
      agent: {
        id: "a1",
        title: "Mediator",
        status: "idle",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-22T04:00:00Z",
        updatedAt: "2026-12-22T04:30:00Z",
        labels: {},
        requiresAttention: false,
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );
  const fake = fakeLink([entry], false, {
    timeline: async () => {
      reads.push(Date.now());
      return JSON.parse(
        JSON.stringify({
          entries: o.chat.map(({ text, seq, clientMessageId, mine }) => ({
            seqStart: seq,
            seqEnd: seq,
            timestamp: new Date().toISOString(),
            item: {
              type: "user_message",
              text,
              messageId: "m" + seq,
              clientMessageId: mine ? sent() : clientMessageId,
            },
          })),
          startCursor: null,
          endCursor: null,
          hasOlder: false,
          hasNewer: false,
        }),
      );
    },
  });
  const backend = paseo({ store: localStorage, go: () => undefined });
  // the send left the tab (sent), and the link dropped before its answer came back; or nothing left at all
  const lostAnswer = preset(deliver, async () => {
    const fault = bridge.api.fault.make(
      "agent.send",
      "link",
      { sent: o.unsent !== true },
      "3e8c6bab",
    );
    throw Object.assign(fault, { sent: o.unsent !== true });
  });
  const sent = () => live.controller(outbox).where({ agent: "a1" }).get()[0]?.id;
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon), ...(o.lost ? [lostAnswer] : [])],
  });

  // what the chat on screen showed before the send: its newest item is seq 5, the chat followed and live
  if (o.shown !== false) {
    live.resolve(forget).keep("a1");
    live
      .controller(feeds)
      .set({ agent: "a1", state: "live", error: "", older: "none", away: o.away === true });
    live.controller(lines).set({
      agent: "a1",
      id: "5",
      at: 5,
      item: JSON.parse(JSON.stringify({ type: "assistant_message", text: "ok", messageId: "r5" })),
      phase: "complete",
      time: new Date().toISOString(),
    });
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <ScopeProvider scope={live}>
        <OutgoingRows agent="a1" />
        <Composer agent="a1" />
      </ScopeProvider>,
    );
  });
  await expect.poll(() => host.querySelector("textarea")).toBeTruthy();

  const send = async (value: string) =>
    act(async () => {
      const box = host.querySelector("textarea");
      if (!box) throw new Error("Missing composer");
      box.value = value;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.form?.requestSubmit();
    });
  // the message is still on its way: its quiet mark in the chat (outgoing.tsx)
  const card = () => host.querySelector("[data-sending]");
  const waiting = () => host.querySelector("[data-waits=link]")?.textContent ?? "";
  const alert = () => host.querySelector<HTMLElement>("[role='alert']")?.innerText ?? "";
  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  // the raw reason of a failure: in its title, not its words
  const reason = () => host.querySelector<HTMLElement>("[role='alert'] p")?.title ?? "";
  return { send, card, waiting, alert, reason, reads, close, fake };
}

test("the answer is lost on the link, but the message is in the chat: sent, no unconfirmed warning", async () => {
  // a peer's note came after it: any user message after the mark counts, not only the newest
  const ui = await open({
    chat: [
      { text: "an older one", seq: 4 },
      { text: "please look at the queue", seq: 6, mine: true },
      { text: "a peer's note", seq: 7 },
    ],
    lost: true,
  });
  try {
    await ui.send("please look at the queue");
    await expect.poll(() => ui.reads.length).toBeGreaterThan(0);
    await expect.poll(() => ui.card()).toBeNull();
    expect(ui.alert()).not.toContain("Could not confirm");
  } finally {
    await ui.close();
  }
});

test("the server says the send failed, but the agent has the message: sent", async () => {
  // the fake link fails a text that ends in "unsent" (as when Paseo is down), here after the daemon took it
  const ui = await open({ chat: [{ text: "check it unsent", seq: 6, mine: true }], lost: false });
  try {
    await ui.send("check it unsent");
    await expect.poll(() => ui.card()).toBeNull();
    expect(ui.alert()).not.toContain("Could not confirm");
  } finally {
    await ui.close();
  }
});

test("the same text sent before the mark is not this send: unconfirmed, after the chat is read three times", async () => {
  // "continue" landed a minute ago (seq 3, before what the chat showed); this "continue" was lost
  const ui = await open({ chat: [{ text: "continue", seq: 3 }], lost: true });
  try {
    await ui.send("continue");
    await expect.poll(() => ui.alert(), { timeout: 10_000 }).toContain("Could not confirm");
    expect(ui.reason()).toContain("agent.send: link");
    // read at once, then twice more in case it lands late
    expect(ui.reads).toHaveLength(3);
  } finally {
    await ui.close();
  }
});

test("no chat on screen: the send's id needs no mark, so the chat is read for it; not there, the warning stays", async () => {
  const ui = await open({ chat: [{ text: "continue", seq: 9 }], lost: true, shown: false });
  try {
    await ui.send("continue");
    await expect.poll(() => ui.alert(), { timeout: 10_000 }).toContain("Could not confirm");
    expect(ui.reads).toHaveLength(3);
  } finally {
    await ui.close();
  }
});

test("a link fault that sent nothing waits for the connection: the chat is not read", async () => {
  const ui = await open({ chat: [{ text: "continue", seq: 6 }], lost: true, unsent: true });
  try {
    await ui.send("continue");
    await expect.poll(() => ui.waiting()).toBe("Waiting for the connection");
    expect(ui.alert()).not.toContain("Not sent");
    expect(ui.reads).toHaveLength(0);
  } finally {
    await ui.close();
  }
});

test("a chat away at a find's place: the chat is read for the send's id; not there, the warning stays", async () => {
  const ui = await open({ chat: [{ text: "continue", seq: 6 }], lost: true, away: true });
  try {
    await ui.send("continue");
    await expect.poll(() => ui.alert(), { timeout: 10_000 }).toContain("Could not confirm");
    expect(ui.reads).toHaveLength(3);
  } finally {
    await ui.close();
  }
});

test("a copied peer message with a human client id confirms delivery after a lost reply", async () => {
  const text = "(from the lead of alpha/app) Ready? Is this correct?";
  const ui = await open({
    chat: [{ text, seq: 6, mine: true }],
    lost: true,
  });
  try {
    await ui.send(text);
    await expect.poll(() => ui.reads.length).toBeGreaterThan(0);
    await expect.poll(() => ui.card()).toBeNull();
    expect(ui.alert()).not.toContain("Could not confirm");
  } finally {
    await ui.close();
  }
});

test("the same words after the mark, with another id, are not this send: unconfirmed", async () => {
  // two equal texts: another tab's "continue" landed (seq 6); this one was lost
  const ui = await open({
    chat: [{ text: "continue", seq: 6, clientMessageId: "mission-human-other" }],
    lost: true,
  });
  try {
    await ui.send("continue");
    await expect.poll(() => ui.alert(), { timeout: 10_000 }).toContain("Could not confirm");
    expect(ui.reads.length).toBeGreaterThan(0);
  } finally {
    await ui.close();
  }
});
