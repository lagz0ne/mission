// The print of a road keeps what it showed, when the lead of that mission printed it: as src/mission/road-print.ts, for the
// roads this core prints.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { leads, printsFile, withPrint } from "../../shared/road-mark.ts";
import { agentRecord, type Ctx } from "./ctx.ts";
import type { Line } from "./ledger.ts";

/** The text of a file, or null. */
export const textAt = (file: string): string | null => { try { return readFileSync(file, "utf8"); } catch { return null; } };
/** A small file that a reader sees whole, the old one or the new: a new file and a rename. */
export function putWhole(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true }); // what lies there, a link too, is not written through
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, file);
}
/** key: the mission. head: the first line of the print. lines: the ledger as the print read it. */
export function keepPrint(c: Ctx, p: { key: string; head: string; lines: readonly Line[] }): void {
  const file = printsFile(c.cfg.home, c.agentId);
  if (file === "" || c.farDoer === true) return;
  try {
    if (c.linkedMission !== undefined ? c.linkedMission !== p.key : !leads(agentRecord(c.cfg, c.agentId)?.labels, p.key)) return;
    const next = withPrint(textAt(file), { ...p, now: c.now(), createHash });
    if (next !== null) putWhole(file, next);
  } catch { /* the print goes on: the hook then takes its minute, as for a road that another agent printed */ }
}
