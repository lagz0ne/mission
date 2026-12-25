import { pageText } from "./pair.ts";
import { asked, managementRefusal, doerLine, MAX_DOERS, pageIds, PLACE_FLAGS, PLACE_USE, priorReasons, stopLine, siblingSlot, startRefusal, uniqueDoers } from "../../shared/doer-slots.ts";
// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); up to MAX_DOERS, each further one with its flag (--second to --fifth). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. answer allows or denies its open permission
// prompt (roles.md: the lead answers routine prompts; a mode change is the human's). Each writes one decided: line.
// A mission whose lead runs on another host is refused: its doer would start on this daemon, not that one. The same as
// src/mission/doer-cmds.ts.
import { base, crewBook, holders, looked, mend, openPlace, type Place, PLACED, take, wordOf } from "../../shared/crew.ts";
import { DOER_ROLE } from "../../shared/doer-brief.ts";
import { BeforeCreate } from "../../shared/home-launch.ts";
import { notedHost, strayNote } from "../../shared/far-lead.ts";
import { CAPABILITIES_USE, MOVES, moveArgs, MOVES_USE, STATUS_USE } from "../../shared/first-doer.ts";
import { doerMode, leadReviewsTool, type DoerMode } from "../../shared/provider-mode.ts";
import { canon } from "./claims.ts";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { DOER_MODES } from "./config.ts";
import { launchStore } from "./launch-store.ts";
import { type Ctx, type Mission, actor, die, lfile, reserved, scope, split } from "./ctx.ts";
import { iso } from "./jq.ts";
import { type Line, legs, lstate, mine as legHas, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { controllerOf, doerReads, first } from "./first-doer.ts";
import { gitOut, gitWorktrees, keyOf, lock, meta, short, ws } from "./lead-cmds.ts";
import type { PaseoPort, PortAgent } from "./port.ts";
import { gate, ownerOf, whoIs } from "./who.ts";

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
const day = (ms: number): string => iso(ms).slice(0, 10);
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
export async function cmdDoer(c: Ctx, a: string[]): Promise<void> {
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
  if (sub === "start" || sub === "stop") {
    const free = await lock(c, m);
    try {
      if (sub === "start") await doerStart(c, m, text, f, why, cap[0] ?? "auto");
      else await doerStop(c, m, f.id ?? "", why);
    } finally { await free(); }
    return;
  }
  if (sub === "answer") return doerAnswer(c, m, text, more, f);
  return doerSet(c, m, f, why);
}

async function doerStart(c: Ctx, m: Mission, brief: string, f: Record<string, string>, why: string, firstMode: string): Promise<void> {
  const key = `${m.p}/${m.s}`;
  if (brief.trim() === "") die(`give the brief: mission doer start ${key} "<brief>"`);
  // the first doer the human asked for with the mission is the controller's to start, never a second launcher's
  const held = first(c, m).hold(await controllerOf(c));
  if (held !== "") die(held);
  // The plugin starts only at home. Match ctx.hostNote under the start lock,
  // including an explicit return home after an earlier remote placement.
  const lines = readLedger(lfile(c, m));
  if (c.farLeadOf?.(key)) die(farSays(key));
  const noted = notedHost(lines);
  if (noted !== "") die(strayNote(key, noted));
  const P = await c.paseo(), A = await P.agents("all"), live = liveDoers(A, m), place = asked(f), extra = place?.why ?? "";
  if (reserved(c.cfg.ledgerDir,key).some(({id}) => !live.some(a => a.id === id))) die("remote doer roster unavailable");
  // a place an earlier start left unfinished: the mission command finds out what became of it and goes on
  const book = crewBook(launchStore, c.cfg.ledgerDir, m, die), theirs = holders(A, live, key, pageIds(pageText(m))), lost = mend(book, "", theirs, doerTrees(lines));
  if (lost !== "") die(`${lost}. Nothing was started. Look first: mission status ${key}. Then run the same start again`);
  const cut = openPlace(book.read());
  if (cut) die(`an earlier start of a doer of ${key} is not finished (${short(cut.agentId)}). Run that start again with the installed mission command`);
  const refusal = startRefusal(key, live, f, priorReasons(live, pageText(m), lines));
  if (refusal) die(refusal);
  const provider = f.model ?? c.cfg.doer ?? c.cfg.lead, thinking = f.effort ?? c.cfg.thinking;
  // a second works on a branch of its own beside the mission's: an overlap then shows as a merge conflict (roles.md Worktrees)
  const request: DoerMode = { provider, firstMode, explicit: f.mode, cap: c.cfg.doerModes ?? DOER_MODES, key };
  const slot = extra ? siblingSlot(live, doerTrees(lines), m.br ?? "") : 1;
  const tree = slot > 1 ? await secondTree(c, P, m, live, request, slot) : undefined, w = tree?.id ?? await ws(c, P, m);
  if (live.some(a => a.workspaceId === w)) die(`a doer already works in workspace ${w}`);
  const mode = tree?.mode ?? await doerMode(P, w, request, die);
  if (c.farLeadOf?.(key)) die(farSays(key));
  // its birth: who.ts knows it by this tag (roles.md)
  const tag = { mission: { key, project: m.p, slug: m.s, role: "doer", by: c.agentId, workspace: w, ...PLACED } };
  // the place, on disk before the call (shared/crew.ts); a daemon that makes an agent once for a key gets its id and key
  const p: Place = { request: crypto.randomUUID(), agentId: crypto.randomUUID(), state: "starting", serverId: "", workspaceId: w, dir: tree?.dir ?? "", branch: tree?.br ?? "", reason: extra, how: "start", by: c.agentId, at: iso(c.now()) };
  const now = looked(base(book.look(), "", theirs), "", theirs, () => "unknown", () => crypto.randomUUID()).all, next = take(now, p, MAX_DOERS);
  if (next === now) die(`${key} has no free place for a doer`);
  book.save(next);
  const once = await (await P.workspacePort?.(w) ?? P).startsOnce?.() ?? false;
  let id = "";
  try { id = await P.run({ workspace: w, provider, mode, thinking, title: `d: ${key}`, labels: { project: m.p, mission: m.s, role: "doer" }, prompt: DOER_ROLE + brief, ...(once ? { birth: { agentId: p.agentId, key: p.request, metadata: tag } } : {}) }); }
  catch (err) {
    c.e(`Error: ${err instanceof Error ? err.message : String(err)}`);
    const sure = !once || err instanceof BeforeCreate || (err instanceof Error && err.cause instanceof BeforeCreate) || await Promise.resolve(P.creation?.(p.request, w)).then((x) => wordOf(x) === "none", () => false);
    if (!sure) die(`Paseo did not say whether the doer of ${key} started: its place is kept (${short(p.agentId)}). Run the same start again with the installed mission command: it goes on with that one and makes no second`);
    if (tree !== undefined && doerTrees(lines).get(tree.dir)?.br !== tree.br) append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `doer worktree: ${tree.dir} on ${tree.br} for ${p.agentId}` });
    book.leave(p.request);
    die(`paseo run failed for the doer of ${key}`);
  }
  if (!await meta(c, () => P.setAgentMetadata(id, tag))) c.e(`mission: could not tag ${id} as a doer of ${key}`);
  if (tree !== undefined) append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `doer worktree: ${tree.dir} on ${tree.br} for ${id}` });
  decided(c, m, `doer ${id} start: model ${provider}, effort ${thinking}, mode ${mode}${place && extra ? `; ${place.label}: ${extra}` : ""}: ${why}`, extra);
  book.change(p.request, { agentId: id, state: "live" });
  c.w(`doer ${id} of ${key}: model ${provider}, effort ${thinking}, mode ${mode}${tree !== undefined ? `; its worktree: ${tree.dir} on ${tree.br} (${tree.how})` : ""}`);
  c.w(doerLine(live, id, day(c.now()), extra, pageText(m), lines));
  // Paseo's client makes no subscription for an agent it starts (only its create_agent tool subscribes the caller)
  c.w(`Hear each turn end: subscribe with Paseo's subscribe_agent (agentId ${id}).`);
}

async function doerStop(c: Ctx, m: Mission, idArg: string, why: string): Promise<void> {
  const key = `${m.p}/${m.s}`, P = await c.paseo(), A = await P.agents("all"), live = liveDoers(A, m);
  // a stop goes on with a lost file: it is written anew first
  const lost = mend(crewBook(launchStore, c.cfg.ledgerDir, m, die), "", holders(A, live, key, pageIds(pageText(m))), doerTrees(readLedger(lfile(c, m))));
  if (lost !== "") c.e(`mission: ${lost}`);
  const d = pickDoer(live, idArg, key);
  if (P.localAgent && !await P.localAgent(d.id)) die("manage a remote doer on its own host");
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
  first(c, m).stopped([d.id], new Date(c.now()).toISOString());
  c.w(`doer ${d.id} of ${key} stopped: ${open.length} open ${open.length === 1 ? "stream" : "streams"} logged, revoked, archived`);
  crewBook(launchStore, c.cfg.ledgerDir, m, die).leave(d.id);
  await treeEnd(c, P, m, d);
  c.w(`Take it off the page's Doer: line: ${d.id}`);
  c.w(stopLine(live.filter(a => a.id !== d.id), reserved(c.cfg.ledgerDir,key), day(c.now()), pageText(m), readLedger(f)));
}

/** The worktrees of second doers that the ledger names: each folder, its branch and the doer that went there last; a
 *  "doer worktree gone:" step ends one. */
function doerTrees(lines: Line[]): Map<string, { br: string; id: string }> {
  const t = new Map<string, { br: string; id: string }>();
  for (const l of lines) {
    if (l.kind !== "step" || l.stream !== "-" || typeof l.text !== "string") continue;
    const hit = /^doer worktree: (.+) on (\S+) for (\S+)$/.exec(l.text), gone = /^doer worktree gone: (.+)$/.exec(l.text);
    if (hit) t.set(hit[1] ?? "", { br: hit[2] ?? "", id: hit[3] ?? "" });
    else if (gone) t.delete(gone[1] ?? "");
  }
  return t;
}

/** The tag Paseo keeps on a second doer's workspace from its birth, "<key> on <branch>": the proof it is that mission's
 *  (a ledger note is free text). "" for none. */
const treeKey = (w: { metadata?: Record<string, any> } | undefined): string => {
  const t = w?.metadata?.doerTree;
  return typeof t?.key === "string" && typeof t?.branch === "string" ? `${t.key} on ${t.branch}` : "";
};

/** The worktree of a second to fifth doer: on <mission branch>-d2 to -d5, beside the mission's worktree (roles.md Worktrees). Only one
 *  a stop of this mission kept is taken again (the ledger names it, its workspace carries the mission's doerTree tag),
 *  and only while it is on that branch and no agent works there; else Paseo makes it, off the local mission branch (a
 *  bare name would resolve to its remote first). A branch of that name that it did not make is not taken. */
async function secondTree(c: Ctx, P: PaseoPort, m: Mission, live: PortAgent[], request: DoerMode, slot: number): Promise<{ id: string; dir: string; br: string; how: string; mode?: string }> {
  const key = `${m.p}/${m.s}`;
  if (!m.wt || !m.br) return die(`${key} has no worktree of its own: a second doer works on a branch beside the mission's branch (roles.md Worktrees). Go on with one doer`);
  const br0 = `${m.br}-d${slot}`;
  gitOut(m.dir, ["worktree", "prune"]);
  const on = gitWorktrees(m.dir).find((x) => x.branch === br0 && existsSync(x.dir))?.dir, onW = on !== undefined ? (await P.workspaces("all")).find((y) => y.dir === on) : undefined;
  const trees = doerTrees(readLedger(lfile(c, m))), kept = [...trees.keys()].filter((d) => trees.get(d)?.br === br0 && d !== m.dir && existsSync(d)), off = kept.find((d) => d !== on);
  if (on !== undefined && (trees.get(on)?.br !== br0 || onW === undefined || treeKey(onW) !== `${key} on ${br0}`)) die(`the worktree ${on} on ${br0} is not one a doer of ${key} left: a second doer does not go there. Move it, or remove it when nothing in it is needed`);
  if (off !== undefined) die(`the worktree ${off} that a doer of ${key} left is not on ${br0}: save its commits on a branch (git -C ${off} branch <name>), then put it back (git -C ${off} switch ${br0}), or remove it when nothing in it is needed; then start again`);
  if (onW !== undefined) return { id: await treeAgain(P, m, onW.id, onW.dir, br0, live), dir: onW.dir, br: br0, how: "there already" };
  if ((gitOut(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${br0}`]) ?? "").trim() !== "") die(`branch ${br0} is there with no worktree: a second doer does not take a branch it did not make. Rename it, or delete it when nothing on it is needed`);
  const mode = await doerMode(P, "", request, die);
  let r = { id: "", dir: "" };
  try { r = await P.createWorktree({ repo: m.dir, branch: br0, base: `refs/heads/${m.br}`, fresh: true }); }
  catch (err) { c.e(`Error: ${err instanceof Error ? err.message : String(err)}`); die(`could not make the worktree of the second doer of ${key}`); }
  const w = r.id, head = (gitOut(r.dir, ["symbolic-ref", "-q", "HEAD"]) ?? "").trim();
  if (head !== `refs/heads/${br0}`) die(`Paseo made ${r.dir} on ${head || "no branch"}, not ${br0}: remove it when nothing in it is needed, then start again`);
  if (!await meta(c, async () => { await P.setWorkspaceMetadata(w, { doerTree: { key, branch: br0 } }); await P.setWorkspaceTitle(w, `d${slot}: ${key}`); }))
    die(`could not tag workspace ${w} of ${r.dir} as the second doer's of ${key}. Remove it when nothing in it is needed, then start again`);
  return { id: r.id, dir: r.dir, br: br0, mode, how: `new, from ${m.br}` };
}

/** Who else uses a worktree, by its real path (a nested folder or a link to it counts): a mission's tag on a workspace
 *  there; an open agent working there (not skip.agent); another workspace there (not skip.ws). */
async function treeUsers(P: PaseoPort, dir: string, skip: { agent: string; ws: string }): Promise<{ tag: string; agent?: PortAgent; ws: string }> {
  const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } }, root = real(dir), under = (p: string): boolean => { const x = real(p); return x === root || x.startsWith(root + "/"); };
  const W = (await P.workspaces("all")).filter((y) => under(y.dir)), ids = new Set(W.map((y) => y.id));
  const agent = (await P.agents("all")).find((a) => a.status !== "closed" && a.id !== skip.agent && ((a.workspaceId != null && ids.has(a.workspaceId)) || under(a.cwd)));
  return { tag: W.map((y) => keyOf(y.metadata?.mission)).find((t) => t !== "") ?? "", agent, ws: W.find((y) => y.id !== skip.ws)?.id ?? "" };
}

/** A second doer's worktree that a stop kept, taken again, with its workspace. Refused while an agent works there (a
 *  live doer by its id) or when a workspace there is a mission's. */
async function treeAgain(P: PaseoPort, m: Mission, id: string, dir: string, br: string, live: PortAgent[]): Promise<string> {
  const key = `${m.p}/${m.s}`, u = await treeUsers(P, dir, { agent: "", ws: "" }), x = u.agent;
  if (u.tag !== "") die(`the worktree ${dir} on ${br} is the workspace of ${u.tag}: a second doer of ${key} does not go there`);
  if (x !== undefined && live.some((a) => a.id === x.id)) die(`doer ${short(x.id)} works in ${dir} on ${br}: a second doer goes there only after it stops: mission doer stop ${key} --id ${short(x.id)}`);
  if (x !== undefined) die(`agent ${short(x.id)} works in ${dir} on ${br}: a second doer goes there only after it ends`);
  return id;
}

/** Why a stop may not touch the worktree the ledger names for a doer: the mission's own; no workspace there; not the
 *  one the doer worked in; a mission's workspace, another agent or another workspace there. "" when it is the doer's
 *  own alone. A ledger note is free text: the workspace is what proves it. */
async function treeWhose(P: PaseoPort, m: Mission, dir: string, br: string, w: { id: string; metadata?: Record<string, any> } | undefined, doer: PortAgent): Promise<string> {
  if (dir === m.dir || dir === m.wt) return "(it is the mission's own worktree)";
  if (w === undefined || treeKey(w) !== `${m.p}/${m.s} on ${br}`) return "(no workspace of a second doer of the mission holds it)";
  if (doer.workspaceId !== w.id) return "(the doer did not work in its workspace)";
  const u = await treeUsers(P, dir, { agent: doer.id, ws: w.id });
  if (u.tag !== "") return `(it is the workspace of ${u.tag})`;
  if (u.agent !== undefined) return `(agent ${short(u.agent.id)} works there)`;
  return u.ws !== "" ? `(workspace ${u.ws} is there too)` : "";
}

/** Why a second doer's worktree stays after it stops, and what then: its HEAD off its branch; changes not committed
 *  (untracked ones too); .env files, which git ignores and so keeps no copy of; commits merged into neither the
 *  mission's branch nor origin/main. "" when it holds nothing of its own. */
function treeKeep(m: Mission, dir: string, br: string, tip: string): string {
  const head = (gitOut(dir, ["symbolic-ref", "-q", "HEAD"]) ?? "").trim(), st = gitOut(dir, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
  const env = gitOut(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"]), n = (st ?? "").split("\n").filter((l) => l !== "").length;
  const into = [m.br ? `refs/heads/${m.br}` : "", "refs/remotes/origin/main"].filter((b) => b !== "");
  if (head !== `refs/heads/${br}`) return `(its HEAD is not on ${br}): save its commits on a branch, put it back on ${br}, then a next second doer goes on there`;
  if (st === null || env === null) return "(git cannot read its status)";
  if (n > 0) return `(${n} uncommitted ${n === 1 ? "change" : "changes"}): a next second doer goes on there`;
  if (env.trim() !== "") return "(it holds .env files, which git does not keep): a next second doer goes on there";
  if (tip === "" || !into.some((b) => gitOut(dir, ["merge-base", "--is-ancestor", tip, b]) !== null)) return `(its branch is not merged into ${m.br ? `${m.br} or ` : ""}origin/main): merge it, or a next second doer goes on there`;
  return "";
}

/** After a stop: the stopped doer's worktree, when it had one of its own, goes when it holds nothing of its own and
 *  nothing else uses it (its workspace archived, git removes the folder and the branch); else it stays, and the lead
 *  hears why. A folder gone already: the ledger says so; its branch is left as it is. */
async function treeEnd(c: Ctx, P: PaseoPort, m: Mission, doer: PortAgent): Promise<void> {
  const f = lfile(c, m), hit = [...doerTrees(readLedger(f))].find(([, x]) => x.id === doer.id);
  if (hit === undefined) return;
  const [dir, { br }] = hit, gone = () => append(f, { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `doer worktree gone: ${dir}` });
  if (!existsSync(dir)) { gone(); return c.w(`doer worktree gone already: ${dir} (its branch ${br} is left as it is)`); }
  // one commit for the merge check and for the delete: a commit after it moves the branch, and update-ref then leaves it
  const tip = (gitOut(dir, ["rev-parse", "--verify", "HEAD"]) ?? "").trim();
  const w = (await P.workspaces("all")).find((y) => y.dir === dir), keep = await treeWhose(P, m, dir, br, w, doer) || treeKeep(m, dir, br, tip);
  if (keep !== "" || w === undefined) return c.w(`doer worktree kept: ${dir} on ${br} ${keep}`);
  // the branch goes only while it still points at that commit (git branch -d would ask the mission's HEAD, and refuse a
  // branch merged only into origin/main)
  // Paseo's archive removes the folder of a worktree it made; a refusal keeps it. Then git removes what is left (never by force)
  if (!await meta(c, () => P.archiveWorkspace(w.id))) return c.w(`doer worktree kept: ${dir} on ${br} (Paseo did not archive its workspace)`);
  if (existsSync(dir) && gitOut(m.dir, ["worktree", "remove", dir]) === null) return c.w(`doer worktree kept: ${dir} on ${br} (git cannot remove it: git worktree remove ${dir} says why)`);
  gone();
  c.w(`doer worktree removed: ${dir}${tip !== "" && gitOut(m.dir, ["update-ref", "-d", `refs/heads/${br}`, tip]) !== null ? ` and its branch ${br}` : ""}`);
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
