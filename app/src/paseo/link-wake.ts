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
  depends: { rounds: linkRounds.controller, pongs: pongRounds.controller, screen },
  factory: ({ rounds, pongs, screen }, { defer }) => {
    const waiters = new Set<() => void>();
    let seen = 0;
    const wake = () => {
      seen += 1;
      const all = [...waiters];
      waiters.clear();
      for (const done of all) done();
    };

    defer(rounds.watch(wake));
    defer(pongs.watch(wake));
    defer(screen.watch(() => void (screen.visible() ? wake() : undefined)));

    if (typeof window !== "undefined") {
      const onSocket = (event: Event) => {
        if (event instanceof CustomEvent && event.detail === true) return wake();
      };
      const onOnline = () => wake();
      window.addEventListener(socketEvent, onSocket);
      window.addEventListener("online", onOnline);
      defer(() => {
        window.removeEventListener(socketEvent, onSocket);
        window.removeEventListener("online", onOnline);
      });
    }
    return {
      wait: (signal: AbortSignal) =>
        new Promise<void>((done) => {
          if (signal.aborted) {
            done();
            return;
          }
          const finish = () => {
            waiters.delete(finish);
            signal.removeEventListener("abort", finish);
            done();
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

/** Wait for a link signal, or one slow look while the page shows; none while hidden. */
const linkPause = operation({
  label: "paseo.linkPause",
  input: z.object({ agent: z.string(), id: z.string(), mark: z.number() }),
  depends: { wake: linkWake, screen, left: linkLeft },
  run: async ({ wake, screen, left }, { input, clock, signal }) => {
    if (signal.aborted) return { kind: "gone" } as const;
    if (wake.seen() !== input.mark) return { kind: "go" } as const;

    if (!screen.visible()) {
      await wake.wait(signal);
      if (signal.aborted) return { kind: "gone" } as const;

      return { kind: "go" } as const;
    }

    const remaining = left.run({ input });

    if (remaining === null) return { kind: "gone" } as const;
    if (remaining <= 0) return { kind: "go" } as const;

    const local = new AbortController();
    const stop = AbortSignal.any([signal, local.signal]);
    const woke = wake.wait(stop);
    const look = clock.sleep(Math.min(waitLinkLook, remaining), stop);
    await Promise.race([woke, look.catch(() => undefined)]);
    local.abort();
    if (signal.aborted) return { kind: "gone" } as const;

    return { kind: "go" } as const;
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
