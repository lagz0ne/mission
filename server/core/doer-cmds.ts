// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); a second only with --second "<why>"; never a
// third (the doer cap). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. Each writes one decided: line on the mission.
// A mission whose lead runs on another host is refused: its doer would start on this daemon, not that one. The same as
// src/mission/doer-cmds.ts.
import { DOER_MODES } from "./config.ts";
import { type Ctx, type Mission, actor, die, lfile, scope, split } from "./ctx.ts";
import { iso } from "./jq.ts";
import { legs, lstate, mine as legHas, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { meta, short, ws } from "./lead-cmds.ts";
import type { PortAgent } from "./port.ts";
import { gate, ownerOf } from "./who.ts";

export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] [--second \"<why>\"] [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"]";
const FLAGS: Record<string, string[]> = { start: ["--model", "--effort", "--mode", "--second", "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"] };

/** The words of a doer command: its sub command, the mission, its one text (the brief of start, the why of stop) and its flags. */
export function doerArgs(a: readonly string[]): { sub: string; key: string; text: string; f: Record<string, string> } {
  const sub = a[0] ?? "", allowed = FLAGS[sub];
  if (allowed === undefined) die(DOER_USE);
  const key = a[1] ?? die(`give <project>/<slug>: mission doer ${sub} <project>/<slug>`);
  const f: Record<string, string> = {}, pos: string[] = [];
  for (let i = 2; i < a.length; i++) {
    const x = a[i] ?? "";
    if (!x.startsWith("--")) { pos.push(x); continue; }
    if (!allowed.includes(x)) die(`unknown: ${x}`);
    const v = a[i + 1];
    if (v === undefined) die(`give a value after ${x}`);
    f[x.slice(2)] = v;
    i++;
  }
  const most = sub === "set" ? 0 : 1;
  if (pos.length > most) die(`unknown: ${pos[most]}`);
  return { sub, key, text: pos[0] ?? "", f };
}
/** "" when the mode is inside the cap, else the line that leaves it to the human. */
export const capSays = (mode: string, cap: readonly string[], key: string): string =>
  cap.includes(mode) ? "" : `mode ${mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${mode}: <why>"`;
/** The line for a mission whose lead runs on another host. */
export const farSays = (key: string): string =>
  `the lead of ${key} runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.`;
/** The live doers of a mission, in the doer cap's order: the oldest first, then by id. */
export const liveDoers = (A: readonly PortAgent[], m: { p: string; s: string }): PortAgent[] =>
  A.filter((a) => a.status !== "closed" && a.labels?.role === "doer" && a.labels?.project === m.p && a.labels?.mission === m.s && (a.metadata?.mission?.key ?? `${m.p}/${m.s}`) === `${m.p}/${m.s}`)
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
const day = (ms: number): string => iso(ms).slice(0, 10);
const decided = (c: Ctx, m: Mission, text: string): void => append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `decided: ${text}` });

/** doer start|stop|set <project>/<slug> ... */
export async function cmdDoer(c: Ctx, a: string[]): Promise<void> {
  const { sub, key, text, f } = doerArgs(a), m = split(c, key), cap = c.cfg.doerModes ?? DOER_MODES;
  scope(c, m);
  gate(c, m, { cmd: "doer", state: sub });
  if (c.linkedMission !== undefined || (c.farLeadOf?.(key) ?? null) !== null) die(farSays(key));
  const why = f.why ?? (sub === "stop" && text !== "" ? text : "by the lead");
  if (f.mode !== undefined) { const says = capSays(f.mode, cap, key); if (says !== "") die(says); }
  if (sub === "start") return doerStart(c, m, text, f, why, cap[0] ?? "auto");
  if (sub === "stop") return doerStop(c, m, f.id ?? "", why);
  return doerSet(c, m, f, why);
}

async function doerStart(c: Ctx, m: Mission, brief: string, f: Record<string, string>, why: string, firstMode: string): Promise<void> {
  const key = `${m.p}/${m.s}`;
  if (brief.trim() === "") die(`give the brief: mission doer start ${key} "<brief>"`);
  const P = await c.paseo(), live = liveDoers(await P.agents("all"), m), first = live[0], second = f.second ?? "";
  if (live.length >= 2) die(`${key} has ${live.length} doers (${live.map((x) => short(x.id)).join(", ")}): at most 2. Stop one first: mission doer stop ${key} --id <id>`);
  if (first !== undefined && second === "") die(`${key} has a doer (${short(first.id)}): stop it first: mission doer stop ${key}, or start a second with --second "<why>"`);
  if (first === undefined && second !== "") die(`${key} has no doer: start the first without --second`);
  if (second !== "" && (second.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) die(`give the reason of the second: mission doer start ${key} "<brief>" --second "<why>"`);
  const mode = f.mode ?? firstMode, provider = f.model ?? c.cfg.doer ?? c.cfg.lead, thinking = f.effort ?? c.cfg.thinking;
  const w = await ws(c, P, m);
  let id = "";
  try { id = await P.run({ workspace: w, provider, mode, thinking, title: `d: ${key}`, labels: { project: m.p, mission: m.s, role: "doer" }, prompt: brief }); }
  catch (err) { c.e(`Error: ${err instanceof Error ? err.message : String(err)}`); die(`paseo run failed for the doer of ${key}`); }
  // its birth: who.ts knows it by this tag (roles.md)
  if (!await meta(c, () => P.setAgentMetadata(id, { mission: { key, project: m.p, slug: m.s, role: "doer", by: c.agentId, workspace: w } }))) c.e(`mission: could not tag ${id} as a doer of ${key}`);
  decided(c, m, `doer ${id} start: model ${provider}, effort ${thinking}, mode ${mode}${second !== "" ? `; second: ${second}` : ""}: ${why}`);
  c.w(`doer ${id} of ${key}: model ${provider}, effort ${thinking}, mode ${mode}`);
  c.w(first === undefined ? `Put on the page: Doer: ${id} (${day(c.now())})` : `Put on the page: Doer: ${first.id} (${day(Date.parse(first.createdAt) || c.now())}); second: ${id} (${day(c.now())}) ${second}`);
  // Paseo's client makes no subscription for an agent it starts (only its create_agent tool subscribes the caller)
  c.w(`Hear each turn end: subscribe with Paseo's subscribe_agent (agentId ${id}).`);
}

async function doerStop(c: Ctx, m: Mission, idArg: string, why: string): Promise<void> {
  const key = `${m.p}/${m.s}`, P = await c.paseo(), d = pickDoer(liveDoers(await P.agents("all"), m), idArg, key);
  if (P.cancelAgent === undefined) return die("this link to Paseo cannot end a doer's turn");
  // the ledger reads before Paseo changes: one it cannot read stops here, with the doer still live
  const f = lfile(c, m);
  readLedger(f);
  // its turn ends, then it is archived (who.ts reads an archived record as none: the page's Doer: line no longer gives it
  // writes), then its label and tag say retired, best effort. Paseo first: a failure there writes nothing, and a stop
  // again finds the doer (stop and revoke before replace: roles.md)
  await P.cancelAgent(d.id);
  await P.archiveAgent(d.id);
  await P.updateAgent(d.id, { labels: { role: "retired" } }).catch(() => undefined);
  await meta(c, () => P.setAgentMetadata(d.id, { mission: { key, project: m.p, slug: m.s, role: "retired" } }));
  // no stream of the doer's legs is left without a word (the lead, 12-22 09:0x): a stream of a leg it owns, or one it opened
  const lines = readLedger(f), me = `paseo-${short(d.id)}`, owned = legs(lines).filter((g) => ownerOf(lines, g.leg) === me).map((g) => g.leg);
  const opener = new Map(lines.filter((l) => l.kind === "open" && typeof l.stream === "string").map((l) => [l.stream, l.by]));
  const open = lstate(lines).filter((x) => x.open && (owned.some((g) => legHas(x, g)) || opener.get(x.stream) === me));
  for (const x of open) append(f, { t: iso(c.now()), by: actor(c), stream: x.stream, kind: "step", text: `stopped by the lead: ${why}` });
  decided(c, m, `doer ${d.id} stop: ${why}`);
  c.w(`doer ${d.id} of ${key} stopped: ${open.length} open ${open.length === 1 ? "stream" : "streams"} logged, revoked, archived`);
  c.w(`Take it off the page's Doer: line: ${d.id}`);
}

async function doerSet(c: Ctx, m: Mission, f: Record<string, string>, why: string): Promise<void> {
  const key = `${m.p}/${m.s}`;
  if (f.model === undefined && f.effort === undefined && f.mode === undefined) die(`give --model, --effort or --mode: mission doer set ${key} --mode <mode>`);
  // Paseo sets a model of the doer's own provider: a provider/ part would go to it as part of the model's name
  if (f.model?.includes("/") === true) die(`give the model without its provider: mission doer set ${key} --model <model>`);
  const P = await c.paseo(), d = pickDoer(liveDoers(await P.agents("all"), m), f.id ?? "", key);
  if (P.setAgent === undefined) return die("this link to Paseo cannot set a doer's model, effort or mode");
  await P.setAgent(d.id, { ...(f.model !== undefined ? { model: f.model } : {}), ...(f.effort !== undefined ? { thinking: f.effort } : {}), ...(f.mode !== undefined ? { mode: f.mode } : {}) });
  const now = `model ${f.model ?? d.model ?? "?"}, effort ${f.effort ?? d.thinking ?? "?"}, mode ${f.mode ?? d.mode ?? "?"}`;
  decided(c, m, `doer ${d.id} set: ${now}: ${why}`);
  c.w(`doer ${d.id} of ${key}: ${now}`);
}
