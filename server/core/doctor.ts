// doctor [--fix]: each mission has one lead and one workspace; a conflict names the thing to use.
import type { Ctx } from "./ctx.ts";
import { tsvRead } from "./jq.ts";
import { keyOf, lsRows, nameOf, short } from "./lead-cmds.ts";
import type { PaseoPort, PortAgent, PortWorkspace } from "./port.ts";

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
  for (const w of W) { const k = keyOf(wsMission(w)); if (k) wsBy.set(k, [...(wsBy.get(k) || []), w]); }
  for (const [k, L] of wsBy) if (L.length > 1) {
    const lead = (leadsBy.get(k) || [])[0];
    const keep = L.find((w) => w.id === lead?.workspaceId) || L.sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0];
    add("conflict", k, `${L.length} workspaces: ${L.map((w) => wsName(w.id)).join(", ")}`, `use ${wsName(keep.id)}; archive the others when empty: paseo workspace archive <id>`);
  }

  // 3. Each lead must sit in the workspace of its own mission.
  for (const a of leads) {
    const p = a.labels.project, s = a.labels.mission, k = `${p}/${s}`, w = a.workspaceId != null ? byId.get(a.workspaceId) : undefined;
    if (!w) { add("conflict", k, `lead ${short(a.id)} has no live workspace`, `mission retire ${k}, then mission start ${k}`); continue; }
    const m = keyOf(wsMission(w));
    if (m && m !== k) { add("conflict", k, `lead ${short(a.id)} sits in the workspace of ${m}: ${wsName(w.id)}`, `the next lead of ${k} gets its own workspace (mission start makes it); do not rename ${wsName(w.id)}`); continue; }
    const others = A.filter((x) => x.workspaceId === w.id && x.id !== a.id && `${x.labels?.project}/${x.labels?.mission}` !== k);
    if (!m) {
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
    if (!k) continue;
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
    if (wsMission(w) || !/^m: /.test(w.name)) continue;
    if (leads.some((a) => a.workspaceId === w.id)) continue;
    add("warn", w.name.slice(3), `${wsName(w.id)} is named like a mission but belongs to none`, `rename it, or archive it when empty: paseo workspace archive ${w.id}`);
  }
  return rows;
}

export function auditLines(rows: readonly AuditRow[]): string[] {
  if (rows.length === 0) return ["mission doctor: ok, each mission has one lead and one workspace"];
  return rows.map((r) => `${r.level.toUpperCase().padEnd(8)} ${r.key.padEnd(22)} ${r.what}${r.use ? `\n         ${"".padEnd(22)} -> ${r.use}` : ""}`);
}

export async function cmdDoctor(c: Ctx, a: string[]): Promise<number> {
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
  for (const l of auditLines(rows)) c.w(l);
  return rows.some((r) => r.level === "conflict") ? 1 : 0;
}
