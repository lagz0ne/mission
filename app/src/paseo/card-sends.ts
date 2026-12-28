import { data, resource } from "@tinkered/core";

import { unsent } from "@/board/answered";

import { bridge } from "./bridge";
import type { Called } from "./contract";
import { outbox } from "./outbox";
import { beginReply, queueReply, took } from "./send-order";

/** Only a card in an open panel folds it, at press time. A later reply must not close the next question. */
export const openPanel = data<{ id: string; lead: string; ask?: string }>({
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
    beginReply,
    queueReply,
    took,
    call: bridge.api["daemon.call"],
  },
  factory: ({ panel, answers, outbox, beginReply, queueReply, took, call }) => {
    const pending = new Map<string, Promise<Called>>();
    const send = async (input: Call, agent: string, text: string) => {
      panel.set({ id: "", lead: "" });
      const key = queueReply.run({ input: { agent, text, answer: false } });
      if (!(await beginReply.run({ input: key }))) {
        return { kind: "failed", error: "Not sent." } as const;
      }

      const options = input.args[2];
      const args = [
        agent,
        text,
        { ...(typeof options === "object" && options !== null ? options : {}), messageId: key.id },
        ...input.args.slice(3),
      ];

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
      const key = JSON.stringify([input.server, agent, text]);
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
