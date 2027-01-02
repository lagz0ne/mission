import { rolePick } from "./role-pick.ts";
import { roleStart, startSays as roleSays } from "../../shared/role-starts.ts";
import { hostChildSession, ownHome, toolSession } from "../../shared/tool-session.ts";
import { pageText } from "./doer-cap.ts";
import { ADOPT_USE, asked, bornAs, doerSince, farSays, modelSays, remoteSlots, managementRefusal, doerLine, pageIds, MAX_DOERS, ORDINALS, PLACE_FLAGS, PLACE_USE, priorReasons, reviewerBranch, stopLine, siblingSlot, startRefusal, treeOf } from "../../shared/doer-slots.ts";
// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); up to MAX_DOERS, each further one with its flag (--second to --fifth). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. answer allows or denies its open permission
// prompt (roles.md: the lead answers routine prompts; a mode change is the human's). Each writes one decided: line.
// A mission whose lead runs on another host (doer-far; docs/research/mediator-2/far-doer.md): its doer starts there, in the
// mission's workspace on that host, through the host in this command's Paseo port (server/mission-port.ts); the second to the
// fifth in worktrees of their own there (site.ts). --reviewer: the mission's one reviewer, in a worktree of its own on <mission branch>-r; it counts as no
// doer, and its one write is mission verdict (verdict.ts). Each start holds a place on disk first (shared/crew.ts). The plugin's core (server/core/doer-cmds.ts) has no host in its port and refuses it.
import { bornElsewhere, cutAdopt, judged, type Held, seenBook } from "../../shared/crew-see.ts";
import { base, cameAfterAll, type CrewBook, crewBook, cutAdopts, doersIn, type Hand, holders, leadsIn, mend, noAgent, NONE_CAME, PARENT, type Place, placedDoer, placeOf as holds, PLACED, REST, reviewerPlace, reviewerRefusal, reviewersBy, reviewersIn, settle, take, VERDICT_USE, wordOf } from "../../shared/crew.ts";
import { DOER_ROLE, hearSays, REVIEWER_ROLE } from "../../shared/doer-brief.ts";
import { strayNote } from "../../shared/far-lead.ts";
import { BeforeCreate, coldSays, isCold } from "../../shared/home-launch.ts";
import { NO_MODE } from "../../shared/boxed-check.ts";
import { CAPABILITIES_USE, MOVES, moveArgs, MOVES_USE, STATUS_USE } from "../../shared/first-doer.ts";
import { sameModel } from "../../shared/model-window.ts";
import { isLayer, onlyAssigned } from "../../shared/profile.ts";
import { DOER_MODES, doerMode, doerOnlyRefusal, guardSays, leadReviewsTool, rootOf, REVIEWER_WORD, type DoerMode } from "../../shared/provider-mode.ts";
import { doerWords } from "../../shared/role-defaults.ts";
import { startGate, type Wanted } from "../../shared/start-gate.ts";
import { type Operation, operation } from "@tinkered/core";

import { modelOuts } from "./accounts.ts";
import { canon } from "./claims.ts";
import { actor, hostNote, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { configAnswer, mustRead, orElse } from "./answer.ts";
import { Die, PaseoFail } from "./fail.ts";
import { keyOf, wsFind } from "./agents.ts";
import { HOST_KEY, lock, meta, ON_HOST, ws } from "./lead-cmds.ts";
import { legOf, legs, lstate, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { doerReads, first } from "./first-doer.ts";
import { assignedTo, profileGate, rowsNow } from "./profile.ts";
import { ownCommits, type Site, siteHere, siteOn } from "./site.ts";
import { text } from "./text.ts";
import type { Line, PaseoPort, PortAgent } from "./types.ts";
import { gate, levelSays, ownerOf, whoIs } from "./who.ts";

export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] " + PLACE_USE + " [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"] | mission doer answer <project>/<slug> allow|deny \"<why>\" [--id <id>] [--ask <id>] | " + ADOPT_USE + " | " + STATUS_USE + " | " + MOVES_USE + " | " + CAPABILITIES_USE;
const FLAGS: Readonly<Record<string, readonly string[]>> = { start: ["--model", "--effort", "--mode", ...PLACE_FLAGS, "--reviewer", "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"], answer: ["--id", "--ask"], adopt: ["--id", ...PLACE_FLAGS, "--reviewer"], close: ["--id"] };
interface DoerArgs { sub: string; key: string; text: string; more: string; f: Record<string, string> }
type Ask = { id: string; provider?: string; name: string; kind: string; title?: string; options?: string[]; paths?: string[]; unsure?: boolean };

/** The words of a doer command: its sub command, the mission, its one text (the brief of start, the why of stop, the
 *  verdict of answer), the next (the why of answer) and its flags. */
export const doerArgs = operation({
  label: "doer.args",
  run: (_, { input: a }: Operation.Ctx<readonly string[]>): DoerArgs => {
    const sub = a[0] ?? "", allowed = FLAGS[sub];
    if (allowed === undefined) throw new Die(DOER_USE);
    const key = a[1];
    if (key === undefined) throw new Die(`give <project>/<slug>: mission doer ${sub} <project>/<slug>`);
    const f: Record<string, string> = {}, pos: string[] = [];
    for (let i = 2; i < a.length; i++) {
      const x = a[i] ?? "", v = a[i + 1];
      if (!x.startsWith("--")) { pos.push(x); continue; }
      if (!allowed.includes(x)) throw new Die(`unknown: ${x}`);
      if (x === "--reviewer") { f.reviewer = ""; continue; }
      if (v === undefined || (PLACE_FLAGS.includes(x) && v.startsWith("--"))) throw new Die(`give a value after ${x}`);
      // an empty model (an empty shell variable) is no model: not given, everywhere
      if (x !== "--model" || v !== "") f[x.slice(2)] = v;
      i++;
    }
    const place = asked(f);
    if (f.reviewer !== undefined && place) throw new Die(`the reviewer has a place of its own: give --reviewer without --${place.label}`);
    const most = sub === "set" ? 0 : sub === "answer" ? 2 : 1;
    if (pos.length > most) throw new Die(`unknown: ${pos[most] ?? ""}`);
    return { sub, key, text: pos[0] ?? "", more: pos[1] ?? "", f };
  },
});

/** The live doers of a mission by their labels, in the doer cap's order: the oldest first, then by id. Live: not archived (Paseo
 *  lists no archived agent); a doer at rest is there too (Paseo says closed when its turn ended; doer stop archives). One of
 *  them without a place (shared/crew.ts placedDoer) can be stopped, and takes no room. */
export const liveDoers = operation({
  label: "doer.live",
  run: (_, { input: { A, m } }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string } }>): PortAgent[] => doersIn(A, `${m.p}/${m.s}`),
});

/** The doer a stop or a set is for: the one named by --id (a start of its id), or the only one. */
export const pickDoer = operation({
  label: "doer.pick",
  run: (_, { input: { live, id, key } }: Operation.Ctx<{ live: readonly PortAgent[]; id: string; key: string }>): PortAgent => {
    const ids = live.map((x) => x.id.slice(0, 7)).join(", "), hit = live.filter((x) => x.id.startsWith(id));
    if (live.length === 0) throw new Die(`${key} has no live doer`);
    if (id !== "" && hit.length !== 1) throw new Die(`${key} has no live doer ${id}. Its doers: ${ids}`);
    if (id === "" && live.length > 1) throw new Die(`${key} has ${live.length} doers (${ids}): name one with --id <id>`);
    const one = id !== "" ? hit[0] : live[0];
    if (one === undefined) throw new Die(`${key} has no live doer`);
    return one;
  },
});

/** Who a stop, a set or an answer is for: the reviewer, when --id names it; else a doer. */
export const pickHand = operation({
  label: "doer.pickHand",
  depends: { liveDoers, pickDoer },
  run: (d, { input: { A, m, id } }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string }; id: string }>): { x: PortAgent; hand: Hand } => {
    const key = `${m.p}/${m.s}`, live = d.liveDoers.run({ input: { A, m } }), reads = reviewersIn(A, key), one = reads.filter((a) => id !== "" && a.id.startsWith(id));
    if (one[0] !== undefined && one.length === 1 && !live.some((a) => a.id.startsWith(id))) return { x: one[0], hand: "reviewer" };
    if (live.length === 0 && id === "" && reads[0] !== undefined) throw new Die(`${key} has no live doer. For its reviewer give --id ${reads[0].id.slice(0, 7)}`);
    return { x: d.pickDoer.run({ input: { live, id, key } }), hand: "doer" };
  },
});

/** One decided: line on the mission (its "-" stream), by the caller. */
export const decided = operation({
  label: "doer.decided",
  depends: { text, lfile, actor, append },
  run: (d, { input: { m, said, slotReason }, clock }: Operation.Ctx<{ m: Mission; said: string; slotReason?: string }>): void => {
    d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", ...(slotReason ? { slotReason } : {}), text: `decided: ${said}` } } });
  },
});

/** The refusals of a start: no brief; wrong place, missing or repeated reason, or one past the limit. */
export const startSays = operation({
  label: "doer.startSays",
  run: (_, { input: { key, brief, live, f, prior } }: Operation.Ctx<{ key: string; brief: string; live: readonly PortAgent[]; f?: Record<string, string>; prior?: readonly string[] }>): void => {
    if (brief.trim() === "") throw new Die(`give the brief: mission doer start ${key} "<brief>"`);
    const refusal = startRefusal(key, live, f, prior);
    if (refusal) throw new Die(refusal);
  },
});

/** The worktrees of second doers that the ledger names: each folder, its branch and the doer that went there last; a
 *  "doer worktree gone:" step ends one. */
export const doerTrees = operation({
  label: "doer.trees",
  run: (_, { input: lines }: Operation.Ctx<readonly Line[]>): Map<string, { br: string; id: string }> => {
    const t = new Map<string, { br: string; id: string }>();
    for (const l of lines) {
      const said = l.kind === "step" && l.stream === "-" && typeof l.text === "string" ? l.text : "";
      const hit = /^doer worktree: (.+) on (\S+) for (\S+)$/.exec(said), gone = /^doer worktree gone: (.+)$/.exec(said);
      if (hit) t.set(hit[1] ?? "", { br: hit[2] ?? "", id: hit[3] ?? "" });
      else if (gone) t.delete(gone[1] ?? "");
    }
    return t;
  },
});

/** Who else uses a worktree, by its real path (a nested folder or a link to it counts): a mission's tag on a workspace
 *  there; an open agent working there (not skip.agent); another workspace there (not skip.ws). */
export const treeUsers = operation({
  label: "doer.treeUsers",
  depends: { keyOf },
  run: async (d, { input: { on, dir, skip } }: Operation.Ctx<{ on: Site; dir: string; skip: { agent: string; ws: string } }>): Promise<{ tag: string; agent?: PortAgent; ws: string }> => {
    // one on another machine uses the same path there, not this folder
    const all = await on.spaces(), spaces = all.filter((x) => x.at !== "away").map((x) => x.w), away = new Set(all.filter((x) => x.at === "away").map((x) => x.w.id));
    const A = (await on.P.agents("all")).filter((a) => a.status !== "closed" && a.id !== skip.agent && !away.has(a.workspaceId ?? ""));
    const paths = [...new Set([dir, ...spaces.map((y) => y.dir), ...A.map((a) => a.cwd)])], found = await on.dirs(paths), real = new Map(paths.map((p, i) => [p, found[i] ?? p]));
    const root = real.get(dir) ?? dir, under = (p: string): boolean => { const x = real.get(p) ?? p; return x === root || x.startsWith(root + "/"); };
    const W = spaces.filter((y) => under(y.dir)), ids = new Set(W.map((y) => y.id));
    const agent = A.find((a) => (a.workspaceId != null && ids.has(a.workspaceId)) || under(a.cwd));
    return { tag: W.map((y) => d.keyOf.run({ input: y.metadata.mission })).find((t) => t !== "") ?? "", agent, ws: W.find((y) => y.id !== skip.ws)?.id ?? "" };
  },
});

/** The tag Paseo keeps on a second doer's workspace from its birth, "<key> on <branch>": the proof it is that mission's
 *  (a ledger note is free text). "" for none. */
export const treeKey = operation({
  label: "doer.treeKey",
  depends: { text },
  run: (d, { input: w }: Operation.Ctx<{ metadata: Record<string, unknown> } | undefined>): string => {
    const t = d.text.get(w?.metadata, "doerTree"), k = d.text.get(t, "key"), b = d.text.get(t, "branch");
    return typeof k === "string" && typeof b === "string" ? `${k} on ${b}` : "";
  },
});

/** A second doer's worktree that a stop kept, taken again, with its workspace. Refused while an agent works there (a
 *  live doer by its id) or when a workspace there is a mission's. */
export const treeAgain = operation({
  label: "doer.treeAgain",
  depends: { treeUsers },
  run: async (d, { input: { on, m, id, dir, br, live } }: Operation.Ctx<{ on: Site; m: Mission; id: string; dir: string; br: string; live: readonly PortAgent[] }>): Promise<string> => {
    const key = `${m.p}/${m.s}`, u = await d.treeUsers.run({ input: { on, dir, skip: { agent: "", ws: "" } } }), x = u.agent;
    if (u.tag !== "") throw new Die(`the worktree ${dir} on ${br} is the workspace of ${u.tag}: ${treeOf(br).who} of ${key} does not go there`);
    if (x !== undefined && live.some((a) => a.id === x.id)) throw new Die(`doer ${x.id.slice(0, 7)} works in ${dir} on ${br}: ${treeOf(br).who} goes there only after it stops: mission doer stop ${key} --id ${x.id.slice(0, 7)}`);
    if (x !== undefined) throw new Die(`agent ${x.id.slice(0, 7)} works in ${dir} on ${br}: ${treeOf(br).who} goes there only after it ends`);
    return id;
  },
});

/** The worktrees git knows of a repo, with their branch; not the repo's own folder (git lists it first). */
export const gitTrees = operation({
  label: "doer.gitTrees",
  run: async (_, { input: { on, repo } }: Operation.Ctx<{ on: Site; repo: string }>): Promise<{ dir: string; branch: string }[]> => {
    const list = await on.git(repo, ["worktree", "list", "--porcelain"]);
    // no answer of git is not "no worktree": a start would take one it did not make for its own
    if (list === null) throw new Die(`git cannot list the worktrees of ${repo}: nothing was made. Run the same command again`);
    // at each "worktree" line, not at an empty one: a terminal's reader drops those
    return list.split(/\n+(?=worktree )/)
      .map((b) => ({ dir: /^worktree (.+)$/m.exec(b)?.[1] ?? "", branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? "" })).filter((x) => x.dir !== "").slice(1);
  },
});

/** The worktree on <mission branch>-d2 to -d5 that a stop of this mission kept (the ledger names it, its workspace carries the
 *  mission's doerTree tag), or none. Refused: one on that branch that is not that; one the ledger names that left
 *  that branch; a branch of that name with no worktree, which it did not make. making: a start of this place was cut while Paseo
 *  made it, so what is on that branch and has no other owner is its own (bare: the branch alone came). */
export const treeFind = operation({
  label: "doer.treeFind",
  depends: { gitTrees, lfile, readLedger, doerTrees, treeKey },
  run: async (d, { input: { on, m, br0, making } }: Operation.Ctx<{ on: Site; m: Mission; br0: string; making: boolean }>): Promise<{ id: string; dir: string } | "bare" | undefined> => {
    const key = `${m.p}/${m.s}`;
    await on.git(m.dir, ["worktree", "prune"]);
    const trees = d.doerTrees.run({ input: d.readLedger.run({ input: d.lfile.run({ input: m }) }) }), named = [...trees.keys()].filter((x) => trees.get(x)?.br === br0 && x !== m.dir), git = (await d.gitTrees.run({ input: { on, repo: m.dir } })).filter((x) => x.branch === br0).map((x) => x.dir);
    const all = [...new Set([...git, ...named])], real = all.length > 0 ? await on.dirs(all) : [], there = (x: string): boolean => (real[all.indexOf(x)] ?? null) !== null;
    const at = git.find(there), onW = at !== undefined ? (await on.spaces()).find((y) => y.w.dir === at && y.at === "here")?.w : undefined, off = named.filter(there).find((x) => x !== at), tag = d.treeKey.run({ input: onW });
    const mine = making && (tag === "" || tag === `${key} on ${br0}`);
    if (at !== undefined && mine && onW === undefined) throw new Die(`the worktree ${at} on ${br0} is there, and Paseo has no workspace of it yet: run the same start again in a minute`);
    if (at !== undefined && !mine && (trees.get(at)?.br !== br0 || tag !== `${key} on ${br0}`)) throw new Die(`the worktree ${at} on ${br0} is not one ${treeOf(br0).of} of ${key} left: ${treeOf(br0).who} does not go there. Move it, or remove it when nothing in it is needed`);
    if (off !== undefined) throw new Die(`the worktree ${off} that ${treeOf(br0).of} of ${key} left is not on ${br0}: save its commits on a branch (git -C ${off} branch <name>), then put it back (git -C ${off} switch ${br0}), or remove it when nothing in it is needed; then start again`);
    if (onW !== undefined) return { id: onW.id, dir: onW.dir };
    if (((await on.git(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${br0}`])) ?? "").trim() === "") return undefined;
    if (making) return "bare";
    throw new Die(`branch ${br0} is there with no worktree: ${treeOf(br0).who} does not take a branch it did not make. Rename it, or delete it when nothing on it is needed`);
  },
});

/** The worktree of a second to fifth doer: on <mission branch>-d2 to -d5, beside the mission's worktree (roles.md Worktrees). Only one
 *  a stop of this mission kept is taken again, and only while it is on that branch and no agent works there; else
 *  Paseo makes it, off the local mission branch (a bare name would resolve to its remote first), and tags its workspace.
 *  making: an earlier start of this place may have made it; note: writes that down before Paseo is asked. branch: the
 *  place's, also when the lead's branch changed since. slot: 0 for the reviewer's, on <mission branch>-r. */
export const secondTree = operation({
  label: "doer.secondTree",
  depends: { host: host.required, treeFind, treeAgain, treeKey },
  run: async (d, { input: { on, m, live, request, slot, branch: br0, making, note } }: Operation.Ctx<{ on: Site; m: Mission; live: readonly PortAgent[]; request: DoerMode; slot: number; branch: string; making: boolean; note: () => void }>): Promise<{ id: string; dir: string; br: string; how: string; mode?: string }> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), { who, base: beside } = treeOf(br0), base = m.wt ? beside : "", P = on.P;
    if (base === "") throw new Die(`${key} has no worktree of its own: ${who} works on a branch beside the mission's branch (roles.md Worktrees). ${who === "the reviewer" ? "It gets no reviewer" : "Go on with one doer"}`);
    const had = await d.treeFind.run({ input: { on, m, br0, making } });
    let r = { id: "", dir: "" }, mode: string | undefined;
    if (had !== undefined && had !== "bare") {
      const id = await d.treeAgain.run({ input: { on, m, id: had.id, dir: had.dir, br: br0, live } });
      if (d.treeKey.run({ input: (await P.workspaces("all")).find((w) => w.id === id) }) !== "") return { id, dir: had.dir, br: br0, how: "there already" };
      r = had;
    } else {
      mode = await doerMode(P, "", request, (message) => { throw new Die(message); });
      note();
      try { r = await P.createWorktree({ repo: m.dir, branch: br0, base: `refs/heads/${base}`, fresh: had === undefined }); }
      catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`could not make the worktree of ${who.replace("a second", "the second")} of ${key}`); }
    }
    const head = ((await on.git(r.dir, ["symbolic-ref", "-q", "HEAD"])) ?? "").trim();
    if (head !== `refs/heads/${br0}`) throw new Die(`Paseo made ${r.dir} on ${head || "no branch"}, not ${br0}: remove it when nothing in it is needed, then start again`);
    const tagged = await P.setWorkspaceMetadata(r.id, { doerTree: { key, branch: br0 } }).then(() => P.setWorkspaceTitle(r.id, `${slot > 0 ? `d${slot}` : "r"}: ${key}`)).then(() => true, (err: unknown) => { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return false; });
    if (!tagged) throw new Die(`could not tag workspace ${r.id} of ${r.dir} as ${who.replace("a second", "the second")}'s of ${key}. Remove it when nothing in it is needed, then start again`);
    return { id: r.id, dir: r.dir, br: br0, ...(mode !== undefined ? { mode } : {}), how: `new, from ${base}` };
  },
});

/** Why a stop may not touch the worktree the ledger names for a doer: the mission's own; no workspace there; not the
 *  one the doer worked in; a mission's workspace, another agent or another workspace there. "" when it is the doer's
 *  own alone. A ledger note is free text: the workspace is what proves it. */
export const treeWhose = operation({
  label: "doer.treeWhose",
  depends: { treeUsers, treeKey },
  run: async (d, { input: { on, m, dir, br, w, doer } }: Operation.Ctx<{ on: Site; m: Mission; dir: string; br: string; w: { id: string; metadata: Record<string, unknown> } | undefined; doer: Pick<PortAgent, "id" | "workspaceId"> }>): Promise<string> => {
    if (dir === m.dir || dir === m.wt) return "(it is the mission's own worktree)";
    if (w === undefined || d.treeKey.run({ input: w }) !== `${m.p}/${m.s} on ${br}`) return `(no workspace of ${treeOf(br).who} of the mission holds it)`;
    if (doer.workspaceId !== w.id) return "(the doer did not work in its workspace)";
    const u = await d.treeUsers.run({ input: { on, dir, skip: { agent: doer.id, ws: w.id } } });
    if (u.tag !== "") return `(it is the workspace of ${u.tag})`;
    if (u.agent !== undefined) return `(agent ${u.agent.id.slice(0, 7)} works there)`;
    return u.ws !== "" ? `(workspace ${u.ws} is there too)` : "";
  },
});

/** Why a second doer's worktree stays after it stops, and what then: its HEAD off its branch; changes not committed
 *  (untracked ones too); .env files, which git ignores and so keeps no copy of; commits merged into neither the
 *  mission's branch nor origin/main. "" when it holds nothing of its own. */
export const treeKeep = operation({
  label: "doer.treeKeep",
  depends: { ownCommits },
  run: async (d, { input: { on, m, dir, br, tip } }: Operation.Ctx<{ on: Site; m: Mission; dir: string; br: string; tip: string }>): Promise<string> => {
    const head = ((await on.git(dir, ["symbolic-ref", "-q", "HEAD"])) ?? "").trim(), st = await on.git(dir, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
    const env = await on.git(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"]), n = (st ?? "").split("\n").filter((l) => l !== "").length, { next } = treeOf(br);
    if (head !== `refs/heads/${br}`) return `(its HEAD is not on ${br}): save its commits on a branch, put it back on ${br}, then ${next} goes on there`;
    if (st === null || env === null) return "(git cannot read its status)";
    if (n > 0) return `(${n} uncommitted ${n === 1 ? "change" : "changes"}): ${next} goes on there`;
    if (env.trim() !== "") return `(it holds .env files, which git does not keep): ${next} goes on there`;
    // a reviewer stands on another's commits: only its own would be lost
    if (br === reviewerBranch(m.br ?? "") && await d.ownCommits.run({ input: { on, dir, rev: tip, br } }) === 0) return "";
    for (const b of [m.br ? `refs/heads/${m.br}` : "", "refs/remotes/origin/main"]) if (tip !== "" && b !== "" && (await on.git(dir, ["merge-base", "--is-ancestor", tip, b])) !== null) return "";
    return `(its branch is not merged into ${m.br ? `${m.br} or ` : ""}origin/main): merge it, or ${next} goes on there`;
  },
});

/** After a stop: the stopped doer's worktree, when it had one of its own, goes when it holds nothing of its own and
 *  nothing else uses it (its workspace archived, git removes the folder and the branch); else it stays, and the lead
 *  hears why. A folder gone already: the ledger says so; its branch is left as it is. */
export const treeEnd = operation({
  label: "doer.treeEnd",
  depends: { host: host.required, text, lfile, readLedger, doerTrees, treeWhose, treeKeep, ownCommits, append, actor },
  run: async (d, { input: { on, m, doer }, clock }: Operation.Ctx<{ on: Site; m: Mission; doer: Pick<PortAgent, "id" | "workspaceId"> }>): Promise<void> => {
    const h = d.host.get(), f = d.lfile.run({ input: m }), hit = [...d.doerTrees.run({ input: d.readLedger.run({ input: f }) })].find(([, x]) => x.id === doer.id);
    if (hit === undefined) return;
    const [dir, { br }] = hit, gone = (): void => d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `doer worktree gone: ${dir}` } } });
    const there = async (): Promise<boolean> => (await on.dirs([dir]))[0] != null;
    if (!await there()) { gone(); return h.say(`${treeOf(br).hand} worktree gone already: ${dir} (its branch ${br} is left as it is)`); }
    // a reviewer may have put it on a commit without its branch: back on it, when that loses no commit
    if (br === reviewerBranch(m.br ?? "") && (await on.git(dir, ["symbolic-ref", "-q", "HEAD"])) === null && await d.ownCommits.run({ input: { on, dir, rev: br, br, head: true } }) === 0) await on.git(dir, ["switch", "-q", "-C", br]);
    // one commit for the merge check and for the delete: a commit after it moves the branch, and update-ref then leaves it
    const tip = ((await on.git(dir, ["rev-parse", "--verify", "HEAD"])) ?? "").trim(), P = on.P, w = (await on.spaces()).find((y) => y.w.dir === dir && y.at === "here")?.w;
    const keep = await d.treeWhose.run({ input: { on, m, dir, br, w, doer } }) || await d.treeKeep.run({ input: { on, m, dir, br, tip } });
    if (keep !== "" || w === undefined) return h.say(`${treeOf(br).hand} worktree kept: ${dir} on ${br} ${keep}`);
    // the branch goes only while it still points at that commit (git branch -d would ask the mission's HEAD, and refuse
    // a branch merged only into origin/main)
    // Paseo's archive removes the folder of a worktree it made; a refusal keeps it. Then git removes what is left (never by force)
    const archived = await P.archiveWorkspace(w.id).then(() => true, (err: unknown) => { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return false; });
    if (!archived) return h.say(`${treeOf(br).hand} worktree kept: ${dir} on ${br} (Paseo did not archive its workspace)`);
    if (await there() && (await on.git(m.dir, ["worktree", "remove", dir])) === null) return h.say(`${treeOf(br).hand} worktree kept: ${dir} on ${br} (git cannot remove it: git worktree remove ${dir} says why)`);
    gone();
    const del = tip !== "" && (await on.git(m.dir, ["update-ref", "-d", `refs/heads/${br}`, tip])) !== null;
    h.say(`${treeOf(br).hand} worktree removed: ${dir}${del ? ` and its branch ${br}` : ""}`);
  },
});

/** A mission whose lead runs on another host: that host (its serverId and name) and the lead's agent id. */
export interface Far { serverId: string; name: string; lead: string }
/** The line for a far mission whose host, its lead or its workspace there this command cannot read. */
export const farGone = operation({
  label: "doer.farGone",
  run: (_, { input: { key, name } }: Operation.Ctx<{ key: string; name: string }>): string =>
    `host ${name} does not list a workspace of ${key}: it is offline, or its lead was not started there (mission start ${key} --host ${name})`,
});

/** The places of a mission's doers, or its reviewer's (shared/crew.ts); a file that does not read stops the command. */
export const crewOf = operation({
  label: "doer.crew",
  depends: { cfg, host: host.required },
  run: (d, { input: m }: Operation.Ctx<{ p: string; s: string; hand?: Hand }>): CrewBook => crewBook(d.host.get().launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }, m.hand),
});

/** A far mission's lead there with its workspace, the one hostStart made and tagged (src/mission/lead-cmds.ts hostStart):
 *  never one made here, nor another tagged one. */
export const farPlace = operation({
  label: "doer.farPlace",
  depends: { farGone },
  run: async (d, { input: { key, far, P, A } }: Operation.Ctx<{ key: string; far: Far; P: PaseoPort; A: readonly PortAgent[] }>): Promise<{ lead: PortAgent; id: string; dir: string }> => {
    const lead = A.find((a) => a.id === far.lead), W = lead === undefined ? [] : await P.workspaces("all").catch(() => []);
    const w = W.find((y) => y.id === lead?.workspaceId && y.metadata[ON_HOST] === key && y.metadata[HOST_KEY] === far.serverId);
    if (lead === undefined || w === undefined) throw new Die(d.farGone.run({ input: { key, name: far.name } }));
    return { lead, id: w.id, dir: w.dir };
  },
});

/** The checkout of a far mission, as split gives it at home: the lead's folder there, its branch, and whether it is a
 *  worktree of its own (a main checkout is not: its git folder is the clone's). */
export const farMission = operation({
  label: "doer.farMission",
  run: async (_, { input: { on, m, dir } }: Operation.Ctx<{ on: Site; m: Mission; dir: string }>): Promise<Mission> => {
    const br = ((await on.git(dir, ["symbolic-ref", "-q", "--short", "HEAD"])) ?? "").trim();
    const [own = "", clone = ""] = ((await on.git(dir, ["rev-parse", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"])) ?? "").trim().split("\n");
    return { ...m, dir, br, wt: own !== "" && clone !== "" && own !== clone ? dir : "" };
  },
});

/** What the ledger hears of a doer that came: the worktree it has, its decided: line. again: a start after a cut one says only
 *  what that one had not said yet. */
export const doerCame = operation({
  label: "doer.came",
  depends: { host: host.required, text, lfile, readLedger, append, actor, decided },
  run: (d, { input: { m, id, dir, br, extra, label, what, why, again, hand, verb = "start" }, clock }: Operation.Ctx<{ m: Mission; hand: Hand; again: boolean; verb?: "start" | "adopt"; id: string; dir: string; br: string; extra: string; label: string; what: string; why: string }>): void => {
    const f = d.lfile.run({ input: m }), had = d.readLedger.run({ input: f }), says = (x: string): boolean => again && had.some((l) => typeof l.text === "string" && l.text.startsWith(x)), tree = `doer worktree: ${dir} on ${br} for ${id}`;
    if (dir !== "" && !says(tree)) d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: tree } } });
    if (!says(`decided: ${hand} ${id} ${verb}: `)) d.decided.run({ input: { m, slotReason: extra, said: `${hand} ${id} ${verb}: ${what}${extra ? `; ${label}: ${extra}` : ""}: ${why}` } });
  },
});

/** A doer that is there, though the ledger's last word is that its start made none: the line of its start once more, as it was. */
export const cameAgain = operation({
  label: "doer.cameAgain",
  depends: { lfile, readLedger, decided },
  run: (d, { input: { m, hand, id, extra } }: Operation.Ctx<{ m: Mission; hand: Hand; id: string; extra: string }>): void => {
    const anew = cameAfterAll(d.readLedger.run({ input: d.lfile.run({ input: m }) }), hand, id);
    if (anew !== "") d.decided.run({ input: { m, slotReason: extra, said: anew.replace("decided: ", "") } });
  },
});

/** The ledger names the worktree of a place that comes free, so a stop looks at it and a next doer may take it. A line that names
 *  that folder stays as it is; came: this doer worked there, so one of an earlier doer gives way. */
export const treeNamed = operation({
  label: "doer.treeNamed",
  depends: { text, lfile, readLedger, doerTrees, append, actor },
  run: (d, { input: { m, p, came }, clock }: Operation.Ctx<{ m: Mission; p: Place; came: boolean }>): void => {
    const f = d.lfile.run({ input: m }), had = d.doerTrees.run({ input: d.readLedger.run({ input: f }) }).get(p.dir);
    if (p.dir === "" || (had !== undefined && !(came && had.br === p.branch && had.id !== p.agentId))) return;
    d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `doer worktree: ${p.dir} on ${p.branch} for ${p.agentId}` } } });
  },
});

/** On a provider for doers only the ledger has the line of a start before Paseo is asked for the doer. No doer came of it: the ledger says so. */
export const noneCame = operation({
  label: "doer.noneCame",
  depends: { lfile, readLedger, decided },
  run: (d, { input: { m, hand, p, made } }: Operation.Ctx<{ m: Mission; hand: Hand; p: Place; made?: boolean }>): void => {
    // one that was live did come, and so did one that Paseo says it made
    if (p.runs === undefined || p.state === "live" || made) return;
    const lines = d.readLedger.run({ input: d.lfile.run({ input: m }) }), said = (verb: string): boolean => lines.some((l) => typeof l.text === "string" && l.text.startsWith(`decided: ${hand} ${p.agentId} ${verb}: `));
    if (said("start") && !said("stop")) d.decided.run({ input: { m, said: `${hand} ${p.agentId} stop: ${NONE_CAME(hand)}` } });
  },
});

/** A place given back with its worktree there. */
export const placeBack = operation({
  label: "doer.placeBack",
  depends: { crewOf, treeNamed, noneCame },
  run: (d, { input }: Operation.Ctx<{ m: Mission; hand: Hand; p: Place; came?: boolean; made?: boolean }>): void => {
    d.treeNamed.run({ input: { ...input, came: input.came === true } });
    d.noneCame.run({ input });
    d.crewOf.run({ input: { ...input.m, hand: input.hand } }).leave(input.p.request);
  },
});

/** What a start or an adopt finds, under the mission's lock: the live doers (hand: or the reviewer), the places set right by what their daemon
 *  lists, and the doers that came though the start that made them did not say so (the ledger names them now). It refuses while
 *  the places are not known, and while the human's first doer is on its way. verb: what the caller does. */
export const placesNow = operation({
  label: "doer.placesNow",
  depends: { cfg, host: host.required, paseo: paseo.required, text, liveDoers, pageText, readLedger, doerTrees, lfile, farGone, hostNote, first, crewOf, doerCame, cameAgain, treeNamed, noneCame },
  run: async (d, { input: { m, hand, far, port, why, verb } }: Operation.Ctx<{ m: Mission; hand: Hand; far: Far | null; port?: PaseoPort; why: string; verb: "start" | "adopt" }>) => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), again = `Run the same ${verb} again`;
    // the first doer the human asked for with the mission is the controller's to start, never a second launcher's
    const held = d.first.run({ input: m }).hold(await h.controllerVersion?.());
    if (held !== "") throw new Die(held);
    // The port was selected before this lock. Check its binding again after waiting
    // and just before dispatch, since retire can withdraw a token during daemon reads.
    // An authenticated remote caller supplies far directly, even though cmdDoer's fl is null.
    const checkRegistration = (): void => {
      if (!h.farLeadOf) return;
      const current = h.farLeadOf(key), binding = current ?? far;
      if (binding && (current?.serverId !== far?.serverId || current?.agentId !== far?.lead))
        throw new Die(d.farGone.run({ input: { key, name: binding.name } }));
    };
    checkRegistration();
    if (!far) {
      // Revocation precedes archive. Only a later host: here clears a far placement.
      const name = d.hostNote.run({ input: m }).name;
      if (name) throw new Die(strayNote(key, name));
    }
    // a far mission: its host's own port (port), so a read that fails there stops the start, never an empty list
    const P = port ?? await d.paseo.get().open(), gone = (name: string): Die => new Die(d.farGone.run({ input: { key, name } }));
    const list = async (): Promise<PortAgent[]> => { try { return await P.agents("all"); } catch (err) { throw far === null ? err : gone(far.name); } };
    let A = await list();
    let lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    const page = d.pageText.run({ input: m });
    const book = d.crewOf.run({ input: { ...m, hand } }), at = far?.serverId ?? "";
    // who has a place: also one whose adopt was cut after its place was written, before Paseo had its tag or its labels
    const doers = (): PortAgent[] => [...holders(A, key, pageIds(page)), ...cutAdopts(A, book.look())];
    const listed = (): PortAgent[] => {
      if (hand === "reviewer") return [...reviewersIn(A, key), ...cutAdopts(A, book.look())];
      const own = d.liveDoers.run({ input: { A, m } }).filter((a) => placedDoer(a, key, pageIds(page))), places = book.look();
      return [...own, ...doers().filter((a) => typeof places !== "string" && holds(places, a.id)?.how === "adopt" && !own.some((x) => x.id === a.id))];
    };
    if (hand === "doer" && remoteSlots(h.read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key).some(({id}) => !listed().some(a => a.id === id))) throw new Die("remote doer roster unavailable");
    // what an earlier start left: its place, and a doer that came though that start did not say so
    const leads = far ? [far.lead] : leadsIn(A, key);
    const theirs = (): PortAgent[] => (hand === "reviewer" ? reviewersBy(listed(), lines) : doers()), lost = mend(book, at, theirs(), d.doerTrees.run({ input: lines }), leads);
    if (lost !== "") throw new Die(`${lost}. Nothing was ${verb}ed. Look first: mission status ${key}. Then run the same ${verb} again`);
    const noWord = new Set<string>();
    const left = await settle(book, at, theirs(), async (p) => P.creation?.(p.request, p.workspaceId).then((c) => { if (c?.phase === "failed" && c.outcomeUnknown) noWord.add(p.agentId); return c; }).catch((e: unknown) => { throw new Die(`Paseo did not say what became of ${hand} ${p.agentId.slice(0, 7)} of ${key} (${e instanceof Error ? e.message : String(e)}): its place is kept. ${again}`); }), async () => { A = await list(); return theirs(); }, leads, (p, came) => { if (came) d.cameAgain.run({ input: { m, hand, id: p.agentId, extra: p.reason } }); else d.noneCame.run({ input: { m, hand, p } }); });
    // Paseo ended that creation without saying whether it made an agent: waiting does not help, the stop by its id does
    const id = left.open?.agentId.slice(0, 7);
    if (left.busy && noWord.has(left.open?.agentId ?? "")) throw new Die(`the start of ${hand} ${id} of ${key} failed, and Paseo does not know whether an agent was made: its place is kept, and no second one is started. Free it with mission doer stop ${key} --id ${id}, then run the same ${verb} again`);
    if (left.busy) throw new Die(`${hand} ${id} of ${key} is starting now. ${again} in a minute${verb === "start" ? ": it makes no second one" : ""}`);
    for (const p of left.gone) d.treeNamed.run({ input: { m, p, came: false } });
    if (left.gone.length > 0) lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    const came: { x: PortAgent; p: Place; i: number; label: string; said: string }[] = [], all = listed();
    for (const p of left.came) {
      const x = all.find((a) => a.id === p.agentId), i = all.findIndex((a) => a.id === p.agentId);
      if (x === undefined) continue;
      const said = modelSays(p.runs ? { ...x, provider: p.runs, mode: NO_MODE } : x), label = i > 0 ? ORDINALS[i - 1] ?? "" : "";
      d.doerCame.run({ input: { m, hand, again: true, id: x.id, dir: p.dir, br: p.branch, extra: p.reason, label, what: said, why } });
      came.push({ x, p, i, label, said });
    }
    return { P, A, all, lines, page, book, at, leads, came, open: left.open, checkRegistration, theirs };
  },
});

/** What the mission's own records say of its places now, as the controller reads them (server/crew-see.ts). */
export const heldNow = operation({
  label: "doer.heldNow",
  depends: { cfg, host: host.required, crewOf, first, pageText },
  run: (d, { input: { m, A, far } }: Operation.Ctx<{ m: Mission; A: readonly PortAgent[]; far: Far | null }>): Held => {
    const key = `${m.p}/${m.s}`, places = d.crewOf.run({ input: m }).look(), making = (d.first.run({ input: m }).read()?.attempts ?? []).filter((a) => a.end === null).map((a) => a.agentId);
    const granted = remoteSlots(d.host.get().read(d.cfg.ledgerDir + "/.doer-tokens.json", true), key).map((x) => x.id);
    return { places: typeof places === "string" ? null : places, reviewer: reviewerPlace(d.crewOf.run({ input: { ...m, hand: "reviewer" } }).look(), A, key), named: pageIds(d.pageText.run({ input: m })), also: [...granted, ...making], leads: [...leadsIn(A, key), ...(far ? [far.lead] : [])] };
  },
});

/** The words of an adopt or a close: the agent by its id and the reason, as each is a decided: note. */
export const strayAsked = operation({
  label: "doer.strayAsked",
  run: (_, { input: { key, verb, id, why } }: Operation.Ctx<{ key: string; verb: "adopt" | "close"; id: string; why: string }>): void => {
    if (id === "") throw new Die(`name the agent: mission doer ${verb} ${key} "<why>" --id <id>. mission status ${key} shows each one that has no place`);
    if ((why.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) throw new Die(`give the reason: mission doer ${verb} ${key} "<why>" --id ${id}`);
  },
});

/** Two agents work on the same files: the same workspace, or folders in one git checkout, or the same folder. */
export const sharesTree = operation({
  label: "doer.sharesTree",
  run: async (_, { input: { on, x, others } }: Operation.Ctx<{ on: Site; x: PortAgent; others: readonly PortAgent[] }>): Promise<PortAgent | undefined> => {
    const near = others.find((a) => (a.workspaceId !== null && a.workspaceId === x.workspaceId) || a.cwd === x.cwd);
    if (near !== undefined || others.length === 0) return near;
    const real = await on.dirs([x, ...others].map((a) => a.cwd));
    const top = async (dir: string | null): Promise<string> => (dir === null ? "" : ((await on.git(dir, ["rev-parse", "--show-toplevel"])) ?? "").trim() || dir), mine = await top(real[0] ?? null);
    for (const [i, a] of others.entries()) if (mine !== "" && await top(real[i + 1] ?? null) === mine) return a;
    return undefined;
  },
});

/** doer adopt: a place for an agent that works for the mission without one. It keeps its session, its folder and its work; it is
 *  told nothing. The place is written first, then the tag and the labels of a doer: an adopt that was cut goes on when it is
 *  run again. */
export const doerAdopt = operation({
  label: "doer.adopt",
  depends: { caller, cfg, host: host.required, text, strayAsked, placesNow, liveDoers, heldNow, lock, farPlace, doerCame, meta, siteHere, siteOn, sharesTree, keyOf },
  run: async (d, { input: { m, f, why, far, port }, clock }: Operation.Ctx<{ m: Mission; f: Record<string, string>; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), given = f.id ?? "", now = clock.currentTimeMillis();
    d.strayAsked.run({ input: { key, verb: "adopt", id: given, why } });
    const hand: Hand = f.reviewer !== undefined ? "reviewer" : "doer";
    const free = await d.lock.run({ input: m });
    let on: Site | undefined;
    try {
      const { P, A, all, lines, page, book, at, leads, open, checkRegistration, theirs } = await d.placesNow.run({ input: { m, hand, far, why, verb: "adopt", ...(port !== undefined ? { port } : {}) } });
      const seen = seenBook(h.launchStore, d.cfg.ledgerDir, m), known = (seen.read()?.strays ?? []).map((s) => s.id), hit = A.filter((a) => a.id.startsWith(given)), x = hit[0];
      const away = `runs on another host than the lead of ${key}. A ${hand} runs where its lead runs: let it end its work, close it (mission doer close ${key} "<why>" --id ${given}), and start a ${hand}`;
      if (hit.length > 1) throw new Die(`${hit.length} agents have an id that starts with ${given}: give more of it`);
      if (x === undefined) throw new Die(known.some((i) => i.startsWith(given)) ? `${given} ${away}` : `Paseo lists no agent ${given}`);
      const id = x.id.slice(0, 7);
      if (!far && P.localAgent && !await P.localAgent(x.id)) throw new Die(`${id} ${away}`);
      const closed = x.provider !== undefined && d.cfg.doerOnly?.[x.provider] !== undefined && bornAs(x).runs !== x.provider;
      if (closed) throw new Die(doerOnlyRefusal({ models: [], effort: "" }, { provider: x.provider ?? "", hand, named: false }));
      const born = bornElsewhere(x, key);
      if (born !== "") throw new Die(`${id} is of ${born} by its birth, whatever its labels say: only that mission may take or end it`);
      const is = judged(A, key, d.heldNow.run({ input: { m, A, far } }), x.id, known), had = holds(book.read(), x.id);
      if (is === "chat") throw new Die(`${id} is a chat for the human, or one that it started: it does no work of ${key}, so it gets no place`);
      if (is === "other") throw new Die(`${id} does not work for ${key}: not by its labels, and not by the agents that made it`);
      if ((is === "doer" || is === "reviewer") && (is !== hand || had?.how !== "adopt")) throw new Die(`${id} is ${is === "doer" ? "a doer" : "the reviewer"} of ${key} already`);
      const others = all.filter((a) => a.id !== x.id), place = asked(f), extra = had?.reason ?? place?.why ?? "";
      let p = had;
      if (p === undefined) {
        const refusal = hand === "reviewer" ? reviewerRefusal(key, others, book.read()) : startRefusal(key, others, f, priorReasons(others, page, lines), id);
        if (refusal !== "") throw new Die(refusal);
        if (open) throw new Die(`an earlier start of ${hand === "doer" ? "a doer" : "the reviewer"} of ${key} is not finished (${open.agentId.slice(0, 7)}${open.branch ? `, on ${open.branch}` : ""}): run that start again, or give its place back: mission doer stop ${key} --id ${open.agentId.slice(0, 7)}`);
        const cap = d.cfg.doerModes ?? DOER_MODES;
        if (!cap.includes(x.mode ?? "")) throw new Die(`${id} runs in ${x.mode ? `mode ${x.mode}, above` : "a mode that Paseo does not say, so not known to be inside"} the doer cap (${cap.join(", ")}): set it to one of these in Paseo first, or close it`);
        const there = far === null ? undefined : await d.farPlace.run({ input: { key, far, P, A } });
        on = there && far ? d.siteOn.run({ input: { P, serverId: far.serverId, name: far.name, cwd: there.dir, workspaceId: there.id } }) : await d.siteHere.run({ input: { P } });
        // a reviewer's folder is nobody else's, the lead's too: what is changed there would be its own
        const near = [...others, ...(hand === "doer" ? reviewersIn(A, key) : [...d.liveDoers.run({ input: { A, m } }), ...A.filter((a) => leads.includes(a.id))])];
        const same = await d.sharesTree.run({ input: { on, x, others: near } });
        const whose = same === undefined ? "" : leads.includes(same.id) ? "the lead" : hand === "reviewer" || others.some((a) => a.id === same.id) ? "doer" : "the reviewer";
        if (same !== undefined) throw new Die(`${id} works in the same folder as ${whose} ${same.id.slice(0, 7)} (${x.cwd}): ${hand === "doer" ? "each doer" : "the reviewer"} needs one of its own. ${whose === "the lead" ? `Close ${id}` : `Stop one of the two, or close ${id}`} and start a ${hand}`);
        // an account change moves an agent in its workspace; one it shares with another mission is that mission's
        if (x.workspaceId === null) throw new Die(`${id} has no workspace in Paseo, so its account could not be changed. Close ${id} and start a ${hand}`);
        const space = (await P.workspaces("all")).find((w) => w.id === x.workspaceId)?.metadata;
        const its = [d.keyOf.run({ input: space?.mission }), d.text.get(d.text.get(space, "doerTree"), "key"), d.text.get(space, ON_HOST)].find((k) => typeof k === "string" && k !== "" && k !== key);
        if (its !== undefined) throw new Die(`${id} works in a workspace of ${d.text.S(its)}: ${hand === "doer" ? "a doer" : "the reviewer"} of ${key} works in one of its own. Close ${id} and start a ${hand}`);
        checkRegistration();
        // after each doer there is: the places are in the order the doers came
        const last = Math.max(now, ...others.map((a) => (Date.parse(doerSince(a)) || 0) + 1));
        p = { request: crypto.randomUUID(), agentId: x.id, state: "live", serverId: at, workspaceId: x.workspaceId ?? "", dir: "", branch: "", reason: extra, how: "adopt", by: d.caller.agentId, at: new Date(last).toISOString() };
        const places = base(book.look(), at, theirs()), next = take(places, p, hand === "doer" ? MAX_DOERS : 1);
        if (next === places) throw new Die(`${key} has no free place for a ${hand}`);
        book.save(next);
      }
      const labels: Record<string, string> = { project: m.p, mission: m.s, role: hand, ...(far !== null ? { [PARENT]: far.lead } : {}) };
      const { ok } = await d.meta.run({ input: { kind: "tagAgent", id: x.id, metadata: { mission: { key, project: m.p, slug: m.s, role: hand, by: p.by, workspace: x.workspaceId ?? "", since: p.at, ...PLACED } }, port: P } });
      if (!ok || !await P.updateAgent(x.id, { labels }).then(() => true, (e: unknown) => { h.err(`mission: ${e instanceof Error ? e.message : String(e)}\n`); return false; })) throw new Die(`Paseo did not take the tag and labels of ${id} as ${hand === "doer" ? "a doer" : "the reviewer"} of ${key}: its place is kept. Run the same adopt again`);
      seen.out(x.id);
      const before = others.filter((a) => (Date.parse(doerSince(a)) || 0) < Date.parse(p.at)), what = modelSays(x), label = before.length > 0 ? ORDINALS[before.length - 1] ?? "" : "";
      d.doerCame.run({ input: { m, hand, again: true, verb: "adopt", id: x.id, dir: "", br: "", extra, label, what, why } });
      h.say(`${hand} ${x.id} of ${key}: ${what} (adopted: it keeps its session, its work and its folder ${x.cwd})`);
      if (hand === "doer") h.say(doerLine(before, x.id, p.at.slice(0, 10), extra, page, lines));
      h.say(hand === "doer" ? "Mission told it nothing: give it its leg and the doer rules yourself." : `Mission told it nothing: give it the leg, the commit and its rules yourself. It gives its verdict with the mission tool mission_verdict, or on a linked host with ${VERDICT_USE}`);
      h.say(hearSays(hand, x.id));
    } finally { await free().finally(() => on?.close()); }
  },
});

/** doer close: the end of an agent that works for the mission without a place: its turn ends and it is archived. It touches no file
 *  and no worktree. On a host that does not answer, the controller does it when that host is back (server/crew-see.ts). */
export const strayClose = operation({
  label: "doer.close",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, text, strayAsked, heldNow, liveDoers, lock, lfile, readLedger, decided },
  run: async (d, { input: { m, id: given, why, far }, clock }: Operation.Ctx<{ m: Mission; id: string; why: string; far: Far | null }>): Promise<void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get();
    d.strayAsked.run({ input: { key, verb: "close", id: given, why } });
    const free = await d.lock.run({ input: m });
    try {
      const P = await d.paseo.get().open(), A = await P.agents("all"), seen = seenBook(h.launchStore, d.cfg.ledgerDir, m), was = seen.read(), known = was?.strays ?? [];
      const ids = [...new Set([...A, ...known].map((a) => a.id))].filter((i) => i.startsWith(given)), full = ids[0];
      if (ids.length > 1) throw new Die(`${ids.length} agents have an id that starts with ${given}: give more of it`);
      if (full === undefined) throw new Die(`Paseo lists no agent ${given}`);
      const id = full.slice(0, 7), s = known.find((y) => y.id === full), at = s?.host ?? "";
      let on: PaseoPort | undefined = P, x = A.find((a) => a.id === full);
      if (x === undefined && at !== "") {
        on = await P.host?.(at).catch(() => undefined);
        const rows = await on?.agents("all").catch(() => undefined);
        if (rows === undefined) on = undefined;
        x = rows?.find((a) => a.id === full);
      }
      // the ledger reads before Paseo changes: one it cannot read stops here
      const said = `agent ${full} close: `, told = d.readLedger.run({ input: d.lfile.run({ input: m }) }).some((l) => typeof l.text === "string" && l.text.startsWith(`decided: ${said}`));
      if (x !== undefined && on !== undefined) {
        const all = [...A.filter((a) => a.id !== full), x], held = d.heldNow.run({ input: { m, A, far } }), is = judged(all, key, held, full, known.map((y) => y.id)), labelled = d.liveDoers.run({ input: { A: [x], m } }).length > 0, born = bornElsewhere(x, key);
        if (born !== "") throw new Die(`${id} is of ${born} by its birth, whatever its labels say: only that mission may take or end it`);
        if (is === "doer" && !labelled && holds(held.places ?? [], full)?.how === "adopt") throw new Die(cutAdopt(key, id));
        if (is === "doer") throw new Die(`${id} is a doer of ${key}: mission doer stop ${key} --id ${id}`);
        if (is === "reviewer" && reviewersIn([x], key).length === 0 && holds(held.reviewer, full)?.how === "adopt") throw new Die(cutAdopt(key, id, "reviewer"));
        if (is === "reviewer") throw new Die(`${id} is the reviewer of ${key}: mission doer stop ${key} --id ${id}`);
        // where a stop finds it, the stop does it: that one knows its legs and streams. A stop reads the lead's own host, no other
        const found = async (): Promise<boolean> => {
          if (far === null) return !P.localAgent || await P.localAgent(full);
          const rows = await P.host?.(far.serverId).then((y) => y.agents("all")).catch(() => undefined);
          // no list is not "not there": a close would leave out what a stop does
          if (rows === undefined) throw new Die(`${id} is labelled as a doer of ${key}, and the lead's host ${far.name} does not answer, so a stop may be the one to end it. Nothing is changed: run it again when that host answers`);
          return rows.some((a) => a.id === full);
        };
        if (is === "stray" && labelled && on === P && await found()) throw new Die(`${id} is labelled as a doer of ${key}: mission doer stop ${key} "<why>" --id ${id} also ends its streams`);
        if (is === "chat") throw new Die(`${id} is a chat for the human, or one that it started: the human closes it in Paseo`);
        if (is === "other") throw new Die(`${id} does not work for ${key}: not by its labels, and not by the agents that made it`);
        if (x.status !== "closed") {
          const there = on;
          if (there.cancelAgent === undefined) throw new Die("this link to Paseo cannot end an agent's turn");
          // at rest and not loaded: no turn to end, and the archive takes it (as agentEnd does for a stop)
          await there.cancelAgent(full).catch(async (e: unknown) => {
            const row = noAgent(e) ? (await there.agents("all")).find((a) => a.id === full) : undefined;
            if (row === undefined || !REST.includes(row.status)) throw new PaseoFail(e);
          });
        }
        await on.archiveAgent(full).catch((e: unknown) => { throw new PaseoFail(e); });
        await on.updateAgent(full, { labels: { role: "retired" } }).catch(() => undefined);
      }
      if (on === undefined && was && s) seen.save({ ...was, strays: known.map((y) => (y.id === full ? { ...y, end: { by: d.caller.agentId, why, at: d.text.iso(clock.currentTimeMillis()) } } : y)) });
      else seen.out(full);
      if (!told) d.decided.run({ input: { m, said: said + why } });
      if (on === undefined) h.say(`agent ${full} of ${key}: its host ${was?.hosts[at] ?? at} does not answer. The controller closes it when that host is back`);
      else h.say(x === undefined ? `agent ${full} of ${key} had ended already` : `agent ${full} of ${key} closed: its turn ended, archived. Its files stay as they are: ${x.cwd}`);
    } finally { await free(); }
  },
});

/** The model of a new reviewer: the config's. It never changes kind: on a far host it goes to the lead's account there when that
 *  one is of its kind, else to its own login there or another of that kind, else no reviewer starts. home: this machine's port; P and workspace: the far ones. */
export const reviewerModel = operation({
  label: "doer.reviewerModel",
  run: async (_, { input: { home, P, model, lead, workspace = "" } }: Operation.Ctx<{ home: PaseoPort; P: PaseoPort; model: string; lead?: PortAgent; workspace?: string }>): Promise<string> => {
    if (!lead?.provider || model === "") return model;
    // a daemon that cannot be named fails the start: this machine's list says nothing of the far host's
    const there = await P.workspacePort?.(workspace) ?? P;
    // what this machine's config means by the login, and what the far host's logins are built on
    const own = await home.providerBases?.().catch(() => undefined), far = await there.providerBases?.().catch(() => undefined);
    const [account = "", ...name] = model.split("/"), kind = rootOf(account, own), have = await there.providers?.().catch(() => null);
    const takes = (id: string): boolean => (!have || have.includes(id)) && rootOf(id, far) === kind;
    // none: its own login stays, and the gate says why it does not start there (shared/start-gate.ts)
    const login = [lead.provider, account, ...have ?? []].find(takes) ?? account;
    return `${login}/${name.join("/")}`;
  },
});

/** doer start: a doer for the mission; a second only with --second "<why>". On a far mission: on that host, labelled as a
 *  child of the far lead (the far shim's childOf), on the far lead's provider; the first in the lead's workspace, each other
 *  one in a worktree of its own there. --reviewer: the reviewer instead, one at most, on the config's model. */
export const doerTry = operation({
  label: "doer.try",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, text, placesNow, startSays, ws, meta, secondTree, doerTrees, farPlace, farMission, doerCame, cameAgain, placeBack, siteHere, siteOn, modelOuts, wsFind, reviewerModel, rolePick },
  run: async (d, { input: { m, brief, f, why, far, port, second }, clock }: Operation.Ctx<{ m: Mission; brief: string; f: Record<string, string>; why: string; far: Far | null; port?: PaseoPort; second?: boolean }>): Promise<"cold" | void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), day = (ms: number): string => d.text.iso(ms).slice(0, 10), now = clock.currentTimeMillis();
    const hand: Hand = f.reviewer !== undefined ? "reviewer" : "doer", reads = hand === "reviewer";
    let on: Site | undefined;
    try {
    const { P, A, all, lines, page, book, at, came, open, checkRegistration, theirs } = await d.placesNow.run({ input: { m, hand, far, why, verb: "start", ...(port !== undefined ? { port } : {}) } });
    const place = asked(f), extra = place?.why ?? "";
    for (const { x, p, i, label, said } of came) {
      // the same start again: its doer is there
      if (i !== all.length - 1 || (place?.label ?? "") !== label) continue;
      h.say(`${hand} ${x.id} of ${key}: ${said}${p.dir !== "" ? `; its worktree: ${p.dir} on ${p.branch}` : ""} (an earlier start made it)`);
      if (!reads) h.say(doerLine(all.slice(0, i), x.id, day(now), p.reason, page, lines));
      h.say(hearSays(hand, x.id));
      return;
    }
    const live = all;
    if (reads) { const no = reviewerRefusal(key, live, book.read()); if (no !== "") throw new Die(no); }
    else d.startSays.run({ input: { key, brief, live, f, prior: priorReasons(live, page, lines) } });
    // on a far host: the account its lead runs on there (the config's doer may be an account of this machine only)
    const there = far === null ? undefined : await d.farPlace.run({ input: { key, far, P, A } }), lead = there?.lead;
    const leadsOwn = lead?.provider ? (lead.model ? `${lead.provider}/${lead.model}` : lead.provider) : "";
    const word = d.cfg.reviewer;
    const wants = !open && d.cfg.roleStarts;
    // with --model no account is picked (role-pick.ts): the daemon is not looked up for a pick, and a failed read stops nothing
    const picks = f.model === undefined, workspace = wants && picks ? there?.id ?? d.wsFind.run({ input: { W: await P.workspaces("all").catch(mustRead), m } }) : "";
    const choice = wants ? await d.rolePick.run({ input: { key, role: hand, port: P, workspace, dir: there?.dir ?? m.dir, now, given: f,
      ...(far ? { server: far.serverId, home: await d.paseo.get().open() } : {}) } }) : null;
    // with no roleStarts row nothing has asked the daemon's config yet: a silent one stops the start before it takes a place
    if (!choice?.row) {
      const its = there?.id ?? d.wsFind.run({ input: { W: await P.workspaces("all").catch(picks ? mustRead : orElse([])), m } });
      await configAnswer(its !== "" && P.workspacePort ? await P.workspacePort(its).catch(() => P) : P);
    }
    const selected = open?.selected ?? choice?.start;
    if (choice?.why) h.err("mission: " + roleSays(hand, choice.why) + "\n");
    if (reads && !selected && f.model === undefined && word === undefined) throw new Die(`the config names no model for a reviewer (${REVIEWER_WORD}): add it, or give --model <provider/model>`);
    const provider = selected?.provider ?? f.model ?? (reads ? await d.reviewerModel.run({ input: { home: await d.paseo.get().open(), P, model: word?.model ?? "", lead, workspace: there?.id } }) : leadsOwn !== "" ? leadsOwn : d.cfg.doer ?? d.cfg.lead), cap = d.cfg.doerModes ?? DOER_MODES;
    const only = d.cfg.doerOnly?.[provider.split("/")[0] ?? ""], shut = only ? doerOnlyRefusal(only, { provider, hand, named: f.model !== undefined, effort: f.effort, mode: f.mode }) : "";
    if (shut !== "") throw new Die(shut);
    if (only && far !== null) throw new Die(`${provider.split("/")[0]} starts only on this machine for now: the lead of ${key} runs on host ${far.name}`);
    // the config's own effort and mode of a doer (shared/role-defaults.ts): a reviewer has its word instead
    const own = reads || selected ? undefined : await doerWords(d.cfg, provider, f, P, far === null ? undefined : await d.paseo.get().open());
    const thinking = only?.effort ?? selected?.thinking ?? f.effort ?? own?.thinking ?? word?.effort ?? d.cfg.thinking, firstMode = selected?.mode ?? own?.firstMode ?? word?.mode ?? cap[0] ?? "auto";
    // the daemon that holds the mission's workspace, as mission start asks it (src/mission/lead-cmds.ts spawnLead): none yet, it is made at home
    const onDaemon = async (): Promise<string> => {
      if (far !== null || !P.workspaceHost) return far?.serverId ?? "home";
      try { const w = d.wsFind.run({ input: { W: await P.workspaces("all"), m } }); return w === "" ? "home" : await P.workspaceHost(w); } catch (e) { if (picks) mustRead(e); return ""; }
    };
    // a model that is at its limit on that account: it would stop at its first turn
    const onHost = await onDaemon();
    if (only && onHost !== "home") throw new Die(`${provider.split("/")[0]} starts only on this machine for now: ${key} ${onHost === "" ? "does not say where its workspace is" : `works on host ${onHost}`}`);
    // a profile of the login layer (shared/profile.ts): the doer its row assigns starts there or not at all, before a place
    // is booked or a worktree made. A reviewer never runs there
    const fresh = (): unknown => rowsNow(d.cfg, (path) => h.read(path, true));
    const assigned = reads ? "" : assignedTo(fresh() ?? d.cfg, key), layered = !reads && (assigned !== "" || isLayer(provider));
    if (reads && isLayer(provider)) throw new Die(onlyAssigned(provider.split("/")[0] ?? "", "reviewer"));
    let wsId = "", daemon = P;
    if (layered) {
      wsId = d.wsFind.run({ input: { W: await P.workspaces("all").catch(mustRead), m } });
      daemon = wsId !== "" && P.workspacePort ? await P.workspacePort(wsId).catch(() => P) : P;
    }
    const gate = reads ? undefined : await profileGate({ key, fresh, loaded: d.cfg, provider, effort: thinking, named: f.model, far: far !== null, host: onHost, on: daemon, workspace: wsId, dir: there?.dir ?? m.dir, exec: h.exec });
    if (gate && "no" in gate) throw new Die(gate.no.message);
    // asked again right before a place is booked, and right before the run call (src/mission/profile.ts)
    const stillAssigned = async (): Promise<void> => {
      const now = await gate?.still();
      if (now) throw new Die(now.message);
    };
    // after the gate: a refusal says its own words only
    for (const line of own?.said ?? []) h.err(`mission: ${line}\n`);
    // a profile's full state is the layer's to say
    const hit = open || layered ? undefined : d.modelOuts.run({ input: { host: onHost, now } }).find((l) => l.id === provider.split("/")[0] && sameModel(l.model ?? "", provider.split("/").slice(1).join("/")));
    if (hit) throw new Die(`the account ${hit.id} is at its ${hit.model} limit until ${d.text.iso(hit.until)}: no ${hand} of ${key} starts on that model there. Name another with --model <provider/model>, or start it then`);
    // a second works on a branch of its own beside the mission's: an overlap then shows as a merge conflict (roles.md Worktrees)
    const request: DoerMode = { provider, firstMode, explicit: selected?.mode ?? f.mode, cap, key };
    on = there && far ? d.siteOn.run({ input: { P, serverId: far.serverId, name: far.name, cwd: there.dir, workspaceId: there.id } }) : await d.siteHere.run({ input: { P } });
    const mm = there && (extra || reads) ? await d.farMission.run({ input: { on, m, dir: there.dir } }) : m;
    if (open && !reads && (open.branch === "") !== (extra === "")) throw new Die(`an earlier start of a doer of ${key} is not finished (${open.agentId.slice(0, 7)}${open.branch ? `, on ${open.branch}` : ""}): run that start again, or give its place back: mission doer stop ${key} --id ${open.agentId.slice(0, 7)}`);
    // the daemon may still make what was asked first: its place, and the box of its checks, stay with that provider
    const runs = only ? provider.split("/")[0] ?? "" : undefined;
    if (open?.state === "starting" && open.runs !== runs) throw new Die(`an earlier start of a ${hand} of ${key} is not finished (${open.agentId.slice(0, 7)}, on ${open.runs ?? "another provider"}): run that start again, or give its place back: mission doer stop ${key} --id ${open.agentId.slice(0, 7)}`);
    const slot = reads ? 0 : open?.branch ? Number(/-d(\d)$/.exec(open.branch)?.[1] ?? 0) : extra ? siblingSlot(live, d.doerTrees.run({ input: lines }), mm.br ?? "") : 1;
    // asked before a thing is made or written: one at home that cannot starts it as before
    if (far !== null && !(await (await P.workspacePort?.(there?.id ?? "") ?? P).startsOnce?.(there?.id) ?? true)) throw new Die(`the Paseo of host ${far.name} cannot promise to start a ${hand} only once: update it`);
    const oncely = async (w: string): Promise<boolean> => far !== null || (await (await P.workspacePort?.(w) ?? P).startsOnce?.(w) ?? false);
    // the place, on disk before a thing is made for it
    const p: Place = open ?? { request: crypto.randomUUID(), agentId: crypto.randomUUID(), state: "taken", serverId: at, workspaceId: "", dir: "", branch: reads ? reviewerBranch(mm.br ?? "") : slot > 1 ? `${mm.br ?? ""}-d${slot}` : "", reason: extra, how: "start", by: d.caller.agentId, at: d.text.iso(now), ...(selected ? { selected } : {}), ...(runs ? { runs } : {}) };
    let session: ReturnType<typeof toolSession>;
    if (!open) {
      await stillAssigned();
      const now = base(book.look(), at, theirs()), next = take(now, p, reads ? 1 : MAX_DOERS);
      if (next === now) throw new Die(`${key} has no free place for a ${hand}`);
      book.save(next);
    }
    /** nothing runs for the place: it comes free, and the ledger names the worktree it leaves */
    const back = (made = false): void => { const x = book.read().find((y) => y.request === p.request); if (x) d.placeBack.run({ input: { m, hand, p: x, made } }); };
    let tree: Awaited<ReturnType<typeof d.secondTree.run>> | undefined, w = "", mode = "", once = false;
    try {
      if (reads || slot > 1) {
        tree = await d.secondTree.run({ input: { on, m: mm, live, request, slot, branch: p.branch, making: open !== undefined && open.state !== "taken", note: () => { if (open?.state !== "starting") book.change(p.request, { state: "making" }); } } });
        // a request that may have reached the daemon keeps its state
        book.change(p.request, { workspaceId: tree.id, dir: tree.dir, ...(open?.state === "starting" ? {} : { state: "placed" as const }) });
      }
      w = tree?.id ?? there?.id ?? await d.ws.run({ input: m });
      if (live.some(a => a.workspaceId === w)) throw new Die(`a ${hand} already works in workspace ${w}`);
      const home = !far && !only ? ownHome(d.cfg, x => h.exists(x)) : "";
      // The earlier model-limit lookup may have failed or looked at the lead's
      // workspace. Bind only after the actual launch workspace is known.
      if (home && P.workspaceHost && await P.workspaceHost(w).catch(() => null) !== "home")
        throw new Die(`cannot confirm the home daemon for the ${hand} of ${key} in workspace ${w}: no agent started`);
      const baseProvider = home || far ? rootOf(provider, await P.providerBases?.().catch(() => undefined)) : "";
      session = baseProvider === "pi" || only ? undefined : far ? hostChildSession(p.agentId, hand) : toolSession(d.cfg, home, p.agentId, hand);
      if (home && !session && baseProvider !== "pi" && d.cfg.selfWhy !== "remote") throw new Die(`cannot name the ${hand}'s Mission MCP server: set the config word self to the installed command`);
      // a daemon that makes an agent once for a key gets the id and the key. Under an id of its own the guard of a doer would not find it
      once = await oncely(w);
      if (layered && !once) throw new Die(`the Paseo of this machine cannot promise to start a ${hand} only once: update it`);
      mode = only ? "" : tree?.mode ?? await doerMode(P, w, request, (message) => { throw new Die(message); });
      if (session && !once) throw new Die(`the ${hand} needs a daemon that accepts its agent id at start`);
      if (only) {
        const dir = tree?.dir ?? there?.dir ?? (await P.workspaces("all")).find((x) => x.id === w)?.dir ?? "", no = guardSays(provider, await P.providerModels?.(provider.split("/")[0] ?? "", dir).catch(() => undefined));
        if (no !== "") throw new Die(no);
        if (!once) throw new Die(`the Paseo of this machine cannot promise to start a ${hand} only once: update it`);
      }
      // what was asked for, before any pick: the flags, else the row of roleStarts, else the config's word
      // a doer on another host runs on its lead's login there: that is a pick too, so the config's word stays what was asked
      // a model given with the command takes no row of roleStarts (role-pick.ts), at a retry as at the first try
      const read = open && f.model === undefined ? roleStart(d.cfg, key, hand) : undefined;
      const row = !open ? choice?.row : read && !read.problems.length ? read.row : undefined;
      const word0 = f.model ?? row?.model ?? (reads ? word?.model : d.cfg.doer ?? d.cfg.lead);
      // only a start Paseo was already asked for has been judged: one that was cut before is judged as a new one. So is a
      // linked reviewer each time, by both kinds, and a start whose command now names another model than the saved pick
      const asked = open?.state === "starting" && !(reads && far !== null) && (f.model === undefined || f.model === open.selected?.provider) ? open.selected : undefined;
      const meant: Wanted = asked ? { provider: asked.provider, mode: asked.mode, named: true, ...(f.mode === asked.mode ? { modeNamed: true } : {}) }
        : { provider: word0 ?? provider, ...(only ? {} : { mode: f.mode ?? row?.mode ?? (reads ? word?.mode : d.cfg.doerMode) ?? cap[0] ?? "auto" }),
          // named: what the command named is what runs (a saved pick runs in place of a later word)
          ...(f.model === provider ? { named: true } : {}), ...(f.mode !== undefined ? { modeNamed: true } : {}),
          // a name of this machine's config or command, for a start on another
          ...(far !== null ? { from: await d.paseo.get().open(), ...(reads ? {} : { leads: leadsOwn.split("/")[0] ?? "" }) } : {}) };
      // a saved pick goes before the command's words, so no word changes it: a place that stays after this refusal (one
      // that Paseo was asked for) has to be given back
      const held = open?.state === "starting" && open.selected ? `this unfinished start keeps ${open.selected.provider}: give its place back (mission doer stop ${key} --id ${open.agentId.slice(0, 7)}), then start again` : "";
      // a profile takes no other model: none is named as the way on
      const refused = await startGate({ role: hand, wanted: { ...meant, ...(layered ? { ways: { model: "change the assignment, or start it again" } } : {}), ...(held ? { ways: { model: held, mode: held } } : {}) }, run: { provider, mode }, on: await P.workspacePort?.(w) ?? P, workspace: w, dir: tree?.dir ?? there?.dir ?? m.dir });
      // a binding that was withdrawn meanwhile says so, before what the gate read through it
      checkRegistration();
      if (refused !== "") throw new Die(refused);
      await stillAssigned();
    } catch (e) {
      const s = book.read().find((y) => y.request === p.request)?.state;
      if (s === "taken" || s === "placed") back();
      if (!layered) throw e;
      // on a profile, whichever line refused: what is wrong with the profile is said in its place, and a worktree that is
      // there by now stays, clean or not, and is named
      const now = (await gate?.still())?.message;
      if (now === undefined && !tree) throw e;
      throw new Die((now ?? (e instanceof Error ? e.message : String(e))) + (tree ? `. Its worktree stays: ${tree.dir} on ${tree.br}` : ""), e instanceof Die ? e.code : 1);
    }
    const labels: Record<string, string> = { project: m.p, mission: m.s, role: hand, ...(far !== null ? { "paseo.parent-agent-id": far.lead } : {}) };
    if (choice || selected) {
      labels.startLogin = provider.split("/")[0] ?? "";
      h.err("mission: " + roleSays(hand, "", provider) + "\n");
    }
    // the tag it has from birth: who.ts knows it by this (roles.md)
    const metadata = { mission: { key, project: m.p, slug: m.s, role: hand, by: d.caller.agentId, workspace: w, ...PLACED, ...(runs ? { runs } : {}) } };
    book.change(p.request, { state: "starting", workspaceId: w, runs });
    const what = `model ${provider}, effort ${thinking}, mode ${mode || NO_MODE}`;
    const note = (x: string): void => { d.doerCame.run({ input: { m, hand, again: runs !== undefined, id: x, dir: tree?.dir ?? "", br: tree?.br ?? "", extra, label: place?.label ?? "", what, why } }); };
    // the ledger says for good that its checks run in a box: before there is a doer, so nothing that is cut can lose it
    if (runs !== undefined) note(p.agentId);
    let id = "";
    try { id = await P.run({ workspace: w, provider, mode, thinking, title: `${reads ? "r" : "d"}: ${key}`, labels, prompt: (reads ? REVIEWER_ROLE : DOER_ROLE) + brief, ...(session ? { session } : {}), ...(once ? { birth: { agentId: p.agentId, key: p.request, metadata } } : {}) }); }
    catch (err) {
      // did it surely make none? What the daemon says of the key, and then its list. An earlier try of this place may
      // still make its doer: then that this try was refused before the create says nothing of it
      const first = open?.state !== "starting";
      let said = "";
      const word = first && (!once || err instanceof BeforeCreate || (err instanceof Error && err.cause instanceof BeforeCreate)) ? "none" : await Promise.resolve(P.creation?.(p.request, w)).then((c) => { said = c?.error ?? ""; return wordOf(c); }, () => "runs" as const);
      // the program did not come up in Paseo's time, and this key, sent once, made none: the same start once more, as a
      // start of its own (doerStart)
      const cold = word === "none" && first && !second && isCold(said);
      h.err(cold ? `mission: ${coldSays(`the ${hand} of ${key}`, said)}\n` : `Error: ${err instanceof Error ? err.message : String(err)}\n`);
      // a list that does not read is no list without it: the place stays
      const rows = word === "none" ? [] : await P.agents("all").catch(() => null);
      if (rows?.some((a) => a.id === p.agentId)) id = p.agentId;
      else if (word === "none" || (word === "over" && rows !== null)) { back(word === "over"); if (cold) return "cold"; throw new Die(`paseo run failed for the ${hand} of ${key}`); }
      else throw new Die(`${far === null ? "Paseo" : `host ${far.name}`} did not say whether the ${hand} of ${key} started: its place is kept (${p.agentId.slice(0, 7)}). Run the same start again: it goes on with that one and makes no second`);
    }
    book.change(p.request, { agentId: id });
    const { ok } = await d.meta.run({ input: { kind: "tagAgent", id, metadata, ...(port !== undefined ? { port } : {}) } });
    if (!ok) h.err(`mission: could not tag ${id} as ${reads ? "the reviewer" : "a doer"} of ${key}\n`);
    note(id);
    d.cameAgain.run({ input: { m, hand, id, extra } });
    book.change(p.request, { state: "live" });
    h.say(`${hand} ${id} of ${key}: ${what}${tree !== undefined ? `; its worktree: ${tree.dir} on ${tree.br} (${tree.how})` : ""}`);
    if (!reads) h.say(doerLine(live, id, day(now), extra, page, lines));
    // Paseo's client makes no subscription for an agent it starts (only its create_agent tool subscribes the caller)
    h.say(hearSays(hand, id));
    } finally { await on?.close(); }
  },
});

/** One start, under the lock of mission start: the doer count is read and the doer made under it. A try that ends "cold"
 *  (its place free again) is followed, under the same lock so that no retire gets in, by a second that is a start like any
 *  other, with its own key and id; never by a third. */
export const doerStart = operation({
  label: "doer.start",
  depends: { lock, startSays, doerTry },
  run: async (d, { input }: Operation.Ctx<{ m: Mission; brief: string; f: Record<string, string>; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const { m, brief } = input;
    if (brief.trim() === "") d.startSays.run({ input: { key: `${m.p}/${m.s}`, brief, live: [] } });
    const free = await d.lock.run({ input: m });
    try { if (await d.doerTry.run({ input }) === "cold") await d.doerTry.run({ input: { ...input, second: true } }); }
    finally { await free(); }
  },
});

/** A place whose start was not finished, given back by a stop: none runs for it now. One that came after all has no place, so it
 *  writes nothing. False: no such place, or its doer is there. */
export const placeEnd = operation({
  label: "doer.placeEnd",
  depends: { host: host.required, crewOf, placeBack, treeFind },
  run: async (d, { input: { m, hand, on, id, at, A, relist, P } }: Operation.Ctx<{ m: Mission; hand: Hand; on: () => Promise<{ on: Site; m: Mission }>; id: string; at: string; A: readonly PortAgent[]; relist: () => Promise<readonly PortAgent[]>; P: PaseoPort }>): Promise<boolean> => {
    const key = `${m.p}/${m.s}`, book = d.crewOf.run({ input: { ...m, hand } }), hit = id === "" ? [] : book.read().filter((p) => p.state !== "live" && p.serverId === at && p.agentId.startsWith(id));
    let p = hit[0];
    if (p === undefined || hit.length !== 1 || A.some((a) => a.id === p?.agentId)) return false;
    const said = p.state === "starting" ? await P.creation?.(p.request, p.workspaceId) : undefined;
    const word = p.state === "starting" ? wordOf(said) : "none";
    // Paseo ended its record without saying whether it made an agent: no start goes on with it, and this stop, by its id,
    // is what gives the place back, once the list read after that word does not have the agent
    const lost = said?.phase === "failed" && said.outcomeUnknown;
    if (word === "runs" && !lost) throw new Die(`${hand} ${id} of ${key} is starting now. Stop it in a minute`);
    // it may have come between that list and the word: then it is stopped as any other
    if (p.state === "starting" && (await relist()).some((a) => a.id === p?.agentId)) return false;
    if (p.state === "making") {
      const s = await on(), had = await d.treeFind.run({ input: { on: s.on, m: s.m, br0: p.branch, making: true } });
      if (had !== undefined && had !== "bare") { await s.on.P.setWorkspaceMetadata(had.id, { doerTree: { key, branch: p.branch } }); p = { ...p, dir: had.dir }; }
    }
    d.placeBack.run({ input: { m, hand, p, made: word === "over" } });
    d.host.get().say(`the place of ${hand} ${p.agentId.slice(0, 7)} of ${key} is free: ${lost ? "its start failed, and Paseo does not know whether an agent was made" : "its start was not finished"}${p.dir !== "" ? `; ${hand} worktree kept: ${p.dir} on ${p.branch}` : ""}`);
    return true;
  },
});

/** Does no daemon list the agent of a place? Every one that this command reaches must have answered, and the place's own host be one of
 *  them: a doer that may live keeps its place, and the line names who did not answer. */
export const nowhere = operation({
  label: "doer.nowhere",
  depends: { paseo: paseo.required },
  run: async (d, { input: { key, hand, id, at } }: Operation.Ctx<{ key: string; hand: Hand; id: string; at: string }>): Promise<boolean> => {
    const P = await d.paseo.get().open(), rows = await P.agents("all"), who = `${hand} ${id.slice(0, 7)} of ${key}`;
    if (rows.some((a) => a.id === id)) return false;
    const away = [...(await P.silent?.(id) ?? [])], own = at === "" || await Promise.resolve(P.host?.(at)).then((p) => p !== undefined, () => false);
    if (away.length === 0 && !own) away.push(`host ${at}`);
    if (away.length > 0) throw new Die(`${who} may still run: ${away.join(", ")} ${away.length === 1 ? "does" : "do"} not answer. Its place is kept: run the stop again when ${away.length === 1 ? "it answers" : "they answer"}. Gone for good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop`);
    return true;
  },
});

/** The end of an agent in Paseo: its turn ends, unless it is at rest (Paseo says closed), and it is archived. Paseo can say that it has no
 *  such agent; then its list says what is so: gone, closed, or at rest and not loaded (a record that a restart of the daemon left), which an
 *  archive takes. One that is there and runs, and any other error, ends the stop: the doer keeps its place. */
export const agentEnd = operation({
  label: "doer.agentEnd",
  depends: { host: host.required, nowhere },
  run: async (d, { input: { P, key, hand, x, at, relist } }: Operation.Ctx<{ P: PaseoPort; key: string; hand: Hand; x: PortAgent; at: string; relist: () => Promise<readonly PortAgent[]> }>): Promise<"archived" | "closed" | "gone"> => {
    // fine: what it may be there as, for the stop to go on
    const after = async (e: unknown, fine: readonly string[]): Promise<string> => {
      const row = noAgent(e) ? (await relist()).find((a) => a.id === x.id) : x;
      if (noAgent(e) && row !== undefined && fine.includes(row.status)) return row.status;
      if (row !== undefined || !await d.nowhere.run({ input: { key, hand, id: x.id, at } })) throw new PaseoFail(e);
      return "gone";
    };
    if (x.status !== "closed") {
      if (P.cancelAgent === undefined) throw new Die("this link to Paseo cannot end a doer's turn");
      const was = await P.cancelAgent(x.id).then(() => "", (e) => after(e, REST));
      if (was === "gone") return was;
      if (was !== "") d.host.get().say(`Paseo has ${hand} ${x.id} ${was === "closed" ? was : "at rest"}: no turn to end`);
    }
    return P.archiveAgent(x.id).then(() => "archived" as const, async (e) => (await after(e, ["closed"]) === "gone" ? "gone" : "closed"));
  },
});

/** doer stop: log each open stream of the doer's legs, end its turn, revoke it, archive it. One that no daemon lists any more leaves only
 *  its place, its streams and its worktree: the same words, and no call to Paseo. */
export const doerStop = operation({
  label: "doer.stop",
  depends: { host: host.required, paseo: paseo.required, text, liveDoers, pickHand, lfile, readLedger, legs, lstate, legOf, ownerOf, append, actor, meta, decided, doerTrees, treeEnd, farGone, farPlace, farMission, pageText, lock, cfg, first, crewOf, placeBack, placeEnd, siteHere, siteOn, nowhere, agentEnd },
  run: async (d, { input: { m, id, why, far, port }, clock }: Operation.Ctx<{ m: Mission; id: string; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const free = await d.lock.run({ input: m });
    let on: Site | undefined;
    try {
    // a far mission: its host's own port, so only a doer there is found; a read there that fails is line 1
    const key = `${m.p}/${m.s}`, h = d.host.get(), P = port ?? await d.paseo.get().open();
    const list = async (): Promise<PortAgent[]> => P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    let A = await list();
    // where its worktree is, and the mission's checkout there: a far one is read only when it is needed
    const site = async (): Promise<{ on: Site; m: Mission }> => {
      if (far === null) return { on: (on = await d.siteHere.run({ input: { P } })), m };
      const there = await d.farPlace.run({ input: { key, far, P, A } });
      on = d.siteOn.run({ input: { P, serverId: far.serverId, name: far.name, cwd: there.dir, workspaceId: there.id } });
      return { on, m: await d.farMission.run({ input: { on, m, dir: there.dir } }) };
    };
    // a stop goes on with a lost file: it is written anew first
    const live = d.liveDoers.run({ input: { A, m } }), readers = reviewersIn(A, key), its = d.crewOf.run({ input: { ...m, hand: "reviewer" } }), had = its.look();
    const theirs = d.crewOf.run({ input: m }), named = (has: ReturnType<CrewBook["look"]>, listed: readonly PortAgent[]): string[] => (id === "" ? [] : [...listed.map((a) => a.id), ...(typeof has === "string" ? [] : has.map((p) => p.agentId))].filter((x) => x.startsWith(id)));
    const reads = named(had, readers), works = named(theirs.look(), live).filter((x) => !reads.includes(x));
    if (reads[0] !== undefined && works[0] !== undefined) throw new Die(`${id} fits a doer of ${key} (${works[0]}) and its reviewer (${reads[0]}): give more of the id`);
    const hand: Hand = reads.length > 0 ? "reviewer" : "doer", book = hand === "reviewer" ? its : theirs;
    const was = d.readLedger.run({ input: d.lfile.run({ input: m }) }), lost = mend(book, far?.serverId ?? "", hand === "reviewer" ? reviewersBy(readers, was) : holders(A, key, pageIds(d.pageText.run({ input: m }))), d.doerTrees.run({ input: was }), far ? [far.lead] : leadsIn(A, key));
    if (lost !== "") h.err(`mission: ${lost}\n`);
    if (await d.placeEnd.run({ input: { m, hand, on: site, id, at: far?.serverId ?? "", A, relist: async () => (A = await list()), P } })) return;
    const at = far?.serverId ?? "", there = (hand === "doer" ? live : readers).some((a) => a.id.startsWith(id));
    const now = book.look(), fits = there || typeof now === "string" ? [] : now.filter((p) => p.agentId.startsWith(id)), cut = fits.find((p) => p.how === "adopt" && A.some((a) => a.id === p.agentId));
    if (cut !== undefined) throw new Die(cutAdopt(key, cut.agentId.slice(0, 7), hand));
    // one that another hand archived, or that went with its daemon's record: its place is there still
    const left = fits.filter((p) => p.state === "live" && !A.some((a) => a.id === p.agentId));
    if (left.length > 1) throw new Die(`${key} has ${left.length} ${hand}s that Paseo lists no more (${left.map((p) => p.agentId.slice(0, 7)).join(", ")}): name one with --id <id>`);
    const bare = left[0] !== undefined && await d.nowhere.run({ input: { key, hand, id: left[0].agentId, at: left[0].serverId } }) ? left[0] : undefined;
    const x = bare === undefined ? d.pickHand.run({ input: { A, m, id } }).x : undefined, doer = x ?? { id: bare?.agentId ?? "", workspaceId: bare?.workspaceId ?? null };
    if (x !== undefined && !far && P.localAgent && !await P.localAgent(x.id)) throw new Die(`manage a remote ${hand} on its own host`);
    // the ledger reads before Paseo changes: one it cannot read stops here, with the doer still live
    const f = d.lfile.run({ input: m });
    d.readLedger.run({ input: f });
    // its turn ends, then it is archived (who.ts reads an archived record as none: the page's Doer: line no longer gives it
    // writes), then its label and tag say retired, best effort. Paseo first: a failure there writes nothing, and a stop
    // again finds the doer (stop and revoke before replace: roles.md)
    const end = x === undefined ? "gone" : await d.agentEnd.run({ input: { P, key, hand, x, at, relist: list } });
    if (end !== "gone") {
      await P.updateAgent(doer.id, { labels: { role: "retired" } }).catch(() => undefined);
      await d.meta.run({ input: { kind: "tagAgent", id: doer.id, metadata: { mission: { key, project: m.p, slug: m.s, role: "retired" } }, ...(port !== undefined ? { port } : {}) } });
    }
    // no stream of the doer's legs is left without a word (the lead, 12-22 09:0x): a stream of a leg it owns, or one it opened
    const lines = d.readLedger.run({ input: f }), me = `paseo-${doer.id.slice(0, 7)}`;
    const owned = d.legs.run({ input: lines }).filter((g) => d.ownerOf.run({ input: { lines, id: g.leg } }).by === me).map((g) => g.leg);
    const opener = new Map(lines.filter((l) => l.kind === "open" && typeof l.stream === "string").map((l) => [l.stream, l.by]));
    const open = d.lstate.run({ input: lines }).filter((x) => x.open && (owned.some((g) => d.legOf.run({ input: { stream: x.stream, leg: g, by: "mine", streamLeg: x.leg } })) || opener.get(x.stream) === me));
    for (const x of open) d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: x.stream, kind: "step", text: `stopped by the lead: ${why}` } } });
    d.decided.run({ input: { m, said: `${hand} ${doer.id} stop: ${why}` } });
    if (hand === "doer") d.first.run({ input: m }).stopped([doer.id], new Date(clock.currentTimeMillis()).toISOString());
    const logged = hand === "doer" ? `${open.length} open ${open.length === 1 ? "stream" : "streams"} logged` : "";
    if (end === "gone") h.say(`the place of ${hand} ${doer.id} of ${key} is free: Paseo lists it no more${logged && "; "}${logged}`);
    else h.say(`${hand} ${doer.id} of ${key} stopped: ${logged}${logged && ", "}revoked, ${end === "archived" ? end : "closed in Paseo, which does not archive it"}`);
    // its start may have been cut before the ledger named its worktree
    const held = holds(book.read(), doer.id);
    if (held) d.placeBack.run({ input: { m, hand, p: held, came: true } });
    // the doer is stopped whatever its worktree says: a host that goes away now leaves the tree as it is
    const tree = [...d.doerTrees.run({ input: d.readLedger.run({ input: f }) })].find(([, x]) => x.id === doer.id);
    // the lead has moved since: its worktree is on the host it left
    if (tree && held !== undefined && held.serverId !== at) h.say(`${hand} worktree kept: ${tree[0]} on ${tree[1].br} (host ${held.serverId || "home"}, where the lead was then)`);
    else if (tree) await site().then((s) => d.treeEnd.run({ input: { ...s, doer } })).catch((e: unknown) => { if (far === null && end !== "gone") throw e; h.say(`${hand} worktree kept: ${tree[0]} on ${tree[1].br} (${e instanceof Error ? e.message : String(e)})`); });
    if (hand === "reviewer") return;
    h.say(`Take it off the page's Doer: line: ${doer.id}`);
    h.say(stopLine(d.liveDoers.run({ input: { A, m } }).filter(a => a.id !== doer.id && placedDoer(a, key, pageIds(d.pageText.run({ input: m })))), remoteSlots(h.read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key), d.text.iso(clock.currentTimeMillis()).slice(0,10), d.pageText.run({ input: m }), d.readLedger.run({ input: f })));
    } finally { await free().finally(() => on?.close()); }
  },
});

/** doer set: the doer's model, effort or mode. */
export const doerSet = operation({
  label: "doer.set",
  depends: { cfg, host: host.required, paseo: paseo.required, pickHand, decided, farGone },
  run: async (d, { input: { m, f, why, far, port } }: Operation.Ctx<{ m: Mission; f: Record<string, string>; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`;
    if (f.model === undefined && f.effort === undefined && f.mode === undefined) throw new Die(`give --model, --effort or --mode: mission doer set ${key} --mode <mode>`);
    // Paseo sets a model of the doer's own provider: a provider/ part would go to it as part of the model's name
    if (f.model?.includes("/") === true) throw new Die(`give the model without its provider: mission doer set ${key} --model <model>`);
    const P = port ?? await d.paseo.get().open();
    const A = await P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    const { x: doer, hand } = d.pickHand.run({ input: { A, m, id: f.id ?? "" } });
    if (!far && P.localAgent && !await P.localAgent(doer.id)) throw new Die(`manage a remote ${hand} on its own host`);
    if (d.cfg.doerOnly?.[doer.provider ?? ""] !== undefined) throw new Die(`doer ${doer.id.slice(0, 7)} runs on ${doer.provider ?? ""}, which has one effort and no modes: nothing of it can be set. Stop it and start another`);
    if (P.setAgent === undefined) throw new Die("this link to Paseo cannot set a doer's model, effort or mode");
    await P.setAgent(doer.id, { ...(f.model !== undefined ? { model: f.model } : {}), ...(f.effort !== undefined ? { thinking: f.effort } : {}), ...(f.mode !== undefined ? { mode: f.mode } : {}) }).catch((e: unknown) => { throw new PaseoFail(e); });
    const now = `model ${f.model ?? doer.model ?? "?"}, effort ${f.effort ?? doer.thinking ?? "?"}, mode ${f.mode ?? doer.mode ?? "?"}`;
    d.decided.run({ input: { m, said: `${hand} ${doer.id} set: ${now}: ${why}` } });
    d.host.get().say(`${hand} ${doer.id} of ${key}: ${now}`);
  },
});

/** The open prompt an answer is for: the one named by --ask (its whole id: a start of one could name a newer prompt once
 *  the one meant went), or the only one. */
export const pickAsk = operation({
  label: "doer.pickAsk",
  run: (_, { input: { doer, ask, key } }: Operation.Ctx<{ doer: PortAgent; ask: string; key: string }>): Ask => {
    const all = doer.asks ?? [], list = all.map((x) => `${x.id} (${x.title ?? x.name})`).join(", "), d = doer.id.slice(0, 7), hit = ask === "" ? all.slice(0, 1) : all.filter((x) => x.id === ask);
    if (all.length === 0) throw new Die(`doer ${d} of ${key} has no open prompt`);
    if (ask !== "" && hit.length !== 1) throw new Die(`doer ${d} of ${key} has no open prompt ${ask}. Its prompts: ${list}`);
    if (ask === "" && all.length > 1) throw new Die(`doer ${d} of ${key} has ${all.length} open prompts (${list}): name one with --ask <id>`);
    const one = hit[0];
    if (one === undefined) throw new Die(`doer ${d} of ${key} has no open prompt`);
    return one;
  },
});

/** The refusals of an answer's words: no allow or deny, no reason (each answer is a decided: note). */
export const answerSays = operation({
  label: "doer.answerSays",
  run: (_, { input: { key, verdict, why } }: Operation.Ctx<{ key: string; verdict: string; why: string }>): void => {
    if (verdict !== "allow" && verdict !== "deny") throw new Die(`give allow or deny: mission doer answer ${key} allow|deny "<why>"`);
    if ((why.replaceAll("<why>", "").match(/\p{L}/gu) ?? []).length < 2) throw new Die(`give the reason: mission doer answer ${key} ${verdict} "<why>"`);
  },
});

/** Is the file inside the folder: a path with a ".." part is not; else both with their links resolved (a link inside
 *  may point out; claims.ts canon), a relative one from the folder (the doer works in it). A link that does not resolve
 *  (its name is there, its target is not) could make a file anywhere: not inside. As server/core/doer-cmds.ts inside. */
export const inside = operation({
  label: "doer.inside",
  depends: { canon, host: host.required },
  run: (d, { input: { path, dir } }: Operation.Ctx<{ path: string; dir: string }>): boolean => {
    if (path.split("/").includes("..")) return false;
    const h = d.host.get(), root = d.canon.run({ input: dir }), parts = (path.startsWith("/") ? path : `${dir}/${path}`).split("/").filter((x) => x !== "" && x !== ".");
    let at = "/";
    for (const [i, part] of parts.entries()) {
      const next = at === "/" ? `/${part}` : `${at}/${part}`, real = h.realpath(next);
      if (real !== null) { at = real; continue; }
      if ((h.list(at) ?? []).includes(part)) return false;
      at = [next, ...parts.slice(i + 1)].join("/");
      break;
    }
    return root === "/" || at === root || at.startsWith(root + "/");
  },
});

/** The refusals of an allow: of a mode change or a plan (its approval leaves plan mode), the human's (roles.md: a bypass
 *  mode goes to the human as an ask leg); outside review modes, of a file outside the doer's folder (roles.md: inside the mission's
 *  worktree), the human's; of a question, which allow does not answer. */
export const allowSays = operation({
  label: "doer.allowSays",
  depends: { inside },
  run: (d, { input: { key, ask, doer, far } }: Operation.Ctx<{ key: string; ask: Ask; doer: PortAgent; far?: Far | null }>): void => {
    const id = doer.id.slice(0, 7), name = ask.title ?? ask.name, out = far ? undefined : (ask.paths ?? []).find((p) => !d.inside.run({ input: { path: p, dir: doer.cwd } }));
    const human = (what: string): Die => new Die(`doer ${id} asks ${what} (${name}): that is the human's. Add an ask leg: mission leg ${key} ask-doer ask "doer prompt ${name}: <why>"`);
    if (ask.kind === "mode" || ask.kind === "plan") throw human(ask.kind === "plan" ? "to leave plan mode" : "for a mode change");
    // a far doer's files are on its host: the links there are not on this disk, so no path of its is known to be inside
    const farPath = far ? (ask.paths ?? [])[0] : undefined;
    if (far && farPath !== undefined) throw human(`for ${farPath} on host ${far.name}, where mission cannot read its links`);
    if (out !== undefined) throw human(`for ${out}, outside its folder ${doer.cwd}`);
    if (ask.unsure === true) throw human("for a change whose files mission cannot read in full");
    if (ask.kind === "question") throw new Die(`doer ${id} asks a question (${name}): allow does not answer it. Answer it in Paseo's question view; deny only dismisses it`);
  },
});

/** doer answer: allow or deny the doer's open permission prompt. */
export const doerAnswer = operation({
  label: "doer.answer",
  depends: { cfg, host: host.required, paseo: paseo.required, text, pickHand, pickAsk, answerSays, allowSays, whoIs, decided, farGone, pageText },
  run: async (d, { input: { m, verdict, why, f, far, port } }: Operation.Ctx<{ m: Mission; verdict: string; why: string; f: Record<string, string>; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`;
    d.answerSays.run({ input: { key, verdict, why } });
    // a far mission: its host's own port, so a doer here is never answered as the far lead's
    const P = port ?? await d.paseo.get().open();
    const A = await P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    const { x: doer, hand } = d.pickHand.run({ input: { A, m, id: f.id ?? "" } });
    if (!far && P.localAgent && !await P.localAgent(doer.id)) throw new Die(`manage a remote ${hand} on its own host`);
    // labels are the agent's own to set: only a doer who.ts knows (its tag, or the Doer: line) gets an answer
    // a far doer's record is on its host: what the port lists of it says, its birth tag, or the page
    const tag = d.text.get(doer.metadata, "mission"), farKnown = far !== null && ((d.text.get(tag, "key") === key && d.text.get(tag, "role") === hand) || (hand === "doer" && placedDoer(doer, key, pageIds(d.pageText.run({ input: m })))));
    if (!farKnown && d.whoIs.run({ input: { m, id: doer.id, tty: false } }).role !== hand) throw new Die(`agent ${doer.id.slice(0, 7)} of ${key} is no doer who.ts knows (no tag, no Doer: line): name it on the page's Doer: line first`);
    if (P.answerAgent === undefined) throw new Die("this link to Paseo cannot answer a doer's prompt");
    const ask = d.pickAsk.run({ input: { doer, ask: f.ask ?? "", key } }), name = ask.title ?? ask.name;
    // the guard of a doer-only provider asks yes or no: a yes names that option
    const guard = d.cfg.doerOnly?.[doer.provider ?? ""] !== undefined && ask.kind === "question" && ask.name === "Pi confirm" && ask.options?.join() === "Yes,No";
    if (verdict === "allow" && !guard && !await leadReviewsTool(P, doer, ask)) d.allowSays.run({ input: { key, ask, doer, far } });
    await P.answerAgent(doer.id, ask.id, { allow: verdict === "allow", why, ...(guard && verdict === "allow" ? { option: "Yes" } : {}) }).catch((e: unknown) => { throw new PaseoFail(e); });
    d.decided.run({ input: { m, said: `${hand} ${doer.id} answer ${verdict} ${name}: ${why}` } });
    d.host.get().say(`${hand} ${doer.id} of ${key}: ${verdict} ${name} (${ask.id})`);
  },
});

/** doer retry|cancel|release <project>/<slug>: the human's move on the first doer's request (shared/first-doer.ts act), then its
 *  status. Refused without a change when what the human saw is not so any more. */
export const firstMove = operation({
  label: "doer.firstMove",
  depends: { host: host.required, paseo: paseo.required, split, scope, gate, lock, first, decided },
  run: async (d, { input: a, clock }: Operation.Ctx<readonly string[]>): Promise<void> => {
    const x = moveArgs(a), h = d.host.get(), now = clock.currentTimeMillis();
    if (typeof x === "string") throw new Die(x);
    const m = d.split.run({ input: x.key });
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "doer", state: x.move } } });
    const free = await d.lock.run({ input: m });
    try {
      const F = d.first.run({ input: m }), controller = await h.controllerVersion?.(), listed = (await (await d.paseo.get().open()).agents("all")).map((y) => y.id);
      const no = F.act(x, controller, listed, new Date(now).toISOString());
      if (no !== "") throw new Die(no);
      d.decided.run({ input: { m, said: `first doer ${x.move}: request ${x.request}${x.move === "release" ? ", with the risk that its first launch still makes a doer" : ""}: by the human` } });
      h.say(JSON.stringify(F.status(controller, now)));
    } finally { await free(); }
  },
});

/** doer start|stop|set|answer|adopt|close <project>/<slug> ... */
export const cmdDoer = operation({
  label: "cmd.doer",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, doerReads, firstMove, doerArgs, split, scope, gate, levelSays, farGone, doerStart, doerStop, doerSet, doerAnswer, doerAdopt, strayClose },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    if (await d.doerReads.run({ input: a })) return;
    if (MOVES.some((x) => x === a[0])) return d.firstMove.run({ input: a });
    const { sub, key, text: said, more, f } = d.doerArgs.run({ input: a }), m = d.split.run({ input: key }), cap = d.cfg.doerModes ?? DOER_MODES;
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "doer", state: sub } } });
    // a far mission: its lead's token (the lead calls), or its lead on another host here (the human calls; server/host-start.ts)
    const fl = d.caller.remote ? null : d.host.get().farLeadOf?.(key) ?? null;
    const far: Far | null = d.caller.remote ? { serverId: d.caller.remote.host, name: d.caller.remote.name, lead: d.caller.agentId } : fl !== null ? { serverId: fl.serverId, name: fl.name, lead: fl.agentId } : null;
    // the checkout's command line has no link to another host (bin/run.ts): it says so in its own words
    if (fl !== null && d.caller.oneMachine) throw new Die(farSays(key));
    // its lead runs there: an agent here (a lead's record left here) is not that lead. The human, and the far lead by its token
    if (fl !== null && d.caller.agentId !== "") throw new Die(d.levelSays.run({ input: { w: { level: 0, role: "other", why: `agent ${d.caller.agentId.slice(0, 7)} is not the lead or a doer of ${key}: read only. Ask its lead: mission send ${key} "..."` }, key, a: { cmd: "doer", state: sub } } }));
    if (f.mode !== undefined && !cap.includes(f.mode)) throw new Die(`mode ${f.mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${f.mode}: <why>"`);
    // a far mission: its host's own daemon in this command's port (server/many-port.ts host); a host not in it is offline
    let port: PaseoPort | undefined;
    // a close goes to the host the agent is on, which can be another one
    if (far !== null && sub !== "close") {
      const P = await d.paseo.get().open();
      port = await P.host?.(far.serverId).catch(() => undefined);
      if (port === undefined) throw new Die(d.farGone.run({ input: { key, name: far.name } }));
    }
    const no = managementRefusal(remoteSlots(d.host.get().read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key), sub, f.id);
    if (no) throw new Die(no);
    const why = f.why ?? (sub === "stop" && said !== "" ? said : "by the lead"), on = port !== undefined ? { port } : {};
    if (sub === "start") await d.doerStart.run({ input: { m, brief: said, f, why, far, ...on } });
    else if (sub === "stop") await d.doerStop.run({ input: { m, id: f.id ?? "", why, far, ...on } });
    else if (sub === "adopt") await d.doerAdopt.run({ input: { m, f, why: said, far, ...on } });
    else if (sub === "close") await d.strayClose.run({ input: { m, id: f.id ?? "", why: said, far } });
    else if (sub === "answer") await d.doerAnswer.run({ input: { m, verdict: said, why: more, f, far, ...on } });
    else await d.doerSet.run({ input: { m, f, why, far, ...on } });
  },
});
