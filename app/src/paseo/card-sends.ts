import { data, resource } from "@tinkered/core";

import { unsent } from "@/board/answered";

import { bridge } from "./bridge";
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

/** Keep a pin's own send options and result. Like a normal message, a pin retries with the very same id. */
export const cardSends = resource({
  label: "paseo.cardSends",
  depends: {
    panel: openPanel.controller,
    answers: unsent.controller,
    outbox: outbox.controller,
    turnOf,
    beginReply,
    queueReply,
    took,
    call: bridge.api["daemon.call"],
  },
  factory: ({ panel, answers, outbox, turnOf, beginReply, queueReply, took, call }) => {
    const pending = new Map<string, Promise<Called>>();
    const request = (input: Call, agent: string, messageId: string) => {
      const { steer } = turnOf.run({ input: { agent } });
      const raw = input.args[2];
      const options = typeof raw === "object" && raw !== null ? raw : {};

      const policy = steer ? { activeTurnBehavior: "steer" } : {};
      const cardArgs = [{ ...policy, ...options, messageId }, ...input.args.slice(3)];
      return { steer, cardArgs };
    };

    const send = async (input: Call, agent: string, text: string) => {
      // A second press from the same card can arrive just after it folds.
      panel.set({ id: "", lead: "", pin: panel.get().pin });
      const key = queueReply.run({ input: { agent, text, answer: false } });
      if (!(await beginReply.run({ input: key }))) {
        return { kind: "failed", error: "Not sent." } as const;
      }

      const row = outbox.of(key).get();
      if (!row) return { kind: "failed", error: "Not sent." } as const;
      const { steer, cardArgs } = request(input, agent, key.id);

      // Send again must repeat the original request even after the lead's turn changes.
      outbox.set({ ...row, steer, body: () => ({ text, images: [], cardArgs }) });
      const args = [agent, text, ...cardArgs];
      const answer = await call
        .run({ input: { ...input, args } })
        .catch(() => ({ kind: "failed", error: "Delivery not confirmed." }) as const);
      const now = outbox.of(key).get();
      if (answer.kind === "done" || now?.landed) took.run({ input: key });
      else if (now) outbox.set({ ...now, stand: "unclear", error: answer.error });
      return answer;
    };

    return (input: Call) => {
      const [agent, text] = input.args;
      if (typeof agent !== "string" || typeof text !== "string") return call.run({ input });
      // Same words on another pin or a new version are separate replies.
      const key = JSON.stringify([input.server, agent, panel.get().pin, text]);
      const same = pending.get(key);
      if (same) return same;
      if (!panel.get().id || panel.get().lead !== agent) return call.run({ input });

      // A card sends a message only. Show its question as answered during delivery, then defer to the ledger.
      const { ask } = panel.get();
      const mark = { key: ask ?? "", text: "", noted: false, card: true };
      if (ask) answers.update((all) => [...all, mark]);
      const result = send(input, agent, text).finally(() => {
        pending.delete(key);
        if (ask) answers.update((all) => all.filter((one) => one !== mark));
      });
      pending.set(key, result);
      return result;
    };
  },
});
