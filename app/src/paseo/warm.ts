import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "./bridge";
import { agents } from "./chat";
import { forget } from "./feed";
import { leadOf } from "./lead-of";
import { loadSlashes } from "./slash";
import { readFiles, seen } from "./suggest";
import { loadModels } from "./tune";

// A chat's box draws from three reads: the provider's models (the chip's name), the agent's commands (/) and its
// folder's files (@). They run when the chat's route loads, and already when a link to it is pointed at or touched, so
// the chip, the / list and the @ list show at once. Each is read once a tab; the files are read again as you type.

/** Reads ahead what a chat's box shows: by the agent's id, or a mission's lead by its project and slug. */
export const warmChat = operation({
  label: "paseo.chat.warm",
  input: z.object({ agent: z.string(), project: z.string(), slug: z.string() }),
  depends: {
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    pick: leadOf,
    models: loadModels,
    commands: loadSlashes,
    files: readFiles,
    seen: seen.controller,
    forget,
  },
  run: async (
    { agents, far, pick, models, commands, files, seen, forget },
    { input: { agent, project, slug } },
  ) => {
    const list = agents.get();
    // the chat by its id, else the mission's one lead (lead-of.ts) when it runs here; one on a host is not read here
    const lead = pick.of({ project, slug, agents: list, far: far.get(), reach: "on" });
    const row = list.find((one) => one.id === agent) ?? pick.homeOf(lead);
    if (!row) return { kind: "none" } as const;

    // every provider's models: a chip in any chat names its model at once
    const providers = new Map(list.map((one) => [one.provider, one.cwd]));
    await Promise.all([
      ...[...providers].map(([provider, cwd]) => models.run({ input: { provider, cwd } })),
      commands.run({ input: { agent: row.id } }),
      // the folder's first files once; a search as you type reads them fresh
      seen.get()[`${row.cwd}\n`] ? null : files.run({ input: { cwd: row.cwd, query: "" } }),
    ]);
    // a chat only pointed at: what this read is forgotten after the gc time, as an opened chat's is
    forget.warmed(row.id);
    return { kind: "warmed", agent: row.id } as const;
  },
});
