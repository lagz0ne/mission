import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { questionCheck } from "@/board/question-stands";

import { bridge } from "./bridge";
import { cardQuestion } from "./card-sends";
import { chatPlace } from "./chat-place";
import { humanMessagePrefix } from "./contract";
import { isCommand, pictures, say, type Picture } from "./feed";
import { picture, sentFile } from "./file-contract";
import { homes, turnOf } from "./homes";
import { linkTurn, linkWake, waitLinkWhy } from "./link-wake";
import { drafts, justSent, outbox, type Outgoing } from "./outbox";
import { screen } from "./screen";
import { filesUp, messageFiles, moveFiles, sweepFiles } from "./send-files";
import { took, turnFor } from "./send-order";
import { nextProfiles, selection } from "./tune";

// Sending what the human wrote (composer.tsx): the message stands in the chat at once (outbox.ts), and goes to its
// agent once each message sent to that agent before it went, so they arrive in the order sent. One that fails stays in
// the chat, with what to do; the ones after it wait, in order, until it is sent again, edited, removed, or its line
// shows it went after all. Nothing is sent again by itself.

/** A send's answer, a throw made one: the daemon took it, a plugin took the command, or it failed and how surely. */
type Answer =
  | { kind: "sent" }
  | { kind: "command" }
  | { kind: "failed"; error: string; unsent?: boolean; plain?: string; link?: boolean };

/** A plugin took the command: it leaves the chat, and its pictures and files go back on the next message. */
const commanded = operation({
  label: "paseo.chat.commanded",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, pictures: pictures.controller, moveFiles },
  run: ({ outbox, pictures, moveFiles }, { input }) => {
    const images = outbox.of(input).get()?.body().images ?? [];
    moveFiles.run({ input: { agent: input.agent, from: input.id, to: "" } });
    outbox.delete(input);
    if (!images.length) return;

    pictures.update((all) => ({ ...all, [input.agent]: [...images, ...(all[input.agent] ?? [])] }));
  },
});

/**
 * The send failed: not sent when surely not, else unclear. A failure whose line came anyway went. The message says why
 * in plain words (`plain`), when there are some; the raw reason (`error`) goes in its title.
 */
/** What a failed try makes of its row: drop it (its line came), wait for the link, or stop with a warning. */
const failureOutcome = operation({
  label: "paseo.chat.failureOutcome",
  input: z.object({
    priorUnclear: z.optional(z.boolean()),
    landed: z.boolean(),
    unsent: z.optional(z.boolean()),
    link: z.optional(z.boolean()),
  }),
  run: (_, { input }) => {
    const neverSent = !!input.unsent && !input.priorUnclear;

    if (input.link && !input.priorUnclear && !input.landed) return { kind: "wait" } as const;
    if (input.landed && !neverSent) return { kind: "drop" } as const;

    return { kind: neverSent ? "unsent" : "unclear" } as const;
  },
});

const failed = operation({
  label: "paseo.chat.failed",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    error: z.string(),
    unsent: z.optional(z.boolean()),
    plain: z.optional(z.string()),
    link: z.optional(z.boolean()),
  }),
  depends: { outbox: outbox.controller, outcome: failureOutcome },
  run: ({ outbox, outcome }, { input: { error, unsent, plain, link, ...key }, clock }) => {
    const now = outbox.of(key).get();
    if (!now) return;

    const result = outcome.run({
      input: { priorUnclear: now.priorUnclear, landed: now.landed, unsent, link },
    });

    if (result.kind === "drop") {
      outbox.delete(key);
      return;
    }
    if (result.kind === "wait") {
      outbox.set({
        ...now,
        stand: "waiting",
        waitingLink: true,
        waitingAt: now.waitingAt ?? clock.currentTimeMillis(),
        error: "",
        reason: "",
      });
      return;
    }
    outbox.set({
      ...now,
      stand: result.kind,
      waitingLink: false,
      waitingAt: undefined,
      error: plain ?? "",
      reason: error,
    });
  },
});

/** What a send's answer makes of its message. */
const answered = operation({
  label: "paseo.chat.answered",
  input: z.object({ agent: z.string(), id: z.string(), answer: z.custom<Answer>() }),
  depends: { took, commanded, failed },
  run: ({ took, commanded, failed }, { input: { answer, ...key } }) => {
    switch (answer.kind) {
      case "sent":
        return took.run({ input: key });
      case "command":
        return commanded.run({ input: key });
      case "failed":
        return failed.run({
          input: {
            ...key,
            error: answer.error,
            unsent: answer.unsent,
            plain: answer.plain,
            link: answer.link,
          },
        });
    }
  },
});

/** The plain words for a throw that surely sent nothing: a refused input, or a link that sent nothing. */
const surely = new Map([
  ["invalid", "The app could not read it."],
  ["encode", "The app could not read it."],
  ["unlinked", "No connection."],
]);

/** A send's throw as its answer: not sent when it surely did not leave the tab (`surely`), else unclear. */
const failure = operation({
  label: "paseo.chat.failure",
  input: z.unknown(),
  run: (_, { input }): Extract<Answer, { kind: "failed" }> => {
    const fault = bridge.api.fault.is(input) ? input : undefined;
    const kind =
      fault?.fault === "link" && fault.sent === false ? "unlinked" : (fault?.fault ?? "");
    const plain = surely.get(kind);
    const error = input instanceof Error ? input.message : String(input);
    return {
      kind: "failed",
      error,
      unsent: plain !== undefined,
      plain,
      link: kind === "unlinked",
    };
  },
});

/**
 * The message once its turn came (turnFor) and its files are up, with them. None (`ended`) once it is gone: the human
 * took it back while it waited; or when a file is not up: then it says so, and is not sent.
 */
const loaded = operation({
  label: "paseo.chat.loaded",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, turnFor, filesUp, answered },
  run: async ({ outbox, turnFor, filesUp, answered }, { input }) => {
    const gone = { kind: "gone" } as const;
    const me = await turnFor.run({ input });
    // a command too: only as it goes is it sure that a plugin takes it (say), and then its files go back to the box
    if (!me) return { ended: gone };

    const { agent, id, server } = me;
    const up = await filesUp.run({ input: { agent, message: id, server } });
    const now = outbox.of(input).get();
    if (now?.stand !== "waiting") return { ended: gone };
    if (up.kind === "ready") {
      return { me: now, files: up.files.length ? up.files : undefined, ended: gone };
    }

    const { error, plain } = up;
    const answer = { kind: "failed", error, unsent: true, plain } as const;
    return { ended: answered.run({ input: { ...input, answer } }) };
  },
});

/** A card's call arguments: its own options, the chosen steer and its own id. */
const cardArgsAt = operation({
  label: "paseo.chat.cardArgs",
  input: z.object({ id: z.string(), steer: z.boolean(), args: z.array(z.unknown()) }),
  run: (_, { input }) => {
    const [raw, ...rest] = input.args;
    const options = typeof raw === "object" && raw !== null ? raw : {};
    const policy = input.steer ? { activeTurnBehavior: "steer" } : {};
    return [{ ...policy, ...options, messageId: input.id }, ...rest];
  },
});

/**
 * Sends one message once its turn comes and its files are up (loaded): steer or not, as fixed at its first try, so a retry asks the daemon
 * the same and the daemon takes it once (its receipt of the id). A throw is a failure: one that never left the tab
 * (a refused input, a link that sent nothing) surely did not go.
 */
/** One try for one message: the card call when it carries card options, else say; a throw is a failure. */
const sendOnce = operation({
  label: "paseo.chat.sendOnce",
  input: z.object({
    agent: z.string(),
    text: z.string(),
    images: z.array(picture),
    files: z.optional(z.array(sentFile)),
    cardArgs: z.optional(z.array(z.unknown())),
    command: z.boolean(),
    queue: z.boolean(),
    messageId: z.string(),
    profile: z.optional(selection),
    server: z.string(),
    daemon: z.optional(z.string()),
    steer: z.boolean(),
  }),
  depends: {
    call: bridge.api["daemon.call"],
    say,
    failure,
    cardArgsAt,
  },
  run: async ({ call, say, failure, cardArgsAt }, { input }): Promise<Answer> => {
    const { cardArgs, ...one } = input;
    if (cardArgs) {
      const args = [
        one.agent,
        one.text,
        ...cardArgsAt.run({ input: { id: one.messageId, steer: one.steer, args: cardArgs } }),
      ];
      const answer = await call
        .run({ input: { method: "sendAgentMessage", args, server: one.daemon } })
        .catch((failed: unknown) => failure.run({ input: failed }));
      return answer.kind === "done" ? { kind: "sent" } : answer;
    }
    const answer = await say
      .run({
        input: {
          agent: one.agent,
          text: one.text,
          images: [...one.images],
          attachments: one.files,
          composer: true,
          expectedServer: one.server,
          messageId: one.messageId,
          profile: one.profile,
          steer: one.steer,
          ...(one.queue ? { queue: true } : {}),
        },
      })
      .catch((failed: unknown) => failure.run({ input: failed }));
    return one.command && answer.kind === "failed"
      ? { ...answer, unsent: true, plain: answer.error }
      : answer;
  },
});

/** Whether the row names an ask or a pin to check. */
const carryNamedOf = operation({
  label: "paseo.chat.waitNamed",
  input: z.object({ ask: z.optional(z.string()), pin: z.optional(z.string()) }),
  run: (_, { input }) => input.ask !== undefined || input.pin !== undefined,
});

/** Wait for the link when the row waits; a fresh row goes at once. */
const carryWait = operation({
  label: "paseo.chat.waitTurn",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: {
    outbox: outbox.controller,
    turn: linkTurn,
    check: questionCheck,
    wake: linkWake,
    named: carryNamedOf,
  },
  run: async ({ outbox, turn, check, wake, named }, { input }) => {
    const ready = (one: Outgoing | undefined) =>
      !one
        ? ({ kind: "gone" } as const)
        : !one.waitingLink
          ? ({ kind: "go", mark: wake.seen() } as const)
          : undefined;

    const early = ready(outbox.of({ agent: input.agent, id: input.id }).get());
    if (early) return early;

    const afterCheck = (kind: "stands" | "changed" | "failed", now: Outgoing) => {
      if (kind === "stands") return { kind: "go" } as const;

      if (kind === "failed") {
        outbox.set({
          ...now,
          stand: "unsent",
          waitingLink: false,
          waitingAt: undefined,
          error: "Could not check the question.",
          reason: "",
          over: false,
        });

        return {
          kind: "failed",
          error: "Could not check the question.",
          unsent: true,
          plain: "Could not check the question.",
        } as const;
      }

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

      return {
        kind: "failed",
        error: "The question changed.",
        unsent: true,
        plain: "The question changed.",
      } as const;
    };

    const checkedNow = async (now: Outgoing) => {
      const before = wake.seen();
      const checked = await check.run({ input: { ask: now.ask, pin: now.pin } });
      const still = outbox.of({ agent: input.agent, id: input.id }).get();

      if (!still) return { kind: "gone" } as const;
      if (checked.kind === "link") return { kind: "link", mark: before } as const;

      const next = afterCheck(checked.kind, still);

      return next.kind === "go" ? ({ kind: "go", mark: before } as const) : next;
    };

    let mark = input.mark;
    for (;;) {
      const step = await turn.run({ input: { agent: input.agent, id: input.id, mark } });
      if (step.kind === "gone") return { kind: "gone" } as const;
      if (step.kind === "late") return { kind: "late" } as const;

      const now = outbox.of({ agent: input.agent, id: input.id }).get();
      if (!now) return { kind: "gone" } as const;
      if (!named.run({ input: { ask: now.ask, pin: now.pin } })) {
        return { kind: "go", mark: wake.seen() } as const;
      }

      const next = await checkedNow(now);
      if (next.kind === "link") {
        mark = next.mark;
        continue;
      }

      return next;
    }
  },
});

/** Where the row's agent is now, against the server it was written for. */
const carryServer = operation({
  label: "paseo.chat.server",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, turnOf, place: chatPlace },
  run: ({ outbox, turnOf, place }, { input }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return { kind: "gone" } as const;

    const onServer = turnOf.run({ input: { agent: input.agent } });
    const server = onServer.server ?? "";
    if (server !== place(row)) {
      return {
        kind: "moved",
        mismatch: `server ${row.server ?? "home"}, now ${onServer.server ?? "home"}`,
      } as const;
    }
    return { kind: "here", server, steer: onServer.steer } as const;
  },
});

/** One try for one message once its turn and server allow it: send, then settle its row. */
const carryAttempt = operation({
  label: "paseo.chat.attempt",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: {
    outbox: outbox.controller,
    loaded,
    answered,
    sendOnce,
    target: carryServer,
  },
  run: async ({ outbox, loaded, answered, sendOnce, target }, { input }) => {
    const { me, files, ended } = await loaded.run({ input });

    if (!me) return { kind: "stop", result: ended } as const;

    const at = target.run({ input });
    if (at.kind === "gone") return { kind: "stop", result: { kind: "gone" } } as const;
    if (at.kind === "moved") {
      const answer = {
        kind: "failed",
        error: at.mismatch,
        unsent: true,
        plain: "Its server is not the one it was written for.",
      } as const;
      return {
        kind: "stop",
        result: await answered.run({ input: { ...input, answer } }),
      } as const;
    }

    const steer = me.steer ?? at.steer;

    outbox.set({ ...me, stand: "sending", waitingLink: false, error: "", steer });

    const { text, images, cardArgs } = me.body();
    const answer = await sendOnce.run({
      input: {
        agent: me.agent,
        text,
        images: [...images],
        files,
        cardArgs,
        command: me.command,
        queue: me.queue,
        messageId: me.id,
        profile: me.profile,
        server: at.server,
        daemon: at.server === "" ? undefined : at.server,
        steer,
      },
    });
    const result = await answered.run({ input: { ...input, answer } });

    return outbox.of(input).get()?.waitingLink
      ? ({ kind: "again" } as const)
      : ({ kind: "stop", result } as const);
  },
});

export const carry = operation({
  label: "paseo.chat.carry",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: {
    wait: carryWait,
    attempt: carryAttempt,
    wake: linkWake,
  },
  run: async ({ wait, attempt, wake }, { input, signal }) => {
    let mark = wake.seen();

    for (;;) {
      const step = await wait.run({ input: { ...input, mark } });

      if (step.kind === "gone") return { kind: "gone" } as const;
      if (step.kind === "late") {
        return { kind: "failed", error: waitLinkWhy, unsent: true, plain: waitLinkWhy } as const;
      }
      if (step.kind === "failed") return step;

      mark = step.mark;
      const turn = await attempt.run({ input });
      if (turn.kind === "stop") return turn.result;

      if (signal.aborted) return { kind: "gone" } as const;
    }
  },
});

/**
 * The human's message, from the composer: it stands in the chat at once, with an id made here, then goes in its turn,
 * after the frame that draws it.
 * A plugin's slash command goes at once, and shows only if it fails.
 */
export const post = operation({
  label: "paseo.chat.post",
  input: z.object({
    agent: z.string().check(z.minLength(1)),
    text: z.string().check(z.minLength(1)),
    images: z.array(picture),
    queue: z.boolean(),
  }),
  depends: {
    outbox: outbox.controller,
    isCommand,
    carry,
    screen,
    homes: homes.controller,
    next: nextProfiles.controller,
    guard: justSent.controller,
    moveFiles,
  },
  run: async (
    { outbox, isCommand, carry, screen, homes, next, guard, moveFiles },
    { input, clock, random },
  ) => {
    const id = humanMessagePrefix + random.uuid();
    const agent = input.agent;
    guard.update((all) => ({ ...all, [agent]: id }));
    void clock
      .sleep(500)
      .then(() => {
        const { [agent]: current, ...rest } = guard.get();
        if (current === id) guard.set(rest);
      })
      .catch(() => undefined);
    const command = isCommand.run({ input: input.text });
    // Reserve the chosen account for this message, even behind an earlier send.
    const { [agent]: choice, ...others } = next.get();
    const profile = command || !Object.hasOwn(next.get(), agent) ? undefined : choice;
    if (profile) next.set(others);
    const last = Math.max(0, ...outbox.get().map((one) => one.at));
    const body = { text: input.text, images: input.images };
    // the box's files go with this message, up or still on their way
    moveFiles.run({ input: { agent, from: "", to: id } });
    outbox.set({
      agent: input.agent,
      id,
      at: Math.max(clock.currentTimeMillis(), last + 1),
      stand: "waiting",
      queue: input.queue,
      command,
      profile,
      server: Object.hasOwn(homes.get(), agent) ? homes.get()[agent] : undefined,
      error: "",
      landed: false,
      took: 0,
      body: () => body,
    });

    // the message draws first: the send's own work (its read of the chat, the call) waits until after that paint, or
    // 100 ms at most, when frames do not come
    if (screen.visible()) {
      await new Promise((done) => {
        screen.frame(() => setTimeout(done, 0));
        setTimeout(done, 100);
      });
    }
    return carry.run({ input: { agent: input.agent, id } });
  },
});

/** A failed or unclear row that may retry: never a ledger answer and never one already on its way. */
const retryRow = operation({
  label: "paseo.chat.retryRow",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of(input).get();
    if (!now) return undefined;
    if (now.answer) return undefined;
    const retryable = now.stand === "unsent" || now.stand === "unclear";

    return retryable ? now : undefined;
  },
});

/** Whether a retry may run now: over or changed stops it and keeps a lost acknowledgement unclear. */
const retryChanged = operation({
  label: "paseo.chat.retryChanged",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, question: cardQuestion, row: retryRow },
  run: ({ outbox, question, row }, { input }) => {
    const now = row.run({ input });
    if (!now) return { kind: "gone" } as const;
    const unclear = now.stand === "unclear" || !!now.priorUnclear;
    const changed = now.over || question.run({ input: { ask: now.ask, pin: now.pin } });
    if (!changed) return { kind: "ok", row: now, unclear } as const;

    const why = "The question changed.";
    outbox.set({
      ...now,
      stand: unclear ? "unclear" : "unsent",
      waitingLink: false,
      waitingAt: undefined,
      error: why,
      reason: "",
      answer: false,
      over: true,
    });

    return {
      kind: "failed",
      result: { kind: "failed", error: why, unsent: !unclear, plain: why },
    } as const;
  },
});

/** Reserve a failed or unclear row for one retry before any await; never a ledger answer. */
const retryHold = operation({
  label: "paseo.chat.retryHold",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, changed: retryChanged },
  run: ({ outbox, changed }, { input, random }) => {
    const checked = changed.run({ input });
    if (checked.kind === "gone") return checked;
    if (checked.kind === "failed") return checked;

    const now = checked.row;
    const token = random.uuid();
    outbox.set({
      ...now,
      stand: "waiting",
      waitingLink: false,
      waitingAt: undefined,
      error: "",
      reason: "",
      priorUnclear: checked.unclear ? true : undefined,
      hold: token,
    });

    return {
      kind: "held",
      token,
      named: now.ask !== undefined || now.pin !== undefined,
      ask: now.ask,
      pin: now.pin,
    } as const;
  },
});

/** The row still held by this retry, unchanged, not landed and not terminal. */
const retryStill = operation({
  label: "paseo.chat.retryStill",
  input: z.object({ agent: z.string(), id: z.string(), token: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of({ agent: input.agent, id: input.id }).get();
    if (!now || now.hold !== input.token) return undefined;
    if (now.stand !== "waiting" || now.landed || now.over) return undefined;

    return now;
  },
});

/** A real feed receipt landed on this held row: drop it, but never touch a replaced row. */
const retryLanded = operation({
  label: "paseo.chat.retryLanded",
  input: z.object({ agent: z.string(), id: z.string(), token: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of({ agent: input.agent, id: input.id }).get();
    if (!now || now.hold !== input.token) return false;
    if (now.stand !== "waiting" || !now.landed) return false;
    outbox.delete({ agent: input.agent, id: input.id });

    return true;
  },
});

/** Release this retry's hold and let its single action carry on. */
const retryGo = operation({
  label: "paseo.chat.retryGo",
  input: z.object({ agent: z.string(), id: z.string(), token: z.string() }),
  depends: { outbox: outbox.controller, still: retryStill, landed: retryLanded },
  run: ({ outbox, still, landed }, { input }) => {
    const now = still.run({ input });
    if (!now) {
      landed.run({ input });
      return false;
    }
    outbox.set({ ...now, hold: undefined });

    return true;
  },
});

/** End a held retry: wait for the link on a known-unsent row, or release with its own result. */
const retryStop = operation({
  label: "paseo.chat.retryStop",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    token: z.string(),
    kind: z.enum(["link", "changed", "failed"]),
  }),
  depends: { outbox: outbox.controller, still: retryStill },
  run: ({ outbox, still }, { input, clock }) => {
    const now = still.run({ input });
    if (!now) return { kind: "gone" } as const;

    const unclear = !!now.priorUnclear;
    if (input.kind === "link" && !unclear) {
      outbox.set({
        ...now,
        waitingLink: true,
        waitingAt: now.waitingAt ?? clock.currentTimeMillis(),
        error: "",
        reason: "",
      });

      return { kind: "wait" } as const;
    }

    const why =
      input.kind === "changed" ? "The question changed." : "Could not check the question.";
    outbox.set({
      ...now,
      stand: unclear ? "unclear" : "unsent",
      waitingLink: false,
      waitingAt: undefined,
      error: why,
      reason: "",
      answer: false,
      over: input.kind === "changed",
      hold: undefined,
    });

    return {
      kind: "failed",
      result: { kind: "failed", error: why, unsent: !unclear, plain: why },
    } as const;
  },
});

/** Recheck a retry's ask or pin on the server while the row is held. */
const retryChecked = operation({
  label: "paseo.chat.retryChecked",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    token: z.string(),
    ask: z.optional(z.string()),
    pin: z.optional(z.string()),
  }),
  depends: {
    check: questionCheck,
    still: retryStill,
    stop: retryStop,
    landed: retryLanded,
  },
  run: async ({ check, still, stop, landed }, { input }) => {
    const checked = await check.run({ input: { ask: input.ask, pin: input.pin } });
    if (!still.run({ input })) {
      landed.run({ input });
      return { kind: "gone" } as const;
    }
    if (checked.kind === "stands") return { kind: "go" } as const;

    return stop.run({
      input: { agent: input.agent, id: input.id, token: input.token, kind: checked.kind },
    });
  },
});

/** Sends a failed message again, with its own id: one held action from tap through check and dispatch. */
export const sendAgain = operation({
  label: "paseo.chat.sendAgain",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { carry, hold: retryHold, check: retryChecked, go: retryGo },
  run: async ({ carry, hold, check, go }, { input }) => {
    const begun = hold.run({ input });
    if (begun.kind === "gone") return { kind: "gone" } as const;
    if (begun.kind === "failed") return begun.result;

    if (begun.named) {
      const next = await check.run({
        input: { ...input, token: begun.token, ask: begun.ask, pin: begun.pin },
      });
      if (next.kind === "gone") return { kind: "gone" } as const;
      if (next.kind === "failed") return next.result;
    }

    if (!go.run({ input: { ...input, token: begun.token } })) return { kind: "gone" } as const;

    return carry.run({ input });
  },
});

/** Takes a failed or waiting message out of the chat, with its words and pictures: Edit puts them back in the box, its files too. */
export const takeBack = operation({
  label: "paseo.chat.takeBack",
  input: z.object({ agent: z.string(), id: z.string(), edit: z.optional(z.boolean()) }),
  depends: { outbox: outbox.controller, moveFiles, sweepFiles },
  run: ({ outbox, moveFiles, sweepFiles }, { input: { edit, ...input } }) => {
    const now = outbox.of(input).get();
    if (!now || now.stand === "sending" || now.stand === "sent" || now.stand === "queued") {
      return { kind: "kept" } as const;
    }
    if (edit) moveFiles.run({ input: { agent: input.agent, from: input.id, to: "" } });

    // Remove drops its profile pick with it; Edit gives it back to the box (editBack)
    outbox.delete(input);
    sweepFiles.run({ input: { left: new Set(outbox.get().map((one) => one.id)) } });
    const body: { text: string; images: readonly Picture[] } = now.body();
    return { kind: "taken", text: body.text, images: body.images, profile: now.profile } as const;
  },
});

/** Edit: a failed or waiting message leaves the chat, its words and pictures back in the box; only into a clear box. */
export const editBack = operation({
  label: "paseo.chat.editBack",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: {
    drafts: drafts.controller,
    pictures: pictures.controller,
    files: messageFiles.controller,
    next: nextProfiles.controller,
    takeBack,
  },
  run: ({ drafts, pictures, files, next, takeBack }, { input }) => {
    // the box holds words, a picture, one being read, or a file: the human clears it first
    const draft = drafts.get().get(input.agent)?.() ?? { text: "" };
    const attached = files
      .where({ agent: input.agent })
      .get()
      .some((one) => !one.message);
    const held = [draft.text, draft.reading, pictures.get()[input.agent]?.length, attached];
    if (held.some(Boolean)) return { kind: "occupied" } as const;

    const taken = takeBack.run({ input: { ...input, edit: true } });
    if (taken.kind !== "taken") return taken;

    const text = taken.text;
    drafts.set(new Map([...drafts.get(), [input.agent, () => ({ text })]]));
    pictures.update((all) => ({ ...all, [input.agent]: [...taken.images] }));
    // the profile it was to go with is the box's pick again
    const profile = taken.profile;
    if (profile) next.set({ ...next.get(), [input.agent]: profile });
    return { kind: "edited" } as const;
  },
});

const promotion = z.object({
  promoted: z.boolean(),
  reason: z.optional(z.string()),
});

/** Steer with the existing queue ID. A line arriving before the answer already retired this row. */
export const sendNow = operation({
  label: "paseo.chat.sendNow",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, call: bridge.api["daemon.call"], turnOf, place: chatPlace },
  run: async ({ outbox, call, turnOf, place }, { input }) => {
    const row = outbox.of(input);
    const one = row.get();
    const queued = () => one?.stand === "queued" && !one.promotion && !one.landed;
    if (!one || !queued()) return;

    if ((turnOf.run({ input: { agent: one.agent } }).server ?? "") !== place(one)) {
      outbox.set({ ...one, promotion: "moved" });
      return;
    }

    outbox.set({ ...one, promotion: "sending" });
    const reply = await call
      .run({
        input: {
          method: "promoteAgentQueueItem",
          args: [one.agent, one.id, "steer"],
          server: one.server,
        },
      })
      .catch(() => undefined);
    const now = row.get();
    if (now?.promotion !== "sending") return;

    const status = (): Outgoing["promotion"] => {
      const result = promotion.safeParse(reply?.kind === "done" ? reply.value : null).data;
      if (!result) return "unknown";
      if (result.promoted) return undefined;
      if (result.reason === "not_found") return "missing";

      return result.reason === "already_dispatching" ? "dispatching" : "unknown";
    };
    const state = status();
    if (state) outbox.set({ ...now, promotion: state });
    else outbox.set({ ...now, stand: "sent", promotion: undefined, took: Date.now() });
  },
});
