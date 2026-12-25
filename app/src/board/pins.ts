import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import type { Pin } from "./contract";
import { board } from "./index";

// The human takes a pin off (the row over a chat's message box, src/chats/pin-bar.tsx): it goes from sight at once, and
// for a few seconds Undo brings it back. Only then the server writes the line, as `mission unpin` does. A page that goes
// out of sight waits no longer: a phone may end it.

/** How long Undo stays (ms). */
const undoFor = 5000;

/** A pin as the human saw it: its chat, its name, and when it was written. */
const pinSeen = z.object({
  project: z.string(),
  slug: z.string(),
  pin: z.string(),
  at: z.string(),
});

type PinSeen = z.infer<typeof pinSeen>;

/** waits: Undo brings it back; goes: its line is on its way, or written; kept: it did not go, and why. */
type Leaving = PinSeen & { state: "waits" | "goes" | "kept"; why: string };

/** The pins the human took off in this tab. One that went stays here as `goes`: one pinned again has another time. */
const leaving = data<readonly Leaving[]>({ label: "board.pinsLeaving", initial: [] });

const samePin = resource({
  label: "board.samePin",
  factory: () => (a: PinSeen, b: PinSeen) =>
    a.project === b.project && a.slug === b.slug && a.pin === b.pin && a.at === b.at,
});

/** The pins that wait for Undo now, each with what ends its wait. */
const undoes = resource({
  label: "board.pinUndoes",
  factory: (_, { closing }) => {
    const waiting = new Set<{ pin: PinSeen; end: (how: "undo" | "now") => void }>();
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      for (const one of waiting) one.end("now");
    };
    document.addEventListener("visibilitychange", hidden, { signal: closing });
    return waiting;
  },
});

/** Takes a pin off: out of sight now, off the ledger once Undo is over. One that changed meanwhile shows again. */
export const unpin = operation({
  label: "board.unpin",
  input: pinSeen,
  depends: { leaving: leaving.controller, off: board.pins["pin.off"], samePin, undoes },
  run: async ({ leaving, off, samePin, undoes }, { input, clock }) => {
    if ([...undoes].some((one) => samePin(one.pin, input))) return;

    const others = () => leaving.get().filter((one) => !samePin(one, input));
    const say = (state: Leaving["state"], why = "") =>
      leaving.set([...others(), { ...input, state, why }]);
    say("waits");

    const over = new AbortController();
    const choice = Promise.withResolvers<"undo" | "now">();
    const one = { pin: input, end: choice.resolve };
    undoes.add(one);
    clock.sleep(undoFor, over.signal).then(
      () => choice.resolve("now"),
      () => choice.resolve("undo"),
    );
    const how = await choice.promise;
    undoes.delete(one);
    over.abort();
    if (how === "undo") return leaving.set(others());

    say("goes");
    const done = await off.run({ input }).catch((error: unknown) => ({
      kind: "refused" as const,
      why: error instanceof Error ? error.message : String(error),
    }));
    if (done.kind === "refused") say("kept", done.why);
    if (done.kind === "changed") leaving.set(others());
  },
});

/** Brings a pin back while it waits (unpin): nothing is written. */
export const undoUnpin = operation({
  label: "board.undoUnpin",
  input: pinSeen,
  depends: { samePin, undoes },
  run: ({ samePin, undoes }, { input }) => {
    for (const one of undoes) if (samePin(one.pin, input)) one.end("undo");
  },
});

const pinProject = tag<string>({ label: "board.pinProject" });
const pinSlug = tag<string>({ label: "board.pinSlug" });

/** A pin as its chat shows it; kept: why the server did not take it off, "" for nothing wrong. */
export type PinShown = Pin & { kept: string };

/** The pins one chat shows, the newest first, and those the human took off that Undo still brings back. */
export const pinsShown = resource({
  label: "board.pinsShown",
  config: { project: pinProject.required, slug: pinSlug.required },
  depends: (c) => ({
    all: board.live.pins.of({ project: c.project, slug: c.slug }),
    leaving,
    samePin,
  }),
  factory: ({ all, leaving, samePin }, { config: { project, slug } }) => {
    const here = leaving.filter((one) => one.project === project && one.slug === slug);
    const pins = (all.get()?.pins ?? []).flatMap((pin): PinShown[] => {
      const left = here.find((one) => samePin(one, { project, slug, pin: pin.pin, at: pin.at }));
      return left && left.state !== "kept" ? [] : [{ ...pin, kept: left?.why ?? "" }];
    });
    return { pins, undo: here.filter((one) => one.state === "waits") };
  },
});
