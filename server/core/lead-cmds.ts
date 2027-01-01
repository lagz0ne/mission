import { selectRole } from "../start-role.ts";
import { rowModel, startSays } from "../../shared/role-starts.ts";
import { isLayer, onlyAssigned, providerOf } from "../../shared/profile.ts";import { ownHome, toolSession } from "../../shared/tool-session.ts";
import { listedContexts } from "../../shared/agent-context.ts";
import { BRANCH_SYNC, branchNow, branchSays, notOurs, ownerOf } from "../../shared/branch.ts";
import { cameHome, farLines, farSpace, farTrees, HERE, notedHost } from "../../shared/far-lead.ts";
import { scheduleOf } from "../../shared/names.ts";
import { nodeLook } from "../names-file.ts";
import { homeLaunch, releaseArgs, RISK } from "../../shared/home-launch.ts";
import { endMoves } from "../../shared/move-request.ts";
import { farLeads } from "../lead-tokens.ts";
import { firstDoerAsk, noController, type Placed } from "../../shared/first-doer.ts";
import { launchStore } from "./launch-store.ts";
import { crewBook, retireFacts } from "../../shared/crew.ts";
import { controllerOf, first } from "./first-doer.ts";
import { isParked, noMail, RESTARTED } from "../../shared/review.ts";
import { coordination, leadSource, verifiedManager } from "../../shared/manager-send.ts";
import { REPORTER_README, existingReporter, projectOwner, projectChatPrompt, reporterMessage, validId, verifyReporter } from "../../shared/project-chat.ts";
// The commands that talk to Paseo about leads: start, new, send, status, list, retire, adopt, reporter.
// Each does what the bash CLI does, in the same order, and prints the same text.
import { DOER_MODES, startMode } from "../../shared/provider-mode.ts";
import { effortHolds, leadStart, leadWants } from "../../shared/role-defaults.ts";
import { startGate } from "../../shared/start-gate.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contextTokens } from "./budget.ts";
import { agentRecordsLike, activeClaims, holdClaims } from "./claims.ts";
import { callerMission, actor, agentFiles, agentRecord, agentRecords, type Ctx, Die, die, lfile, type Mission, quit, split, title, checkoutOf, worktreeMade, worktreeSetup } from "./ctx.ts";
import { collate, cps, iso, padBytes, S, tsvRead } from "./jq.ts";
import { hasData, legs, lstate, readLedger } from "./ledger.ts";
import { append, crewOut, holdLedger, roadShort } from "./ledger-cmds.ts";
import { flock } from "./lock.ts";
import { gate, whoCalls } from "./who.ts";
import { PaseoFail, type PaseoPort, type PortAgent, type PortWorkspace } from "./port.ts";
import { rules, takeover } from "./rules.ts";
import { ARCHIVE, SCHEDULE, SEND, table, WS_ARCHIVE } from "./table.ts";
import { doerCell, doerK, doerOf, doersToRetire, pageText } from "./pair.ts";

const ORDER: Record<string, number> = { running: 0, idle: 1 };
/** The rows of "paseo ls -g --label ...": the agents with these labels; the running first, then the idle, then the rest;
 *  in each group the newest first. */
export function lsRows(A: readonly PortAgent[], want: Record<string, string> = {}): PortAgent[] {
  return A.filter((a) => Object.entries(want).every(([k, v]) => a.labels[k] === v)).map((a, i) => ({ a, i }))
    .sort((x, y) => (ORDER[x.a.status] ?? 999) - (ORDER[y.a.status] ?? 999) || Date.parse(y.a.createdAt) - Date.parse(x.a.createdAt) || x.i - y.i).map((e) => e.a);
}
export const short = (id: string): string => id.slice(0, 7);
export const nameOf = (a: PortAgent): string => a.title ?? "-";
export const keyOf = (m: any): string => (m && m.project && m.slug ? `${m.project}/${m.slug}` : "");
const leadsOf = async (P: PaseoPort, m: { p: string; s: string }): Promise<PortAgent[]> => lsRows(await P.agents("ls"), { project: m.p, mission: m.s, role: "lead" });

/** The leads of a mission where the bash CLI goes on when Paseo gives none: the line of the paseo CLI, and no lead. */
async function leadsOrNone(c: Ctx, m: { p: string; s: string }): Promise<PortAgent[]> {
  try { return await leadsOf(await c.paseo(), m); } catch (err) { if (!(err instanceof PaseoFail)) throw err; c.e(`Error: ${err.message}`); return []; }
}
async function lead(c: Ctx, m: Mission): Promise<string> {
  const l = (await leadsOrNone(c, m)).map((a) => a.id);
  if (l.length === 0) die(`no lead for ${m.p}/${m.s}`);
  if (l.length !== 1) die(`more than one lead for ${m.p}/${m.s}: ${l.join("\n")}`);
  return l[0];
}
/** The workspace here whose metadata holds this mission. "" when there is none. */
export async function wsFind(P: PaseoPort, m: Mission): Promise<string> {
  const j = (await P.workspaces("all")).filter((w) => !farSpace(w) && keyOf(w.metadata?.mission) === `${m.p}/${m.s}`);
  if (j.length > 1) die(`${m.p}/${m.s} has ${j.length} workspaces: ${j.map((w) => `${S(w.name)} (${S(w.id)})`).join(", ")}. Run: mission doctor`);
  return j[0]?.id ?? "";
}
/** A workspace from before metadata: named for this mission, or the lead's own when no other open agent shares it. */
async function wsOld(c: Ctx, P: PaseoPort, m: Mission): Promise<string> {
  const W = await P.workspaces("ls"), named = W.find((w) => !farSpace(w) && w.dir === m.dir
    && (w.name === title(m) || (m.s !== "reporter" && w.name === `m: ${m.s}`) || (m.s === "reporter" && w.name === `m: ${m.p} reporter`)));
  if (named) return named.id;
  const own = (await leadsOf(P, m)).find((a) => a.status !== "closed" && a.cwd.replace(/^~/, c.cfg.home) === m.dir)?.workspaceId ?? "";
  if (own === "") return "";
  const others = (await P.agents("ls")).filter((a) => a.workspaceId === own && a.status !== "closed" && (a.labels.project !== m.p || a.labels.mission !== m.s));
  return others.length === 0 ? own : "";
}
/** A change that the bash CLI makes through its helper mission-meta: a failure is one line of that helper. */
export async function meta(c: Ctx, change: () => Promise<unknown>): Promise<boolean> {
  try { await change(); return true; } catch (err) { c.e(`mission-meta: ${(err as Error).message}`); return false; }
}
const tagOf = (m: Mission): Record<string, any> => ({ mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s } });
/** The workspace of the mission: the one with its metadata, an old one that gets the metadata now, or a new one. */
export async function ws(c: Ctx, P: PaseoPort, m: Mission): Promise<string> {
  let id = await wsFind(P, m);
  if (id === "") {
    id = await wsOld(c, P, m);
    if (id !== "") { const w = id; await meta(c, async () => { await P.setWorkspaceMetadata(w, tagOf(m)); await P.setWorkspaceTitle(w, title(m)); }); }
  }
  if (id === "") await meta(c, async () => { id = await P.createWorkspace(m.dir, title(m), tagOf(m)); });
  if (!id || id === "null") die(`could not make workspace ${title(m)}`);
  return id;
}

/** Only one start of a mission runs at a time. The lock is the one the bash CLI takes (flock on the same file). */
export async function lock(c: Ctx, m: Mission): Promise<() => Promise<void>> {
  const dir = join(c.cfg.ledgerDir, m.p);
  mkdirSync(dir, { recursive: true });
  // 5 s: a send holds it (shared) while its message goes
  return flock(join(dir, `.${m.s}.lock`), 5, () => die(`another start of ${m.p}/${m.s} runs now. Wait a minute, then: mission status ${m.p}/${m.s}`));
}
/** Why no lead of this mission may be here: it has one on another host, or may have. Read from the tokens on disk, so no
 *  caller of this core can leave it out. */
function farSaid(c: Ctx, m: Mission, me = ""): string[] {
  const key = `${m.p}/${m.s}`;
  try { const at = farLeads(c.cfg.ledgerDir, key); return farLines(key, at.far, at.parked, me); }
  catch (err) { return die(err instanceof Error ? err.message : String(err)); }
}
/** The lead id is on this machine: a ledger whose last host note names another host says so now, or no doer could start.
 *  Gives that host; "" when there was nothing to write. */
async function noteHome(c: Ctx, P: PaseoPort, m: Mission, id: string): Promise<string> {
  const f = lfile(c, m), name = notedHost(readLedger(f));
  if (name === "") return "";
  // which daemon an agent is on is known after a list of all of them
  if (P.localAgent) { await P.agents("all"); if (!(await P.localAgent(id))) return ""; }
  append(f, { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: HERE });
  return name;
}
/** Says where the lead of this mission is, when another open lead holds it. */
async function taken(c: Ctx, P: PaseoPort, m: Mission, me = ""): Promise<boolean> {
  const far = farSaid(c, m, me);
  for (const line of far) c.w(line);
  if (far.length > 0) return true;
  // before the leads are read: a launch that is known now may have its lead in that list
  const launch = homeLaunch(launchStore, c.cfg.ledgerDir, m);
  const at = await launch.settle(P);
  if (at !== "free") die(launch.refusal(at));
  const j = (await leadsOf(P, m)).filter((a) => a.status !== "closed" && a.id !== me);
  if (j.length === 0) return false;
  const names = new Map((await P.workspaces("ls")).map((w) => [w.id, w.name]));
  for (const a of j) {
    c.w(`${m.p}/${m.s} has a lead: ${short(a.id)} (${a.status}) in workspace "${S((a.workspaceId != null ? names.get(a.workspaceId) : undefined) ?? a.workspaceId)}".`);
    c.w(`Talk to it: mission send ${m.p}/${m.s} "...". Do not start a second lead.`);
    const name = await noteHome(c, P, m, a.id);
    if (name !== "") c.w(cameHome(`${m.p}/${m.s}`, name));
  }
  return true;
}
/** The key of the mission in the metadata of its lead. */
async function mtag(c: Ctx, P: PaseoPort, m: Mission, id: string, gen: string, prev: string, w: string): Promise<void> {
  if (!await meta(c, () => P.setAgentMetadata(id, { mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s, gen, prev: prev.slice(0, 7), workspace: w } })))
    c.e(`mission: could not tag ${id} with ${m.p}/${m.s}`);
}
/** Starts a lead as the human and prints its id. */
async function spawn(c: Ctx, P: PaseoPort, m: Mission, gen: string, prev: string, prompt: string, chat = false, placed?: (at: Placed) => void): Promise<void> {
  // a row that puts the lead on a profile is refused before a workspace is made, as src/mission/lead-cmds.ts does
  const named = m.s === "reporter" || c.cfg.roleLocks?.model ? "" : rowModel(c.cfg, `${m.p}/${m.s}`, "lead");
  if (isLayer(named)) die(onlyAssigned(providerOf(named), "lead"));
  const w = await ws(c, P, m);
  const labels: Record<string, string> = { project: m.p, mission: m.s, role: "lead", gen };
  if (prev !== "") labels.prev = prev.slice(0, 7);
  c.e(`Using workspace ${w}`);
  let id = "";
  const choice = c.cfg.roleStarts ? await selectRole(c.cfg, { key: m.p + "/" + m.s, role: "lead", port: P, workspace: w, dir: m.dir, now: c.now() }) : null;
  const start = choice?.start ?? leadStart(c.cfg, m.s), mode = choice?.start?.mode ?? await startMode(P, w, start.provider, start.mode);
  if (choice) {
    labels.startLogin = start.provider.split("/")[0] ?? "";
    // a profile takes no lead: the refusal below is all that is said
    if (!isLayer(start.provider)) c.e("mission: " + startSays("lead", choice.why, start.provider));
  }
  const refused = await startGate({ role: m.s === "reporter" ? "project chat" : "lead", wanted: leadWants(c.cfg, m.s, choice?.row), run: { provider: start.provider, mode },
    on: P.workspacePort ? await P.workspacePort(w).catch(() => P) : P, workspace: w, dir: m.dir });
  if (refused !== "") die(refused);
  const home = ownHome(c.cfg, existsSync), session = toolSession(c.cfg, home, crypto.randomUUID());
  if (home && !session) c.e("mission: this program cannot be named for the lead's MCP server (set the config word self): no session");
  const launch = homeLaunch(launchStore, c.cfg.ledgerDir, m);
  if (!chat) { labels.launch = launch.begin(w, gen); first(c, m).launched(labels.launch); }
  try { id = await P.run({ ...effortHolds(c.cfg, m.s, start, !!choice?.start), workspace: w, provider: start.provider, mode, thinking: start.thinking, title: title(m), labels, prompt, ...(session ? { session } : {}), ...(labels.launch ? { once: labels.launch } : {}) }); }
  catch (err) {
    c.e(`Error: ${(err as Error).message}`);
    const uncertain = labels.launch && !(await launch.refused(err, labels.launch, P));
    die(`paseo run failed for ${m.p}/${m.s}${uncertain ? ". " + launch.message : ""}`);
  }
  if (m.s === "reporter" && !validId(id)) die(`paseo run failed for ${m.p}/reporter`);
  if (labels.launch && (!validId(id) || !launch.confirm(await P.agents("ls").catch(() => []), id))) die(launch.message);
  if (placed) {
    const at = P.workspacePort ? await P.workspacePort(w).catch(() => null) : P;
    placed({ leadId: id, workspaceId: w, serverId: (await at?.serverId?.().catch(() => null)) ?? null });
  }
  await mtag(c, P, m, id, gen, prev, w);
  c.w(id);
  if (!chat) await noteHome(c, P, m, id);
}


/** git -C dir <args>: its stdout, or null when git fails or takes longer than ms (no prompt for a password). */
export const gitOut = (dir: string, args: string[], ms = 60_000): string | null => {
  const g = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: ms, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return g.status === 0 ? g.stdout : null;
};
const nonEmpty = (s: string): string[] => s.split("\n").filter((l) => l !== "");
/** The line under a mission with a worktree in status: where, on which branch, how far from origin/main (the copy from
 *  the last fetch), what is not committed (create's spec T1502, MT6; the human's yes 12-11). "" without a worktree. */
const worktreeStatus = (home: string, m: Mission): string => {
  if (!m.wt) return "";
  const lr = (gitOut(m.wt, ["rev-list", "--left-right", "--count", "origin/main...HEAD"], 10_000) ?? "").trim().split(/\s+/);
  const st = gitOut(m.wt, ["status", "--porcelain"], 10_000);
  const [behind, ahead] = lr.length === 2 ? lr : ["?", "?"], at = home !== "" && m.wt.startsWith(home + "/") ? "~" + m.wt.slice(home.length) : m.wt;
  return `        worktree ${at} on ${m.br || "?"} · ${ahead} ahead, ${behind} behind origin/main · ${st === null ? "?" : nonEmpty(st).length} uncommitted`;
};
/** A git repo of its own at dir, not a folder inside a larger one, with origin/main: a mission there may get a worktree. */
const ownRepo = (dir: string): boolean => {
  const top = (gitOut(dir, ["rev-parse", "--show-toplevel"]) ?? "").trim(), real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };
  return top !== "" && real(top) === real(dir) && gitOut(dir, ["rev-parse", "--verify", "--quiet", "origin/main"]) !== null;
};
/** The worktrees git knows of a repo, with their branch; not the repo's own folder (git lists it first). */
export const gitWorktrees = (repo: string): { dir: string; branch: string }[] =>
  (gitOut(repo, ["worktree", "list", "--porcelain"]) ?? "").split("\n\n").map((b) => ({ dir: /^worktree (.+)$/m.exec(b)?.[1] ?? "", branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? "" }))
    .filter((x) => x.dir !== "").slice(1);
/** origin/main as the remote has it now (a fetch of at most 20 s; offline: the copy from before, said once); "" when it
 *  resolves, else why not. */
function freshMain(c: Ctx, dir: string): string {
  if (gitOut(dir, ["fetch", "-q", "origin", "main"], 20_000) === null) c.e("could not fetch origin/main; using the copy from before");
  return gitOut(dir, ["rev-parse", "--verify", "--quiet", "origin/main"]) === null ? `origin/main does not resolve in ${dir}` : "";
}
/** What a worktree holds that origin/main lacks; "" for nothing. Uncommitted files; commits whose change is not on
 *  origin/main (git cherry: a commit the train rebased counts as landed; a tree that merges into origin/main as no change
 *  counts as landed too, as after a squash); .env files, which git ignores and so keeps no copy of. Other ignored files
 *  (builds, caches, node_modules) are made again. */
export function unlanded(c: Ctx, dir: string): string {
  const no = freshMain(c, dir);
  if (no !== "") return no;
  const st = gitOut(dir, ["status", "--porcelain"]), ch = gitOut(dir, ["cherry", "origin/main", "HEAD"]);
  const ig = gitOut(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--", ":(glob)**/.env*"]);
  if (st === null || ch === null || ig === null) return "git cannot tell what it holds";
  // git cherry skips a merge commit: a change made only there shows in the merge with origin/main (Fable 12-11)
  let k = nonEmpty(ch).filter((l) => l.startsWith("+")).length;
  const ahead = Number((gitOut(dir, ["rev-list", "--count", "origin/main..HEAD"]) ?? "0").trim());
  if (ahead > 0) {
    const merged = (gitOut(dir, ["merge-tree", "--write-tree", "origin/main", "HEAD"]) ?? "").split("\n")[0] ?? "", main = (gitOut(dir, ["rev-parse", "origin/main^{tree}"]) ?? "").trim();
    if (merged !== "" && merged === main) k = 0; else if (k === 0) k = ahead;
  }
  const n = nonEmpty(st).length, e = nonEmpty(ig).filter((f) => !/(^|\/)node_modules\//.test(f)).length;
  return [n > 0 ? `${n} uncommitted files` : "", k > 0 ? `${k} commits not on origin/main` : "", e > 0 ? `${e} .env files` : ""].filter((x) => x !== "").join(", ");
}
/** origin's branch, fetched now; "" when origin has none, or does not answer. */
const atOrigin = (dir: string, branch: string): string =>
  gitOut(dir, ["fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], 20_000) === null ? "" : `origin/${branch}`;
/** Puts the worktree x.dir where origin's branch is (shared/branch.ts): the line for the human is printed; a reason to stop ends the
 *  command. gone: takes a worktree away again that Paseo made on another name; true: the name is free now, ask Paseo once more. */
async function onBranch(c: Ctx, x: { branch: string; dir: string; repo: string; key: string; made: boolean }, gone?: () => Promise<unknown>, again = false): Promise<boolean> {
  const r = spawnSync("sh", ["-c", BRANCH_SYNC, "sh", x.branch, x.made ? "made" : "there"], { cwd: x.dir, encoding: "utf8", timeout: 90_000 });
  let now: ReturnType<typeof branchNow>;
  try { now = branchNow(`${r.stdout ?? ""}${r.stderr ?? ""}`); } catch (err) { return die(`could not look at ${x.branch} in ${x.dir}: ${(err as Error).message}`); }
  let stays = "";
  if (now.did === "other" && x.made) {
    try { await gone?.(); } catch (err) { stays = (err as Error).message; }
    if (again && now.at === "" && stays === "") return true;
  }
  const { stop, say } = branchSays(now, { ...x, stays });
  if (stop !== "") die(stop);
  if (say !== "") c.e(say);
  return false;
}
/** The worktree of a mission, made by Paseo on m-<slug>: that branch when the clone or origin has it, else a new one from origin/main.
 *  Paseo gives a branch that is taken another name: then the worktree goes again, and this says who has the branch. */
async function makeTree(c: Ctx, P: PaseoPort, m: Mission): Promise<{ id: string; dir: string; how: string }> {
  const branch = `m-${m.s}`, key = `${m.p}/${m.s}`;
  for (let left = 1; ; left--) {
    const mine = (gitOut(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) ?? "").trim() !== "";
    const from = mine ? "" : atOrigin(m.dir, branch) || "origin/main";
    let r = { id: "", dir: "" };
    try { r = await P.createWorktree({ repo: m.dir, branch, base: "origin/main", fresh: from === "origin/main" }); }
    catch (err) { if (err instanceof Die) throw err; c.e(`Error: ${(err as Error).message}`); die(`could not make the worktree of ${key}`); }
    if (!await onBranch(c, { branch, dir: r.dir, repo: m.dir, key, made: true }, () => P.archiveWorkspace(r.id), left > 0)) return { ...r, how: from === "" ? "" : ` from ${from}` };
  }
}
/** Stops when another Paseo made the worktree `known` on this same clone (shared/branch.ts ownerOf). */
function notFar(c: Ctx, m: Mission, known: { dir: string; branch: string }, every: readonly PortWorkspace[]): void {
  const at = every.filter((y) => y.dir === known.dir), host = ownerOf({ dir: known.dir, home: c.cfg.paseoHome, beside: c.cfg.otherHome || c.cfg.pastHome || "", mine: at.some((y) => !farSpace(y)),
    names: [...at.filter(farSpace).map(() => ""), ...farTrees(readLedger(lfile(c, m))).filter((x) => x.dir === known.dir).map((x) => x.name)] });
  if (host !== null) die(notOurs({ branch: known.branch, dir: known.dir, repo: m.dir, host, key: `${m.p}/${m.s}` }));
}
/** A mission of a project with worktrees works in its own (create's spec T1502, MT1): Paseo makes it from origin/main on
 *  branch m-<slug>, or checks out m-<slug> again when that branch is there. Each start puts it where origin's m-<slug> is, also
 *  one that is there (the rehearsal of a move, 12-26). A worktree on m-<slug> that git knows and the
 *  ledger does not (a start that stopped half way) is taken as it is, with the workspace there. Its workspace gets the
 *  mission's tag, the ledger names it, the setup of the config readies it. A mission that has one keeps it. given: the
 *  setup mission new picked; else as the ledger and the config say (worktreeSetup). */
async function worktree(c: Ctx, P: PaseoPort, m: Mission, given?: { setup: string }, restarting = false): Promise<Mission> {
  const w = given ?? worktreeSetup(c, m), key = `${m.p}/${m.s}`, branch0 = `m-${m.s}`;
  // one from before is on the name that Paseo gave it then, m-<slug>-<n>
  const sync = async (dir: string, on: string): Promise<boolean> => onBranch(c, { branch: on.startsWith(`${branch0}-`) && /^\d+$/.test(on.slice(branch0.length + 1)) ? on : branch0, dir, repo: c.cfg.projects[m.p] ?? m.dir, key, made: false });
  // a workspace of another mission there, also beside this one's: that one has the worktree, also when this ledger names it
  const owned = (dir: string, on: string, W: readonly PortWorkspace[]): PortWorkspace | undefined => {
    const here = W.filter((y) => y.dir === dir).map((at) => ({ at, tag: keyOf(at.metadata.mission) })), tag = here.find((x) => x.tag !== "" && x.tag !== key)?.tag;
    if (tag !== undefined) die(`the worktree ${dir} on ${on || branch0} has the workspace of ${tag}. Retire that, or move the worktree, then start again.`);
    return (here.find((x) => x.tag === key) ?? here[0])?.at;
  };
  if (m.wt) {
    owned(m.wt, m.br ?? "", (await P.workspaces("all")).filter((y) => !farSpace(y)));
    await sync(m.wt, m.br ?? "");
  }
  if (!w || m.s === "reporter" || m.wt) return m;
  gitOut(m.dir, ["worktree", "prune"]);
  const every = await P.workspaces("all"), W = every.filter((w) => !farSpace(w));
  // a workspace with the mission's tag: its own worktree (on m-<slug>, or m-<slug>-<n> that Paseo made), taken again;
  // anything else would make a second one, and every later lookup fail (Fable 12-11)
  const held = await wsFind(P, m), heldDir = W.find((y) => y.id === held)?.dir, all = gitWorktrees(m.dir);
  // or the one mission worktree made for the next lead, on whatever branch Paseo gave it (MT7)
  const made = worktreeMade(c, m);
  const known = all.find((x) => x.branch === branch0 && existsSync(x.dir)) ?? (made !== "" ? all.find((x) => x.dir === made && existsSync(x.dir)) : undefined)
    ?? (held !== "" ? all.find((x) => x.dir === heldDir && existsSync(x.dir)) : undefined);
  if (held !== "" && heldDir !== known?.dir) {
    const x = W.find((y) => y.id === held);
    die(`${key} has a workspace already: "${S(x?.name)}" (${held}) in ${S(x?.dir)}. A worktree needs a workspace of its own. Archive that one when nothing in it is needed (paseo workspace archive ${held}; for a worktree this deletes its folder), then start again.`);
  }
  if (known) notFar(c, m, known, every);
  let r = { id: "", dir: "" }, how = "";
  if (!known) { const made1 = await makeTree(c, P, m); r = made1; how = made1.how; }
  try {
    if (known) {
      r = { id: owned(known.dir, known.branch, W)?.id ?? "", dir: known.dir };
      if (r.id === "") r.id = await P.createWorkspace(known.dir, title(m), tagOf(m));
      how = " (there already)";
    }
  } catch (err) { if (err instanceof Die) throw err; c.e(`Error: ${(err as Error).message}`); die(`could not make the worktree of ${key}`); }
  if (!await meta(c, async () => { await P.setWorkspaceMetadata(r.id, tagOf(m)); await P.setWorkspaceTitle(r.id, title(m)); }))
    die(`could not tag workspace ${r.id} of ${r.dir} with ${key}. Start again: it takes that worktree.`);
  // with the mission's tag on it, and not before: to where origin's branch is
  if (known) await sync(known.dir, known.branch);
  const branch = (gitOut(r.dir, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim() || branch0;
  append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `worktree: ${r.dir} on ${branch}`, ...(restarting ? { pending: true } : {}) });
  c.e(`Made worktree ${r.dir} on ${branch}${how}`);
  if (w.setup !== "") {
    const s = await c.check(r.dir, w.setup, c.cfg.checkTimeoutRun);
    c.e(`Setup (${w.setup}): ${s.rc === 0 ? "ok" : `failed, rc ${s.rc}: ${s.out.trim().split("\n").pop() ?? ""}`}`);
  }
  return { ...m, dir: r.dir, hd: r.dir, wt: r.dir, br: branch };
}
/** The handoff a new lead reads: in its worktree, or, before the worktree is made, on the ref it is made from. "" when it is there. */
function noHandoff(c: Ctx, m: Mission): string {
  if (worktreeSetup(c, m) && !m.wt) {
    const branch = `m-${m.s}`, mine = (gitOut(m.dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) ?? "").trim() !== "";
    const no = mine ? "" : freshMain(c, m.dir);
    if (no !== "") return no;
    const ref = mine ? branch : "origin/main";
    const has = (at: string): boolean => at !== "" && (gitOut(m.dir, ["rev-parse", "--verify", "--quiet", `${at}:docs/handoff/${m.s}.md`]) ?? "").trim() !== "";
    return has(ref) || has(atOrigin(m.dir, branch)) ? ""
      : `docs/handoff/${m.s}.md is not on ${ref}, where the worktree of ${m.p}/${m.s} starts. Ship it first.`;
  }
  return existsSync(`${m.hd}/docs/handoff/${m.s}.md`) ? "" : `no ${m.hd}/docs/handoff/${m.s}.md`;
}
/** What retire says of a worktree. It is gone only when its folder is (Fable 12-11): Paseo's archive removes the folder of
 *  a worktree it made; one that it did not (taken "there already") git removes here, as nothing in it is left. Then the
 *  ledger says so, and its branch goes too when it is the one the ledger named for it (never main). */
function retireWorktree(c: Ctx, m: Mission, keep: string, archived: boolean, branch: string, note: (text: string) => void): string {
  const wt = m.wt ?? "", repo = c.cfg.projects[m.p] ?? "";
  let why = keep;
  if (keep === "" && existsSync(wt) && repo !== "") { const g = spawnSync("git", ["-C", repo, "worktree", "remove", wt], { encoding: "utf8" }); if (g.status !== 0) why = `git cannot remove it: ${g.stderr.trim().split("\n")[0] ?? ""}`; }
  if (keep === "" && !existsSync(wt)) {
    note(`worktree gone: ${wt}`);
    let led = "";
    try { led = readFileSync(lfile(c, m), "utf8"); } catch { /* none */ }
    const own = branch !== "" && branch !== "HEAD" && led.includes(JSON.stringify(`worktree: ${wt} on ${branch}`));
    const del = own && repo !== "" && gitOut(repo, ["branch", "-D", branch]) !== null;
    return `worktree removed: ${wt}${del ? ` and its branch ${branch}` : ""}`;
  }
  if (keep === "") return `worktree kept: ${wt} (${why || (archived ? "its workspace is archived, the folder is still there" : "no workspace of the mission holds it")})`;
  return `worktree kept: ${wt} (${why}). Ship it, then retire again; or a new lead goes on there: mission start ${m.p}/${m.s}`;
}

/** Ends the moves of this mission that a person asked for and that did not start yet, or dies. Under the lock (as src/mission/move-check.ts). */
function endOpenMoves(c: Ctx, m: Mission, word: "start" | "retire"): void {
  const dir = c.cfg.ledgerDir;
  const no = endMoves({ list: () => (existsSync(dir) ? readdirSync(dir) : []), read: (n) => launchStore.read(join(dir, n)), replace: (n, text) => launchStore.replace(join(dir, n), text) }, { mission: `${m.p}/${m.s}`, word, now: c.now() });
  if (no !== "") die(no);
}

/** start <project/slug>: a new lead from the handoff file */
export async function cmdStart(c: Ctx, a: string[]): Promise<number> {
  let m = split(c, a[0]);
  const no = noHandoff(c, m);
  if (no !== "") die(no);
  const free = await lock(c, m);
  try {
    const P = await c.paseo();
    if (await taken(c, P, m)) return 1;
    endOpenMoves(c, m, "start");
    const file = lfile(c, m), restarting = isParked(readLedger(file));
    m = await worktree(c, P, m, undefined, restarting);
    await spawn(c, P, m, "1", "", takeover(c, m), false, (x) => {
      if (restarting) append(file, { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: RESTARTED });
      first(c, m).placed(x);
    });
    return 0;
  } finally { await free(); }
}
/** worktree <project/slug>: the worktree of a mission whose lead works in the main folder (create's spec T1502, MT7; the
 *  human's yes 12-11). The lead goes on there, its checks, files and workspace too, until it retires (a Paseo agent
 *  cannot change its folder); the ledger notes the worktree as made, not as the mission's, so nothing moves under it.
 *  The next start takes the worktree on m-<slug> with the workspace Paseo made for it, as after a start that stopped. */
export async function cmdWorktree(c: Ctx, a: string[]): Promise<number> {
  const m = split(c, a[0]), key = `${m.p}/${m.s}`, branch0 = `m-${m.s}`;
  // any git project of its own may have one now (new-new); the config gives its setup
  const w = c.cfg.worktrees?.[m.p] ?? (m.s !== "reporter" && ownRepo(m.dir) ? { setup: "" } : undefined);
  if (!w || m.s === "reporter") die(`${m.p} has no worktrees in the config`);
  if (m.wt) die(`${key} works in its worktree already: ${m.wt}`);
  if (!existsSync(lfile(c, m)) && !existsSync(`${m.dir}/docs/handoff/${m.s}.md`)) die(`no mission ${key}: it has no ledger and no handoff`);
  const no = freshMain(c, m.dir);
  if (no !== "") die(no);
  const free = await lock(c, m);
  try {
    gitOut(m.dir, ["worktree", "prune"]);
    const made = worktreeMade(c, m), all = gitWorktrees(m.dir), P = await c.paseo();
    const known = all.find((x) => x.branch === branch0 && existsSync(x.dir)) ?? (made !== "" ? all.find((x) => x.dir === made && existsSync(x.dir)) : undefined);
    const every = await P.workspaces("all"), tag = known ? every.filter((y) => !farSpace(y) && y.dir === known.dir).map((y) => keyOf(y.metadata?.mission)).find((x) => x !== "" && x !== key) : undefined;
    if (known && tag !== undefined) die(`the worktree ${known.dir} on ${known.branch} has the workspace of ${tag}. Retire that, or move the worktree, then start again.`);
    if (known) notFar(c, m, known, every);
    let dir = known?.dir ?? "", how = " (there already)";
    if (!known) ({ dir, how } = await makeTree(c, P, m));
    const branch = (gitOut(dir, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim() || branch0;
    if (!known) append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: `worktree made: ${dir} on ${branch}; the next lead starts there` });
    c.e(`Made worktree ${dir} on ${branch}${how}`);
    if (w.setup !== "") {
      const s = await c.check(dir, w.setup, c.cfg.checkTimeoutRun);
      c.e(`Setup (${w.setup}): ${s.rc === 0 ? "ok" : `failed, rc ${s.rc}: ${s.out.trim().split("\n").pop() ?? ""}`}`);
    }
    c.w(`Next for the lead of ${key}: commit your own files there, write the handoff, ship what is ready. Then: mission retire ${key}, and mission start ${key} starts a new lead in the worktree.`);
    return 0;
  } finally { await free(); }
}
/** What a long run's lead reads first, before the page. */
const LONG_WORDS = "Long run. Repeat until stopped.\n";
/** new <project/slug> "<goal>" [--main] [--long] [--first-doer v1 [--doer-model <provider/model>] [--doer-effort <effort>]
 *  [--doer-mode <mode>]]: a mission with no handoff file yet. It works in a worktree of its own in any
 *  git project with origin/main (the setup from the config, or none), unless --main or the config sets the project to
 *  false: then in the project folder, and the ledger says so, so a later start keeps it there. --long: a long run, it goes
 *  on round after round; the ledger says so, and its lead's first words ask for its rounds, not Done when. A mission
 *  that has a ledger (a lead before) stays where it is: as its ledger says, or as the config says for one from before
 *  new-new (new-new). */
export async function cmdNew(c: Ctx, a: string[]): Promise<number> {
  let m = split(c, a[0]);
  const { rest: args, ask, no } = firstDoerAsk(a.slice(1), m.s, c.cfg.doerModes ?? DOER_MODES);
  if (no !== "") die(no);
  if (ask !== null) {
    gate(c, m, { cmd: "new", flags: ["--first-doer"] });
    if (await controllerOf(c) !== 1) die(noController);
  }
  const flags: string[] = args.filter((x) => x === "--main" || x === "--long"), rest = args.filter((x) => !flags.includes(x));
  const main = flags.includes("--main"), long = flags.includes("--long"), odd = rest.find((x) => x.startsWith("--"));
  const free = await lock(c, m);
  try {
    const P = await c.paseo();
    if (await taken(c, P, m)) return 1;
    if (odd !== undefined) die(`unknown flag: ${odd} (new takes --main and --long)`);
    if (!rest[0]) die("give the goal");
    // one owner of the first doer's launch, on disk before the lead: the controller when the human asked for it here,
    // else whoever starts one by hand, so an older request whose lead is gone is taken back
    const doer = first(c, m), at0 = iso(c.now());
    if (ask !== null) doer.ask(rest[0], ask, at0); else doer.cancel(at0);
    let led = false;
    const placed = (x: Placed): void => {
      led = true;
      // the controller finds the lead by itself too: a write that fails here costs the new lead nothing
      try { if (ask !== null) doer.placed(x); } catch (e) { c.e(`mission: where the lead is was not written for the first doer: ${e instanceof Error ? e.message : String(e)}`); }
    };
    try {
    const w = c.cfg.worktrees?.[m.p] ?? null, at = existsSync(lfile(c, m)) ? checkoutOf(c, m) : null;
    if (at === "worktree" && main) die(`${m.p}/${m.s} works in a worktree, its ledger says; --main does not move it`);
    // folder: the project folder with no line, as before; main: the project folder, and the ledger says so
    const can = w !== null || (at === null && ownRepo(m.dir));
    const where = m.s === "reporter" || m.wt || at === "main" ? "folder" : at === "worktree" ? "worktree"
      : !can ? "folder" : main || (c.cfg.mainOnly ?? []).includes(m.p) ? "main" : "worktree";
    if (where === "main") { append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: "checkout: main" }); c.e(`Works in the main checkout: ${m.dir}`); }
    if (where === "worktree") m = await worktree(c, P, m, at === "worktree" ? undefined : (w ?? { setup: "" }));
    let led = "";
    try { led = readFileSync(lfile(c, m), "utf8"); } catch { /* none yet */ }
    if (long && !led.includes('"text":"run: long"')) append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: "run: long" });
    await spawn(c, P, m, "1", "", `${m.s}: ${rest[0]}.
${long ? LONG_WORDS : ""}Write the mission page at the top of docs/handoff/${m.s}.md. Use docs/handoff/README.md for the rest.
Get the human's yes before anyone builds.
${rules(m, c.cfg)}`, false, placed);
    return 0;
    } catch (err) {
      // a lead that surely is not there takes its request along; one that may be there keeps it, with its one owner
      if (ask !== null && !led && !homeLaunch(launchStore, c.cfg.ledgerDir, m).pending()) doer.cancel(at0);
      throw err;
    }
  } finally { await free(); }
}

/** send <project/slug> "<text>" [--ask] */
export async function cmdSend(c: Ctx, a: string[]): Promise<void> {
  const target = split(c, a[0]);
  const flags = a.slice(1), own = flags.includes("--ask"), now = flags.includes("--now"), fyi = flags.includes("--fyi");
  const text = flags.find(x => !["--ask", "--now", "--fyi"].includes(x)) || die("give the text");
  if (fyi && now) die("give --fyi or --now, not both");
  const records = c.agentId && !c.linkedMission ? agentRecords(c.cfg, c.agentId) : [];
  if (c.farDoer) die(noMail);
  if (records.length === 1 && records[0]?.labels?.role !== "lead") {
    const key = callerMission(c);
    if (/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key) && whoCalls(c, split(c, key)).role === "doer") die(noMail);
  }
  const me = await leadSource(records, c.linkedMission, c.agentId, async () => (await c.paseo()).agents("all"), die);
  const note = coordination(me, target, text, { own, fyi, now, remote: !!c.linkedMission });
  const m = note ? split(c, `${target.p}/reporter`) : target;
  // a start or a migrate holds the mission lock: wait for it a little, then send nothing (src/mission/lead-cmds.ts cmdSend)
  mkdirSync(join(c.cfg.ledgerDir, m.p), { recursive: true });
  const unlock = await flock(join(c.cfg.ledgerDir, m.p, `.${m.s}.lock`), 20, () => die(`${m.p}/${m.s} is being started or moved now: nothing was sent. Send it again in a minute`), true);
  try {
  const P = await c.paseo();
  const roster = !note && (me.endsWith("/reporter") || m.s === "reporter") ? await P.agents("all") : null;
  if (roster && me.endsWith("/reporter")) verifyReporter(records, roster, c.agentId, me.slice(0, -"/reporter".length), die);
  const to = note
    ? await verifiedManager(m.p, () => P.agents("all"), id => agentRecords(c.cfg, id), die)
    : roster ? projectOwner(roster, m, die) : await lead(c, m);
  if (!to) return die(`no lead for ${m.p}/${m.s}`);
  let msg = note ?? text;
  if (me.endsWith("/reporter")) {
    const mp = me.slice(0, -"/reporter".length);
    if (mp !== m.p && m.s !== "reporter") die(`you are the reporter of ${mp}. For ${m.p}, send to its reporter: mission send ${m.p}/reporter "..."`);
    msg = reporterMessage(mp, text, own, c.cfg.mediator === "on");
  }
  // an agent's message waits for the end of the running turn; the human's message joins it
  const r = await P.send(to, msg, { steer: !c.agentId && !c.linkedMission, from: c.linkedMission ? "" : c.agentId });
  if (me.endsWith("/reporter")) {
    try { append(join(c.cfg.ledgerDir, me + ".jsonl"), { t: iso(c.now()), by: actor(c), kind: "sent", to: `${m.p}/${m.s}`, text, ...(own ? { ask: true } : {}) }); }
    catch { c.e("mission: message sent but the reporter ledger could not record it"); }
  }
  // Paseo 0.21 says "queued" to an idle agent too (its guidance says "is idle"): that one is sent, as the bash CLI said
  const waits = r.deliveryStatus === "queued" && !/\bis idle\b/.test(r.guidance ?? "");
  c.w(table(SEND, { agentId: to, status: waits ? "queued" : "sent",
    message: note ? `Coordination queued for ${m.p}/reporter about ${target.p}/${target.s}` : !waits ? "Message sent, not waiting for completion" : r.guidance ?? "Message queued for delivery after the current turn ends" }));
  } finally { await unlock(); }
}

// DOER and the doer's half of CTX: the pair is first class (the human, 12-21 14:40; docs/handoff/mediator-2.md)
const STATUS_W = [7, 24, 8, 8, 20, 4, 10, 6];
const statusLine = (v: string[]): string => v.map((x, i) => (i < STATUS_W.length ? padBytes(x, STATUS_W[i]) : x)).join(" ");
/** The age of an agent in hours, as: floor((now - CreatedAt) / 3600) */
const ageH = (c: Ctx, a: PortAgent): string => { const t = Date.parse(a.createdAt.replace(/\.[0-9]+Z$/, "Z")); return Number.isNaN(t) ? "" : String(Math.floor((c.now() - t) / 3600_000)); };

/** status [project/slug] */
export async function cmdStatus(c: Ctx, a: string[]): Promise<void> {
  const want: Record<string, string> = { role: "lead" };
  if (a.length > 0) { const m = split(c, a[0]); want.project = m.p; want.mission = m.s; }
  c.w(statusLine(["PROJECT", "MISSION", "LEAD", "STATUS", "DOER", "GEN", "CTX", "AGE-H", "ROAD"]));
  // a doer can run in the background: its finder reads every agent that is not archived (view all)
  const P = await c.paseo(), A = await P.agents("ls"), all = await P.agents("all"), seen = listedContexts([...A, ...all]);
  for (const r of lsRows(A, want)) {
    if (!a.length && r.labels.mission === "reporter") continue;
    const [id, pr, mi, st, gen] = tsvRead([r.id, r.labels.project, r.labels.mission, r.status, r.labels.gen ?? "?"], 5);
    const road = roadShort(legs(readLedger(join(c.cfg.ledgerDir, pr, mi + ".jsonl"))));
    let page = "";
    try { page = pageText(split(c, `${pr}/${mi}`)); } catch (err) { if (!(err instanceof Die)) throw err; }
    const doer = doerOf(c.cfg, all, { p: pr, s: mi }, page, seen), dk = doerK(doer);
    c.w(statusLine([pr, mi, short(id), st, doerCell(doer), gen, `${Math.trunc((seen.get(id) ?? contextTokens(c.cfg, id)) / 1000)}k/${dk === null ? "-" : `${dk}k`}`, ageH(c, r), road]));
    let wl = "";
    try { wl = worktreeStatus(c.cfg.home, split(c, `${pr}/${mi}`)); } catch (err) { if (!(err instanceof Die)) throw err; }
    if (wl !== "") c.w(wl);
    for (const l of crewOut(c, { p: pr, s: mi })) c.w("        " + l);
  }
}

/** The names of the handoff files of a project, in glob order. */
function handoffs(dir: string): string[] {
  try { return readdirSync(join(dir, "docs", "handoff")).filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(collate).map((n) => n.slice(0, -3)).filter((s) => s !== "README"); }
  catch { return []; }
}
/** list: local handoffs and unarchived leads, one row per mission */
export async function cmdList(c: Ctx): Promise<void> {
  const rows = new Map<string, { p: string; s: string; ids: Set<string> }>();
  const row = (p: string, s: string) => {
    const key = JSON.stringify([p, s]);
    const entry = rows.get(key) ?? { p, s, ids: new Set<string>() };
    rows.set(key, entry);
    return entry.ids;
  };
  for (const [p, d] of Object.entries(c.cfg.projects)) for (const s of handoffs(d)) if (s !== "reporter") row(p, s);
  // A linked or background lead can be the only evidence of its mission on this machine.
  let empty = "-";
  try {
    const A = await (await c.paseo()).agents("all");
    for (const { id, labels } of lsRows(A, { role: "lead" })) {
      const p = labels.project, s = labels.mission;
      if (![p, s, id].every((name) => typeof name === "string" && name.trim() !== "" && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) || /\s/.test(id)) continue;
      if (s !== "reporter") row(p, s).add(id);
    }
  } catch (err) {
    // Keep the blank ID and error per handoff when discovery fails.
    if (!(err instanceof PaseoFail) || rows.size === 0) throw err;
    empty = "";
    for (const _ of rows) c.e(`Error: ${err.message}`);
  }
  const out = Array.from(rows.values(), ({ p, s, ids }) => `${padBytes(p, 7)} ${padBytes(s, 28)} ${Array.from(ids, short).join(",") || empty}`);
  for (const l of out.sort(collate)) c.w(l);
}

/** The files the leads of a mission edited (Edit/Write only; Bash and REPL edits are not seen) and that are still
 *  uncommitted, in the order of git status. */
function dirtyOf(c: Ctx, m: Mission, ids: string[]): string[] {
  const f = lfile(c, m);
  if (m.dir === "" || !existsSync(join(m.dir, ".git")) || !hasData(f)) return [];
  const bys = [...new Set(readLedger(f).map((l) => (typeof l.by === "string" && l.by.startsWith("paseo-") ? l.by.slice(6) : "")).filter((x) => x !== ""))].sort();
  const ed: string[] = [];
  for (const id of [...ids, ...bys]) {
    const recs = agentRecordsLike(c.cfg, id);
    // bash: an author with no agent record makes cat fail, and set -e ends retire there, before it writes (a bug, kept)
    if (recs.length === 0) quit();
    const st = recs[0].persistence?.sessionId;
    if (st == null || st === false || st === "") continue;
    let dirs: string[] = [];
    try { dirs = readdirSync(join(c.cfg.claudeHome, "projects")).sort(collate); } catch { /* none */ }
    for (const d of dirs) {
      const w = join(c.cfg.claudeHome, "projects", d, `${st}.jsonl`);
      if (!existsSync(w)) continue;
      for (const hit of readFileSync(w, "utf8").matchAll(/"(file_path|notebook_path)":"[^"]+"/g)) ed.push(hit[0].split('"')[3]);
    }
  }
  const want = new Set(ed.filter((x) => x.startsWith(m.dir + "/")).map((x) => x.slice(m.dir.length + 1)));
  if (want.size === 0) return [];
  const g = spawnSync("git", ["-C", m.dir, "status", "--porcelain"], { encoding: "utf8" });
  return g.stdout.split("\n").filter((l) => l !== "").map((l) => l.slice(3).replace(/.* -> /, "")).filter((x) => want.has(x));
}

/** The leads of a mission that Paseo lists no more, by their records: made after its last retired line (one with no createdAt too: better a
 *  file listed once more than a file lost). The same as src/mission/lead-cmds.ts cmdRetire. */
function leadsGone(c: Ctx, m: Mission, ids: readonly string[]): string[] {
  const f = lfile(c, m), last = hasData(f) ? readLedger(f).filter((l) => l.kind === "step" && l.stream === "-" && S(l.text).startsWith("retired: ")).at(-1) : undefined, since = Date.parse(S(last?.t ?? ""));
  const out = new Set<string>();
  for (const file of agentFiles(c.cfg, (n) => n.endsWith(".json"))) {
    let r: Record<string, any> | null = null;
    try { r = JSON.parse(readFileSync(file, "utf8")); } catch { /* none */ }
    const l = r?.labels ?? {}, id = String(r?.id ?? ""), made = Date.parse(String(r?.createdAt ?? ""));
    if (id !== "" && (l.role === "lead" || l.role === "retired") && l.project === m.p && l.mission === m.s && !ids.includes(id) && (Number.isNaN(since) || Number.isNaN(made) || made > since)) out.add(id);
  }
  return [...out];
}

/** Frees a lead launch that nobody can speak for, on the human's word (shared/home-launch.ts release). Under the lock. */
async function release(c: Ctx, P: PaseoPort, m: Mission): Promise<void> {
  const r = await homeLaunch(launchStore, c.cfg.ledgerDir, m).release(P, c.now());
  if (r.no !== "") die(r.no);
  if (r.note !== "") append(lfile(c, m), { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: r.note });
  c.w(r.said);
}
/** lead release <project/slug> --accept-late-risk: the human gives up a lead launch at home that stays unknown. */
export async function cmdLead(c: Ctx, a: string[]): Promise<void> {
  const { key, no } = releaseArgs(a);
  if (no !== "") die(no);
  const m = split(c, key);
  gate(c, m, { cmd: "lead", state: "release" });
  const free = await lock(c, m);
  try { await release(c, await c.paseo(), m); } finally { await free(); }
}

/** What a retire writes: its claims freed, each open stream parked, the retired line. Both locks, and the ledger read
 *  under them: a claim, an open or a log that ran beside the retire is in it. No other command takes both. */
async function endLedger(c: Ctx, m: Mission, now: string, dirty: string[]): Promise<{ n: number; held: string }> {
  const f = lfile(c, m), by = actor(c), freeClaims = await holdClaims(c, m.p);
  try {
    const free = await holdLedger(c, m);
    try {
      const paths: string[] = hasData(f) ? [...(activeClaims(readLedger(f)) ?? new Map()).keys()] : [], held = paths.join(" ");
      if (held !== "") append(f, { t: now, by, kind: "free", files: paths });
      let n = 0;
      for (const x of lstate(readLedger(f)).filter((x) => x.open)) {
        const [st, last] = tsvRead([x.stream, cps(S(x.last).replace(/[\t\n]/g, " ")).slice(0, 160).join("")], 2);
        if (st === "") continue;
        n++;
        append(f, { t: now, by, stream: st, kind: "step", text: `parked at retire. Last: ${last}` });
      }
      const files = dirty.length > 0 ? `${dirty.length} (${dirty.slice(0, 15).map((x) => x + " ").join("")})` : "none";
      append(f, { t: now, by, stream: "-", kind: "step", text: `retired: ${n} open streams parked; claims freed: ${held || "none"}; uncommitted files its leads edited: ${files}. Start again: mission start ${m.p}/${m.s}` });
      return { n, held };
    } finally { await free(); }
  } finally { await freeClaims(); }
}

/** retire <project/slug> [--accept-late-risk]: the mission is done or parked. The flag gives up a lead launch that stays unknown. Its claims end; its open streams stay open, marked parked, for its next lead. */
export async function cmdRetire(c: Ctx, a: string[]): Promise<void> {
  const k = a[0] ?? "", p0 = k.split("/")[0];
  // a ledger with no checkout (all/reporter)
  const m: Mission = k.includes("/") && !c.cfg.projects[p0] && existsSync(join(c.cfg.ledgerDir, p0))
    ? { p: p0, s: k.slice(p0.length + 1), dir: "", hd: "" } : split(c, a[0] ?? die("give <project>/<slug>"));
  // the human's (roles-build.3): a lead leaves it to the human
  gate(c, m, { cmd: "retire" });
  // always under the lock, taken before Paseo is read, as src/mission does it: no start, move or launch of the mission runs beside this.
  // The ledger is ended after the archive, so a lead that started between the two would lose its claims. A first doer that is still
  // asked for ends with its lead, and its record is written only under the lock; a lead launch that nobody can speak for is settled there too
  const asked = first(c, m), launch = homeLaunch(launchStore, c.cfg.ledgerDir, m);
  const book = (hand: "doer" | "reviewer") => crewBook(launchStore, c.cfg.ledgerDir, m, die, hand);
  const doers = book("doer"), crews = [doers, book("reviewer")], free = await lock(c, m);
  try {
  // its lead on another host is not in this core's lists: a retire here would leave it live, with its claims free. Under the lock, so a
  // start on a host that ran when this came is in it
  const far = farSaid(c, m);
  if (far.length > 0) die(`${far[0]} This command does not reach that host: run mission retire ${m.p}/${m.s} with the installed mission command`);
  const now = iso(c.now()), P = await c.paseo();
  // before the leads are read: a launch that is known now may have its lead in that list
  const at = await launch.settle(P);
  if (at !== "free") { if (a.includes(RISK)) await release(c, P, m); else die(launch.refusal(at, true)); }
  const leads = await leadsOf(P, m), ids = leads.map((l) => l.id);
  for (const l of leads) if (l.status === "running") die(`lead ${short(l.id)} is running. Let it end its turn, or stop it: paseo stop ${short(l.id)}. Then retire.`);
  endOpenMoves(c, m, "retire");
  // with the leads that a retire before this one archived and then stopped: Paseo lists them no more, their edits are this one's too
  const dirty = dirtyOf(c, m, [...ids, ...leadsGone(c, m, ids)]), f = lfile(c, m);
  const own = scheduleOf(nodeLook, c.cfg, m);
  for (const s of await P.schedules()) if (s.status !== "completed" && (s.agentId ? ids.includes(s.agentId) : own(s.name, s.cwd, s.serverId ? "" : m.dir))) c.w(table(SCHEDULE, await P.pauseSchedule(s.id, s.agentId)));
  for (const id of ids) {
    let at = "";
    try { at = await P.archiveAgent(id); } catch (err) { c.e(`Error: ${(err as Error).message}`); die(`could not archive lead ${short(id)}`); }
    c.w(table(ARCHIVE, { agentId: id, status: "archived", archivedAt: at }));
    try { await P.updateAgent(id, { labels: { role: "retired" } }); } catch (err) { if (!(err instanceof PaseoFail)) throw err; c.e(`Error: ${err.message}`); }
  }
  // the doer goes with its lead (the pair, mission/mediator-2): Paseo's archive ends its turn, as a lead's
  // background doers too (view all), and the one the page names (pair.ts doersToRetire)
  const ofMission = (pid: string): boolean => { const r = agentRecord(c.cfg, pid); return r?.labels?.project === m.p && r?.labels?.mission === m.s; };
  const went: string[] = [];
  const list = (dir: string) => { try { return readdirSync(dir); } catch { return null; } };
  const places = doers.look(), facts = await retireFacts(P, launchStore, list, c.cfg.ledgerDir, m.p + "/" + m.s, places);
  const retiring = doersToRetire(await P.agents("all"), m, pageText(m), ids, ofMission, places, facts);
  for (const line of retiring.running) c.w(line);
  for (const d of retiring.archive) {
    let at = "";
    try { at = await P.archiveAgent(d.id); } catch (err) { c.e(`Error: ${(err as Error).message}`); die(`could not archive doer ${short(d.id)}`); }
    c.w(table(ARCHIVE, { agentId: d.id, status: "archived", archivedAt: at }));
    went.push(d.id);
  }
  for (const x of crews) x.end();
  asked.stopped(went, new Date(c.now()).toISOString(), true);
  // the ledger only after the schedules and the agents, as src/mission does it: a retire that a refusal stopped leaves the mission as
  // it is, claims and streams too, and a "retired" line would wake the project's chat. Run again, it does the rest and writes it then
  const { n, held } = await endLedger(c, m, now, dirty);
  // a worktree goes with its workspace (Paseo removes the folder, uncommitted files too), so only when it holds
  // nothing that origin/main lacks (MT5); else it stays for a ship or the next lead
  const keep = m.wt ? unlanded(c, m.wt) : "", branch = m.wt ? (gitOut(m.wt, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "").trim() : "";
  let archived = false;
  if (m.dir !== "" && keep === "") { const w = await wsFind(P, m); if (w !== "") { c.w(table(WS_ARCHIVE, { workspaceId: w, status: "archived", archivedAt: await P.archiveWorkspace(w) })); archived = true; } }
  c.w(`retired ${m.p}/${m.s}: ${n} open streams parked, claims freed: ${held || "none"}`);
  if (m.wt) c.w(retireWorktree(c, m, keep, archived, branch, (text) => append(f, { t: now, by: actor(c), stream: "-", kind: "step", text })));
  if (dirty.length > 0) { c.w(`uncommitted files its leads edited (still in ${m.dir}; ship them, or a lead takes them):`); for (const x of dirty) c.w(`  ${x}`); }
  } finally { await free(); }
}

/** adopt <project/slug>: this chat becomes the lead of the mission (the only way to take over by hand) */
export async function cmdAdopt(c: Ctx, a: string[]): Promise<number> {
  const m = split(c, a[0] ?? die("give <project>/<slug>")), me = c.agentId;
  if (!me) die("adopt runs inside the chat that becomes the lead (no PASEO_AGENT_ID here)");
  const free = await lock(c, m);
  try {
    const P = await c.paseo();
    if (await taken(c, P, m, me)) return 1;
    let g = 0;
    for (const x of lsRows(await P.agents("ls"), { project: m.p, mission: m.s })) { const n = x.labels.gen ? Number(x.labels.gen) : 0; if (Number.isFinite(n) && n > g) g = n; }
    const gen = String(g + 1);
    const file = lfile(c, m), restarting = isParked(readLedger(file));
    await P.updateAgent(me, { name: title(m), labels: { project: m.p, mission: m.s, role: "lead", gen } });
    const row = (await P.agents("ls")).find((x) => x.id === me), w = row ? S(row.workspaceId) : "";
    if (restarting) append(file, { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: RESTARTED });
    await noteHome(c, P, m, me);
    let mine = await wsFind(P, m);
    if (mine === "") {
      if ((await P.agents("ls")).filter((x) => x.workspaceId === w && x.status !== "closed" && x.id !== me).length === 0) {
        if (!await meta(c, async () => { await P.setWorkspaceMetadata(w, tagOf(m)); await P.setWorkspaceTitle(w, title(m)); })) return 2;
        mine = w;
      } else c.w(`This chat shares its workspace with other chats. It stays the lead here; the next lead of ${m.p}/${m.s} gets its own workspace "${title(m)}".`);
    } else if (mine !== w) c.w(`${m.p}/${m.s} has its workspace ${mine}; this chat sits in ${w} (Paseo cannot move a chat). The next lead goes to ${mine}.`);
    await mtag(c, P, m, me, gen, "", mine || w);
    const at = P.workspacePort ? await P.workspacePort(w).catch(() => null) : P;
    first(c, m).placed({ leadId: me, workspaceId: w, serverId: (await at?.serverId?.().catch(() => null)) ?? null });
    c.w(`${short(me)} is the lead of ${m.p}/${m.s} (gen ${gen}). Next: mission road ${m.p}/${m.s}`);
    return 0;
  } finally { await free(); }
}

/** reporter <project>: start the reporter of a project, or show its lead */
export async function cmdReporter(c: Ctx, a: string[]): Promise<void> {
  if (!a[0]) die("give the project: mission reporter <project>");
  const m = split(c, `${a[0]}/reporter`), hand = `${m.hd}/docs/handoff`;
  const dir = join(c.cfg.ledgerDir, m.p);
  mkdirSync(dir, { recursive: true });
  const free = await flock(join(dir, ".reporter.lock"), 30, () => die(`${m.p}/reporter is busy. Try again in a minute.`));
  try {
    const P = await c.paseo(), launch = homeLaunch(launchStore, c.cfg.ledgerDir, m);
    const at = await launch.settle(P, "all");
    if (at !== "free") die(launch.refusal(at));
    const reuse = existingReporter(await P.agents("all"), m.p, die);
    mkdirSync(hand, { recursive: true });
    if (!existsSync(`${hand}/README.md`)) writeFileSync(`${hand}/README.md`, REPORTER_README + "\n");
    const file = lfile(c, m), restarting = isParked(readLedger(file));
    if (!reuse) {
      await spawn(c, P, m, "1", "", projectChatPrompt(m, existsSync(`${hand}/reporter.md`), rules(m, c.cfg)), true);
    }
    if (restarting) append(file, { t: iso(c.now()), by: actor(c), stream: "-", kind: "step", text: RESTARTED });
    if (reuse) c.w(reuse);
  } finally { await free(); }
}
