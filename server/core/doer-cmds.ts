import { ADOPT_USE, managementRefusal, PLACE_FLAGS, PLACE_USE } from "../../shared/doer-slots.ts";
// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); up to MAX_DOERS, each further one with its flag (--second to --fifth). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. answer allows or denies its open permission
// prompt (roles.md: the lead answers routine prompts; a mode change is the human's). Each writes one decided: line.
// A mission whose lead runs on another host is refused: its doer would start on this daemon, not that one. The commands
// themselves run on the app, in src/mission/doer-cmds.ts: here are their words, the gate, and what the controller knows (first-doer.ts).
import { CAPABILITIES_USE, MOVES, moveArgs, MOVES_USE, STATUS_USE } from "../../shared/first-doer.ts";
import { DOER_MODES } from "./config.ts";
import { type Ctx, type Mission, actor, die, lfile, reserved, scope, split } from "./ctx.ts";
import { iso } from "./jq.ts";
import { append } from "./ledger-cmds.ts";
import { controllerOf, doerReads, first } from "./first-doer.ts";
import { lock } from "./lead-cmds.ts";
import { gate } from "./who.ts";

export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] " + PLACE_USE + " [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"] | mission doer answer <project>/<slug> allow|deny \"<why>\" [--id <id>] [--ask <id>] | " + ADOPT_USE + " | " + STATUS_USE + " | " + MOVES_USE + " | " + CAPABILITIES_USE;
const FLAGS: Record<string, string[]> = { start: ["--model", "--effort", "--mode", ...PLACE_FLAGS, "--reviewer", "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"], answer: ["--id", "--ask"], adopt: ["--id", ...PLACE_FLAGS, "--reviewer"], close: ["--id"] };

/** The words of a doer command: its sub command, the mission and its flags. */
export function doerArgs(a: readonly string[]): { sub: string; key: string; f: Record<string, string> } {
  const sub = a[0] ?? "", allowed = FLAGS[sub];
  if (allowed === undefined) die(DOER_USE);
  const key = a[1] ?? die(`give <project>/<slug>: mission doer ${sub} <project>/<slug>`);
  const f: Record<string, string> = {}, pos: string[] = [];
  for (let i = 2; i < a.length; i++) {
    const x = a[i] ?? "";
    if (!x.startsWith("--")) { pos.push(x); continue; }
    if (!allowed.includes(x)) die(`unknown: ${x}`);
    if (x === "--reviewer") { f.reviewer = ""; continue; }
    const v = a[i + 1];
    if (v === undefined || (PLACE_FLAGS.includes(x) && v.startsWith("--"))) die(`give a value after ${x}`);
    f[x.slice(2)] = v;
    i++;
  }
  const most = sub === "set" ? 0 : sub === "answer" ? 2 : 1;
  if (pos.length > most) die(`unknown: ${pos[most]}`);
  return { sub, key, f };
}
/** "" when the mode is inside the cap, else the line that leaves it to the human. */
export const capSays = (mode: string, cap: readonly string[], key: string): string =>
  cap.includes(mode) ? "" : `mode ${mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${mode}: <why>"`;
/** The line for a mission whose lead runs on another host. */
export const farSays = (key: string): string =>
  `the lead of ${key} runs on another host: from here mission doer runs a doer at home only. Its lead starts the doer there with its doer tool. Tell it: mission send ${key} "<the work>"`;
const decided = (c: Ctx, m: Mission, text: string, slotReason = ""): void => append(lfile(c, m), { ...(slotReason ? { slotReason } : {}), t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `decided: ${text}` });

/** doer retry|cancel|release <project>/<slug>: the human's move on the first doer's request (shared/first-doer.ts act), then its
 *  status. Refused without a change when what the human saw is not so any more. */
async function firstMove(c: Ctx, a: readonly string[]): Promise<void> {
  const x = moveArgs(a);
  if (typeof x === "string") return die(x);
  const m = split(c, x.key);
  scope(c, m);
  gate(c, m, { cmd: "doer", state: x.move });
  const free = await lock(c, m);
  try {
    const F = first(c, m), controller = await controllerOf(c), listed = (await (await c.paseo()).agents("all")).map((y) => y.id);
    const no = F.act(x, controller, listed, new Date(c.now()).toISOString());
    if (no !== "") die(no);
    decided(c, m, `first doer ${x.move}: request ${x.request}${x.move === "release" ? ", with the risk that its first launch still makes a doer" : ""}: by the human`);
    c.w(JSON.stringify(F.status(controller, c.now())));
  } finally { await free(); }
}

/** doer start|stop|set|answer|adopt|close <project>/<slug> ... */
export async function cmdDoer(c: Ctx, a: string[]): Promise<void | number> {
  if (await doerReads(c, a)) return;
  if (MOVES.some((x) => x === a[0])) return firstMove(c, a);
  const { sub, key, f } = doerArgs(a), m = split(c, key), cap = c.cfg.doerModes ?? DOER_MODES;
  scope(c, m);
  gate(c, m, { cmd: "doer", state: sub });
  if (c.linkedMission !== undefined || (c.farLeadOf?.(key) ?? null) !== null) die(farSays(key));
  const no = managementRefusal(reserved(c.cfg.ledgerDir,key), sub, f.id);
  if (no) die(no);
  if (f.mode !== undefined) { const says = capSays(f.mode, cap, key); if (says !== "") die(says); }
  // one code runs a doer and the reviewer, for the tools as for the command line: a place (shared/crew.ts) has one history
  return c.app ? c.app(["doer", ...a]) : die(`this program cannot ${sub} a doer: use the mission command`);
}
