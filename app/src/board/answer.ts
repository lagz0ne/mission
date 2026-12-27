import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { say } from "@/paseo/feed";
import { outbox } from "@/paseo/outbox";
import { queueReply, beginReply, took } from "@/paseo/send-order";

import { questionOf, type AskOf, type Unsent, unsent } from "./answered";
import { board } from "./index";
import { askKey } from "./list";

const missions = board.live.missions.where({});

const currentLeg = operation({
  label: "board.answer.current",
  depends: { missions, questionOf },
  run: ({ missions, questionOf }, { input }: { input: AskOf }) => {
    const leg = missions
      .get()
      .find((one) => one.slug === input.slug && one.project === input.project)
      ?.legs.find((one) => one.leg === input.leg);
    return leg && questionOf(leg);
  },
});

const reply = z.object({
  project: z.string(),
  slug: z.string(),
  leg: z.string(),
  since: z.string(),
  text: z.string(),
  agent: z.string(),
});

type Reply = z.infer<typeof reply>;

type Delivery = { held: Unsent; line?: { agent: string; id: string } };

/** Reserve the chat line before either call. An unchanged retry keeps its message id and recorded note. */
const holdAsk = operation({
  label: "board.answer.hold",
  input: reply,
  depends: { unsent: unsent.controller, keyOf: askKey, currentLeg, queueReply },
  run: ({ unsent, keyOf, currentLeg, queueReply }, { input }): Delivery => {
    const key = keyOf(input);
    const before = unsent.get().find((one) => one.key === key);
    const retry = before?.text === input.text ? before : undefined;
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    const reserve = () =>
      input.agent
        ? queueReply.run({ input: { agent: input.agent, text, answer: true, retry: retry?.id } })
        : undefined;

    const line = reserve();
    const held = {
      key,
      asked: retry?.asked ?? currentLeg.run({ input }),
      text: input.text,
      id: line?.id,
      noted: !!retry?.noted,
    };
    unsent.update((all) => [...all.filter((row) => row.key !== key), held]);
    return { held, line };
  },
});

/** Do not let later messages pass the note. The question may have changed while this one waited in line. */
const saveNote = operation({
  label: "board.answer.note",
  depends: { currentLeg, beginReply, note: board.api["ask.answer"] },
  run: async (
    { currentLeg, beginReply, note },
    { input }: { input: Delivery & { reply: Reply } },
  ) => {
    const { held, line, reply } = input;
    if (line && !(await beginReply.run({ input: line }))) {
      return { kind: "refused", why: "Not sent." } as const;
    }
    const changed = () => {
      const now = currentLeg.run({ input: reply });
      if (now?.state !== "ask") return false;
      return now.since !== reply.since || (!held.noted && now.answered !== held.asked?.answered);
    };
    if (changed()) {
      return {
        kind: "refused",
        why: "The question changed. Check it before trying again.",
      } as const;
    }

    if (held.noted) return { kind: "noted" } as const;
    const { agent: _agent, ...ask } = reply;
    return note.run({ input: ask });
  },
});

/** Only a confirmed note reaches this step. A retry need only tell the lead. */
const tellLead = operation({
  label: "board.answer.tell",
  depends: { currentLeg, say, outbox: outbox.controller },
  run: async (
    { currentLeg, say, outbox },
    { input }: { input: { reply: Reply; line: { agent: string; id: string } } },
  ) => {
    const { reply, line } = input;
    const now = currentLeg.run({ input: reply });
    if (now?.state === "ask" && now.since !== reply.since) {
      return { kind: "failed", error: "The question changed." } as const;
    }
    const row = outbox.of(line).get();
    if (!row) return { kind: "failed", error: "Delivery not confirmed." } as const;

    // Pictures beside the normal draft stay there. The id lets the real line replace this exact bubble.
    return say.run({
      input: {
        agent: line.agent,
        text: row.body().text,
        images: [],
        messageId: line.id,
        expectedServer: row.server ?? "",
      },
    });
  },
});

export const answer = operation({
  label: "board.answer",
  input: reply,
  depends: {
    holdAsk,
    saveNote,
    tellLead,
    took,
    outbox: outbox.controller,
    unsent: unsent.controller,
  },
  run: async ({ holdAsk, saveNote, tellLead, took, outbox, unsent }, { input }) => {
    const { held, line } = holdAsk.run({ input });
    const put = (one?: Unsent) =>
      unsent.update((all) => [...all.filter((row) => row.key !== held.key), ...(one ? [one] : [])]);
    const note = await saveNote.run({ input: { held, line, reply: input } }).catch(
      () =>
        ({
          kind: "refused",
          why: "Note not confirmed. Check before trying again.",
        }) as const,
    );
    if (note.kind === "refused") {
      if (line) outbox.delete(line);
      put({ ...held, failed: note });
      return note;
    }

    if (!line) {
      put();
      return note;
    }
    put({ ...held, noted: true });
    const sent = await tellLead.run({ input: { reply: input, line } }).catch(
      () =>
        ({
          kind: "failed",
          error: "Delivery not confirmed.",
        }) as const,
    );
    if (sent.kind === "failed") {
      outbox.delete(line);
      put({ ...held, noted: true, failed: sent });
      return sent;
    }

    took.run({ input: line });
    put();
    return { kind: "sent" } as const;
  },
});
