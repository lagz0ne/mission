import { resource, tag } from "@tinkered/core";

import { board } from "./index";

// One mission in full, for its sheet: it loads with the sheet, not at start.

const project = tag<string>({ label: "board.detail.project" });

const slug = tag<string>({ label: "board.detail.slug" });

/** The mission's last ledger time: when the live board says it changed, the sheet reads it again. */
const last = tag<string>({ label: "board.detail.last" });

/** The mission's legs in full, from the server; read again each time its ledger changes. */
export const detailOf = resource({
  label: "board.detail",
  config: { project: project.required, slug: slug.required, last: last.required },
  depends: { read: board.api["mission.read"] },
  factory: ({ read }, { config }) =>
    read.run({ input: { project: config.project, slug: config.slug } }),
});
