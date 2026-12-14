import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "./index";

// A mission's page and its worktree, for the end of its brief (src/chats/brief-more.tsx): they load with the brief,
// not at start.

const project = tag<string>({ label: "board.page.project" });

const slug = tag<string>({ label: "board.page.slug" });

/** The mission's last ledger time: when the live board says it changed, the brief reads it again. */
const last = tag<string>({ label: "board.page.last" });

/** Goes up when the link comes back and at each Read again: a read that failed reads again. */
const round = tag<number>({ label: "board.page.round" });

/**
 * The mission's page and worktree, from the server; read again each time its ledger changes, and at each round. A
 * read that fails is an answer too ("unread": the link down, or the server could not read it), so it shows in its
 * own place in the brief, and the screen stays.
 */
export const missionPageOf = resource({
  label: "board.page",
  config: {
    project: project.required,
    slug: slug.required,
    last: last.required,
    round: round.required,
  },
  depends: { read: board.api["mission.page"] },
  factory: async ({ read }, { config }) => {
    try {
      const got = await read.run({ input: { project: config.project, slug: config.slug } });
      return { kind: "read", ...got } as const;
    } catch (error) {
      return { kind: "unread", link: board.api.fault.is(error) && error.fault === "link" } as const;
    }
  },
});

/** How many times the human asked to read the page again after a read that failed. */
export const pageTries = data({ label: "board.page.tries", initial: 0 });

/** Read again: the brief reads the worktree and the page again. */
export const readPageAgain = operation({
  label: "board.page.again",
  depends: { tries: pageTries.controller },
  run: ({ tries }) => {
    tries.update((n) => n + 1);
    return tries.get();
  },
});

/** The mission page in the brief: open or shut. It stays so from one mission to the next. */
export const pageShown = data({ label: "board.page.shown", initial: false });

/** Opens or shuts the mission page in the brief. */
export const showPage = operation({
  label: "board.page.show",
  input: z.boolean(),
  depends: { shown: pageShown.controller },
  run: ({ shown }, { input }) => {
    shown.set(input);
    return input;
  },
});
