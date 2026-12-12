import { data, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { board } from "./index";

// A mission's page and its worktree, for its progress panel: they load when the panel opens, not at start.

const project = tag<string>({ label: "board.page.project" });

const slug = tag<string>({ label: "board.page.slug" });

/** The mission's last ledger time: when the live board says it changed, the panel reads it again. */
const last = tag<string>({ label: "board.page.last" });

/** The mission's page and worktree, from the server; read again each time its ledger changes. */
export const missionPageOf = resource({
  label: "board.page",
  config: { project: project.required, slug: slug.required, last: last.required },
  depends: { read: board.api["mission.page"] },
  factory: ({ read }, { config }) =>
    read.run({ input: { project: config.project, slug: config.slug } }),
});

/** The mission page in the panel: open or shut. It stays so from one mission to the next. */
export const pageShown = data({ label: "board.page.shown", initial: false });

/** Opens or shuts the mission page in the panel. */
export const showPage = operation({
  label: "board.page.show",
  input: z.boolean(),
  depends: { shown: pageShown.controller },
  run: ({ shown }, { input }) => {
    shown.set(input);
    return input;
  },
});
