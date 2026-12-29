import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { cardQuestion } from "@/paseo/card-sends";
import { say } from "@/paseo/feed";
import { linkTurn, linkWake, waitLinkWhy } from "@/paseo/link-wake";
import { outbox } from "@/paseo/outbox";
import { queueReply, beginReply, took } from "@/paseo/send-order";

import { questionOf, type AskOf, type Unsent, unsent } from "./answered";
import { board } from "./index";
import { askKey } from "./list";
import { questionCheck } from "./question-stands";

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

type Refused = { kind: "refused"; why: string };
type Failed = { kind: "failed"; error: string };

/** The ledger note call behind its own operation, so a test can answer it. */
export const answerNoteCall = operation({
  label: "board.answer.noteCall",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    answered: z.optional(z.string()),
  }),
  depends: { note: board.api["ask.answer"] },
  run: ({ note }, { input }) => note.run({ input }),
});

/** A wire fault from this side that sent nothing: safe to wait and try the same call again. */
const sentNothing = operation({
  label: "board.answer.sentNothing",
  input: z.unknown(),
  run: (_, { input }) => {
    if (!bridge.api.fault.is(input)) return false;

    return input.fault === "link" && input.sent === false;
  },
});

/** Show one outbox row waiting for the link, then use linkTurn until it may go again. */
const answerWait = operation({
  label: "board.answer.wait",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { outbox: outbox.controller, wake: linkWake, turn: linkTurn },
  run: async ({ outbox, wake, turn }, { input, clock }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return { kind: "gone" } as const;
    outbox.set({
      ...row,
      stand: "waiting",
      waitingLink: true,
      waitingAt: row.waitingAt ?? clock.currentTimeMillis(),
      error: "",
      reason: "",
    });
    const step = await turn.run({
      input: { agent: input.agent, id: input.id, mark: input.mark },
    });
    if (step.kind === "late") return { kind: "late", why: waitLinkWhy } as const;
    return step;
  },
});

/** Try one note write: a link fault that sent nothing asks for a wait; other failures throw. */
const noteTry = operation({
  label: "board.answer.noteTry",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    noted: z.boolean(),
    answered: z.string(),
  }),
  depends: { note: answerNoteCall, sentNothing },
  run: async ({ note, sentNothing }, { input }) => {
    if (input.noted) return { kind: "done", result: { kind: "noted" } as const } as const;
    const { noted: _noted, answered, ...ask } = input;
    try {
      const result = await note.run({ input: { ...ask, answered } });
      return { kind: "done", result } as const;
    } catch (failed: unknown) {
      if (!sentNothing.run({ input: failed })) throw failed;
      return { kind: "link", result: { kind: "refused", why: "Not sent." } as const } as const;
    }
  },
});

/** A failed saying is a link wait only when delivered says it sent nothing. */
const tellOutcome = operation({
  label: "board.answer.tellOutcome",
  input: z.object({ error: z.string(), link: z.optional(z.boolean()) }),
  run: (_, { input }) =>
    input.link === true
      ? ({ kind: "link" } as const)
      : ({ kind: "done", result: { kind: "failed", error: input.error } as const } as const),
});

/** Try telling the lead once; the question check is before every try. */
const tellTry = operation({
  label: "board.answer.tellTry",
  input: z.object({ reply, line: z.object({ agent: z.string(), id: z.string() }) }),
  depends: { say, outbox: outbox.controller, outcome: tellOutcome },
  run: async ({ say, outbox, outcome }, { input }) => {
    const { line } = input;

    const row = outbox.of(line).get();
    if (!row) {
      return {
        kind: "done",
        result: { kind: "failed", error: "Delivery not confirmed." } as const,
      } as const;
    }

    const result = await say.run({
      input: {
        agent: line.agent,
        text: row.body().text,
        images: [],
        messageId: line.id,
        expectedServer: row.server ?? "",
      },
    });
    if (result.kind !== "failed") {
      return { kind: "done", result: { kind: "sent" } as const } as const;
    }

    const told = outcome.run({ input: result });
    return told.kind === "link" ? ({ kind: "link", result } as const) : told;
  },
});

/** One try of either kind, by mode. */
const answerStep = operation({
  label: "board.answer.step",
  input: z.object({
    mode: z.enum(["note", "tell"]),
    reply,
    line: z.optional(z.object({ agent: z.string(), id: z.string() })),
    noted: z.boolean(),
    answered: z.string(),
  }),
  depends: { noteTry, tellTry },
  run: async ({ noteTry, tellTry }, { input }) => {
    if (input.mode === "note") {
      return noteTry.run({
        input: { ...input.reply, noted: input.noted, answered: input.answered },
      });
    }
    if (!input.line) {
      return {
        kind: "done",
        result: { kind: "failed", error: "Delivery not confirmed." } as const,
      } as const;
    }
    return tellTry.run({ input: { reply: input.reply, line: input.line } });
  },
});

/** The row is on its way again after a wait; keep its first waitingAt for the two-minute limit. */
const answerSending = operation({
  label: "board.answer.sending",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return false;
    outbox.set({ ...row, stand: "sending", waitingLink: false, error: "", reason: "" });

    return true;
  },
});

const answerFailed = operation({
  label: "board.answer.failedWords",
  input: z.object({ mode: z.enum(["note", "tell"]), why: z.string() }),
  run: (_, { input }): Refused | Failed =>
    input.mode === "note"
      ? { kind: "refused", why: input.why }
      : { kind: "failed", error: input.why },
});

const askKeyFor = operation({
  label: "board.answer.askKey",
  input: z.object({ mode: z.enum(["note", "tell"]), key: z.string(), reply }),
  run: (_, { input }) =>
    input.mode === "note"
      ? input.key
      : `${input.reply.project}/${input.reply.slug} ${input.reply.leg} ${input.reply.since}`,
});

/** The row could not be checked: Not sent, not over, Send again allowed. */
const answerCheckFailed = operation({
  label: "board.answer.checkFailed",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const row = outbox.of(input).get();

    if (row) {
      outbox.set({
        ...row,
        stand: "unsent",
        waitingLink: false,
        waitingAt: undefined,
        error: "Could not check the question.",
        reason: "",
        over: false,
      });
    }
    return { kind: "failed", why: "Could not check the question." } as const;
  },
});

/** One server check of a waited answer: go, wait again, or stop with the words for the human. */
const answerCheck = operation({
  label: "board.answer.check",
  input: z.object({
    mode: z.enum(["note", "tell"]),
    askKey: z.string(),
    line: z.object({ agent: z.string(), id: z.string() }),
  }),
  depends: { check: questionCheck, failed: answerCheckFailed },
  run: async ({ check, failed }, { input }) => {
    const checked = await check.run({ input: { ask: input.askKey } });

    if (checked.kind === "failed") return failed.run({ input: input.line });
    if (checked.kind === "link") return { kind: "link" } as const;
    if (checked.kind === "stands") return { kind: "proceed" } as const;

    const changed = input.mode === "note" || checked.newer;
    if (changed) {
      return {
        kind: "refused",
        why: "The question changed. Check it before trying again.",
      } as const;
    }
    return { kind: "proceed" } as const;
  },
});

/** One wait for the link, then one check of the question: proceed, wait again, or stop. */
const answerWaitOne = operation({
  label: "board.answer.waitOne",
  input: z.object({
    mode: z.enum(["note", "tell"]),
    reply,
    line: z.object({ agent: z.string(), id: z.string() }),
    key: z.string(),
    mark: z.number(),
  }),
  depends: {
    wait: answerWait,
    check: answerCheck,
    askKey: askKeyFor,
    failed: answerFailed,
    wake: linkWake,
  },
  run: async ({ wait, check, askKey, failed, wake }, { input }) => {
    const waited = await wait.run({ input: { ...input.line, mark: input.mark } });

    if (waited.kind !== "go") {
      return {
        kind: "stop",
        result: failed.run({
          input: { mode: input.mode, why: waited.kind === "late" ? waitLinkWhy : "Not sent." },
        }),
      } as const;
    }
    const key = askKey.run({ input: { mode: input.mode, key: input.key, reply: input.reply } });
    const mark = wake.seen();
    const checked = await check.run({
      input: { mode: input.mode, askKey: key, line: input.line },
    });

    if (checked.kind === "link") return { kind: "link", mark } as const;
    if (checked.kind === "proceed") return { kind: "proceed", mark } as const;
    return {
      kind: "stop",
      result: failed.run({ input: { mode: input.mode, why: checked.why } }),
    } as const;
  },
});

/** Try a note or the telling until the link carries it, using linkTurn for any wait. */
const answerTry = operation({
  label: "board.answer.try",
  input: z.object({
    mode: z.enum(["note", "tell"]),
    reply,
    line: z.optional(z.object({ agent: z.string(), id: z.string() })),
    noted: z.boolean(),
    answered: z.string(),
    key: z.string(),
  }),
  depends: {
    step: answerStep,
    wake: linkWake,
    waitOne: answerWaitOne,
    sending: answerSending,
    failed: answerFailed,
  },
  run: async ({ step, wake, waitOne, sending, failed }, { input }) => {
    let mark: number | undefined;

    const waitForGo = async (start: number, line: { agent: string; id: string }) => {
      let current = start;

      for (;;) {
        const one = await waitOne.run({
          input: {
            mode: input.mode,
            reply: input.reply,
            line,
            key: input.key,
            mark: current,
          },
        });

        if (one.kind === "link") {
          current = one.mark;
          continue;
        }
        if (one.kind === "stop") return { kind: "stop", result: one.result } as const;

        return { kind: "go", mark: one.mark } as const;
      }
    };

    for (;;) {
      if (mark === undefined) mark = wake.seen();
      const done = await step.run({ input });

      if (done.kind === "done") return done.result;
      if (!input.line) return done.result;
      const line = input.line;

      const waited = await waitForGo(mark, line);
      if (waited.kind === "stop") return waited.result;
      mark = waited.mark;

      if (!sending.run({ input: line })) {
        return failed.run({ input: { mode: input.mode, why: "Not sent." } });
      }
    }
  },
});

/** The prior held answer to retry with, only while its chat row still stands. */
const retryOf = operation({
  label: "board.answer.retry",
  input: z.object({ prior: z.optional(z.custom<Unsent>()), agent: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    if (input.prior?.retry && input.prior.id) return input.prior;
    if (!input.prior?.id || !input.agent) return undefined;

    return outbox.of({ agent: input.agent, id: input.prior.id }).get() ? input.prior : undefined;
  },
});

/** Reserve the chat line before either call. An unchanged retry keeps its message id and recorded note. */
const holdAsk = operation({
  label: "board.answer.hold",
  input: reply,
  depends: {
    unsent: unsent.controller,
    keyOf: askKey,
    currentLeg,
    queueReply,
    retryOf,
  },
  run: ({ unsent, keyOf, currentLeg, queueReply, retryOf }, { input }): Delivery => {
    const key = keyOf(input);
    const before = unsent.get().find((one) => one.key === key);
    const prior = before?.text === input.text ? before : undefined;
    const retry = retryOf.run({ input: { prior, agent: input.agent } });
    const text = `Answer to ask ${input.leg} (on the leg as a human: note): ${input.text.trim()}`;
    const reserve = () => {
      if (!input.agent) return undefined;

      return queueReply.run({
        input: { agent: input.agent, text, answer: true, retry: retry?.id },
      });
    };
    const line = reserve();

    const held = {
      key,
      asked: prior?.asked ?? currentLeg.run({ input }),
      text: input.text,
      id: line?.id,
      noted: !!prior?.noted,
    };
    unsent.update((all) => [...all.filter((row) => row.key !== key), held]);

    return { held, line };
  },
});

/** Do not let later messages pass the note. The question may have changed while this one waited in line. */
const saveNote = operation({
  label: "board.answer.note",
  depends: { beginReply, tryLink: answerTry },
  run: async ({ beginReply, tryLink }, { input }: { input: Delivery & { reply: Reply } }) => {
    const { held, line, reply } = input;
    if (line && !(await beginReply.run({ input: line }))) {
      return { kind: "refused", why: "Not sent." } as const;
    }
    const result = await tryLink.run({
      input: {
        mode: "note",
        reply,
        line,
        noted: held.noted,
        answered: held.asked?.answered ?? "",
        key: held.key,
      },
    });
    if (result.kind !== "noted" && result.kind !== "refused") {
      throw new Error(`Unexpected tell result for note: ${result.kind}`);
    }
    return result;
  },
});

/** Only a confirmed note reaches this step. A retry need only tell the lead. */
const tellLead = operation({
  label: "board.answer.tell",
  depends: { tryLink: answerTry },
  run: async (
    { tryLink },
    { input }: { input: { reply: Reply; line: { agent: string; id: string } } },
  ) => {
    const result = await tryLink.run({
      input: {
        mode: "tell",
        reply: input.reply,
        line: input.line,
        noted: false,
        answered: "",
        key: "",
      },
    });
    if (result.kind !== "sent" && result.kind !== "failed") {
      throw new Error(`Unexpected note result for tell: ${result.kind}`);
    }
    return result;
  },
});

/** Keep a refused answer in the chat as Not sent when its question changed; true when the row was kept. */
const keepChanged = operation({
  label: "board.answer.keepChanged",
  input: z.object({ agent: z.string(), id: z.string(), ask: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return false;
    outbox.set({
      ...row,
      stand: "unsent",
      waitingLink: false,
      error: "The question changed.",
      reason: "",
      ask: input.ask,
      answer: false,
      over: true,
    });
    return true;
  },
});

const answerPut = operation({
  label: "board.answer.put",
  input: z.object({
    key: z.string(),
    one: z.optional(z.custom<Unsent>()),
    only: z.optional(z.custom<Unsent>()),
  }),
  depends: { unsent: unsent.controller },
  run: ({ unsent }, { input }) => {
    if (input.only) {
      const current = unsent.get().find((row) => row.key === input.key);
      const same = current && current.id === input.only.id && current.text === input.only.text;
      if (!same) return;
    }

    unsent.update((all) => [
      ...all.filter((row) => row.key !== input.key),
      ...(input.one ? [input.one] : []),
    ]);
  },
});

const noteRefused = operation({
  label: "board.answer.noteRefused",
  input: z.object({
    note: z.object({ kind: z.literal("refused"), why: z.string() }),
    held: z.custom<Unsent>(),
    line: z.optional(z.object({ agent: z.string(), id: z.string() })),
  }),
  depends: { keep: keepChanged, outbox: outbox.controller, put: answerPut },
  run: ({ keep, outbox, put }, { input }) => {
    const { note, held, line } = input;
    const gone = () => line !== undefined && !outbox.of(line).get();

    if (gone()) {
      put.run({ input: { key: held.key, only: held } });
      return note;
    }
    if (note.why.includes("The question changed.") && line) {
      if (keep.run({ input: { ...line, ask: held.key } })) {
        put.run({ input: { key: held.key, only: held } });
        return { kind: "refused", why: "The question changed." } as const;
      }
    }
    if (note.why.includes("Could not check the question.")) {
      put.run({ input: { key: held.key, only: held, one: { ...held, failed: note } } });
      return note;
    }
    if (line && !note.why.includes("The question changed.")) outbox.delete(line);
    put.run({ input: { key: held.key, only: held, one: { ...held, failed: note } } });
    return note;
  },
});

const tellFailed = operation({
  label: "board.answer.tellFailed",
  input: z.object({
    sent: z.object({ kind: z.literal("failed"), error: z.string() }),
    held: z.custom<Unsent>(),
    line: z.object({ agent: z.string(), id: z.string() }),
  }),
  depends: { keep: keepChanged, outbox: outbox.controller, put: answerPut },
  run: ({ keep, outbox, put }, { input }) => {
    const { sent, held, line } = input;

    if (!outbox.of(line).get()) {
      put.run({ input: { key: held.key, only: held } });
      return sent;
    }
    if (sent.error.includes("The question changed.")) {
      if (keep.run({ input: { ...line, ask: held.key } })) {
        put.run({ input: { key: held.key, only: held } });
        return { kind: "failed", error: "The question changed." } as const;
      }
    }
    if (sent.error.includes("Could not check the question.")) {
      put.run({
        input: { key: held.key, only: held, one: { ...held, noted: true, failed: sent } },
      });
      return sent;
    }
    if (!sent.error.includes("The question changed.")) outbox.delete(line);
    put.run({
      input: {
        key: held.key,
        only: held,
        one: { ...held, noted: true, retry: true, failed: sent },
      },
    });
    return sent;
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
    noteRefused,
    tellFailed,
    put: answerPut,
  },
  run: async ({ holdAsk, saveNote, tellLead, took, noteRefused, tellFailed, put }, { input }) => {
    const { held, line } = holdAsk.run({ input });
    const note = await saveNote.run({ input: { held, line, reply: input } }).catch(
      () =>
        ({
          kind: "refused",
          why: "Note not confirmed. Check before trying again.",
        }) as const,
    );

    if (note.kind === "refused") {
      return noteRefused.run({ input: { note, held, line } });
    }
    if (!line) {
      put.run({ input: { key: held.key, only: held } });
      return note;
    }

    put.run({ input: { key: held.key, only: held, one: { ...held, noted: true } } });
    const sent = await tellLead.run({ input: { reply: input, line } }).catch(
      () =>
        ({
          kind: "failed",
          error: "Delivery not confirmed.",
        }) as const,
    );

    if (sent.kind === "failed") {
      return tellFailed.run({ input: { sent, held, line } });
    }

    took.run({ input: line });
    put.run({ input: { key: held.key, only: held } });
    return { kind: "sent" } as const;
  },
});
