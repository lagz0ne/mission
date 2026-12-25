// The print of a road keeps what it showed, when the lead of that mission printed it (shared/road-mark.ts): the Stop hook
// then knows which road the chat showed, to the line. The words of the print do not change, and a fault here is no fault
// of the print. The road command is here too, not in ledger-cmds.ts: the claims model of tla loads that file, and tla
// loads no node:crypto.
import { createHash } from "node:crypto";
import { type Operation, operation } from "@tinkered/core";

import { leads, printsFile, withPrint } from "../../shared/road-mark.ts";
import { lfile, split } from "./ctx.ts";
import { caller, cfg, host } from "./deps.ts";
import { roadLines } from "./ledger-cmds.ts";
import { readLedger } from "./ledger.ts";
import { memoryText } from "./memory.ts";
import { text } from "./text.ts";
import type { Line } from "./types.ts";
import { recordOf } from "./who.ts";

/** key: the mission. head: the first line of the print. lines: the ledger as the print read it. */
export const keepPrint = operation({
  label: "road.keepPrint",
  depends: { caller, cfg, host: host.required, recordOf, text },
  run: (d, { input: p, clock }: Operation.Ctx<{ key: string; head: string; lines: readonly Line[] }>): void => {
    const me = d.caller, file = printsFile(d.cfg.home, me.agentId), h = d.host.get();
    // a call from another host is a lead's by its token, unless it is a doer's or a sender's on it
    if (file === "" || me.farDoer === true || me.sender !== undefined) return;
    if (me.remote ? me.remote.mission !== p.key : !leads(d.text.get(d.recordOf.run({ input: me.agentId }), "labels"), p.key)) return;
    const next = withPrint(h.read(file), { ...p, now: clock.currentTimeMillis(), createHash });
    if (next !== null) h.replace(file, next);
  },
});

/** road <project/slug> [--all] [--memory]. --memory (the lead's yes 12-22 16:0x): the recall of the mission alone
 *  (src/mission/memory.ts), --all with it: every note, no budget; plain road as it was. */
export const cmdRoad = operation({
  label: "cmd.road",
  depends: { host: host.required, split, roadLines, lfile, readLedger, memoryText, keepPrint },
  run: (d, { input: a, clock }: Operation.Ctx<string[]>): void => {
    const m = d.split.run({ input: a[0] }), key = `${m.p}/${m.s}`, lines = d.readLedger.run({ input: d.lfile.run({ input: m }) }), memory = a.slice(1).includes("--memory");
    const out = memory
      ? d.memoryText.run({ input: { key, lines, now: clock.currentTimeMillis(), all: a.slice(1).includes("--all") } })
      : d.roadLines.run({ input: { m, all: a.slice(1).includes("--all"), lines } });
    if (!memory) d.keepPrint.run({ input: { key, head: out[0] ?? "", lines } });
    for (const l of out) d.host.get().out(l + "\n");
  },
});
