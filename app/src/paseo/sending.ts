import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { humanMessagePrefix } from "./contract";
import { isCommand, pictures, say, turnOf, type Picture } from "./feed";
import { drafts, outbox, type Outgoing } from "./outbox";
import { screen } from "./screen";

// Sending what the human wrote (composer.tsx): the message stands in the chat at once (outbox.ts), and goes to its
// agent once each message sent to that agent before it went, so they arrive in the order sent. One that fails stays in
// the chat, with what to do; the ones after it wait, in order, until it is sent again, edited, removed, or its line
// shows it went after all. Nothing is sent again by itself.

const picture = z.object({ mimeType: z.string(), data: z.string() });

/** A send's answer, a throw made one: the daemon took it, a plugin took the command, or it failed and how surely. */
type Answer =
  | { kind: "sent" }
  | { kind: "command" }
  | { kind: "failed"; error: string; unsent?: boolean };

/**
 * Waits until the message is the next to go to its agent: each one sent before it went (the daemon took it, or its
 * line came while it was on its way). Its member then; none once it is gone (edited, removed) or not waiting.
 */
const turnFor = operation({
  label: "paseo.chat.turnFor",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input, signal }) => {
    const mine = outbox.where({ agent: input.agent });
    // done: it goes now (me) or never (none)
    const look = (): { done: boolean; me?: Outgoing } => {
      const all = mine.get();
      const me = all.find((one) => one.id === input.id);
      if (!me || me.stand !== "waiting" || signal.aborted) return { done: true };
      // a plugin's command goes to the plugin at once: it is not a message in the agent's order
      if (me.command) return { done: true, me };

      const went = all
        .filter((one) => one.at < me.at && !one.command)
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

/** A plugin took the command: it leaves the chat, and its pictures go back on the next message. */
const commanded = operation({
  label: "paseo.chat.commanded",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, pictures: pictures.controller },
  run: ({ outbox, pictures }, { input }) => {
    const images = outbox.of(input).get()?.body().images ?? [];
    outbox.delete(input);
    if (!images.length) return;

    pictures.update((all) => ({ ...all, [input.agent]: [...images, ...(all[input.agent] ?? [])] }));
  },
});

/** The send failed: not sent when surely not, else unclear. A failure whose line came anyway went. */
const failed = operation({
  label: "paseo.chat.failed",
  input: z.object({
    agent: z.string(),
    id: z.string(),
    error: z.string(),
    unsent: z.optional(z.boolean()),
  }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input: { error, unsent, ...key } }) => {
    const now = outbox.of(key).get();
    if (!now) return;

    if (now.landed && !unsent) outbox.delete(key);
    else outbox.set({ ...now, stand: unsent ? "unsent" : "unclear", error });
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
        return failed.run({ input: { ...key, error: answer.error, unsent: answer.unsent } });
    }
  },
});

/**
 * Sends one message once its turn comes (turnFor): steer or not, as fixed at its first try, so a retry asks the daemon
 * the same and the daemon takes it once (its receipt of the id). A throw is a failure: one that never left the tab
 * (a refused input, a link that sent nothing) surely did not go.
 */
export const carry = operation({
  label: "paseo.chat.carry",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller, turnFor, turnOf, say, answered },
  run: async ({ outbox, turnFor, turnOf, say, answered }, { input }) => {
    const me = await turnFor.run({ input });
    if (!me) return { kind: "gone" } as const;

    const steer = me.steer ?? turnOf.run({ input: { agent: me.agent } }).steer;
    outbox.set({ ...me, stand: "sending", error: "", steer });
    const { text, images } = me.body();
    const answer: Answer = await say
      .run({
        input: {
          agent: me.agent,
          text,
          images: [...images],
          composer: true,
          messageId: me.id,
          steer,
          ...(me.queue ? { queue: true } : {}),
        },
      })
      .catch((failed: unknown) => ({
        kind: "failed",
        error: failed instanceof Error ? failed.message : String(failed),
        unsent:
          bridge.api.fault.is(failed) &&
          (failed.fault === "invalid" ||
            failed.fault === "encode" ||
            (failed.fault === "link" && failed.sent === false)),
      }));
    return answered.run({ input: { ...input, answer } });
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
  depends: { outbox: outbox.controller, isCommand, carry, screen },
  run: async ({ outbox, isCommand, carry, screen }, { input, clock, random }) => {
    const id = humanMessagePrefix + random.uuid();
    const last = Math.max(0, ...outbox.get().map((one) => one.at));
    const body = { text: input.text, images: input.images };
    outbox.set({
      agent: input.agent,
      id,
      at: Math.max(clock.currentTimeMillis(), last + 1),
      stand: "waiting",
      queue: input.queue,
      command: isCommand.run({ input: input.text }),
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

    outbox.set({ ...now, stand: "waiting", error: "" });
    return carry.run({ input });
  },
});

/** Takes a failed or waiting message out of the chat, with its words and pictures: Edit puts them back in the box. */
export const takeBack = operation({
  label: "paseo.chat.takeBack",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const now = outbox.of(input).get();
    if (!now || now.stand === "sending" || now.stand === "sent" || now.stand === "queued") {
      return { kind: "kept" } as const;
    }

    outbox.delete(input);
    const body: { text: string; images: readonly Picture[] } = now.body();
    return { kind: "taken", text: body.text, images: body.images } as const;
  },
});

/** Edit: a failed or waiting message leaves the chat, its words and pictures back in the box; only into a clear box. */
export const editBack = operation({
  label: "paseo.chat.editBack",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { drafts: drafts.controller, pictures: pictures.controller, takeBack },
  run: ({ drafts, pictures, takeBack }, { input }) => {
    // the box holds words, a picture, or one being read: the human clears it first
    const draft = drafts.get().get(input.agent)?.() ?? { text: "" };
    const held = [draft.text, draft.reading, pictures.get()[input.agent]?.length];
    if (held.some(Boolean)) return { kind: "occupied" } as const;

    const taken = takeBack.run({ input });
    if (taken.kind !== "taken") return taken;

    const text = taken.text;
    drafts.set(new Map([...drafts.get(), [input.agent, () => ({ text })]]));
    pictures.update((all) => ({ ...all, [input.agent]: [...taken.images] }));
    return { kind: "edited" } as const;
  },
});
