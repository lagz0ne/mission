// The whole check of a move again, from inside the controller (server/move-keeper.ts): the same operation that mission move --check runs, on the
// config, the disk and the daemon as they are now. And whether a move that Mission itself asked for is under way on a Paseo.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { capsule, createScope, operation, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { cfg, host, hostOf } from "mission-core/deps.ts";
import { moveDecision, type LastReading, type Review } from "mission-core/move-check.ts";
import type { Config, Host, PaseoPort } from "mission-core/types.ts";
import type { Saved } from "../shared/move-request.ts";
import { type AccountMemory, ASKED_MS, START_MS } from "./account-memory.ts";
import { disk } from "./disk.ts";
import { recovering } from "./doer-heal.ts";
import { hostLeads, moveOwner } from "./host-start.ts";
import type { MoveStore } from "./interrupt.ts";
import { moveDoer } from "./move-doer.ts";

// an operation of its own around the shared one: a capsule owns what it exports, and the mission command in the same process could not run it then
const again = operation({ label: "moveLook.again", depends: { moveDecision }, run: (d, { input }: { input: Pick<Saved, "mission" | "part" | "to"> & { bookFile: string; own: string; open: () => Promise<PaseoPort>; lastReading?: LastReading } }): Promise<Review> => d.moveDecision.run({ input }) });
const moveLook = capsule({ label: "move-look", config: { cfg, host }, exports: { review: again } });

/** The app's list of accounts, where the mission command reads it (cmds/mission.ts). */
export function bookFile(env: Record<string, string | undefined>, configFile: string): string {
  const home = env.HOME || homedir(), raw: unknown = existsSync(configFile) ? JSON.parse(readFileSync(configFile, "utf8")) : null;
  const word: unknown = raw !== null && typeof raw === "object" ? Reflect.get(raw, "appStateDir") : undefined;
  return join(env.APP_STATE_DIR || (typeof word === "string" && word !== "" ? word.replace(/^~(?=\/|$)/, home) : "") || join(env.XDG_DATA_HOME || join(home, ".local/share"), "mission"), "account-book.json");
}

/** home: Mission's own daemon, whose host() opens the one route that a check needs. */
export async function reviewAgain(o: { cfg: Config; home: PaseoPort; book: string; /** a fixed time, for the tests */ at?: number; lastReading?: LastReading }, s: Pick<Saved, "mission" | "part" | "to" | "requestId">): Promise<Review> {
  const c = o.cfg, backend = resource({ label: "moveLook.host", depends: { disk }, factory: ({ disk }): Host => ({ ...hostLeads(disk, c.ledgerDir, c.configFile ?? ""), ...moveOwner(c.ledgerDir), ...moveDoer(c) }) });
  const p = moveLook({ cfg: c, host: hostOf({ backend }) });
  const live = await createScope({ clock: o.at === undefined ? undefined : makeTestClock({ now: o.at }), capsules: [p] }).ready;
  try { return await live.run(p.review, { input: { mission: s.mission, part: s.part, to: s.to, bookFile: o.book, own: s.requestId, open: async () => o.home, lastReading: o.lastReading } }); } finally { await live.close(); }
}

/** Whether a stopped turn, a doer recovery or a keeper's switch is under way on this Paseo. One that was asked for long ago, and is not in
 *  its agent's queue, is not on its way any more. The queues are read now; what it gives reads the keepers' own notes when it is asked, with
 *  no wait: a keeper writes one before its switch, in this same program, so none can begin unseen between that answer and what follows from it. */
export async function othersMove(o: { cfg: Config; memory: Pick<AccountMemory, "under">; moves: Pick<MoveStore, "list"> }, place: string, port: Pick<PaseoPort, "agents" | "switching">, now: () => number = Date.now): Promise<() => boolean> {
  const agents = await port.agents("all"), clear = new Map<string, number>();
  const asked = (): { id: string; at: number }[] => {
    // A short roster cannot release a switch. An observed change of provider can.
    const active = o.memory.under(place).filter(x => {
      const provider = agents.find(a => a.id === x.id)?.provider;
      return provider ? provider === x.from : now() - x.at < ASKED_MS;
    });
    return [...active, ...agents.flatMap(a => {
      const at = recovering(o.cfg, a)?.at;
      return at === undefined || active.some(x => x.id === a.id) ? [] : [{ id: a.id, at }];
    })];
  };
  for (const x of asked()) if (await port.switching?.(x.id) === false) clear.set(x.id, x.at);
  return () => o.moves.list().some(x => x.host === place) || asked().some(x => now() - x.at < START_MS || clear.get(x.id) !== x.at);
}
