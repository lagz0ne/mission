// The whole check of a move again, from inside the controller (server/move-keeper.ts): the same operation that mission move --check runs, on the
// config, the disk and the daemon as they are now.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { capsule, createScope, operation, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { cfg, host, hostOf } from "mission-core/deps.ts";
import { moveDecision, type LastReading, type Review } from "mission-core/move-check.ts";
import type { Config, Host, PaseoPort } from "mission-core/types.ts";
import type { Saved } from "../shared/move-request.ts";
import { disk } from "./disk.ts";
import { hostLeads, moveOwner } from "./host-start.ts";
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
