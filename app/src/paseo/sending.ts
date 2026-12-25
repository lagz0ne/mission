import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { chatPlace } from "./chat-place";
import { humanMessagePrefix } from "./contract";
import { isCommand, pictures, say, turnOf, type Picture } from "./feed";
import { homes } from "./homes";
import { drafts, justSent, outbox, type Outgoing } from "./outbox";
import { screen } from "./screen";
import { filesUp, messageFiles, moveFiles, sweepFiles } from "./send-files";
import { nextProfiles } from "./tune";

// Sending what the human wrote (composer.tsx): the message stands in the chat at once (outbox.ts), and goes to its
// agent once each message sent to that agent before it went, so they arrive in the order sent. One that fails stays in
// the chat, with what to do; the ones after it wait, in order, until it is sent again, edited, removed, or its line
// shows it went after all. Nothing is sent again by itself.

const picture = z.object({ mimeType: z.string(), data: z.string() });

/** A send's answer, a throw made one: the daemon took it, a plugin took the command, or it failed and how surely. */
type Answer =
  | { kind: "sent" }
  | { kind: "command" }
  | { kind: "failed"; error: string; unsent?: boolean; plain?: string };

/**
 * Waits until the message is the next to go to its agent: each one sent before it went (the daemon took it, or its
 * line came while it was on its way). Its member then; none once it is gone (edited, removed) or not waiting.
 */
const turnFor = operation({
  label: "paseo.chat.turnFor",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, place: chatPlace },
  run: ({ outbox, place }, { input, signal }) => {
    const mine = outbox.where({ agent: input.agent });
    // done: it goes now (me) or never (none)
    const look = (): { done: boolean; me?: Outgoing } => {
      const me = mine.get().find((one) => one.id === input.id);
      if (!me || me.stand !== "waiting" || signal.aborted) return { done: true };
      // a plugin's command goes to the plugin at once: it is not a message in the agent's order
      if (me.command) return { done: true, me };

      // another server's agent of the same id has an order of its own
      const went = mine
        .get()
        .filter((one) => place(one) === place(me) && one.at < me.at && !one.command)
        .every(
          (one) =>
            one.stand === "sent" ||
            one.stand === "queued" ||
            (one.landed && one.stand === "sending"),
        );
      return went ? { done: true, me } : { done: false };
    };

    const now = look();
    if (now.done) return Promise.resolve(now.me);
    // a scope that closes stops the wait: the message stays where it stands
    return new Promise<Outgoing | undefined>((done) => {
      const end = (me?: Outgoing) => {
        stop();
        signal.removeEventListener("abort", quit);
        done(me);
      };
      const quit = () => end();
      const stop = mine.watch(() => {
        const seen = look();
        if (seen.done) end(seen.me);
      });
      signal.addEventListener("abort", quit, { once: true });
    });
  },
});

/** The daemon took the message: its line takes its place; one queued says so until then. */
const took = operation({
  label: "paseo.chat.took",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of(input).get();
    if (!now) return;

    if (now.landed) outbox.delete(input);
    else outbox.set({ ...now, stand: now.queue ? "queued" : "sent", took: Date.now() });
  },
});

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
const failed = operation({
  label: "paseo.chat.failed",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    error: z.string(),
    unsent: z.optional(z.boolean()),
    plain: z.optional(z.string()),
  }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input: { error, unsent, plain, ...key } }) => {
    const now = outbox.of(key).get();
    if (!now) return;

    // a retry that never left the tab says nothing of an earlier try that may have gone
    const neverSent = !!unsent && !now.priorUnclear;
    if (now.landed && !neverSent) outbox.delete(key);
    else {
      outbox.set({
        ...now,
        stand: neverSent ? "unsent" : "unclear",
        error: plain ?? "",
        reason: error,
      });
    }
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
          input: { ...key, error: answer.error, unsent: answer.unsent, plain: answer.plain },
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
    return { kind: "failed", error, unsent: plain !== undefined, plain };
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

/**
 * Sends one message once its turn comes and its files are up (loaded): steer or not, as fixed at its first try, so a retry asks the daemon
 * the same and the daemon takes it once (its receipt of the id). A throw is a failure: one that never left the tab
 * (a refused input, a link that sent nothing) surely did not go.
 */
export const carry = operation({
  label: "paseo.chat.carry",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, loaded, turnOf, place: chatPlace, say, answered, failure },
  run: async ({ outbox, loaded, turnOf, place, say, answered, failure }, { input }) => {
    const { me, files, ended } = await loaded.run({ input });
    if (!me) return ended;

    const turn = turnOf.run({ input: { agent: me.agent } });
    // the daemon beside home, by its link before and by home now: the same agent
    const server = turn.server ?? "";
    if (server !== place(me)) {
      const answer = {
        kind: "failed",
        error: `server ${me.server ?? "home"}, now ${turn.server ?? "home"}`,
        unsent: true,
        plain: "Its server is not the one it was written for.",
      } as const;
      return answered.run({ input: { ...input, answer } });
    }
    const steer = me.steer ?? turn.steer;
    outbox.set({ ...me, stand: "sending", error: "", steer });
    const { text, images } = me.body();
    const answer: Answer = await say
      .run({
        input: {
          agent: me.agent,
          text,
          images: [...images],
          attachments: files,
          composer: true,
          expectedServer: server,
          messageId: me.id,
          profile: me.profile,
          steer,
          ...(me.queue ? { queue: true } : {}),
        },
      })
      .catch((failed: unknown) => failure.run({ input: failed }));
    // a plugin's command that failed went to no agent: not sent, with the plugin's words
    const told = (): Answer =>
      me.command && answer.kind === "failed"
        ? { ...answer, unsent: true, plain: answer.error }
        : answer;
    return answered.run({ input: { ...input, answer: told() } });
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

/** Sends a failed message again, with its own id: the daemon takes it once, if the first try went after all. */
export const sendAgain = operation({
  label: "paseo.chat.sendAgain",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, carry },
  run: ({ outbox, carry }, { input }) => {
    const now = outbox.of(input).get();
    if (now?.stand !== "unsent" && now?.stand !== "unclear") return { kind: "gone" } as const;

    outbox.set({
      ...now,
      stand: "waiting",
      error: "",
      reason: "",
      priorUnclear: !!now.priorUnclear || now.stand === "unclear",
    });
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
    const attached = files.where({ agent: input.agent }).get().some((one) => !one.message);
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
