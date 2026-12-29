import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "@/board";
import { questionOf, unsent } from "@/board/answered";
import { readAskKey, readPinKey } from "@/board/question-key";
import { questionCheck } from "@/board/question-stands";

import { bridge } from "./bridge";
import { chatPlace } from "./chat-place";
import type { Called } from "./contract";
import { turnOf } from "./homes";
import { linkTurn, linkWake, waitLinkWhy } from "./link-wake";
import { outbox } from "./outbox";
import { screen } from "./screen";
import { beginReply, queueReply, took } from "./send-order";

/** Only a card in an open panel folds it, at press time. A later reply must not close the next question. */
export const openPanel = data<{ id: string; lead: string; ask?: string; pin?: string }>({
  label: "chat.openPanel",
  initial: { id: "", lead: "" },
});

type Call = { method: string; args: unknown[]; server?: string };

/** The call arguments a card sends with at the press (its own options) or at the first send (with steer). */
const cardRequest = operation({
  label: "paseo.cardSends.request",
  input: z.object({ args: z.array(z.unknown()), messageId: z.string(), steer: z.boolean() }),
  run: (_, { input }) => {
    const raw = input.args[2];
    const options = typeof raw === "object" && raw !== null ? raw : {};
    const policy = input.steer ? { activeTurnBehavior: "steer" } : {};
    return [{ ...policy, ...options, messageId: input.messageId }, ...input.args.slice(3)];
  },
});

/** The server an agent is on now against where the reply was written: not sent if it moved. */
export const cardCheck = operation({
  label: "paseo.cardSends.check",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, turnOf, place: chatPlace },
  run: ({ outbox, turnOf, place }, { input }) => {
    const row = outbox.of(input).get();
    if (!row) return { kind: "gone" } as const;

    const turn = turnOf.run({ input: { agent: input.agent } });
    if ((turn.server ?? "") !== place(row)) {
      const mismatch = `server ${row.server ?? "home"}, now ${turn.server ?? "home"}`;
      outbox.set({
        ...row,
        stand: "unsent",
        error: "Its server is not the one it was written for.",
        reason: mismatch,
      });
      return { kind: "moved", error: mismatch } as const;
    }
    return { kind: "here", row, steer: turn.steer, server: turn.server } as const;
  },
});

/** Put the reply's identity, words and own options on its outbox row at the press. */
const cardAtPress = operation({
  label: "paseo.cardSends.press",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    text: z.string(),
    args: z.array(z.unknown()),
    ask: z.optional(z.string()),
    pin: z.optional(z.string()),
  }),
  depends: { outbox: outbox.controller, request: cardRequest },
  run: ({ outbox, request }, { input }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();
    if (!row) return;

    const atPress = request.run({
      input: { args: input.args, messageId: input.id, steer: false },
    });
    outbox.set({
      ...row,
      ask: input.ask,
      pin: input.pin,
      body: () => ({ text: input.text, images: [], cardArgs: atPress }),
    });
  },
});

/** A fault from this side that sent nothing (the wire says sent: false): the words never left the page. */
const linkNeverSent = operation({
  label: "paseo.cardSends.neverSent",
  input: z.unknown(),
  run: (_, { input }) => {
    if (!bridge.api.fault.is(input)) return false;

    return input.fault === "link" && input.sent === false;
  },
});

/** Whether an ask, as its panel key names it, is still the question that waits on the human. */
const askStillOpen = operation({
  label: "paseo.cardSends.askOpen",
  input: z.object({ ask: z.string() }),
  depends: { missions: board.live.missions.where({}), questionOf, readAskKey },
  run: ({ missions, questionOf, readAskKey }, { input }) => {
    const key = readAskKey.run({ input: input.ask });
    if (!key) return false;

    return missions.get().some(
      (mission) =>
        mission.project === key.project &&
        mission.slug === key.slug &&
        mission.legs.some((one) => {
          const asked = questionOf(one);
          return one.leg === key.leg && asked.state === "ask" && asked.since === key.since;
        }),
    );
  },
});

/** Whether a Project chat pin, as its panel key names it, still stands with the same line. */
const pinStillOpen = operation({
  label: "paseo.cardSends.pinOpen",
  input: z.object({ pin: z.string() }),
  depends: { chats: board.live.pins.where({}), readPinKey },
  run: ({ chats, readPinKey }, { input }) => {
    const key = readPinKey.run({ input: input.pin });
    if (!key) return false;
    const chat = chats.get().find((one) => one.project === key.project && one.slug === key.slug);

    return !!chat?.pins.some((one) => one.pin === key.name && one.at === key.at);
  },
});

/** Whether a waited card reply was refused because its ask or its pin changed. */
export const cardQuestion = operation({
  label: "paseo.cardSends.question",
  input: z.object({ ask: z.optional(z.string()), pin: z.optional(z.string()) }),
  depends: { askOpen: askStillOpen, pinOpen: pinStillOpen },
  run: ({ askOpen, pinOpen }, { input }) => {
    const askGone = input.ask !== undefined && !askOpen.run({ input: { ask: input.ask } });
    const pinGone = input.pin !== undefined && !pinOpen.run({ input: { pin: input.pin } });

    return askGone || pinGone;
  },
});

/** Whether the reply names an ask or a pin to check. */
const cardNamedOf = operation({
  label: "paseo.cardSends.named",
  input: z.object({ ask: z.optional(z.string()), pin: z.optional(z.string()) }),
  run: (_, { input }) => input.ask !== undefined || input.pin !== undefined,
});

/** Mark the row unsent when its question could not be checked. */
const cardWaitFailed = operation({
  label: "paseo.cardSends.waitFailed",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of({ agent: input.agent, id: input.id }).get();
    if (now) {
      outbox.set({
        ...now,
        stand: "unsent",
        waitingLink: false,
        waitingAt: undefined,
        error: "Could not check the question.",
        reason: "",
      });
    }

    return { kind: "failed" } as const;
  },
});

/** Mark the row unsent and over when its question changed. */
const cardWaitChanged = operation({
  label: "paseo.cardSends.waitChanged",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of({ agent: input.agent, id: input.id }).get();
    if (now) {
      outbox.set({
        ...now,
        stand: "unsent",
        waitingLink: false,
        waitingAt: undefined,
        error: "The question changed.",
        reason: "",
        answer: false,
        over: true,
      });
    }

    return { kind: "changed" } as const;
  },
});

/** Wait for the link when the row is waiting; only a waited row checks whether its question changed. */
const cardWait = operation({
  label: "paseo.cardSends.wait",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    ask: z.optional(z.string()),
    pin: z.optional(z.string()),
    mark: z.number(),
  }),
  depends: {
    outbox: outbox.controller,
    turn: linkTurn,
    check: questionCheck,
    wake: linkWake,
    named: cardNamedOf,
    failed: cardWaitFailed,
    changed: cardWaitChanged,
  },
  run: async ({ outbox, turn, check, wake, named, failed, changed }, { input }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return { kind: "gone" } as const;
    if (!row.waitingLink) return { kind: "go", mark: wake.seen() } as const;

    const step = await turn.run({
      input: { agent: input.agent, id: input.id, mark: input.mark },
    });

    if (step.kind === "gone") return { kind: "gone" } as const;
    if (step.kind === "late") return { kind: "late" } as const;

    if (!named.run({ input: { ask: input.ask, pin: input.pin } })) {
      return { kind: "go", mark: wake.seen() } as const;
    }

    const checkedNow = async () => {
      const mark = wake.seen();
      const checked = await check.run({ input: { ask: input.ask, pin: input.pin } });

      if (checked.kind === "link") return { kind: "link", mark } as const;
      if (checked.kind === "stands") return { kind: "go", mark } as const;
      if (checked.kind === "failed") {
        return failed.run({ input: { agent: input.agent, id: input.id } });
      }

      return changed.run({ input: { agent: input.agent, id: input.id } });
    };

    return checkedNow();
  },
});

/** What one try came to for its outbox row: done, waiting for the link again, or unclear. */
const cardSettled = operation({
  label: "paseo.cardSends.settled",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    answer: z.custom<Called>(),
    linkLost: z.boolean(),
  }),
  depends: { outbox: outbox.controller, took },
  run: ({ outbox, took }, { input, clock }) => {
    const now = outbox.of({ agent: input.agent, id: input.id }).get();

    if (input.answer.kind === "done" || now?.landed) {
      took.run({ input: { agent: input.agent, id: input.id } });
      return input.answer;
    }
    if (now && input.linkLost) {
      outbox.set({
        ...now,
        stand: "waiting",
        waitingLink: true,
        waitingAt: now.waitingAt ?? clock.currentTimeMillis(),
        error: "",
        reason: "",
      });
      return input.answer;
    }
    if (now) {
      outbox.set({
        ...now,
        stand: "unclear",
        waitingLink: false,
        waitingAt: undefined,
        error: input.answer.error,
      });
    }
    return input.answer;
  },
});

/** The daemon call a card reply makes, behind its own operation so a test can answer it. */
export const cardCall = operation({
  label: "paseo.cardSends.call",
  input: z.object({
    method: z.string(),
    args: z.array(z.unknown()),
    server: z.optional(z.string()),
  }),
  depends: { call: bridge.api["daemon.call"] },
  run: ({ call }, { input }) => call.run({ input }),
});

/** One try for one card reply: reserve its place, check its server, send with its own options and id. */
const cardAttempt = operation({
  label: "paseo.cardSends.attempt",
  input: z.object({
    call: z.object({
      method: z.string(),
      args: z.array(z.unknown()),
      server: z.optional(z.string()),
    }),
    agent: z.string(),
    id: z.string(),
    text: z.string(),
  }),
  depends: {
    outbox: outbox.controller,
    beginReply,
    cardCheck,
    cardRequest,
    never: linkNeverSent,
    settled: cardSettled,
    call: cardCall,
  },
  run: async ({ outbox, beginReply, cardCheck, cardRequest, never, settled, call }, { input }) => {
    if (!(await beginReply.run({ input: { agent: input.agent, id: input.id } }))) {
      return { kind: "failed", error: "Not sent." } as const;
    }

    const check = cardCheck.run({ input: { agent: input.agent, id: input.id } });
    if (check.kind === "gone") return { kind: "failed", error: "Not sent." } as const;
    if (check.kind === "moved") return { kind: "failed", error: check.error } as const;

    const cardArgs = cardRequest.run({
      input: { args: input.call.args, messageId: input.id, steer: check.steer },
    });

    outbox.set({
      ...check.row,
      steer: check.steer,
      waitingLink: false,
      body: () => ({ text: input.text, images: [], cardArgs }),
    });

    const args = [input.agent, input.text, ...cardArgs];
    let linkLost = false;
    const answer = await call
      .run({ input: { ...input.call, args, server: check.server } })
      .catch((failed: unknown) => {
        if (never.run({ input: failed })) linkLost = true;

        return { kind: "failed", error: "Delivery not confirmed." } as const;
      });

    return settled.run({
      input: { agent: input.agent, id: input.id, answer, linkLost },
    });
  },
});

/** What a waited card reply's state means before the next try: stop, wait for the link, or go on. */
const cardOutcome = operation({
  label: "paseo.cardSends.outcome",
  input: z.object({
    kind: z.enum(["gone", "go", "late", "link", "changed", "failed"]),
  }),
  run: (_, { input }) => {
    if (input.kind === "gone") {
      return { kind: "stop", answer: { kind: "failed", error: "Not sent." } } as const;
    }
    if (input.kind === "late") {
      return {
        kind: "stop",
        answer: { kind: "failed", error: waitLinkWhy, unsent: true, plain: waitLinkWhy },
      } as const;
    }
    if (input.kind === "changed") {
      return {
        kind: "stop",
        answer: {
          kind: "failed",
          error: "The question changed.",
          unsent: true,
          plain: "The question changed.",
        },
      } as const;
    }
    if (input.kind === "failed") {
      return {
        kind: "stop",
        answer: {
          kind: "failed",
          error: "Could not check the question.",
          unsent: true,
          plain: "Could not check the question.",
        },
      } as const;
    }
    if (input.kind === "link") return { kind: "link" } as const;

    return { kind: "go" } as const;
  },
});

/** Keep a pin's own send options and result. Like a normal message, a pin retries with the very same id. */
export const cardSends = resource({
  label: "paseo.cardSends",
  depends: {
    panel: openPanel.controller,
    answers: unsent.controller,
    outbox: outbox.controller,
    queueReply,
    cardAtPress,
    wake: linkWake,
    wait: cardWait,
    attempt: cardAttempt,
    call: cardCall,
    outcome: cardOutcome,
  },
  factory: ({
    panel,
    answers,
    outbox,
    queueReply,
    cardAtPress,
    wake,
    wait,
    attempt,
    call,
    outcome,
  }) => {
    const pending = new Map<string, { id: string; promise: Promise<Called> }>();

    const send = async (
      input: Call,
      agent: string,
      text: string,
      known: { id: string },
      ask?: string,
      pin?: string,
    ) => {
      // A second press from the same card can arrive just after it folds.
      panel.set({ id: "", lead: "", ask, pin });
      const queued = queueReply.run({ input: { agent, text, answer: false } });
      known.id = queued.id;
      // What the reply is is fixed at the press: its panel, words and own options, before any wait.
      cardAtPress.run({
        input: { agent, id: queued.id, text, args: input.args, ask, pin },
      });

      let mark = wake.seen();
      for (;;) {
        const waited = await wait.run({
          input: { agent, id: queued.id, ask, pin, mark },
        });

        if (waited.kind === "link") {
          mark = waited.mark;
          continue;
        }
        if (waited.kind === "go") mark = waited.mark;

        const next = outcome.run({ input: { kind: waited.kind } });
        if (next.kind === "stop") return next.answer;

        const answer = await attempt.run({
          input: { call: input, agent, id: queued.id, text },
        });
        if (!outbox.of({ agent, id: queued.id }).get()?.waitingLink) return answer;
      }
    };

    const same = (key: string, agent: string) => {
      const found = pending.get(key);
      if (!found) return undefined;
      if (outbox.of({ agent, id: found.id }).get()) return found.promise;
      pending.delete(key);
      return undefined;
    };

    return (input: Call) => {
      const [agent, text] = input.args;
      if (typeof agent !== "string" || typeof text !== "string") return call.run({ input });

      // Same words on another ask, pin or version are separate replies.
      const { id, lead, ask, pin } = panel.get();
      const key = JSON.stringify([input.server, agent, ask, pin, text]);
      const joined = same(key, agent);
      if (joined) return joined;
      if (!id || lead !== agent) return call.run({ input });

      // A card sends a message only. Show its question as answered during delivery, then defer to the ledger.
      const mark = { key: ask ?? "", text: "", noted: false, card: true };
      if (ask) answers.update((all) => [...all, mark]);

      const known = { id: "" };
      const result = send(input, agent, text, known, ask, pin).finally(() => {
        if (pending.get(key)?.promise === result) pending.delete(key);
        if (ask) answers.update((all) => all.filter((one) => one !== mark));
      });
      pending.set(key, { id: known.id, promise: result });

      return result;
    };
  },
});
