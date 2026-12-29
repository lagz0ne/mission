import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { chatPlace } from "./chat-place";
import { humanMessagePrefix } from "./contract";
import { homes } from "./homes";
import { outbox, type Outgoing } from "./outbox";

/**
 * Waits until the message is the next to go to its agent: each one sent before it went (the daemon took it, or its
 * line came while it was on its way). Its member then; none once it is gone (edited, removed) or not waiting.
 */
export const turnFor = operation({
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
        .filter((one) => !one.over && place(one) === place(me) && one.at < me.at && !one.command)
        .every(
          (one) =>
            one.stand === "sent" ||
            one.stand === "queued" ||
            (one.landed && (one.stand === "sending" || one.stand === "waiting")),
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
export const took = operation({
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

/** Reserve a place before waiting for the ledger or the daemon. The ordinary composer waits in this order too. */
export const queueReply = operation({
  label: "paseo.chat.queueReply",
  input: z.object({
    agent: z.string(),
    text: z.string(),
    answer: z.boolean(),
    retry: z.optional(z.string()),
  }),
  depends: { outbox: outbox.controller, homes: homes.controller },
  run: ({ outbox, homes }, { input: { agent, text, answer, retry }, clock, random }) => {
    const id = retry ?? humanMessagePrefix + random.uuid();
    const server = Object.hasOwn(homes.get(), agent) ? homes.get()[agent] : undefined;
    const at = Math.max(clock.currentTimeMillis(), ...outbox.get().map((one) => one.at + 1));
    outbox.set({
      agent,
      id,
      server,
      at,
      answer,
      stand: "waiting",
      command: false,
      queue: false,
      landed: false,
      took: 0,
      error: "",
      body: () => ({ text, images: [] }),
    });
    return { agent, id };
  },
});

/** A message from a panel goes through its original call once it reaches the head of the same outbox. */
export const beginReply = operation({
  label: "paseo.chat.beginReply",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { turnFor, outbox: outbox.controller },
  run: async ({ turnFor, outbox }, { input }) => {
    const me = await turnFor.run({ input });
    if (!me) return false;
    outbox.set({ ...me, stand: "sending", waitingLink: false });
    return true;
  },
});
