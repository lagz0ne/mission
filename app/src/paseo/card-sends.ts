import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { unsent } from "@/board/answered";

import { bridge } from "./bridge";
import { chatPlace } from "./chat-place";
import type { Called } from "./contract";
import { turnOf } from "./homes";
import { outbox } from "./outbox";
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

/** Keep a pin's own send options and result. Like a normal message, a pin retries with the very same id. */
export const cardSends = resource({
  label: "paseo.cardSends",
  depends: {
    panel: openPanel.controller,
    answers: unsent.controller,
    outbox: outbox.controller,
    beginReply,
    queueReply,
    took,
    cardRequest,
    cardCheck,
    cardAtPress,
    call: bridge.api["daemon.call"],
  },
  factory: ({
    panel,
    answers,
    outbox,
    beginReply,
    queueReply,
    took,
    cardRequest,
    cardCheck,
    cardAtPress,
    call,
  }) => {
    const pending = new Map<string, Promise<Called>>();

    const send = async (input: Call, agent: string, text: string, ask?: string, pin?: string) => {
      // A second press from the same card can arrive just after it folds.
      panel.set({ id: "", lead: "", ask, pin });
      const queued = queueReply.run({ input: { agent, text, answer: false } });
      // What the reply is is fixed at the press: its panel, words and own options, before any wait.
      cardAtPress.run({
        input: { agent, id: queued.id, text, args: input.args, ask, pin },
      });
      if (!(await beginReply.run({ input: queued }))) {
        return { kind: "failed", error: "Not sent." } as const;
      }

      const check = cardCheck.run({ input: queued });
      if (check.kind === "gone") return { kind: "failed", error: "Not sent." } as const;
      if (check.kind === "moved") return { kind: "failed", error: check.error } as const;

      const cardArgs = cardRequest.run({
        input: { args: input.args, messageId: queued.id, steer: check.steer },
      });
      // Send again must repeat the original request even after the lead's turn changes.
      outbox.set({
        ...check.row,
        steer: check.steer,
        body: () => ({ text, images: [], cardArgs }),
      });
      const args = [agent, text, ...cardArgs];
      const answer = await call
        .run({ input: { ...input, args, server: check.server } })
        .catch(() => ({ kind: "failed", error: "Delivery not confirmed." }) as const);
      const now = outbox.of(queued).get();
      if (answer.kind === "done" || now?.landed) took.run({ input: queued });
      else if (now) outbox.set({ ...now, stand: "unclear", error: answer.error });
      return answer;
    };

    return (input: Call) => {
      const [agent, text] = input.args;
      if (typeof agent !== "string" || typeof text !== "string") return call.run({ input });
      // Same words on another ask, pin or version are separate replies.
      const { id, lead, ask, pin } = panel.get();
      const key = JSON.stringify([input.server, agent, ask, pin, text]);
      const same = pending.get(key);
      if (same) return same;
      if (!id || lead !== agent) return call.run({ input });

      // A card sends a message only. Show its question as answered during delivery, then defer to the ledger.
      const mark = { key: ask ?? "", text: "", noted: false, card: true };
      if (ask) answers.update((all) => [...all, mark]);
      const result = send(input, agent, text, ask, pin).finally(() => {
        pending.delete(key);
        if (ask) answers.update((all) => all.filter((one) => one !== mark));
      });
      pending.set(key, result);
      return result;
    };
  },
});
