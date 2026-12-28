// What holds the keepers back while a move that a person asked for is open (docs/research/move-account.md, section 3). All of them read it
// here, from the saved requests themselves, so a controller that restarts holds back from its first look on.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { guardsQueue, holds, readRequest, REQUEST_FILE, requestFile, type Saved } from "../shared/move-request.ts";

/** The saved moves of a ledger folder. bad: hears a file that does not read, by its name; it holds nobody, as it does not say whom. */
export function savedMoves(dir: string, bad?: (name: string) => void): Saved[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => REQUEST_FILE.test(n)).flatMap((n) => {
    try { const s = readRequest(readFileSync(join(dir, n), "utf8"), n); return s ? [s] : []; }
    // gone since the list was read, or not whole
    catch (e) { if (!(e instanceof Error && "code" in e && e.code === "ENOENT")) bad?.(n); return []; }
  });
}
export interface MoveHolds {
  refused?(request: string, key: string, from: string, to: string): boolean;
  /** this agent: no keeper moves it or writes to it */
  agent(place: string, id: string): boolean;
  /** the lead of this mission: its held notes stay held */
  lead(mission: string): boolean;
  /** a switch of a person is under way on this Paseo, or may still stand in its queue: no keeper starts one there */
  moving(place: string): boolean;
}
export function moveHolds(dir: string, now: () => number = Date.now): MoveHolds {
  const open = (): Saved[] => savedMoves(dir).filter((s) => holds(s, now()));
  return {
    refused: (request, key, from, to) => {
      const name = requestFile(request);
      if (!REQUEST_FILE.test(name)) return false;
      try {
        const s = readRequest(readFileSync(join(dir, name), "utf8"), name);
        return s?.state === "refused" && s.sent !== undefined && s.place + "\n" + s.agentId === key && s.from === from && s.to === to;
      } catch { return false; }
    },
    agent: (place, id) => open().some((s) => s.place === place && s.agentId === id),
    lead: (mission) => open().some((s) => s.part === "lead" && s.mission === mission),
    moving: (place) => savedMoves(dir).some((s) => s.place === place && guardsQueue(s, now())),
  };
}
