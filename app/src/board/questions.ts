import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";

import type { Question } from "./contract";
import { board } from "./index";

// The human's own questions over a chat's message box (src/chats/question-bar.tsx): the server keeps them and finds
// their answers (src/questions). Here the human moves one to Unpinned by hand, with Undo, and opens a message at its
// place: the server keeps no words, so they come from the chat.

/** How long Undo stays (ms), as a pin's (pins.ts). */
const undoFor = 5000;

/** What the human moved last in a chat: `waits`: Undo brings it back; `kept`: the server did not take it, and why. */
type Moved = { chat: string; ids: readonly string[]; state: "waits" | "kept"; why: string };

export const movedQuestions = data({
  label: "board.questions.moved",
  mode: "keyed",
  key: (one: Moved) => ({ chat: one.chat }),
});

const those = z.object({ chat: z.string(), ids: z.array(z.string()), off: z.boolean() });

/** One change at the server, and why it did not take it: "" when it did. */
const moveOnServer = operation({
  label: "board.questions.move",
  input: those,
  depends: { move: board.pins["question.move"] },
  run: async ({ move }, { input }) => {
    const done = await move.run({ input }).catch((error: unknown) => ({
      kind: "refused" as const,
      why: error instanceof Error ? error.message : String(error),
    }));
    return done.kind === "refused" ? done.why : "";
  },
});

/** Moves questions to Unpinned by hand. They are there at once, on each device; Undo brings them back for a while. */
export const unpinQuestions = operation({
  label: "board.questions.unpin",
  input: z.object({ chat: z.string(), ids: z.array(z.string()) }),
  depends: { moved: movedQuestions.controller, onServer: moveOnServer },
  run: async ({ moved, onServer }, { input: { chat, ids }, clock }) => {
    const why = await onServer.run({ input: { chat, ids, off: true } });

    const now: Moved = { chat, ids, state: why ? "kept" : "waits", why };
    moved.set(now);

    await clock.sleep(undoFor);
    if (moved.of({ chat }).get() === now) moved.delete({ chat });
    return now.state;
  },
});

/** Brings the ones moved last back over the message box. */
export const undoQuestions = operation({
  label: "board.questions.undo",
  input: z.object({ chat: z.string() }),
  depends: { moved: movedQuestions.controller, onServer: moveOnServer },
  run: async ({ moved, onServer }, { input: { chat } }) => {
    const last = moved.of({ chat }).get();
    if (last?.state !== "waits") return "none";

    const why = await onServer.run({ input: { chat, ids: [...last.ids], off: false } });
    if (why) moved.set({ ...last, state: "kept", why });
    else moved.delete({ chat });
    return why ? "kept" : "back";
  },
});

const questionChat = tag<string>({ label: "board.questionChat" });

const none: readonly Question[] = [];

/** One chat's questions: the open ones, which stand over the box, and Unpinned; and whether an answer there is new. */
export const questionsShown = resource({
  label: "board.questionsShown",
  config: { chat: questionChat.required },
  depends: (c) => ({ all: board.live.questions.of({ chat: c.chat }) }),
  factory: ({ all }) => {
    const questions = all.get()?.questions ?? none;
    const unpinned = questions.filter((one) => !one.pinned);
    return {
      pinned: questions.filter((one) => one.pinned),
      unpinned,
      fresh: unpinned.some((one) => one.fresh),
    };
  },
});

const placeAgent = tag<string>({ label: "board.placeAgent" });
const placeServer = tag<string>({ label: "board.placeServer" });

/**
 * Can a message of this agent be read with no tap of the human? Paseo can start a closed agent for a read, which costs.
 * So only of one that the app follows now and that is not closed (an archived one is).
 */
export const placeAwake = resource({
  label: "board.questions.awake",
  config: { agent: placeAgent.required, server: placeServer.required },
  depends: (c) => ({
    home: bridge.live.agents.of({ id: c.agent }),
    lead: bridge.live.farLeads.of({ id: c.agent }),
    doer: bridge.live.farDoers.of({ id: c.agent }),
  }),
  factory: ({ home, lead, doer }, { config: { server } }) => {
    const far = [lead.get(), doer.get()].find((one) => one?.server === server && !one.stale);
    const agent = server === "" ? home.get() : far?.agent;
    return agent !== undefined && agent.status !== "closed";
  },
});

/** A message at its place, as it was read; `gone`: the chat has it no more; `failed`: the chat was not read. */
type Message = { key: string; state: "reading" | "read" | "gone" | "failed"; text: string };

export const messages = data({
  label: "board.questions.messages",
  mode: "keyed",
  key: (one: Message) => ({ key: one.key }),
});

const place = z.object({
  agent: z.string(),
  server: z.string(),
  epoch: z.string(),
  seq: z.number(),
});

/** A message of the human or of the agent at its place in the chat, as it is now. */
const messageAt = operation({
  label: "board.questions.at",
  input: place,
  depends: { timeline: bridge.api["agent.timeline"] },
  run: async ({ timeline }, { input: { agent, server, epoch, seq } }) => {
    const where = { agent, ...(server ? { server } : {}), limit: 1 };
    const page = await timeline.run({ input: { ...where, after: { epoch, seq: seq - 1 } } });
    // numbered anew since: that number is another message now
    const item = page.reset ? undefined : page.entries.find((one) => one.seqStart === seq)?.item;
    if (item?.type !== "user_message" && item?.type !== "assistant_message") {
      return { state: "gone", text: "" } as const;
    }

    return { state: "read", text: item.text } as const;
  },
});

/** How many messages a tab keeps: more than a panel shows at once. */
const MESSAGES_MOST = 50;

/** Reads one message from its chat, once: a message that is there does not change. Of many, the oldest read goes. */
export const readMessage = operation({
  label: "board.questions.read",
  input: z.extend(place, { key: z.string() }),
  depends: { messages: messages.controller, at: messageAt },
  run: async ({ messages, at }, { input: { key, ...place } }) => {
    const before = messages.of({ key }).get()?.state;
    if (before === "reading" || before === "read") return before;

    // also after the read: one that comes back late is there again
    const put = (one: Message) => {
      messages.set(one);
      const over = messages.get().length - MESSAGES_MOST;
      const oldest = over > 0 ? messages.get().slice(0, over) : [];
      for (const old of oldest) {
        messages.delete({ key: old.key });
      }
    };

    put({ key, state: "reading", text: "" });
    const now = await at
      .run({ input: place })
      .catch(() => ({ state: "failed", text: "" }) as const);
    put({ key, ...now });
    return now.state;
  },
});
