import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { linkRounds, socketEvent } from "@/shell/connection";
import { pongRounds } from "@/shell/wake";

import { outbox } from "./outbox";
import { screen } from "./screen";

/** How long a message waits for a link that never left the tab before it says Not sent. */
export const waitLinkMax = 120_000;

/** A slow look while the page shows, when no link signal came; never while hidden. */
export const waitLinkLook = 3_000;

export const waitLinkWhy = "Waited too long for the connection.";

/**
 * Wakes a message that waits for the link on the same signals the live reads use: the link back (linkRounds), a pong
 * (pongRounds), the socket opening, going on line, or the page showing again. None of this polls.
 */
export const linkWake = resource({
  label: "paseo.linkWake",
  depends: { rounds: linkRounds.controller, pongs: pongRounds.controller },
  factory: ({ rounds, pongs }, { defer }) => {
    const waiters = new Set<() => void>();
    let seen = 0;
    let stopListeners: (() => void) | undefined;

    const wake = () => {
      seen += 1;
      for (const done of [...waiters]) done();
    };
    const stop = () => {
      if (waiters.size > 0 || !stopListeners) return;
      stopListeners();
      stopListeners = undefined;
    };

    const listen = () => {
      if (stopListeners || typeof document === "undefined") return;

      const stops: (() => void)[] = [];
      const onVisible = () => {
        if (document.visibilityState !== "hidden") wake();
      };
      document.addEventListener("visibilitychange", onVisible);
      stops.push(() => document.removeEventListener("visibilitychange", onVisible));
      if (typeof window !== "undefined") {
        const onSocket = (event: Event) => {
          if (event instanceof CustomEvent && event.detail === true) return wake();
        };
        const onOnline = () => wake();
        window.addEventListener(socketEvent, onSocket);
        window.addEventListener("online", onOnline);
        stops.push(() => {
          window.removeEventListener(socketEvent, onSocket);
          window.removeEventListener("online", onOnline);
        });
      }
      stopListeners = () => {
        for (const each of stops) each();
      };
    };
    defer(rounds.watch(wake));
    defer(pongs.watch(wake));
    defer(() => stopListeners?.());
    return {
      wait: (signal: AbortSignal) =>
        new Promise<void>((done) => {
          if (signal.aborted) {
            done();
            return;
          }
          listen();
          const finish = () => {
            if (!waiters.delete(finish)) return;
            signal.removeEventListener("abort", finish);
            done();
            stop();
          };
          waiters.add(finish);
          signal.addEventListener("abort", finish, { once: true });
        }),
      seen: () => seen,
    };
  },
});

/** How much time is left before the wait becomes Not sent; null when the row no longer waits. */
const linkLeft = operation({
  label: "paseo.linkLeft",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input, clock }) => {
    const row = outbox.of({ agent: input.agent, id: input.id }).get();

    if (!row) return null;
    if (row.stand !== "waiting" || !row.waitingLink) return null;

    const since = row.waitingAt ?? clock.currentTimeMillis();
    return waitLinkMax - (clock.currentTimeMillis() - since);
  },
});

/** The state of a waiting row before a pause: gone, late (marked Not sent), ready to go, or wait. */
const linkState = operation({
  label: "paseo.linkState",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { outbox: outbox.controller, wake: linkWake, left: linkLeft },
  run: ({ outbox, wake, left }, { input }) => {
    const remaining = left.run({ input });

    if (remaining === null) return { kind: "gone" } as const;
    if (remaining <= 0) {
      const row = outbox.of({ agent: input.agent, id: input.id }).get();

      if (row) {
        outbox.set({
          ...row,
          stand: "unsent",
          waitingLink: false,
          waitingAt: undefined,
          error: waitLinkWhy,
          reason: "",
        });
      }
      return { kind: "late" } as const;
    }
    if (wake.seen() !== input.mark) return { kind: "go" } as const;

    return { kind: "wait" } as const;
  },
});

/** Whether the row still waits for the link. */
const linkStill = operation({
  label: "paseo.linkStill",
  input: z.object({ agent: z.string(), id: z.string() }),
  depends: { outbox: outbox.controller },
  run: ({ outbox }, { input }) => {
    const one = outbox.of({ agent: input.agent, id: input.id }).get();

    return !!one && one.stand === "waiting" && one.waitingLink;
  },
});

/** Whether a pause may wait, and for how long. */
const linkBound = operation({
  label: "paseo.linkBound",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { still: linkStill, screen, left: linkLeft },
  run: ({ still, screen, left }, { input }) => {
    if (!still.run({ input })) return { kind: "gone" } as const;

    const remaining = screen.visible() ? left.run({ input }) : null;
    if (screen.visible() && remaining === null) return { kind: "gone" } as const;
    if (remaining !== null && remaining <= 0) return { kind: "go" } as const;

    return { kind: "wait", remaining } as const;
  },
});

/** Wait for a link signal, or one slow look while the page shows; none while hidden. */
const linkPause = operation({
  label: "paseo.linkPause",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { outbox: outbox.controller, still: linkStill, bound: linkBound, wake: linkWake },
  run: async ({ outbox, still, bound, wake }, { input, clock, signal }) => {
    if (signal.aborted) return { kind: "gone" } as const;
    if (wake.seen() !== input.mark) return { kind: "go" } as const;

    const ready = bound.run({ input });
    if (ready.kind !== "wait") return { kind: ready.kind } as const;

    const local = new AbortController();
    const stop = AbortSignal.any([signal, local.signal]);
    let off: (() => void) | undefined;
    const gone = new Promise<"gone">((done) => {
      const check = () => {
        if (!still.run({ input })) done("gone");
      };

      off = outbox.of({ agent: input.agent, id: input.id }).watch(check);
      check();
    });
    try {
      const woke = wake.wait(stop);
      const look =
        ready.remaining === null
          ? new Promise<never>(() => undefined)
          : clock.sleep(Math.min(waitLinkLook, ready.remaining), stop);
      const result = await Promise.race([
        gone,
        woke.then(() => "go" as const),
        look.catch(() => undefined),
      ]);

      if (signal.aborted || !still.run({ input })) return { kind: "gone" } as const;

      return { kind: "go" } as const;
    } finally {
      off?.();
      local.abort();
    }
  },
});

/**
 * One turn of a message that waits for the link: "go" when it may try again (a link signal came, the slow look while
 * shown, or a wake that came since the last mark), "late" after two minutes (the row becomes Not sent), "gone" when
 * the row left (Edit, Remove, reload) or the scope closed. It never looks while the page is hidden.
 */
export const linkTurn = operation({
  label: "paseo.linkTurn",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { state: linkState, pause: linkPause, screen },
  run: async ({ state, pause, screen }, { input, signal }) => {
    for (;;) {
      const now = state.run({ input });

      if (now.kind !== "wait") return { kind: now.kind };

      const after = await pause.run({ input });

      if (after.kind === "gone") return { kind: "gone" } as const;
      if (signal.aborted) return { kind: "gone" } as const;
      if (!screen.visible()) continue;

      const again = state.run({ input });

      if (again.kind === "late") return { kind: "late" } as const;
      if (again.kind === "gone") return { kind: "gone" } as const;

      return { kind: "go" } as const;
    }
  },
});
