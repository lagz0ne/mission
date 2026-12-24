// The first doer asked for with a mission (shared/first-doer.ts): its record here, the two reads the app makes of it,
// mission doer status and mission doer capabilities, and the human's three moves, mission doer retry, cancel and release
// (doer-cmds.ts). None of them starts or sends a thing. The same as
// src/mission/first-doer.ts.
import { CAPABILITIES_USE, COMMAND_VERSION, firstDoer, STATUS_USE } from "../../shared/first-doer.ts";
import { type Ctx, die, scope, split } from "./ctx.ts";
import { launchStore } from "./launch-store.ts";

/** The first doer's record of a mission; one that does not read stops the command. */
export const first = (c: { cfg: Ctx["cfg"] }, m: { p: string; s: string }) => firstDoer(launchStore, c.cfg.ledgerDir, m, die);
/** The version of the live controller; 0: surely none; undefined: this caller cannot tell. */
export const controllerOf = async (c: Ctx): Promise<number | undefined> => c.controllerVersion?.();

/** mission doer status <project>/<slug> --json, mission doer capabilities --json: one line of JSON. False: another
 *  doer command. */
export async function doerReads(c: Ctx, a: readonly string[]): Promise<boolean> {
  const [sub, key = "", json] = a;
  if (sub === "capabilities") {
    if (a.length !== 2 || key !== "--json") die(`usage: ${CAPABILITIES_USE}`);
    c.w(JSON.stringify({ commandVersion: COMMAND_VERSION, controllerVersion: (await controllerOf(c)) ?? 0 }));
    return true;
  }
  if (sub !== "status") return false;
  if (a.length !== 3 || json !== "--json" || key.startsWith("--")) die(`usage: ${STATUS_USE}`);
  const m = split(c, key);
  scope(c, m);
  c.w(JSON.stringify(first(c, m).status(await controllerOf(c), c.now())));
  return true;
}
