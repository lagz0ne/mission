// doctor [--fix]: each mission has one lead and one workspace; a conflict names the thing to use.
import { type Operation, operation } from "@tinkered/core";

import { crewBook, placedDoer, placeOf } from "../../shared/crew.ts";
import { doerSince, lineFor, MAX_DOERS, pageIds } from "../../shared/doer-slots.ts";
import { farKey, farRows, farSpace } from "../../shared/far-lead.ts";

import { keyOf, lsRows } from "./agents.ts";
import { type Mission, split } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { pageText } from "./doer-cap.ts";
import { Die } from "./fail.ts";
import { text } from "./text.ts";
import type { PaseoPort, PortAgent, PortWorkspace } from "./types.ts";
import { recordOf, whoIs } from "./who.ts";

export interface AuditRow { level: string; key: string; what: string; use: string }
/** What who.ts makes of a live doer: it knows it, it does not, or it finds no record of it here (a Doer: line cannot help);
 *  far: no record here, and its mission's lead is on another host (its token here): it calls by that token. far unknown: such
 *  a one, with a doer's labels and nothing else, so that the crew door gives it no place. */
export type Known = "known" | "unknown" | "no record" | "far" | "far unknown";

/** How a workspace shows in a line: its name and the end of its id, or "archived" when Paseo no longer has it. */
export const wsName = operation({
  label: "doctor.wsName",
  run: (_, { input }: Operation.Ctx<{ byId: ReadonlyMap<string, PortWorkspace>; id: string | null }>): string => {
    const w = input.id != null ? input.byId.get(input.id) : undefined, tail = (input.id || "").replace(/^wks_/, "").slice(-6);
    return w ? `"${w.name}" (${tail})` : `(${tail}, archived)`;
  },
});

/** The row of a doer who.ts would not know: why, and the Doer: line that fixes it. at: its place in the doer cap's order
 *  of the mission's live doers (oldest first, then id); ids: the live doers up to it. */
export const doerFix = operation({
  label: "doctor.doerFix",
  run: (_, { input: x }: Operation.Ctx<{ key: string; id: string; parent: string; lead: boolean; at: number; ids: readonly string[] }>): AuditRow => {
    const why = x.parent === "" ? "no parent" : x.lead ? `its lead ${x.parent.slice(0, 7)} made it past mission doer start` : `its parent ${x.parent.slice(0, 7)} is not the tagged lead of ${x.key}`;
    const handoff = `docs/handoff/${x.key.split("/")[1]}.md`;
    const use = x.at === 0 ? `start the Doer: line in ${handoff} with "Doer: ${x.id} (<date>)"`
      : x.at < MAX_DOERS ? `write the Doer: line in ${handoff}: "${lineFor(x.ids)}"`
      : `the doer cap lets ${MAX_DOERS} doers of ${x.key} write: ask the lead to close one`;
    return { level: "warn", key: x.key, what: `doer ${x.id.slice(0, 7)} would read only: no tag, no Doer: line, and ${why}`, use };
  },
});

/** For doerRows: what who.ts makes of each live doer, as whoCalls reads it (its mission resolved, the worktree's page
 *  while there). A mission that does not resolve here (no such project) is left out, as no call reaches it. */
export const doerFacts = operation({
  label: "doctor.doerFacts",
  depends: { split, whoIs, recordOf, host: host.required, cfg, pageText },
  run: (d, { input: agents }: Operation.Ctx<readonly PortAgent[]>): Record<string, Known> => {
    const known: Record<string, Known> = {};
    for (const a of agents) {
      const l = a.labels ?? {};
      if (l.role !== "doer" || !l.project || !l.mission) continue;
      let m: Mission;
      try { m = d.split.run({ input: `${l.project}/${l.mission}` }); } catch { continue; }
      // a far doer calls by its lead's token and x-mission-doer (roleOf's farDoer): no record of it here is no gap. Only
      // the child of that lead (paseo.parent-agent-id) may (server/lead-shim.ts childOf): a doer of another parent is a gap
      // the tokens file is read only then (a bad one does not stop the audit of a doer with a record; codex 12-22)
      const none = d.recordOf.run({ input: a.id }) === null, pid = l["paseo.parent-agent-id"] ?? "";
      const far = none && pid !== "" && d.host.get().farLeadOf?.(`${m.p}/${m.s}`)?.agentId === pid;
      // who has the labels alone keeps no place that was given for them (server/crew-see.ts tells the lead of it as a stray)
      const places = far ? crewBook(d.host.get().launchStore, d.cfg.ledgerDir, m, (line) => { throw new Die(line); }).look() : [];
      const alone = far && !placedDoer(a, `${m.p}/${m.s}`, pageIds(d.pageText.run({ input: m }))) && (typeof places === "string" || placeOf(places, a.id)?.how === "old");
      known[a.id] = far ? (alone ? "far unknown" : "far") : none ? "no record" : d.whoIs.run({ input: { m, id: a.id, tty: false } }).level >= 1 ? "known" : "unknown";
    }
    return known;
  },
});

/** For leadRows: what who.ts makes of each live lead, as whoCalls reads it (as no terminal). A mission that does not
 *  resolve here is left out, as no call reaches it; so is a lead whose record in this Paseo home does not say it is the
 *  lead of that mission, or that has none (a lead of the other daemon; a made-up Paseo that does not write its records:
 *  the doctor's output stays the bash CLI's). */
export const leadFacts = operation({
  label: "doctor.leadFacts",
  depends: { split, whoIs, recordOf, text },
  run: (d, { input: agents }: Operation.Ctx<readonly PortAgent[]>): Record<string, Known> => {
    const known: Record<string, Known> = {};
    for (const a of agents) {
      const l = a.labels ?? {};
      if (a.status === "closed" || l.role !== "lead" || !l.project || !l.mission) continue;
      let m: Mission;
      try { m = d.split.run({ input: `${l.project}/${l.mission}` }); } catch { continue; }
      // a lead with no tag of its mission (by project and slug, as the audit reads it): the audit's own line lists it ("has
      // no mission metadata"), and its fix (--fix) tags it; a lead whose record says nothing of a lead is a gap of the
      // record, not of who.ts
      const r = d.recordOf.run({ input: a.id }), rl = d.text.get(r, "labels"), tag = d.text.get(d.text.get(r, "metadata"), "mission");
      if (d.text.get(tag, "project") === l.project && d.text.get(tag, "slug") === l.mission && d.text.get(rl, "role") === "lead" && d.text.get(rl, "project") === l.project && d.text.get(rl, "mission") === l.mission) known[a.id] = d.whoIs.run({ input: { m, id: a.id, tty: false } }).level >= 2 ? "known" : "unknown";
    }
    return known;
  },
});

/** The live leads who.ts would not know (the go-live blocker, 12-22) that the audit does not list already: a lead tagged
 *  for its mission (by project and slug) that who.ts does not read as its lead's: a doer's tag, or no key. known: what who.ts makes of each (leadFacts). A dry run: it writes nothing. The same
 *  as server/core/doctor.ts. */
export const leadRows = operation({
  label: "doctor.leadRows",
  run: (_, { input: o }: Operation.Ctx<{ agents: readonly PortAgent[]; known: Readonly<Record<string, Known>> }>): AuditRow[] => {
    const rows: AuditRow[] = [];
    for (const a of o.agents) {
      const l = a.labels ?? {}, k = `${l.project ?? ""}/${l.mission ?? ""}`, state = o.known[a.id];
      if (state === undefined || state === "known") continue;
      rows.push({ level: "warn", key: k, what: `lead ${a.id.slice(0, 7)} would not lead ${k}: its tag of ${k} is not a lead's (a doer's role, or no key)`, use: `retire it, then start a lead: mission start ${k}` });
    }
    return rows;
  },
});

/** Looks at every workspace and every open agent. With fix: writes the missing metadata and names. */
export const audit = operation({
  label: "doctor.audit",
  depends: { text, keyOf, wsName },
  run: async (d, { input }: Operation.Ctx<{ P: PaseoPort; fix: boolean }>): Promise<AuditRow[]> => {
    const t = d.text, { P, fix } = input;
    const W = await P.workspaces("all"), A = (await P.agents("all")).filter((a) => a.status !== "closed");
    const byId = new Map<string, PortWorkspace>(W.map((w) => [w.id, w]));
    const rows: AuditRow[] = [];
    const leads = A.filter((a) => a.labels?.role === "lead" && a.labels?.project && a.labels?.mission);

    // 1. Two leads for one mission: the oldest keeps the mission.
    const leadsBy = new Map<string, PortAgent[]>();
    for (const a of leads) { const k = `${a.labels.project}/${a.labels.mission}`; leadsBy.set(k, [...(leadsBy.get(k) || []), a]); }
    for (const [k, L] of leadsBy) {
      if (L.length <= 1) continue;
      L.sort((x, y) => x.createdAt.localeCompare(y.createdAt));
      const first = L[0];
      rows.push({ level: "conflict", key: k, what: `${L.length} leads: ${L.map((a) => `${a.id.slice(0, 7)} (${a.status}, gen ${a.labels.gen ?? "?"})`).join(", ")}`,
        use: `keep ${(first?.id ?? "").slice(0, 7)} in ${d.wsName.run({ input: { byId, id: first?.workspaceId ?? null } })}; stop the others: paseo stop <id>, then paseo agent update <id> --label role=retired` });
    }

    // 2. Two workspaces with one mission key: the one that holds the lead keeps it.
    const wsBy = new Map<string, PortWorkspace[]>();
    // one on another host is not of these: farRows counts those by their host, with no advice to archive
    for (const w of W) { const k = farSpace(w) ? "" : d.keyOf.run({ input: t.get(w.metadata, "mission") }); if (k) wsBy.set(k, [...(wsBy.get(k) || []), w]); }
    for (const [k, L] of wsBy) {
      if (L.length <= 1) continue;
      const lead = (leadsBy.get(k) || [])[0];
      const keep = L.find((w) => w.id === lead?.workspaceId) || L.sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0];
      rows.push({ level: "conflict", key: k, what: `${L.length} workspaces: ${L.map((w) => d.wsName.run({ input: { byId, id: w.id } })).join(", ")}`,
        use: `use ${d.wsName.run({ input: { byId, id: keep?.id ?? null } })}; archive the others when empty: paseo workspace archive <id>` });
    }

    rows.push(...farRows({ spaces: W, leads: leadsBy, wsName: (id) => d.wsName.run({ input: { byId, id } }) }));

    // 3. Each lead must sit in the workspace of its own mission.
    for (const a of leads) {
      const p = a.labels.project ?? "", s = a.labels.mission ?? "", k = `${p}/${s}`, w = a.workspaceId != null ? byId.get(a.workspaceId) : undefined;
      const me = a.id.slice(0, 7), title = `m: ${p}/${s}`;
      if (!w) { rows.push({ level: "conflict", key: k, what: `lead ${me} has no live workspace`, use: `mission retire ${k}, then mission start ${k}` }); continue; }
      // one on another host names its mission in mission.onHost: this machine's tag is not missing there, and --fix gives it none
      const far = farSpace(w), wn = d.wsName.run({ input: { byId, id: w.id } }), m = far ? farKey(w) : d.keyOf.run({ input: t.get(w.metadata, "mission") });
      if (m && m !== k) { rows.push({ level: "conflict", key: k, what: `lead ${me} sits in the workspace of ${m}: ${wn}`, use: `the next lead of ${k} gets its own workspace (mission start makes it); do not rename ${wn}` }); continue; }
      const others = A.filter((x) => x.workspaceId === w.id && x.id !== a.id && `${x.labels?.project}/${x.labels?.mission}` !== k);
      if (!m && !far) {
        const olds = [title, `m: ${s}`, `m: ${p} reporter`];
        const named = s !== "reporter" ? olds.slice(0, 2).includes(w.name) : olds.includes(w.name);
        if (others.length && !named) rows.push({ level: "warn", key: k, what: `lead ${me} shares ${wn} with ${others.map((x) => x.id.slice(0, 7)).join(", ")}`, use: `the next lead gets its own workspace "${title}"` });
        else if (fix) {
          await P.setWorkspaceMetadata(w.id, { mission: { key: k, project: p, slug: s } });
          if (w.name !== title) await P.setWorkspaceTitle(w.id, title);
          rows.push({ level: "fixed", key: k, what: `tagged ${wn} as ${k}`, use: `"${title}"` });
        } else rows.push({ level: "fix", key: k, what: `${wn} holds the lead ${me} but has no mission metadata`, use: "mission doctor --fix" });
      }
      if (d.keyOf.run({ input: t.get(a.metadata, "mission") }) !== k) {
        if (fix) {
          await P.setAgentMetadata(a.id, { mission: { key: k, project: p, slug: s, gen: a.labels.gen ?? null, prev: a.labels.prev ?? null, workspace: w.id } });
          rows.push({ level: "fixed", key: k, what: `tagged lead ${me}`, use: "" });
        } else rows.push({ level: "fix", key: k, what: `lead ${me} has no mission metadata`, use: "mission doctor --fix" });
      }
    }

    // 4. A mission workspace keeps the name of its mission.
    for (const w of W) {
      const mm = t.get(w.metadata, "mission"), k = d.keyOf.run({ input: mm });
      if (!k || farSpace(w)) continue;
      const mp = t.get(mm, "project"), ms = t.get(mm, "slug"), want = `m: ${String(mp)}/${String(ms)}`, wn = d.wsName.run({ input: { byId, id: w.id } });
      if (w.name !== want) {
        if (fix) { await P.setWorkspaceTitle(w.id, want); rows.push({ level: "fixed", key: k, what: `renamed ${wn} to "${want}"`, use: "" }); }
        else rows.push({ level: "fix", key: k, what: `${wn} is the workspace of ${k} but is not named "${want}"`, use: "mission doctor --fix" });
      }
      // 5. Other chats in a mission workspace.
      const chats = A.filter((x) => x.workspaceId === w.id && !(x.labels?.project === mp && x.labels?.mission === ms) && !x.labels?.parent);
      for (const x of chats) rows.push({ level: "warn", key: k, what: `chat ${x.id.slice(0, 7)} "${(x.title || "").slice(0, 40)}" sits in mission workspace ${wn}`, use: `start chats from the project, not from "${want}"` });
    }

    // 6. A workspace named like a mission, with no mission metadata and no lead.
    for (const w of W) {
      // one on another host is kept for the next start there, with the work of the lead there in it
      if (t.get(w.metadata, "mission") || farSpace(w) || !/^m: /.test(w.name)) continue;
      if (leads.some((a) => a.workspaceId === w.id)) continue;
      rows.push({ level: "warn", key: w.name.slice(3), what: `${d.wsName.run({ input: { byId, id: w.id } })} is named like a mission but belongs to none`, use: `rename it, or archive it when empty: paseo workspace archive ${w.id}` });
    }
    return rows;
  },
});

/** The live doers who.ts would not know (roles-build.2b; live: not archived, one at rest too), each with the Doer: line that fixes it: the doer cap's order
 *  (oldest first, then id) says which place it takes on the line. known: what who.ts makes of each (doerFacts). A dry
 *  run: it writes nothing. The same as server/core/doctor.ts. */
export const doerRows = operation({
  label: "doctor.doerRows",
  depends: { doerFix, text },
  run: (d, { input: o }: Operation.Ctx<{ agents: readonly PortAgent[]; known: Readonly<Record<string, Known>> }>): AuditRow[] => {
    // the cap reads the records here: a doer with none is not in its order. A birth tag that names another mission wins over
    // the labels, as in liveDoers and the cap (codex doer-rest round 1)
    const mine = (a: PortAgent): boolean => { const k = `${a.labels.project ?? ""}/${a.labels.mission ?? ""}`; return (d.text.get(d.text.get(a.metadata, "mission"), "key") ?? k) === k; };
    const rows: AuditRow[] = [], live = o.agents.filter((a) => a.labels?.role === "doer" && mine(a));
    for (const a of live) {
      const l = a.labels, k = `${l.project ?? ""}/${l.mission ?? ""}`, state = o.known[a.id];
      if (state === undefined || state === "known" || state === "far") continue;
      if (state === "no record") { rows.push({ level: "warn", key: k, what: `doer ${a.id.slice(0, 7)} would read only: who.ts finds no record of it in the Paseo homes here`, use: "check paseoHome in the mission config" }); continue; }
      const all = live.filter((b) => b.labels.project === l.project && b.labels.mission === l.mission && o.known[b.id] !== "no record" && (state === "far unknown" || o.known[b.id] !== "far"))
        .sort((x, y) => (Date.parse(doerSince(x)) || 0) - (Date.parse(doerSince(y)) || 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
      const at = all.findIndex((b) => b.id === a.id), parent = l["paseo.parent-agent-id"] ?? "";
      const lead = o.agents.some((b) => b.id === parent && b.labels?.role === "lead" && b.labels.project === l.project && b.labels.mission === l.mission);
      rows.push(d.doerFix.run({ input: { key: k, id: a.id, parent, lead, at, ids: all.slice(0, at + 1).map((b) => b.id) } }));
    }
    return rows;
  },
});

/** The lines of the audit, or the one line of a world with nothing wrong. */
export const auditLines = operation({
  label: "doctor.lines",
  run: (_, { input: rows }: Operation.Ctx<readonly AuditRow[]>): string[] => {
    if (rows.length === 0) return ["mission doctor: ok, each mission has one lead and one workspace"];
    return rows.map((r) => `${r.level.toUpperCase().padEnd(8)} ${r.key.padEnd(22)} ${r.what}${r.use ? `\n         ${"".padEnd(22)} -> ${r.use}` : ""}`);
  },
});

/** Doctor's row for each host that answers: its load a CPU and its agents running (f-place; the human's yes, 12-23). A host
 *  that is down has no row. */
export const loadRows = operation({
  label: "doctor.loadRows",
  depends: { host: host.required },
  run: async (d): Promise<string[]> => {
    const h = d.host.get();
    if (!h.allLoads) return [];
    return (await h.allLoads()).filter((x) => !x.down).map((x) => `${"host".padEnd(8)} ${x.name.padEnd(22)} load ${(x.load / Math.max(1, x.cpus)).toFixed(1)} a CPU, ${x.agents} agents`);
  },
});

/** doctor [--fix] */
export const cmdDoctor = operation({
  label: "cmd.doctor",
  depends: { caller, host: host.required, paseo: paseo.required, text, lsRows, audit, auditLines, leadFacts, leadRows, doerFacts, doerRows, loadRows },
  run: async (d, { input: a }: Operation.Ctx<string[]>): Promise<number> => {
    // --fix is the human's (level 3): it tags leads, and a tag makes a lead (codex 12-22; the lead, 11:3x). An agent, a far
    // lead's token, or a caller with no terminal gets one line; the dry run stays open to all
    const k = d.caller;
    if (a[0] === "--fix" && (k.agentId !== "" || k.remote !== undefined || k.tty === false)) throw new Die("doctor --fix changes every mission's Paseo records: the human runs it. Add an ask leg.");
    const t = d.text, h = d.host.get(), P = await d.paseo.get().open();
    if (a[0] === "--fix") {
      // the helper of the bash CLI prints its lines at the end: when a fix fails, it prints only its error, and the doctor goes on
      try { for (const l of d.auditLines.run({ input: await d.audit.run({ input: { P, fix: true } }) })) h.say(l); }
      catch (err) { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); }
      for (const r of d.lsRows.run({ input: { A: await P.agents("ls"), want: { role: "lead" } } })) {
        if (r.labels.project == null || r.labels.mission == null) continue;
        const want = `m: ${r.labels.project}/${r.labels.mission}`;
        if ((r.title ?? "-") === want) continue;
        const [id = "", n = ""] = t.tsvRead([r.id, want], 2);
        try { await P.updateAgent(id, { name: n }); } catch (err) { h.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`); continue; }
        h.say(`fixed    renamed lead ${id.slice(0, 7)} to "${n}"`);
      }
      h.say("after the fix:");
    }
    // the bash CLI reads through its helper here: a read that fails is one line of the helper, and its exit code
    let rows: AuditRow[];
    try {
      rows = await d.audit.run({ input: { P, fix: false } });
      // the leads and the doers who.ts would not know (a dry run; roles-build.2b and the go-live blocker), the doers from
      // the pages of their missions
      // a doer at rest (closed: its turn ended) is a doer still, until it is archived
      const all = await P.agents("all"), agents = all.filter((a) => a.status !== "closed");
      rows = [...rows, ...d.leadRows.run({ input: { agents, known: d.leadFacts.run({ input: agents }) } }), ...d.doerRows.run({ input: { agents: all, known: d.doerFacts.run({ input: all }) } })];
    } catch (err) { h.err(`mission-meta: ${err instanceof Error ? err.message : String(err)}\n`); return 2; }
    for (const l of d.auditLines.run({ input: rows })) h.say(l);
    for (const l of await d.loadRows.run().catch(() => [])) h.say(l);
    return rows.some((r) => r.level === "conflict") ? 1 : 0;
  },
});