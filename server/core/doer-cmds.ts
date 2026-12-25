import { managementRefusal, PLACE_FLAGS, PLACE_USE, uniqueDoers } from "../../shared/doer-slots.ts";
// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); up to MAX_DOERS, each further one with its flag (--second to --fifth). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. answer allows or denies its open permission
// prompt (roles.md: the lead answers routine prompts; a mode change is the human's). Each writes one decided: line.
// A mission whose lead runs on another host is refused: its doer would start on this daemon, not that one. start and
// stop run there: src/mission/doer-cmds.ts has them, and set and answer as here.
import { CAPABILITIES_USE, MOVES, moveArgs, MOVES_USE, STATUS_USE } from "../../shared/first-doer.ts";
import { leadReviewsTool } from "../../shared/provider-mode.ts";
import { canon } from "./claims.ts";
import { readdirSync, realpathSync } from "node:fs";
import { DOER_MODES } from "./config.ts";
import { type Ctx, type Mission, actor, die, lfile, reserved, scope, split } from "./ctx.ts";
import { iso } from "./jq.ts";
import { append } from "./ledger-cmds.ts";
import { controllerOf, doerReads, first } from "./first-doer.ts";
import { lock, short } from "./lead-cmds.ts";
import type { PortAgent } from "./port.ts";
import { gate, whoIs } from "./who.ts";

export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] " + PLACE_USE + " [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"] | mission doer answer <project>/<slug> allow|deny \"<why>\" [--id <id>] [--ask <id>] | " + STATUS_USE + " | " + MOVES_USE + " | " + CAPABILITIES_USE;
const FLAGS: Record<string, string[]> = { start: ["--model", "--effort", "--mode", ...PLACE_FLAGS, "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"], answer: ["--id", "--ask"] };

/** The words of a doer command: its sub command, the mission, its one text (the brief of start, the why of stop, the
 *  verdict of answer), the next (the why of answer) and its flags. */
export function doerArgs(a: readonly string[]): { sub: string; key: string; text: string; more: string; f: Record<string, string> } {
  const sub = a[0] ?? "", allowed = FLAGS[sub];
  if (allowed === undefined) die(DOER_USE);
  const key = a[1] ?? die(`give <project>/<slug>: mission doer ${sub} <project>/<slug>`);
  const f: Record<string, string> = {}, pos: string[] = [];
  for (let i = 2; i < a.length; i++) {
    const x = a[i] ?? "";
    if (!x.startsWith("--")) { pos.push(x); continue; }
    if (!allowed.includes(x)) die(`unknown: ${x}`);
    const v = a[i + 1];
    if (v === undefined || (PLACE_FLAGS.includes(x) && v.startsWith("--"))) die(`give a value after ${x}`);
    f[x.slice(2)] = v;
    i++;
  }
  const most = sub === "set" ? 0 : sub === "answer" ? 2 : 1;
  if (pos.length > most) die(`unknown: ${pos[most]}`);
  return { sub, key, text: pos[0] ?? "", more: pos[1] ?? "", f };
}
/** "" when the mode is inside the cap, else the line that leaves it to the human. */
export const capSays = (mode: string, cap: readonly string[], key: string): string =>
  cap.includes(mode) ? "" : `mode ${mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${mode}: <why>"`;
/** The line for a mission whose lead runs on another host. */
export const farSays = (key: string): string =>
  `the lead of ${key} runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.`;
/** The live doers of a mission, in the doer cap's order: the oldest first, then by id. Live: not archived (Paseo lists no
 *  archived agent); a doer at rest is there too (Paseo says closed when its turn ended; doer stop archives). */
export const liveDoers = (A: readonly PortAgent[], m: { p: string; s: string }): PortAgent[] =>
  uniqueDoers(A.filter((a) => a.labels?.role === "doer" && a.labels?.project === m.p && a.labels?.mission === m.s && (a.metadata?.mission?.key ?? `${m.p}/${m.s}`) === `${m.p}/${m.s}`))
    .sort((x, y) => (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
/** The doer a stop or a set is for: the one named by --id (a start of its id), or the only one. */
export function pickDoer(live: readonly PortAgent[], id: string, key: string): PortAgent {
  if (live.length === 0) die(`${key} has no live doer`);
  if (id !== "") {
    const hit = live.filter((x) => x.id.startsWith(id));
    if (hit.length === 1 && hit[0] !== undefined) return hit[0];
    die(`${key} has no live doer ${id}. Its doers: ${live.map((x) => short(x.id)).join(", ")}`);
  }
  if (live.length > 1) die(`${key} has ${live.length} doers (${live.map((x) => short(x.id)).join(", ")}): name one with --id <id>`);
  return live[0] ?? die(`${key} has no live doer`);
}
/** The open prompt an answer is for: the one named by --ask (its whole id: a start of one could name a newer prompt once
 *  the one meant went), or the only one. */
export function pickAsk(d: PortAgent, ask: string, key: string): NonNullable<PortAgent["asks"]>[number] {
  const all = d.asks ?? [], list = all.map((x) => `${x.id} (${x.title ?? x.name})`).join(", ");
  if (all.length === 0) die(`doer ${short(d.id)} of ${key} has no open prompt`);
  const hit = ask === "" ? all.slice(0, 1) : all.filter((x) => x.id === ask);
  if (ask !== "" && hit.length !== 1) die(`doer ${short(d.id)} of ${key} has no open prompt ${ask}. Its prompts: ${list}`);
  if (ask === "" && all.length > 1) die(`doer ${short(d.id)} of ${key} has ${all.length} open prompts (${list}): name one with --ask <id>`);
  return hit[0] ?? die(`doer ${short(d.id)} of ${key} has no open prompt`);
}
/** Is the file inside the folder: a path with a ".." part is not; else both with their links resolved (a link inside
 *  may point out; claims.ts canon), a relative one from the folder (the doer works in it). A link that does not resolve
 *  (its name is there, its target is not) could make a file anywhere: not inside. As src/mission/doer-cmds.ts inside. */
export function inside(path: string, dir: string): boolean {
  if (path.split("/").includes("..")) return false;
  const root = canon(dir), parts = (path.startsWith("/") ? path : `${dir}/${path}`).split("/").filter((x) => x !== "" && x !== ".");
  let at = "/";
  for (const [i, part] of parts.entries()) {
    const next = at === "/" ? `/${part}` : `${at}/${part}`;
    let real: string | null = null;
    try { real = realpathSync(next); } catch { real = null; }
    if (real !== null) { at = real; continue; }
    let names: string[] = [];
    try { names = readdirSync(at); } catch { names = []; }
    if (names.includes(part)) return false;
    at = [next, ...parts.slice(i + 1)].join("/");
    break;
  }
  return root === "/" || at === root || at.startsWith(root + "/");
}
/** "" when the lead may give this verdict to the prompt, else the line that refuses it. Allow of a mode change or of a
 *  plan (its approval leaves plan mode) is the human's (roles.md: a bypass mode goes to the human as an ask leg), as is
 *  allow of a file outside the doer's folder outside review modes (roles.md: inside the mission's worktree); allow does not answer a question. */
export function answerSays(ask: { kind: string; paths?: string[]; unsure?: boolean }, allow: boolean, key: string, d: { id: string; cwd: string; mode?: string | null }, name: string): string {
  if (!allow) return "";
  const human = (what: string): string => `doer ${short(d.id)} asks ${what} (${name}): that is the human's. Add an ask leg: mission leg ${key} ask-doer ask "doer prompt ${name}: <why>"`;
  const out = (ask.paths ?? []).find((p) => !inside(p, d.cwd));
  if (ask.kind === "mode" || ask.kind === "plan") return human(ask.kind === "plan" ? "to leave plan mode" : "for a mode change");
  if (out !== undefined) return human(`for ${out}, outside its folder ${d.cwd}`);
  if (ask.unsure === true) return human("for a change whose files mission cannot read in full");
  if (ask.kind === "question") return `doer ${short(d.id)} asks a question (${name}): allow does not answer it. Answer it in Paseo's question view; deny only dismisses it`;
  return "";
}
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

/** doer start|stop|set|answer <project>/<slug> ... */
export async function cmdDoer(c: Ctx, a: string[]): Promise<void | number> {
  if (await doerReads(c, a)) return;
  if (MOVES.some((x) => x === a[0])) return firstMove(c, a);
  const { sub, key, text, more, f } = doerArgs(a), m = split(c, key), cap = c.cfg.doerModes ?? DOER_MODES;
  scope(c, m);
  gate(c, m, { cmd: "doer", state: sub });
  if (c.linkedMission !== undefined || (c.farLeadOf?.(key) ?? null) !== null) die(farSays(key));
  const no = managementRefusal(reserved(c.cfg.ledgerDir,key), sub, f.id);
  if (no) die(no);
  const why = f.why ?? (sub === "stop" && text !== "" ? text : "by the lead");
  if (f.mode !== undefined) { const says = capSays(f.mode, cap, key); if (says !== "") die(says); }
  // one code starts and stops a doer, for the tools as for the command line: its place (shared/crew.ts) has one history
  if (sub === "start" || sub === "stop") return c.app ? c.app(["doer", ...a]) : die("this program cannot start or stop a doer: use the mission command");
  if (sub === "answer") return doerAnswer(c, m, text, more, f);
  return doerSet(c, m, f, why);
}

async function doerSet(c: Ctx, m: Mission, f: Record<string, string>, why: string): Promise<void> {
  const key = `${m.p}/${m.s}`;
  if (f.model === undefined && f.effort === undefined && f.mode === undefined) die(`give --model, --effort or --mode: mission doer set ${key} --mode <mode>`);
  // Paseo sets a model of the doer's own provider: a provider/ part would go to it as part of the model's name
  if (f.model?.includes("/") === true) die(`give the model without its provider: mission doer set ${key} --model <model>`);
  const P = await c.paseo(), d = pickDoer(liveDoers(await P.agents("all"), m), f.id ?? "", key);
  if (P.localAgent && !await P.localAgent(d.id)) die("manage a remote doer on its own host");
  if (P.setAgent === undefined) return die("this link to Paseo cannot set a doer's model, effort or mode");
  await P.setAgent(d.id, { ...(f.model !== undefined ? { model: f.model } : {}), ...(f.effort !== undefined ? { thinking: f.effort } : {}), ...(f.mode !== undefined ? { mode: f.mode } : {}) });
  const now = `model ${f.model ?? d.model ?? "?"}, effort ${f.effort ?? d.thinking ?? "?"}, mode ${f.mode ?? d.mode ?? "?"}`;
  decided(c, m, `doer ${d.id} set: ${now}: ${why}`);
  c.w(`doer ${d.id} of ${key}: ${now}`);
}

async function doerAnswer(c: Ctx, m: Mission, verdict: string, why: string, f: Record<string, string>): Promise<void> {
  const key = `${m.p}/${m.s}`;
  if (verdict !== "allow" && verdict !== "deny") die(`give allow or deny: mission doer answer ${key} allow|deny "<why>"`);
  // each answer is a decided: note with its reason (roles.md)
  if ((why.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) die(`give the reason: mission doer answer ${key} ${verdict} "<why>"`);
  const P = await c.paseo(), d = pickDoer(liveDoers(await P.agents("all"), m), f.id ?? "", key);
  if (P.localAgent && !await P.localAgent(d.id)) die("manage a remote doer on its own host");
  // labels are the agent's own to set: only a doer who.ts knows (its tag, the Doer: line, or its lead made it) gets an answer
  if (whoIs(c, m, { id: d.id, tty: false }).role !== "doer") die(`agent ${short(d.id)} of ${key} is no doer who.ts knows (no tag, no Doer: line, not made by its lead): name it on the page's Doer: line first`);
  if (P.answerAgent === undefined) return die("this link to Paseo cannot answer a doer's prompt");
  const ask = pickAsk(d, f.ask ?? "", key), name = ask.title ?? ask.name, says = verdict === "allow" && await leadReviewsTool(P, d, ask) ? "" : answerSays(ask, verdict === "allow", key, d, name);
  if (says !== "") die(says);
  await P.answerAgent(d.id, ask.id, { allow: verdict === "allow", why });
  decided(c, m, `doer ${d.id} answer ${verdict} ${name}: ${why}`);
  c.w(`doer ${d.id} of ${key}: ${verdict} ${name} (${ask.id})`);
}
