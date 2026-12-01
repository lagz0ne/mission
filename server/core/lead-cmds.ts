// The commands that talk to Paseo about leads: start, new, send, status, list, retire, adopt, reporter.
// Each does what the bash CLI does, in the same order, and prints the same text.
import { spawn as startProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contextTokens } from "./budget.ts";
import { actor, agentRecord, type Ctx, die, type Mission, split, title } from "./ctx.ts";
import { collate, iso, padBytes, S, tsvRead } from "./jq.ts";
import { legs, readLedger } from "./ledger.ts";
import { append, roadShort } from "./ledger-cmds.ts";
import { PaseoFail, type PaseoPort, type PortAgent } from "./port.ts";
import { rules, takeover } from "./rules.ts";
import { ARCHIVE, SCHEDULE, SEND, table, WS_ARCHIVE } from "./table.ts";
import { REPORTER_README } from "./texts.ts";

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
/** The workspace whose metadata holds this mission. "" when there is none. */
export async function wsFind(P: PaseoPort, m: Mission): Promise<string> {
  const j = (await P.workspaces("all")).filter((w) => keyOf(w.metadata?.mission) === `${m.p}/${m.s}`);
  if (j.length > 1) die(`${m.p}/${m.s} has ${j.length} workspaces: ${j.map((w) => `${S(w.name)} (${S(w.id)})`).join(", ")}. Run: mission doctor`);
  return j[0]?.id ?? "";
}
/** A workspace from before metadata: named for this mission, or the lead's own when no other open agent shares it. */
async function wsOld(c: Ctx, P: PaseoPort, m: Mission): Promise<string> {
  const named = (await P.workspaces("ls")).find((w) => w.dir === m.dir
    && (w.name === title(m) || (m.s !== "reporter" && w.name === `m: ${m.s}`) || (m.s === "reporter" && w.name === `m: ${m.p} reporter`)));
  if (named) return named.id;
  const own = (await leadsOf(P, m)).find((a) => a.status !== "closed" && a.cwd.replace(/^~/, c.cfg.home) === m.dir)?.workspaceId ?? "";
  if (own === "") return "";
  const others = (await P.agents("ls")).filter((a) => a.workspaceId === own && a.status !== "closed" && (a.labels.project !== m.p || a.labels.mission !== m.s));
  return others.length === 0 ? own : "";
}
/** A change that the bash CLI makes through its helper mission-meta: a failure is one line of that helper. */
async function meta(c: Ctx, change: () => Promise<unknown>): Promise<boolean> {
  try { await change(); return true; } catch (err) { c.e(`mission-meta: ${(err as Error).message}`); return false; }
}
const tagOf = (m: Mission): Record<string, any> => ({ mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s } });
/** The workspace of the mission: the one with its metadata, an old one that gets the metadata now, or a new one. */
async function ws(c: Ctx, P: PaseoPort, m: Mission): Promise<string> {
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
async function lock(c: Ctx, m: Mission): Promise<() => Promise<void>> {
  const dir = join(c.cfg.ledgerDir, m.p), f = join(dir, `.${m.s}.lock`);
  mkdirSync(dir, { recursive: true });
  const busy = (): never => die(`another start of ${m.p}/${m.s} runs now. Wait a minute, then: mission status ${m.p}/${m.s}`);
  const got = await new Promise<(() => Promise<void>) | "busy" | "no flock">((done) => {
    // the child holds the lock while its stdin is open; it lets go when this process ends, however it ends
    const ch = startProcess("flock", ["-n", f, "sh", "-c", "echo ok; read x"], { stdio: ["pipe", "pipe", "ignore"] });
    ch.on("error", () => done("no flock"));
    // letting go is done only when the child is gone: the next start in this process must find the lock free
    ch.stdout.once("data", () => done(() => new Promise<void>((gone) => { if (ch.exitCode !== null || ch.signalCode !== null) return gone(); ch.once("close", () => gone()); ch.stdin.end(); })));
    ch.on("close", () => done("busy"));
  });
  if (got === "busy") return busy();
  if (got !== "no flock") return got;
  // a box with no flock: a folder is the lock; one older than 10 minutes was left behind
  const d = f + ".d";
  try { if (Date.now() - statSync(d).mtimeMs > 600_000) rmdirSync(d); } catch { /* none */ }
  try { mkdirSync(d); } catch { return busy(); }
  return async () => { try { rmdirSync(d); } catch { /* gone */ } };
}
/** Says where the lead of this mission is, when another open lead holds it. */
async function taken(c: Ctx, P: PaseoPort, m: Mission, me = ""): Promise<boolean> {
  const j = (await leadsOf(P, m)).filter((a) => a.status !== "closed" && a.id !== me);
  if (j.length === 0) return false;
  const names = new Map((await P.workspaces("ls")).map((w) => [w.id, w.name]));
  for (const a of j) {
    c.w(`${m.p}/${m.s} has a lead: ${short(a.id)} (${a.status}) in workspace "${S((a.workspaceId != null ? names.get(a.workspaceId) : undefined) ?? a.workspaceId)}".`);
    c.w(`Talk to it: mission send ${m.p}/${m.s} "...". Do not start or take over a second lead.`);
  }
  return true;
}
/** The key of the mission in the metadata of its lead. */
async function mtag(c: Ctx, P: PaseoPort, m: Mission, id: string, gen: string, prev: string, w: string): Promise<void> {
  if (!await meta(c, () => P.setAgentMetadata(id, { mission: { key: `${m.p}/${m.s}`, project: m.p, slug: m.s, gen, prev: prev.slice(0, 7), workspace: w } })))
    c.e(`mission: could not tag ${id} with ${m.p}/${m.s}`);
}
/** Starts a lead as the human and prints its id. */
async function spawn(c: Ctx, P: PaseoPort, m: Mission, gen: string, prev: string, prompt: string): Promise<void> {
  const w = await ws(c, P, m);
  const labels: Record<string, string> = { project: m.p, mission: m.s, role: "lead", gen };
  if (prev !== "") labels.prev = prev.slice(0, 7);
  c.e(`Using workspace ${w}`);
  let id = "";
  try { id = await P.run({ workspace: w, provider: c.cfg.lead, mode: c.cfg.mode, thinking: m.s === "reporter" ? c.cfg.reporterThinking : c.cfg.thinking, title: title(m), labels, prompt }); }
  catch (err) { c.e(`Error: ${(err as Error).message}`); die(`paseo run failed for ${m.p}/${m.s}`); }
  await mtag(c, P, m, id, gen, prev, w);
  c.w(id);
}

/** start <project/slug>: a new lead from the handoff file */
export async function cmdStart(c: Ctx, a: string[]): Promise<number> {
  const m = split(c, a[0]);
  if (!existsSync(`${m.hd}/docs/handoff/${m.s}.md`)) die(`no ${m.hd}/docs/handoff/${m.s}.md`);
  const free = await lock(c, m);
  try {
    const P = await c.paseo();
    if (await taken(c, P, m)) return 1;
    await spawn(c, P, m, "1", "", takeover(c, m));
    return 0;
  } finally { await free(); }
}
/** new <project/slug> "<goal>": a mission with no handoff file yet */
export async function cmdNew(c: Ctx, a: string[]): Promise<number> {
  const m = split(c, a[0]);
  const free = await lock(c, m);
  try {
    const P = await c.paseo();
    if (await taken(c, P, m)) return 1;
    if (!a[1]) die("give the goal");
    await spawn(c, P, m, "1", "", `${m.s}: ${a[1]}.
Write the mission page and get the human's yes. Then create docs/handoff/${m.s}.md from docs/handoff/README.md and keep it current.
${rules(m)}`);
    return 0;
  } finally { await free(); }
}

/** send <project/slug> "<text>" [--ask] */
export async function cmdSend(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]);
  let own = false; const rest: string[] = [];
  for (const x of a.slice(1)) { if (x === "--ask") own = true; else rest.push(x); }
  const text = rest[0] || die("give the text");
  const to = await lead(c, m), P = await c.paseo();
  let me = "";
  if (c.agentId) { const r = agentRecord(c.cfg, c.agentId); if (r) me = `${r.labels?.project || ""}/${r.labels?.mission || ""}`; }
  let msg = text;
  if (me.endsWith("/reporter")) {
    const mp = me.slice(0, -"/reporter".length);
    if (mp !== m.p && m.s !== "reporter") die(`you are the reporter of ${mp}. For ${m.p}, send to its reporter: mission send ${m.p}/reporter "..."`);
    msg = own ? `Question from the reporter of ${mp} (its own question, not the human's word; answer with: mission send ${me} "..."): ${text}` : `From the reporter of ${mp} (the human's word): ${text}`;
    append(join(c.cfg.ledgerDir, me + ".jsonl"), { t: iso(c.now()), by: actor(c), kind: "sent", to: `${m.p}/${m.s}`, text, ...(own ? { ask: true } : {}) });
  }
  // an agent's message waits for the end of the running turn; the human's message joins it
  const r = await P.send(to, msg, { steer: !c.agentId, from: c.agentId });
  c.w(table(SEND, { agentId: to, status: r.deliveryStatus ?? "sent",
    message: r.deliveryStatus !== "queued" ? "Message sent, not waiting for completion" : r.guidance ?? "Message queued for delivery after the current turn ends" }));
}

const STATUS_W = [7, 24, 8, 8, 4, 6, 6];
const statusLine = (v: string[]): string => v.map((x, i) => (i < STATUS_W.length ? padBytes(x, STATUS_W[i]) : x)).join(" ");
/** The age of an agent in hours, as: floor((now - CreatedAt) / 3600) */
const ageH = (c: Ctx, a: PortAgent): string => { const t = Date.parse(a.createdAt.replace(/\.[0-9]+Z$/, "Z")); return Number.isNaN(t) ? "" : String(Math.floor((c.now() - t) / 3600_000)); };

/** status [project/slug] */
export async function cmdStatus(c: Ctx, a: string[]): Promise<void> {
  const want: Record<string, string> = { role: "lead" };
  if (a.length > 0) { const m = split(c, a[0]); want.project = m.p; want.mission = m.s; }
  c.w(statusLine(["PROJECT", "MISSION", "LEAD", "STATUS", "GEN", "CTX", "AGE-H", "ROAD"]));
  const P = await c.paseo();
  for (const r of lsRows(await P.agents("ls"), want)) {
    const [id, pr, mi, st, gen] = tsvRead([r.id, r.labels.project, r.labels.mission, r.status, r.labels.gen ?? "?"], 5);
    const road = roadShort(legs(readLedger(join(c.cfg.ledgerDir, pr, mi + ".jsonl"))));
    c.w(statusLine([pr, mi, short(id), st, gen, `${Math.trunc(contextTokens(c.cfg, id) / 1000)}k`, ageH(c, r), road]));
  }
}

/** The names of the handoff files of a project, in glob order. */
function handoffs(dir: string): string[] {
  try { return readdirSync(join(dir, "docs", "handoff")).filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(collate).map((n) => n.slice(0, -3)).filter((s) => s !== "README"); }
  catch { return []; }
}
/** list: each handoff file and its lead */
export async function cmdList(c: Ctx): Promise<void> {
  const out: string[] = [];
  for (const [p, d] of Object.entries(c.cfg.projects)) for (const s of handoffs(d)) {
    // a read that fails leaves the place of the lead empty; no lead is "-"
    let ids: string;
    try { ids = (await leadsOf(await c.paseo(), { p, s })).map((x) => short(x.id)).join(",") || "-"; } catch (err) { if (!(err instanceof PaseoFail)) throw err; c.e(`Error: ${err.message}`); ids = ""; }
    out.push(`${padBytes(p, 7)} ${padBytes(s, 28)} ${ids}`);
  }
  for (const l of out.sort(collate)) c.w(l);
}

/** retire <project/slug>: the mission is done or parked */
export async function cmdRetire(c: Ctx, a: string[]): Promise<void> {
  const m = split(c, a[0]), P = await c.paseo();
  for (const s of (await P.schedules()).filter((x) => (x.name ?? "").startsWith(`m: ${m.s} ·`))) c.w(table(SCHEDULE, await P.pauseSchedule(s.id)));
  for (const l of await leadsOf(P, m)) {
    await P.updateAgent(l.id, { labels: { role: "retired" } });
    const stop = (): never => die(`lead ${short(l.id)} is running. Stop it first: paseo stop ${short(l.id)}`);
    if (l.status === "running") {
      c.e(`Error: Agent ${short(l.id)} is currently running`);
      c.e("Use --force to archive a running agent (it will interrupt the active run), or stop it first with: paseo agent stop. Use paseo agent delete to hard-delete it.");
      stop();
    }
    let at = "";
    try { at = await P.archiveAgent(l.id); } catch (err) { c.e(`Error: ${(err as Error).message}`); stop(); }
    c.w(table(ARCHIVE, { agentId: l.id, status: "archived", archivedAt: at }));
  }
  const w = await wsFind(P, m);
  if (w !== "") c.w(table(WS_ARCHIVE, { workspaceId: w, status: "archived", archivedAt: await P.archiveWorkspace(w) }));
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
    await P.updateAgent(me, { name: title(m), labels: { project: m.p, mission: m.s, role: "lead", gen } });
    const row = (await P.agents("ls")).find((x) => x.id === me), w = row ? S(row.workspaceId) : "";
    let mine = await wsFind(P, m);
    if (mine === "") {
      if ((await P.agents("ls")).filter((x) => x.workspaceId === w && x.status !== "closed" && x.id !== me).length === 0) {
        if (!await meta(c, async () => { await P.setWorkspaceMetadata(w, tagOf(m)); await P.setWorkspaceTitle(w, title(m)); })) return 2;
        mine = w;
      } else c.w(`This chat shares its workspace with other chats. It stays the lead here; the next lead of ${m.p}/${m.s} gets its own workspace "${title(m)}".`);
    } else if (mine !== w) c.w(`${m.p}/${m.s} has its workspace ${mine}; this chat sits in ${w} (Paseo cannot move a chat). The next lead goes to ${mine}.`);
    await mtag(c, P, m, me, gen, "", mine || w);
    c.w(`${short(me)} is the lead of ${m.p}/${m.s} (gen ${gen}). Next: mission road ${m.p}/${m.s}`);
    return 0;
  } finally { await free(); }
}

/** reporter <project>: start the reporter of a project, or show its lead */
export async function cmdReporter(c: Ctx, a: string[]): Promise<void> {
  if (!a[0]) die("give the project: mission reporter <project>");
  const m = split(c, `${a[0]}/reporter`), hand = `${m.hd}/docs/handoff`;
  mkdirSync(hand, { recursive: true }); mkdirSync(join(c.cfg.ledgerDir, m.p), { recursive: true });
  if (!existsSync(`${hand}/README.md`)) writeFileSync(`${hand}/README.md`, REPORTER_README + "\n");
  const P = await c.paseo(), have = await leadsOf(P, m);
  if (have.length > 0) { c.w(`reporter: lead ${have.map((x) => short(x.id)).join("\n")}. Talk to it in Paseo, or: mission send ${m.p}/reporter "..."`); return; }
  if (existsSync(`${hand}/reporter.md`)) { await spawn(c, P, m, "1", "", takeover(c, m)); return; }
  await spawn(c, P, m, "1", "", `reporter of ${m.p}: start. You are its first reporter, with empty context.
1. Run: mission board ${m.p}. Then: mission news ${m.p} --mark --since ${iso(c.now() - 24 * 3600_000)}.
2. Write your road: one leg for each live mission of ${m.p}, in the order of the board. Ask the human for the right order in your first report.
3. Create ${m.hd}/docs/handoff/reporter.md from ${m.hd}/docs/handoff/README.md. Keep it current.
4. Report to the human as the rules say.
${rules(m)}`);
}
