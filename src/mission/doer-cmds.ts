import { pageText } from "./doer-cap.ts";
import { asked, remoteSlots, managementRefusal, doerLine, PLACE_FLAGS, PLACE_USE, priorReasons, stopLine, siblingSlot, startRefusal, uniqueDoers } from "../../shared/doer-slots.ts";
// mission doer start|stop|set (roles-build.4; docs/research/mediator-2/roles.md, level 2; the lead's shape, 12-22 09:0x):
// the lead runs its doer's life inside the grants. start makes a doer in the mission's workspace, tagged by birth
// (metadata mission.role doer), at a mode inside the cap (config doerModes); up to MAX_DOERS, each further one with its flag (--second to --fifth). stop logs each open stream of the doer's legs, ends its turn, revokes it (label role retired, tag
// role retired) and archives it. set changes its model, effort or mode. answer allows or denies its open permission
// prompt (roles.md: the lead answers routine prompts; a mode change is the human's). Each writes one decided: line.
// A mission whose lead runs on another host (doer-far; docs/research/mediator-2/far-doer.md): its doer starts there, in the
// mission's workspace on that host, through the host in this command's Paseo port (server/mission-port.ts); one doer
// only. The plugin's core (server/core/doer-cmds.ts) has no host in its port and refuses it.
import { DOER_ROLE } from "../../shared/doer-brief.ts";
import { strayNote } from "../../shared/far-lead.ts";
import { CAPABILITIES_USE, MOVES, moveArgs, MOVES_USE, STATUS_USE } from "../../shared/first-doer.ts";
import { DOER_MODES, doerMode, leadReviewsTool, type DoerMode } from "../../shared/provider-mode.ts";
import { type Operation, operation } from "@tinkered/core";

import { canon } from "./claims.ts";
import { actor, hostNote, lfile, type Mission, scope, split } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { keyOf } from "./agents.ts";
import { HOST_KEY, lock, meta, ON_HOST, worktreeGit, ws } from "./lead-cmds.ts";
import { legOf, legs, lstate, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { doerReads, first } from "./first-doer.ts";
import { text } from "./text.ts";
import type { Line, PaseoPort, PortAgent } from "./types.ts";
import { gate, levelSays, ownerOf, whoIs } from "./who.ts";

export const DOER_USE = "usage: mission doer start <project>/<slug> \"<brief>\" [--model <provider/model>] [--effort <effort>] [--mode <mode>] " + PLACE_USE + " [--why \"<why>\"] | mission doer stop <project>/<slug> [\"<why>\"] [--id <id>] | mission doer set <project>/<slug> [--model <model>] [--effort <effort>] [--mode <mode>] [--id <id>] [--why \"<why>\"] | mission doer answer <project>/<slug> allow|deny \"<why>\" [--id <id>] [--ask <id>] | " + STATUS_USE + " | " + MOVES_USE + " | " + CAPABILITIES_USE;
const FLAGS: Readonly<Record<string, readonly string[]>> = { start: ["--model", "--effort", "--mode", ...PLACE_FLAGS, "--why"], stop: ["--id", "--why"], set: ["--model", "--effort", "--mode", "--id", "--why"], answer: ["--id", "--ask"] };
interface DoerArgs { sub: string; key: string; text: string; more: string; f: Record<string, string> }
type Ask = { id: string; provider?: string; name: string; kind: string; title?: string; paths?: string[]; unsure?: boolean };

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
      if (v === undefined || (PLACE_FLAGS.includes(x) && v.startsWith("--"))) throw new Die(`give a value after ${x}`);
      f[x.slice(2)] = v;
      i++;
    }
    const most = sub === "set" ? 0 : sub === "answer" ? 2 : 1;
    if (pos.length > most) throw new Die(`unknown: ${pos[most] ?? ""}`);
    return { sub, key, text: pos[0] ?? "", more: pos[1] ?? "", f };
  },
});

/** The live doers of a mission, in the doer cap's order: the oldest first, then by id. Live: not archived (Paseo lists no
 *  archived agent); a doer at rest is there too (Paseo says closed when its turn ended; doer stop archives). */
export const liveDoers = operation({
  label: "doer.live",
  depends: { text },
  run: (d, { input: { A, m } }: Operation.Ctx<{ A: readonly PortAgent[]; m: { p: string; s: string } }>): PortAgent[] =>
    uniqueDoers(A.filter((a) => a.labels?.role === "doer" && a.labels?.project === m.p && a.labels?.mission === m.s && (d.text.get(d.text.get(a.metadata, "mission"), "key") ?? `${m.p}/${m.s}`) === `${m.p}/${m.s}`))
    .sort((x, y) => (Date.parse(x.createdAt) || 0) - (Date.parse(y.createdAt) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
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
  depends: { host: host.required, paseo: paseo.required, keyOf },
  run: async (d, { input: { dir, skip } }: Operation.Ctx<{ dir: string; skip: { agent: string; ws: string } }>): Promise<{ tag: string; agent?: PortAgent; ws: string }> => {
    const h = d.host.get(), P = await d.paseo.get().open(), root = h.realpath(dir) ?? dir, under = (p: string): boolean => { const x = h.realpath(p) ?? p; return x === root || x.startsWith(root + "/"); };
    const W = (await P.workspaces("all")).filter((y) => under(y.dir)), ids = new Set(W.map((y) => y.id));
    const agent = (await P.agents("all")).find((a) => a.status !== "closed" && a.id !== skip.agent && ((a.workspaceId != null && ids.has(a.workspaceId)) || under(a.cwd)));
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
  run: async (d, { input: { m, id, dir, br, live } }: Operation.Ctx<{ m: Mission; id: string; dir: string; br: string; live: readonly PortAgent[] }>): Promise<string> => {
    const key = `${m.p}/${m.s}`, u = await d.treeUsers.run({ input: { dir, skip: { agent: "", ws: "" } } }), x = u.agent;
    if (u.tag !== "") throw new Die(`the worktree ${dir} on ${br} is the workspace of ${u.tag}: a second doer of ${key} does not go there`);
    if (x !== undefined && live.some((a) => a.id === x.id)) throw new Die(`doer ${x.id.slice(0, 7)} works in ${dir} on ${br}: a second doer goes there only after it stops: mission doer stop ${key} --id ${x.id.slice(0, 7)}`);
    if (x !== undefined) throw new Die(`agent ${x.id.slice(0, 7)} works in ${dir} on ${br}: a second doer goes there only after it ends`);
    return id;
  },
});

/** The worktrees git knows of a repo, with their branch; not the repo's own folder (git lists it first). */
export const gitTrees = operation({
  label: "doer.gitTrees",
  depends: { git: worktreeGit },
  run: async (d, { input: repo }: Operation.Ctx<string>): Promise<{ dir: string; branch: string }[]> =>
    ((await d.git.run(repo, ["worktree", "list", "--porcelain"])) ?? "").split("\n\n")
      .map((b) => ({ dir: /^worktree (.+)$/m.exec(b)?.[1] ?? "", branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? "" })).filter((x) => x.dir !== "").slice(1),
});

/** The worktree on <mission branch>-d2 to -d5 that a stop of this mission kept (the ledger names it, its workspace carries the
 *  mission's doerTree tag), or none. Refused: one on that branch that is not that; one the ledger names that left
 *  that branch; a branch of that name with no worktree, which it did not make. */
export const treeFind = operation({
  label: "doer.treeFind",
  depends: { host: host.required, paseo: paseo.required, git: worktreeGit, gitTrees, lfile, readLedger, doerTrees, treeKey },
  run: async (d, { input: { m, br0 } }: Operation.Ctx<{ m: Mission; br0: string }>): Promise<{ id: string; dir: string } | undefined> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), P = await d.paseo.get().open();
    await d.git.run(m.dir, ["worktree", "prune"]);
    const on = (await d.gitTrees.run({ input: m.dir })).find((x) => x.branch === br0 && h.exists(x.dir))?.dir, onW = on !== undefined ? (await P.workspaces("all")).find((y) => y.dir === on) : undefined;
    const trees = d.doerTrees.run({ input: d.readLedger.run({ input: d.lfile.run({ input: m }) }) }), kept = [...trees.keys()].filter((x) => trees.get(x)?.br === br0 && x !== m.dir && h.exists(x)), off = kept.find((x) => x !== on);
    if (on !== undefined && (trees.get(on)?.br !== br0 || d.treeKey.run({ input: onW }) !== `${key} on ${br0}`)) throw new Die(`the worktree ${on} on ${br0} is not one a doer of ${key} left: a second doer does not go there. Move it, or remove it when nothing in it is needed`);
    if (off !== undefined) throw new Die(`the worktree ${off} that a doer of ${key} left is not on ${br0}: save its commits on a branch (git -C ${off} branch <name>), then put it back (git -C ${off} switch ${br0}), or remove it when nothing in it is needed; then start again`);
    if (onW !== undefined) return { id: onW.id, dir: onW.dir };
    if (((await d.git.run(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${br0}`])) ?? "").trim() !== "") throw new Die(`branch ${br0} is there with no worktree: a second doer does not take a branch it did not make. Rename it, or delete it when nothing on it is needed`);
    return undefined;
  },
});

/** The worktree of a second to fifth doer: on <mission branch>-d2 to -d5, beside the mission's worktree (roles.md Worktrees). Only one
 *  a stop of this mission kept is taken again, and only while it is on that branch and no agent works there; else
 *  Paseo makes it, off the local mission branch (a bare name would resolve to its remote first), and tags its workspace. */
export const secondTree = operation({
  label: "doer.secondTree",
  depends: { host: host.required, paseo: paseo.required, git: worktreeGit, treeFind, treeAgain },
  run: async (d, { input: { m, live, request, slot } }: Operation.Ctx<{ m: Mission; live: readonly PortAgent[]; request: DoerMode; slot: number }>): Promise<{ id: string; dir: string; br: string; how: string; mode?: string }> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), base = m.wt ? m.br ?? "" : "", br0 = `${base}-d${slot}`;
    if (base === "") throw new Die(`${key} has no worktree of its own: a second doer works on a branch beside the mission's branch (roles.md Worktrees). Go on with one doer`);
    const on = await d.treeFind.run({ input: { m, br0 } });
    if (on !== undefined) return { id: await d.treeAgain.run({ input: { m, id: on.id, dir: on.dir, br: br0, live } }), dir: on.dir, br: br0, how: "there already" };
    const P = await d.paseo.get().open();
    const mode = await doerMode(P, "", request, (message) => { throw new Die(message); });
    let r = { id: "", dir: "" };
    try { r = await P.createWorktree({ repo: m.dir, branch: br0, base: `refs/heads/${base}`, fresh: true }); }
    catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`could not make the worktree of the second doer of ${key}`); }
    const head = ((await d.git.run(r.dir, ["symbolic-ref", "-q", "HEAD"])) ?? "").trim();
    if (head !== `refs/heads/${br0}`) throw new Die(`Paseo made ${r.dir} on ${head || "no branch"}, not ${br0}: remove it when nothing in it is needed, then start again`);
    const tagged = await P.setWorkspaceMetadata(r.id, { doerTree: { key, branch: br0 } }).then(() => P.setWorkspaceTitle(r.id, `d${slot}: ${key}`)).then(() => true, (err: unknown) => { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return false; });
    if (!tagged) throw new Die(`could not tag workspace ${r.id} of ${r.dir} as the second doer's of ${key}. Remove it when nothing in it is needed, then start again`);
    return { id: r.id, dir: r.dir, br: br0, mode, how: `new, from ${base}` };
  },
});

/** Why a stop may not touch the worktree the ledger names for a doer: the mission's own; no workspace there; not the
 *  one the doer worked in; a mission's workspace, another agent or another workspace there. "" when it is the doer's
 *  own alone. A ledger note is free text: the workspace is what proves it. */
export const treeWhose = operation({
  label: "doer.treeWhose",
  depends: { treeUsers, treeKey },
  run: async (d, { input: { m, dir, br, w, doer } }: Operation.Ctx<{ m: Mission; dir: string; br: string; w: { id: string; metadata: Record<string, unknown> } | undefined; doer: PortAgent }>): Promise<string> => {
    if (dir === m.dir || dir === m.wt) return "(it is the mission's own worktree)";
    if (w === undefined || d.treeKey.run({ input: w }) !== `${m.p}/${m.s} on ${br}`) return "(no workspace of a second doer of the mission holds it)";
    if (doer.workspaceId !== w.id) return "(the doer did not work in its workspace)";
    const u = await d.treeUsers.run({ input: { dir, skip: { agent: doer.id, ws: w.id } } });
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
  depends: { git: worktreeGit },
  run: async (d, { input: { m, dir, br, tip } }: Operation.Ctx<{ m: Mission; dir: string; br: string; tip: string }>): Promise<string> => {
    const head = ((await d.git.run(dir, ["symbolic-ref", "-q", "HEAD"])) ?? "").trim(), st = await d.git.run(dir, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
    const env = await d.git.run(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"]), n = (st ?? "").split("\n").filter((l) => l !== "").length;
    if (head !== `refs/heads/${br}`) return `(its HEAD is not on ${br}): save its commits on a branch, put it back on ${br}, then a next second doer goes on there`;
    if (st === null || env === null) return "(git cannot read its status)";
    if (n > 0) return `(${n} uncommitted ${n === 1 ? "change" : "changes"}): a next second doer goes on there`;
    if (env.trim() !== "") return "(it holds .env files, which git does not keep): a next second doer goes on there";
    for (const b of [m.br ? `refs/heads/${m.br}` : "", "refs/remotes/origin/main"]) if (tip !== "" && b !== "" && (await d.git.run(dir, ["merge-base", "--is-ancestor", tip, b])) !== null) return "";
    return `(its branch is not merged into ${m.br ? `${m.br} or ` : ""}origin/main): merge it, or a next second doer goes on there`;
  },
});

/** After a stop: the stopped doer's worktree, when it had one of its own, goes when it holds nothing of its own and
 *  nothing else uses it (its workspace archived, git removes the folder and the branch); else it stays, and the lead
 *  hears why. A folder gone already: the ledger says so; its branch is left as it is. */
export const treeEnd = operation({
  label: "doer.treeEnd",
  depends: { host: host.required, paseo: paseo.required, git: worktreeGit, text, lfile, readLedger, doerTrees, treeWhose, treeKeep, append, actor },
  run: async (d, { input: { m, doer }, clock }: Operation.Ctx<{ m: Mission; doer: PortAgent }>): Promise<void> => {
    const h = d.host.get(), f = d.lfile.run({ input: m }), hit = [...d.doerTrees.run({ input: d.readLedger.run({ input: f }) })].find(([, x]) => x.id === doer.id);
    if (hit === undefined) return;
    const [dir, { br }] = hit, gone = (): void => d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: "-", kind: "step", text: `doer worktree gone: ${dir}` } } });
    if (!h.exists(dir)) { gone(); return h.say(`doer worktree gone already: ${dir} (its branch ${br} is left as it is)`); }
    // one commit for the merge check and for the delete: a commit after it moves the branch, and update-ref then leaves it
    const tip = ((await d.git.run(dir, ["rev-parse", "--verify", "HEAD"])) ?? "").trim(), P = await d.paseo.get().open(), w = (await P.workspaces("all")).find((y) => y.dir === dir);
    const keep = await d.treeWhose.run({ input: { m, dir, br, w, doer } }) || await d.treeKeep.run({ input: { m, dir, br, tip } });
    if (keep !== "" || w === undefined) return h.say(`doer worktree kept: ${dir} on ${br} ${keep}`);
    // the branch goes only while it still points at that commit (git branch -d would ask the mission's HEAD, and refuse
    // a branch merged only into origin/main)
    // Paseo's archive removes the folder of a worktree it made; a refusal keeps it. Then git removes what is left (never by force)
    const archived = await P.archiveWorkspace(w.id).then(() => true, (err: unknown) => { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return false; });
    if (!archived) return h.say(`doer worktree kept: ${dir} on ${br} (Paseo did not archive its workspace)`);
    if (h.exists(dir) && (await d.git.run(m.dir, ["worktree", "remove", dir])) === null) return h.say(`doer worktree kept: ${dir} on ${br} (git cannot remove it: git worktree remove ${dir} says why)`);
    gone();
    const del = tip !== "" && (await d.git.run(m.dir, ["update-ref", "-d", `refs/heads/${br}`, tip])) !== null;
    h.say(`doer worktree removed: ${dir}${del ? ` and its branch ${br}` : ""}`);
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

/** doer start: a doer for the mission; a second only with --second "<why>". On a far mission: in its workspace on that host
 *  (the one hostStart tagged), labelled as a child of the far lead (the far shim's childOf), on the far lead's provider. */
export const doerStart = operation({
  label: "doer.start",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, text, liveDoers, startSays, ws, meta, decided, secondTree, pageText, readLedger, doerTrees, lfile, append, actor, lock, farGone, hostNote, first },
  run: async (d, { input: { m, brief, f, why, firstMode, far, port }, clock }: Operation.Ctx<{ m: Mission; brief: string; f: Record<string, string>; why: string; firstMode: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`, h = d.host.get(), day = (ms: number): string => d.text.iso(ms).slice(0, 10), now = clock.currentTimeMillis();
    if (brief.trim() === "") d.startSays.run({ input: { key, brief, live: [] } });
    // one start of a mission at a time (the lock of mission start): the doer count is read and the doer made under it
    const free = await d.lock.run({ input: m });
    try {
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
    const P = port ?? await d.paseo.get().open();
    let A: PortAgent[] = [];
    try { A = await P.agents("all"); } catch (err) { if (far === null) throw err; throw new Die(d.farGone.run({ input: { key, name: far.name } })); }
    const live = d.liveDoers.run({ input: { A, m } }), place = asked(f), extra = place?.why ?? "";
    const lines = d.readLedger.run({ input: d.lfile.run({ input: m }) });
    if (remoteSlots(h.read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key).some(({id}) => !live.some(a => a.id === id))) throw new Die("remote doer roster unavailable");
    d.startSays.run({ input: { key, brief, live, f, prior: priorReasons(live, d.pageText.run({ input: m }), lines) } });
    // a second doer's worktree is made by git here, on this machine's paths: not on a far host yet
    if (far !== null && extra !== "") throw new Die(`a second doer of ${key} on host ${far.name} waits on a later leg: go on with one doer`);
    // on a far host: the account its lead runs on there (the config's doer may be an account of this machine only)
    const lead = far === null ? undefined : A.find((a) => a.id === far.lead);
    if (far !== null && lead === undefined) throw new Die(d.farGone.run({ input: { key, name: far.name } }));
    const leadsOwn = lead?.provider ? (lead.model ? `${lead.provider}/${lead.model}` : lead.provider) : "";
    const provider = f.model ?? (leadsOwn !== "" ? leadsOwn : d.cfg.doer ?? d.cfg.lead), thinking = f.effort ?? d.cfg.thinking;
    // a second works on a branch of its own beside the mission's: an overlap then shows as a merge conflict (roles.md Worktrees)
    const request: DoerMode = { provider, firstMode, explicit: f.mode, cap: d.cfg.doerModes ?? DOER_MODES, key };
    const slot = extra ? siblingSlot(live, d.doerTrees.run({ input: lines }), m.br ?? "") : 1;
    const tree = slot > 1 ? await d.secondTree.run({ input: { m, live, request, slot } }) : undefined;
    // a far mission's workspace is its lead's there, the one hostStart made and tagged (src/mission/lead-cmds.ts hostStart):
    // never one made here, nor another tagged one
    let there: { id: string } | undefined;
    if (far !== null) {
      try { there = (await P.workspaces("all")).find((y) => y.id === lead?.workspaceId && y.metadata[ON_HOST] === key && y.metadata[HOST_KEY] === far.serverId); } catch { there = undefined; }
      if (there === undefined) throw new Die(d.farGone.run({ input: { key, name: far.name } }));
    }
    const w = tree?.id ?? there?.id ?? await d.ws.run({ input: m });
    const labels: Record<string, string> = { project: m.p, mission: m.s, role: "doer", ...(far !== null ? { "paseo.parent-agent-id": far.lead } : {}) };
    if (live.some(a => a.workspaceId === w)) throw new Die(`a doer already works in workspace ${w}`);
    const mode = tree?.mode ?? await doerMode(P, w, request, (message) => { throw new Die(message); });
    checkRegistration();
    let id = "";
    try { id = await P.run({ workspace: w, provider, mode, thinking, title: `d: ${key}`, labels, prompt: DOER_ROLE + brief }); }
    catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); throw new Die(`paseo run failed for the doer of ${key}`); }
    // its birth: who.ts knows it by this tag (roles.md)
    const { ok } = await d.meta.run({ input: { kind: "tagAgent", id, metadata: { mission: { key, project: m.p, slug: m.s, role: "doer", by: d.caller.agentId, workspace: w } }, ...(port !== undefined ? { port } : {}) } });
    if (!ok) h.err(`mission: could not tag ${id} as a doer of ${key}\n`);
    if (tree !== undefined) d.append.run({ input: { file: d.lfile.run({ input: m }), line: { t: d.text.iso(now), by: d.actor.run(), stream: "-", kind: "step", text: `doer worktree: ${tree.dir} on ${tree.br} for ${id}` } } });
    d.decided.run({ input: { m, slotReason: extra, said: `doer ${id} start: model ${provider}, effort ${thinking}, mode ${mode}${place && extra ? `; ${place.label}: ${extra}` : ""}: ${why}` } });
    h.say(`doer ${id} of ${key}: model ${provider}, effort ${thinking}, mode ${mode}${tree !== undefined ? `; its worktree: ${tree.dir} on ${tree.br} (${tree.how})` : ""}`);
    h.say(doerLine(live, id, day(now), extra, d.pageText.run({ input: m }), lines));
    // Paseo's client makes no subscription for an agent it starts (only its create_agent tool subscribes the caller)
    h.say(`Hear each turn end: subscribe with Paseo's subscribe_agent (agentId ${id}).`);
    } finally { await free(); }
  },
});

/** doer stop: log each open stream of the doer's legs, end its turn, revoke it, archive it. */
export const doerStop = operation({
  label: "doer.stop",
  depends: { host: host.required, paseo: paseo.required, text, liveDoers, pickDoer, lfile, readLedger, legs, lstate, legOf, ownerOf, append, actor, meta, decided, treeEnd, farGone, pageText, lock, cfg, first },
  run: async (d, { input: { m, id, why, far, port }, clock }: Operation.Ctx<{ m: Mission; id: string; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const free = await d.lock.run({ input: m });
    try {
    // a far mission: its host's own port, so only a doer there is found; a read there that fails is line 1
    const key = `${m.p}/${m.s}`, h = d.host.get(), P = port ?? await d.paseo.get().open();
    const A = await P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    const doer = d.pickDoer.run({ input: { live: d.liveDoers.run({ input: { A, m } }), id, key } });
    if (!far && P.localAgent && !await P.localAgent(doer.id)) throw new Die("manage a remote doer on its own host");
    if (P.cancelAgent === undefined) throw new Die("this link to Paseo cannot end a doer's turn");
    // the ledger reads before Paseo changes: one it cannot read stops here, with the doer still live
    const f = d.lfile.run({ input: m });
    d.readLedger.run({ input: f });
    // its turn ends, then it is archived (who.ts reads an archived record as none: the page's Doer: line no longer gives it
    // writes), then its label and tag say retired, best effort. Paseo first: a failure there writes nothing, and a stop
    // again finds the doer (stop and revoke before replace: roles.md)
    await P.cancelAgent(doer.id).catch((e: unknown) => { throw new PaseoFail(e); });
    await P.archiveAgent(doer.id).catch((e: unknown) => { throw new PaseoFail(e); });
    await P.updateAgent(doer.id, { labels: { role: "retired" } }).catch(() => undefined);
    await d.meta.run({ input: { kind: "tagAgent", id: doer.id, metadata: { mission: { key, project: m.p, slug: m.s, role: "retired" } }, ...(port !== undefined ? { port } : {}) } });
    // no stream of the doer's legs is left without a word (the lead, 12-22 09:0x): a stream of a leg it owns, or one it opened
    const lines = d.readLedger.run({ input: f }), me = `paseo-${doer.id.slice(0, 7)}`;
    const owned = d.legs.run({ input: lines }).filter((g) => d.ownerOf.run({ input: { lines, id: g.leg } }).by === me).map((g) => g.leg);
    const opener = new Map(lines.filter((l) => l.kind === "open" && typeof l.stream === "string").map((l) => [l.stream, l.by]));
    const open = d.lstate.run({ input: lines }).filter((x) => x.open && (owned.some((g) => d.legOf.run({ input: { stream: x.stream, leg: g, by: "mine", streamLeg: x.leg } })) || opener.get(x.stream) === me));
    for (const x of open) d.append.run({ input: { file: f, line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), stream: x.stream, kind: "step", text: `stopped by the lead: ${why}` } } });
    d.decided.run({ input: { m, said: `doer ${doer.id} stop: ${why}` } });
    d.first.run({ input: m }).stopped([doer.id], new Date(clock.currentTimeMillis()).toISOString());
    h.say(`doer ${doer.id} of ${key} stopped: ${open.length} open ${open.length === 1 ? "stream" : "streams"} logged, revoked, archived`);
    await d.treeEnd.run({ input: { m, doer } });
    h.say(`Take it off the page's Doer: line: ${doer.id}`);
    h.say(stopLine(d.liveDoers.run({ input: { A, m } }).filter(a => a.id !== doer.id), remoteSlots(h.read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key), d.text.iso(clock.currentTimeMillis()).slice(0,10), d.pageText.run({ input: m }), d.readLedger.run({ input: f })));
    } finally { await free(); }
  },
});

/** doer set: the doer's model, effort or mode. */
export const doerSet = operation({
  label: "doer.set",
  depends: { host: host.required, paseo: paseo.required, liveDoers, pickDoer, decided, farGone },
  run: async (d, { input: { m, f, why, far, port } }: Operation.Ctx<{ m: Mission; f: Record<string, string>; why: string; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`;
    if (f.model === undefined && f.effort === undefined && f.mode === undefined) throw new Die(`give --model, --effort or --mode: mission doer set ${key} --mode <mode>`);
    // Paseo sets a model of the doer's own provider: a provider/ part would go to it as part of the model's name
    if (f.model?.includes("/") === true) throw new Die(`give the model without its provider: mission doer set ${key} --model <model>`);
    const P = port ?? await d.paseo.get().open();
    const A = await P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    const doer = d.pickDoer.run({ input: { live: d.liveDoers.run({ input: { A, m } }), id: f.id ?? "", key } });
    if (!far && P.localAgent && !await P.localAgent(doer.id)) throw new Die("manage a remote doer on its own host");
    if (P.setAgent === undefined) throw new Die("this link to Paseo cannot set a doer's model, effort or mode");
    await P.setAgent(doer.id, { ...(f.model !== undefined ? { model: f.model } : {}), ...(f.effort !== undefined ? { thinking: f.effort } : {}), ...(f.mode !== undefined ? { mode: f.mode } : {}) }).catch((e: unknown) => { throw new PaseoFail(e); });
    const now = `model ${f.model ?? doer.model ?? "?"}, effort ${f.effort ?? doer.thinking ?? "?"}, mode ${f.mode ?? doer.mode ?? "?"}`;
    d.decided.run({ input: { m, said: `doer ${doer.id} set: ${now}: ${why}` } });
    d.host.get().say(`doer ${doer.id} of ${key}: ${now}`);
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
  depends: { host: host.required, paseo: paseo.required, text, liveDoers, pickDoer, pickAsk, answerSays, allowSays, whoIs, decided, farGone },
  run: async (d, { input: { m, verdict, why, f, far, port } }: Operation.Ctx<{ m: Mission; verdict: string; why: string; f: Record<string, string>; far: Far | null; port?: PaseoPort }>): Promise<void> => {
    const key = `${m.p}/${m.s}`;
    d.answerSays.run({ input: { key, verdict, why } });
    // a far mission: its host's own port, so a doer here is never answered as the far lead's
    const P = port ?? await d.paseo.get().open();
    const A = await P.agents("all").catch((e: unknown) => { throw far !== null ? new Die(d.farGone.run({ input: { key, name: far.name } })) : e; });
    const doer = d.pickDoer.run({ input: { live: d.liveDoers.run({ input: { A, m } }), id: f.id ?? "", key } });
    if (!far && P.localAgent && !await P.localAgent(doer.id)) throw new Die("manage a remote doer on its own host");
    // labels are the agent's own to set: only a doer who.ts knows (its tag, the Doer: line, or its lead made it) gets an answer
    // a far doer's record is on its host: what the port lists of it says, its birth tag or its far lead as its parent
    const tag = d.text.get(doer.metadata, "mission"), farKnown = far !== null && ((d.text.get(tag, "key") === key && d.text.get(tag, "role") === "doer") || doer.labels["paseo.parent-agent-id"] === far.lead);
    if (!farKnown && d.whoIs.run({ input: { m, id: doer.id, tty: false } }).role !== "doer") throw new Die(`agent ${doer.id.slice(0, 7)} of ${key} is no doer who.ts knows (no tag, no Doer: line, not made by its lead): name it on the page's Doer: line first`);
    if (P.answerAgent === undefined) throw new Die("this link to Paseo cannot answer a doer's prompt");
    const ask = d.pickAsk.run({ input: { doer, ask: f.ask ?? "", key } }), name = ask.title ?? ask.name;
    if (verdict === "allow" && !await leadReviewsTool(P, doer, ask)) d.allowSays.run({ input: { key, ask, doer, far } });
    await P.answerAgent(doer.id, ask.id, { allow: verdict === "allow", why }).catch((e: unknown) => { throw new PaseoFail(e); });
    d.decided.run({ input: { m, said: `doer ${doer.id} answer ${verdict} ${name}: ${why}` } });
    d.host.get().say(`doer ${doer.id} of ${key}: ${verdict} ${name} (${ask.id})`);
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

/** doer start|stop|set|answer <project>/<slug> ... */
export const cmdDoer = operation({
  label: "cmd.doer",
  depends: { caller, cfg, host: host.required, paseo: paseo.required, doerReads, firstMove, doerArgs, split, scope, gate, levelSays, farGone, doerStart, doerStop, doerSet, doerAnswer },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<void> => {
    if (await d.doerReads.run({ input: a })) return;
    if (MOVES.some((x) => x === a[0])) return d.firstMove.run({ input: a });
    const { sub, key, text: said, more, f } = d.doerArgs.run({ input: a }), m = d.split.run({ input: key }), cap = d.cfg.doerModes ?? DOER_MODES;
    d.scope.run({ input: m });
    d.gate.run({ input: { m, a: { cmd: "doer", state: sub } } });
    // a far mission: its lead's token (the lead calls), or its lead on another host here (the human calls; server/host-start.ts)
    const fl = d.caller.remote ? null : d.host.get().farLeadOf?.(key) ?? null;
    const far: Far | null = d.caller.remote ? { serverId: d.caller.remote.host, name: d.caller.remote.name, lead: d.caller.agentId } : fl !== null ? { serverId: fl.serverId, name: fl.name, lead: fl.agentId } : null;
    // its lead runs there: an agent here (a lead's record left here) is not that lead. The human, and the far lead by its token
    if (fl !== null && d.caller.agentId !== "") throw new Die(d.levelSays.run({ input: { w: { level: 0, role: "other", why: `agent ${d.caller.agentId.slice(0, 7)} is not the lead or a doer of ${key}: read only. Ask its lead: mission send ${key} "..."` }, key, a: { cmd: "doer", state: sub } } }));
    if (f.mode !== undefined && !cap.includes(f.mode)) throw new Die(`mode ${f.mode} is above the doer cap (${cap.join(", ")}): it is the human's. Add an ask leg: mission leg ${key} ask-mode ask "doer mode ${f.mode}: <why>"`);
    // a far mission: its host's own daemon in this command's port (server/many-port.ts host); a host not in it is offline
    let port: PaseoPort | undefined;
    if (far !== null) {
      const P = await d.paseo.get().open();
      port = await P.host?.(far.serverId).catch(() => undefined);
      if (port === undefined) throw new Die(d.farGone.run({ input: { key, name: far.name } }));
    }
    const no = managementRefusal(remoteSlots(d.host.get().read(d.cfg.ledgerDir + "/.doer-tokens.json", true),key), sub, f.id);
    if (no) throw new Die(no);
    const why = f.why ?? (sub === "stop" && said !== "" ? said : "by the lead"), on = port !== undefined ? { port } : {};
    if (sub === "start") await d.doerStart.run({ input: { m, brief: said, f, why, firstMode: cap[0] ?? "auto", far, ...on } });
    else if (sub === "stop") await d.doerStop.run({ input: { m, id: f.id ?? "", why, far, ...on } });
    else if (sub === "answer") await d.doerAnswer.run({ input: { m, verdict: said, why: more, f, far, ...on } });
    else await d.doerSet.run({ input: { m, f, why, far, ...on } });
  },
});
