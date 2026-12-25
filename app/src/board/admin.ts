import { data, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { stop } from "@/paseo/feed";

import { board } from "./index";

// A mission's admin from its held menu (src/board/row-menu.tsx): the menu shuts as an item runs, so what must outlive
// it lives here. Retire's question opens from the menu's item and stands on its own, as Base UI opens a dialog from a
// menu (a dialog held open by state outside the menu); a command that failed says why at the menu's foot.

/** The mission whose retire question is open, as `<project>/<slug>`; "" for none. */
export const retireAsked = data<string>({ label: "board.retireAsked", initial: "" });

/**
 * Each mission a retire runs for (by `<project>/<slug>`), and its lead then; a hold of its own each, so two retires
 * never touch the other's: `mission retire` archives the lead before it ends, and the page drew
 * no lead (brief alone, Start a lead) until the retire went to "/" (the human, 12-17 05:0x: "the screen flashes").
 * The page shows this lead while it has no open lead of its own (leadOf.heldOver). A failed retire puts it away; one
 * that went is done, and is put away as its page goes, or at once when no page shows it (retiringHold).
 */
export const retiring = data<Readonly<Record<string, { lead: string; done: boolean }>>>({
  label: "board.retiring",
  initial: {},
});

/**
 * Each mission page's hold on a retire's lead: a ref drawn on the page, so a retire knows a page shows its mission;
 * as the page goes, a retire that is done is put away (one still running is kept: the page may come back to it).
 */
export const retiringHold = resource({
  label: "board.retiringHold",
  depends: { held: retiring.controller },
  factory: ({ held }) => {
    const pages = new Map<string, number>();
    const refs = new Map<string, (node: HTMLElement | null) => () => void>();
    return {
      /** a page of this mission shows now */
      shown: (key: string) => (pages.get(key) ?? 0) > 0,
      of: (key: string) => {
        const known = refs.get(key);
        if (known) return known;

        const hold = () => {
          pages.set(key, (pages.get(key) ?? 0) + 1);
          return () => {
            pages.set(key, (pages.get(key) ?? 1) - 1);
            const now = held.get();
            if (!now[key]?.done) return;

            held.set(Object.fromEntries(Object.entries(now).filter(([one]) => one !== key)));
          };
        };
        refs.set(key, hold);
        return hold;
      },
    };
  },
});

/** Opens the retire question of a mission (`<project>/<slug>`), or shuts it (""). */
export const askRetire = operation({
  label: "board.askRetire",
  input: z.string(),
  depends: { asked: retireAsked.controller },
  run: ({ asked }, { input }) => {
    asked.set(input);
    return input;
  },
});

/** The mission whose stop question is open (its lead's running turn), as `<project>/<slug>`; "" for none. */
export const stopAsked = data<string>({ label: "board.stopAsked", initial: "" });

/** Opens the stop question of a mission (`<project>/<slug>`), or shuts it (""). */
export const askStop = operation({
  label: "board.askStop",
  input: z.string(),
  depends: { asked: stopAsked.controller },
  run: ({ asked }, { input }) => {
    asked.set(input);
    return input;
  },
});

/**
 * The question the brief's foot has open, and its mission (`<project>/<slug>`): stop the lead's turn, or retire. Its
 * menu shuts as an item runs, so the question stands outside it, as retire's does from a held menu; none, ask "".
 */
export const footAsked = data<{
  ask: "" | "stop" | "retire" | "doer-end" | "doer-start";
  key: string;
  /** the agent asked about (doer-end: the doer to end, so another one is never ended by the same yes) */
  id?: string;
}>({
  label: "board.footAsked",
  initial: { ask: "", key: "" },
});

/** Opens a question of the brief's foot (stop or retire, of a mission), or shuts it (ask ""). */
export const askFoot = operation({
  label: "board.askFoot",
  input: z.object({
    ask: z.enum(["", "stop", "retire", "doer-end", "doer-start"]),
    key: z.string(),
    id: z.optional(z.string()),
  }),
  depends: { asked: footAsked.controller },
  run: ({ asked }, { input }) => {
    asked.set(input);
    return input;
  },
});

/**
 * Puts away the foot's question of a mission (`<project>/<slug>`) as its foot goes (to another mission, or none), so
 * it does not open again on the way back; another mission's question stays. Whether one was put away.
 */
export const forgetFoot = operation({
  label: "board.forgetFoot",
  input: z.string(),
  depends: { asked: footAsked.controller },
  run: ({ asked }, { input }) => {
    if (asked.get().key !== input) return false;

    asked.set({ ask: "", key: "" });
    return true;
  },
});

/** What the last admin command from a held menu said when it failed, `<project>/<slug>: <why>`; "" for none. */
export const adminFailed = data<string>({ label: "board.adminFailed", initial: "" });

/** Keeps why an admin command failed, to show at the menu's foot; "" puts it away. */
export const failAdmin = operation({
  label: "board.failAdmin",
  input: z.string(),
  depends: { failed: adminFailed.controller },
  run: ({ failed }, { input }) => {
    failed.set(input);
    return input;
  },
});

/**
 * Starts a mission's lead from its held menu (`mission start`, as the brief's foot does); the menu has shut by the
 * time it ends, so a start that did not go keeps why (adminFailed). What the command said is in `ran`.
 */
export const startFromMenu = operation({
  label: "board.startFromMenu",
  input: z.object({ project: z.string(), slug: z.string() }),
  depends: { run: board.api["mission.run"], failed: adminFailed.controller },
  run: async ({ run, failed }, { input }) => {
    const ran = await run.run({ input: { ...input, goal: "", command: "start" } });
    const why =
      ran.kind === "failed" ? ran.why : ran.code === 0 ? "" : `${ran.err}${ran.out}`.trim();
    if (why) failed.set(`${input.project}/${input.slug}: ${why}`);

    return { kind: "ran", ran } as const;
  },
});

/** Stops a lead's running turn from its mission's held menu (the composer's stop); a stop that failed keeps why. */
export const stopFromMenu = operation({
  label: "board.stopFromMenu",
  input: z.object({
    mission: z.string(),
    agent: z.string().check(z.minLength(1)),
    /** the server its lead is on, "" for this daemon */
    server: z.string(),
  }),
  depends: { halt: stop, failed: adminFailed.controller },
  run: async ({ halt, failed }, { input }) => {
    const said = await halt.run({ input: { agent: input.agent, server: input.server } });
    if (said.kind === "failed") failed.set(`${input.mission}: Not stopped: ${said.error}`);

    return { kind: "asked", said } as const;
  },
});
