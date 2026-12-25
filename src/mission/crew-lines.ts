// What status and road say of a mission's agents: its doers beyond the first, and those that hold no place (shared/crew-see.ts).
import { type Operation, operation } from "@tinkered/core";

import { crewSays } from "../../shared/crew-see.ts";
import { cfg, host } from "./deps.ts";

export const crewOut = operation({
  label: "crew.lines",
  depends: { cfg, host: host.required },
  run: (d, { input: m, clock }: Operation.Ctx<{ p: string; s: string }>): string[] => crewSays(d.host.get().launchStore, d.cfg.ledgerDir, m, clock.currentTimeMillis()),
});
