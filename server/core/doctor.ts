// doctor [--fix]: each mission has one lead and one workspace; a conflict names the thing to use.
import { crewBook, placedDoer, placeOf } from "../../shared/crew.ts";
import { doerSince, lineFor, MAX_DOERS, pageIds } from "../../shared/doer-slots.ts";
import { farKey, farRows, farSpace } from "../../shared/far-lead.ts";
import { type Ctx, type Mission, die, split } from "./ctx.ts";
import { tsvRead } from "./jq.ts";
import { launchStore } from "./launch-store.ts";
import { keyOf, lsRows, nameOf, short } from "./lead-cmds.ts";
import { pageText } from "./pair.ts";
import type { PaseoPort, PortAgent, PortWorkspace } from "./port.ts";
import { recordOf, whoIs } from "./who.ts";

export interface AuditRow { level: string; key: string; what: string; use: string }
const titleOf = (p: string, s: string): string => `m: ${p}/${s}`;
const oldTitles = (p: string, s: string): string[] => [titleOf(p, s), `m: ${s}`, `m: ${p} reporter`];
const tail = (id: string | null): string => (id || "").replace(/^wks_/, "").slice(-6);

/** Looks at every workspace and every open agent. With fix: writes the missing metadata and names. */
export async function audit(P: PaseoPort, fix: boolean): Promise<AuditRow[]> {
  const W = await P.workspaces("all"), A = (await P.agents("all")).filter((a) => a.status !== "closed");
  const byId = new Map<string, PortWorkspace>(W.map((w) => [w.id, w]));
  const rows: AuditRow[] = [];
  const add = (level: string, key: string, what: string, use: string): void => { rows.push({ level, key, what, use }); };
  const wsName = (id: string | null): string => { const w = id != null ? byId.get(id) : undefined; return w ? `"${w.name}" (${tail(id)})` : `(${tail(id)}, archived)`; };
  const wsMission = (w: PortWorkspace): any => w.metadata?.mission;
  const tagWs = (id: string, p: string, s: string): Promise<void> => P.setWorkspaceMetadata(id, { mission: { key: `${p}/${s}`, project: p, slug: s } });
  const leads = A.filter((a) => a.labels?.role === "lead" && a.labels?.project && a.labels?.mission);

  // 1. Two leads for one mission: the oldest keeps the mission.
  const leadsBy = new Map<string, PortAgent[]>();
  for (const a of leads) { const k = `${a.labels.project}/${a.labels.mission}`; leadsBy.set(k, [...(leadsBy.get(k) || []), a]); }
  for (const [k, L] of leadsBy) if (L.length > 1) {
    L.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
    add("conflict", k, `${L.length} leads: ${L.map((a) => `${short(a.id)} (${a.status}, gen ${a.labels.gen ?? "?"})`).join(", ")}`,
      `keep ${short(L[0].id)} in ${wsName(L[0].workspaceId)}; stop the others: paseo stop <id>, then paseo agent update <id> --label role=retired`);
  }

  // 2. Two workspaces with one mission key: the one that holds the lead keeps it.
  const wsBy = new Map<string, PortWorkspace[]>();
  // one on another host is not of these: farRows counts those by their host, with no advice to archive
  for (const w of W) { const k = farSpace(w) ? "" : keyOf(wsMission(w)); if (k) wsBy.set(k, [...(wsBy.get(k) || []), w]); }
  for (const [k, L] of wsBy) if (L.length > 1) {
    const lead = (leadsBy.get(k) || [])[0];
    const keep = L.find((w) => w.id === lead?.workspaceId) || L.sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0];
    add("conflict", k, `${L.length} workspaces: ${L.map((w) => wsName(w.id)).join(", ")}`, `use ${wsName(keep.id)}; archive the others when empty: paseo workspace archive <id>`);
  }

  rows.push(...farRows({ spaces: W, leads: leadsBy, wsName }));

  // 3. Each lead must sit in the workspace of its own mission.
  for (const a of leads) {
    const p = a.labels.project, s = a.labels.mission, k = `${p}/${s}`, w = a.workspaceId != null ? byId.get(a.workspaceId) : undefined;
    if (!w) { add("conflict", k, `lead ${short(a.id)} has no live workspace`, `mission retire ${k}, then mission start ${k}`); continue; }
    // one on another host names its mission in mission.onHost: this machine's tag is not missing there, and fix gives it none
    const far = farSpace(w), m = far ? farKey(w) : keyOf(wsMission(w));
    if (m && m !== k) { add("conflict", k, `lead ${short(a.id)} sits in the workspace of ${m}: ${wsName(w.id)}`, `the next lead of ${k} gets its own workspace (mission start makes it); do not rename ${wsName(w.id)}`); continue; }
    const others = A.filter((x) => x.workspaceId === w.id && x.id !== a.id && `${x.labels?.project}/${x.labels?.mission}` !== k);
    if (!m && !far) {
      const named = s !== "reporter" ? oldTitles(p, s).slice(0, 2).includes(w.name) : oldTitles(p, s).includes(w.name);
      if (others.length && !named) add("warn", k, `lead ${short(a.id)} shares ${wsName(w.id)} with ${others.map((x) => short(x.id)).join(", ")}`, `the next lead gets its own workspace "${titleOf(p, s)}"`);
      else if (fix) { await tagWs(w.id, p, s); if (w.name !== titleOf(p, s)) await P.setWorkspaceTitle(w.id, titleOf(p, s)); add("fixed", k, `tagged ${wsName(w.id)} as ${k}`, `"${titleOf(p, s)}"`); }
      else add("fix", k, `${wsName(w.id)} holds the lead ${short(a.id)} but has no mission metadata`, "mission doctor --fix");
    }
    if (keyOf(a.metadata?.mission) !== k) {
      if (fix) { await P.setAgentMetadata(a.id, { mission: { key: k, project: p, slug: s, gen: a.labels.gen ?? null, prev: a.labels.prev ?? null, workspace: w.id } }); add("fixed", k, `tagged lead ${short(a.id)}`, ""); }
      else add("fix", k, `lead ${short(a.id)} has no mission metadata`, "mission doctor --fix");
    }
  }

  // 4. A mission workspace keeps the name of its mission.
  for (const w of W) {
    const mm = wsMission(w), k = keyOf(mm);
    if (!k || farSpace(w)) continue;
    const want = titleOf(mm.project, mm.slug);
    if (w.name !== want) {
      if (fix) { await P.setWorkspaceTitle(w.id, want); add("fixed", k, `renamed ${wsName(w.id)} to "${want}"`, ""); }
      else add("fix", k, `${wsName(w.id)} is the workspace of ${k} but is not named "${want}"`, "mission doctor --fix");
    }
    // 5. Other chats in a mission workspace.
    const chats = A.filter((x) => x.workspaceId === w.id && !(x.labels?.project === mm.project && x.labels?.mission === mm.slug) && !x.labels?.parent);
    for (const x of chats) add("warn", k, `chat ${short(x.id)} "${(x.title || "").slice(0, 40)}" sits in mission workspace ${wsName(w.id)}`, `start chats from the project, not from "${want}"`);
  }

  // 6. A workspace named like a mission, with no mission metadata and no lead.
  for (const w of W) {
    // one on another host is kept for the next start there, with the work of the lead there in it
    if (wsMission(w) || farSpace(w) || !/^m: /.test(w.name)) continue;
    if (leads.some((a) => a.workspaceId === w.id)) continue;
    add("warn", w.name.slice(3), `${wsName(w.id)} is named like a mission but belongs to none`, `rename it, or archive it when empty: paseo workspace archive ${w.id}`);
  }
  return rows;
}

/** What who.ts makes of a live doer: it knows it, it does not, or it finds no record of it here (a Doer: line cannot help);
 *  far: no record here, and its mission's lead is on another host (its token here): it calls by that token. far unknown: such
 *  a one, with a doer's labels and nothing else, so that the crew door gives it no place. */
export type Known = "known" | "unknown" | "no record" | "far" | "far unknown";
/** The live doers who.ts would not know (roles-build.2b; live: not archived, one at rest too), each with the Doer: line that fixes it: the doer cap's order
 *  (oldest first, then id) says which place it takes on the line. known: what who.ts makes of each (doerFacts). A dry
 *  run: it writes nothing. The same as src/mission/doctor.ts. */
export function doerRows(o: { agents: readonly PortAgent[]; known: Readonly<Record<string, Known>> }): AuditRow[] {
  // the cap reads the records here: a doer with none is not in its order
  // a birth tag that names another mission wins over the labels, as in liveDoers and the cap (codex doer-rest round 1)
  const mine = (a: PortAgent): boolean => { const k = `${a.labels.project ?? ""}/${a.labels.mission ?? ""}`; return (a.metadata?.mission?.key ?? k) === k; };
  const rows: AuditRow[] = [], live = o.agents.filter((a) => a.labels?.role === "doer" && mine(a));
  for (const a of live) {
    const l = a.labels, k = `${l.project ?? ""}/${l.mission ?? ""}`, state = o.known[a.id];
    if (state === undefined || state === "known" || state === "far") continue;
    if (state === "no record") { rows.push({ level: "warn", key: k, what: `doer ${a.id.slice(0, 7)} would read only: who.ts finds no record of it in the Paseo homes here`, use: "check paseoHome in the mission config" }); continue; }
    const all = live.filter((b) => b.labels.project === l.project && b.labels.mission === l.mission && o.known[b.id] !== "no record" && (state === "far unknown" || o.known[b.id] !== "far"))
      .sort((x, y) => (Date.parse(doerSince(x)) || 0) - (Date.parse(doerSince(y)) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const i = all.findIndex((b) => b.id === a.id), pid = l["paseo.parent-agent-id"] ?? "";
    const lead = o.agents.some((b) => b.id === pid && b.labels?.role === "lead" && b.labels.project === l.project && b.labels.mission === l.mission);
    const why = pid === "" ? "no parent" : lead ? `its lead ${pid.slice(0, 7)} made it past mission doer start` : `its parent ${pid.slice(0, 7)} is not the tagged lead of ${k}`;
    const handoff = `docs/handoff/${l.mission}.md`;
    const use = i === 0 ? `start the Doer: line in ${handoff} with "Doer: ${a.id} (<date>)"`
      : i < MAX_DOERS ? `write the Doer: line in ${handoff}: "${lineFor(all.slice(0, i + 1).map((b) => b.id))}"`
      : `the doer cap lets ${MAX_DOERS} doers of ${k} write: ask the lead to close one`;
    rows.push({ level: "warn", key: k, what: `doer ${a.id.slice(0, 7)} would read only: no tag, no Doer: line, and ${why}`, use });
  }
  return rows;
}
/** For doerRows: what who.ts makes of each live doer, as whoCalls reads it (its mission resolved, the worktree's page
 *  while there). A mission that does not resolve here (no such project) is left out, as no call reaches it. */
export function doerFacts(c: Ctx, agents: readonly PortAgent[]): Record<string, Known> {
  const known: Record<string, Known> = {};
  for (const a of agents) {
    const l = a.labels ?? {};
    if (l.role !== "doer" || !l.project || !l.mission) continue;
    let m: Mission;
    try { m = split(c, `${l.project}/${l.mission}`); } catch { continue; }
    // a far doer calls by its lead's token and x-mission-doer (roleOf's farDoer): no record of it here is no gap. Only
    // the child of that lead (paseo.parent-agent-id) may (server/lead-shim.ts childOf): a doer of another parent is a gap
    // the tokens file is read only then (a bad one does not stop the audit of a doer with a record; codex 12-22)
    const none = recordOf(c, a.id) === null, pid = l["paseo.parent-agent-id"] ?? "";
    const far = none && pid !== "" && (c.farLeadOf?.(`${m.p}/${m.s}`) ?? null) === pid;
    // who has the labels alone keeps no place that was given for them (server/crew-see.ts tells the lead of it as a stray)
    const places = far ? crewBook(launchStore, c.cfg.ledgerDir, m, die).look() : [], alone = far && !placedDoer(a, `${m.p}/${m.s}`, pageIds(pageText(m))) && (typeof places === "string" || placeOf(places, a.id)?.how === "old");
    known[a.id] = far ? (alone ? "far unknown" : "far") : none ? "no record" : whoIs(c, m, { id: a.id, tty: false }).level >= 1 ? "known" : "unknown";
  }
  return known;
}

/** The live leads who.ts would not know (the go-live blocker, 12-22) that the audit does not list already: a lead tagged
 *  for its mission (by project and slug) that who.ts does not read as its lead's: a doer's tag, or no key. known: what who.ts makes of each (leadFacts). A dry run: it writes nothing. The same
 *  as src/mission/doctor.ts. */
export function leadRows(o: { agents: readonly PortAgent[]; known: Readonly<Record<string, Known>> }): AuditRow[] {
  const rows: AuditRow[] = [];
  for (const a of o.agents) {
    const l = a.labels ?? {}, k = `${l.project ?? ""}/${l.mission ?? ""}`, state = o.known[a.id];
    if (state === undefined || state === "known") continue;
    rows.push({ level: "warn", key: k, what: `lead ${a.id.slice(0, 7)} would not lead ${k}: its tag of ${k} is not a lead's (a doer's role, or no key)`, use: `retire it, then start a lead: mission start ${k}` });
  }
  return rows;
}
/** For leadRows: what who.ts makes of each live lead, as whoCalls reads it (as no terminal). A mission that does not
 *  resolve here is left out, as no call reaches it; so is a lead whose record in this Paseo home does not say it is the
 *  lead of that mission, or that has none (a lead of the other daemon; a made-up Paseo that does not write its records:
 *  the doctor's output stays the bash CLI's). */
export function leadFacts(c: Ctx, agents: readonly PortAgent[]): Record<string, Known> {
  const known: Record<string, Known> = {};
  for (const a of agents) {
    const l = a.labels ?? {};
    if (a.status === "closed" || l.role !== "lead" || !l.project || !l.mission) continue;
    let m: Mission;
    try { m = split(c, `${l.project}/${l.mission}`); } catch { continue; }
    // a lead with no tag of its mission (by project and slug, as the audit reads it): the audit's own line lists it ("has
    // no mission metadata"), and its fix (--fix) tags it; a lead whose record says nothing of a lead is a gap of the
    // record, not of who.ts
    const r = recordOf(c, a.id);
    if (r?.metadata?.mission?.project === l.project && r.metadata?.mission?.slug === l.mission && r.labels?.role === "lead" && r.labels?.project === l.project && r.labels?.mission === l.mission) known[a.id] = whoIs(c, m, { id: a.id, tty: false }).level >= 2 ? "known" : "unknown";
  }
  return known;
}

export function auditLines(rows: readonly AuditRow[]): string[] {
  if (rows.length === 0) return ["mission doctor: ok, each mission has one lead and one workspace"];
  return rows.map((r) => `${r.level.toUpperCase().padEnd(8)} ${r.key.padEnd(22)} ${r.what}${r.use ? `\n         ${"".padEnd(22)} -> ${r.use}` : ""}`);
}

export async function cmdDoctor(c: Ctx, a: string[]): Promise<number> {
  // --fix is the human's (level 3): it tags leads, and a tag makes a lead (codex 12-22; the lead, 11:3x). An agent, a far
  // lead's token, or a caller with no terminal gets one line; the dry run stays open to all
  if (a[0] === "--fix" && (c.agentId !== "" || c.linkedMission !== undefined || c.tty === false)) die("doctor --fix changes every mission's Paseo records: the human runs it. Add an ask leg.");
  const P = await c.paseo();
  if (a[0] === "--fix") {
    // the helper of the bash CLI prints its lines at the end: when a fix fails, it prints only its error, and the doctor goes on
    try { for (const l of auditLines(await audit(P, true))) c.w(l); } catch (err) { c.e(`mission-meta: ${(err as Error).message}`); }
    for (const r of lsRows(await P.agents("ls"), { role: "lead" })) {
      if (r.labels.project == null || r.labels.mission == null) continue;
      const want = `m: ${r.labels.project}/${r.labels.mission}`;
      if (nameOf(r) === want) continue;
      const [id, n] = tsvRead([r.id, want], 2);
      try { await P.updateAgent(id, { name: n }); } catch (err) { c.e(`Error: ${(err as Error).message}`); continue; }
      c.w(`fixed    renamed lead ${short(id)} to "${n}"`);
    }
    c.w("after the fix:");
  }
  // the bash CLI reads through its helper here: a read that fails is one line of the helper, and its exit code
  let rows: AuditRow[];
  try { rows = await audit(P, false); } catch (err) { c.e(`mission-meta: ${(err as Error).message}`); return 2; }
  // the leads and the doers who.ts would not know (a dry run; roles-build.2b and the go-live blocker), the doers from the
  // pages of their missions
  try {
    // a doer at rest (closed: its turn ended) is a doer still, until it is archived
    const all = await P.agents("all"), agents = all.filter((a) => a.status !== "closed");
    rows = [...rows, ...leadRows({ agents, known: leadFacts(c, agents) }), ...doerRows({ agents: all, known: doerFacts(c, all) })];
  } catch (err) { c.e(`mission-meta: ${(err as Error).message}`); return 2; }
  for (const l of auditLines(rows)) c.w(l);
  return rows.some((r) => r.level === "conflict") ? 1 : 0;
}