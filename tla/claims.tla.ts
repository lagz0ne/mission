// Which files a mission holds, as its ledger grows (src/mission/claims.ts, and the plugin's server/core/claims.ts).
// Bounds: 4 lines on 1 file; claim and free with no leg or for leg a, which goes now, done and cut.
// Leaves out: other missions, live leads and worktrees; a second leg or file; the read of one leg (`free --leg`).
import { activeClaims as pluginClaims } from "../server/core/claims-read.ts";
import { activeClaims } from "../src/mission/claims.ts";
import type { Line } from "../src/mission/types.ts";
import { wired } from "./op.ts";

type Leg = "" | "a";

const appClaims = wired<readonly Line[], string[] | null>(activeClaims);

let lines: Line[] = [];

const add = (line: Line): void => { if (lines.length < 4) lines = [...lines, line]; };
export const claim = (leg: Leg): void => add({ kind: "claim", files: ["x"], by: "lead", ...(leg === "" ? {} : { leg }) });
export const free = (leg: Leg): void => add({ kind: "free", files: ["x"], by: "lead", ...(leg === "" ? {} : { leg }) });
export const legGoes = (state: "now" | "done" | "cut"): void => add({ kind: "leg", leg: "a", state });

const legIn = (l: Line): string => (typeof l.leg === "string" ? l.leg : "");
const over = (l: Line): boolean => l.kind === "leg" && l.state !== "now";
/** Does leg hold the file, said another way: no line after its last claim ends the hold, and it is not over. */
const holds = (leg: Leg): boolean => {
  const at = lines.findLastIndex((l) => l.kind === "claim" && legIn(l) === leg);
  if (at === -1) return false;
  const later = lines.slice(at + 1);
  if (later.some((l) => l.kind === "free" && (legIn(l) === "" || legIn(l) === leg))) return false;
  if (leg === "") return true;
  const last = lines.findLast((l) => l.kind === "leg");
  // a claim made while the leg was over goes with the next reopen too
  return !(last !== undefined && over(last)) && !later.some((l, i) => l.kind === "leg" && !over(l) && over(lines.slice(0, at + 1 + i).findLast((x) => x.kind === "leg") ?? {}));
};

/** Rule: a file is held exactly when a leg claimed it, did not free it, and has not ended or been reopened since. */
export const heldAsClaimed = (): boolean => (appClaims(lines) ?? []).includes("x") === (holds("") || holds("a"));

/** Rule: the plugin and the command hold the same files. */
export const coresAgree = (): boolean => [...(pluginClaims(lines) ?? new Map<string, string>()).keys()].join() === (appClaims(lines) ?? []).join();
