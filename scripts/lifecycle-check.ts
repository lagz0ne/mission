#!/usr/bin/env bun
// lifecycle-check: the invariants of a mission's life, from its ledger and the Paseo agent records. Read-only.
// The six questions of road-loop leg lifecycle (12-08): one lead at a time, each lead its own gen, Paseo and the
// ledger agree that a mission is retired, a closed lead is retired or started again, no claims while no lead lives.
// Usage: bun scripts/lifecycle-check.ts [--ledgers <dir>] [--agents <dir>] [--json]
//   defaults: $HOME/.local/share/mission and $HOME/.paseo/agents. Exit 1 when a rule fails.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// biome-ignore lint/suspicious/noExplicitAny: ledger lines are loose JSON
type J = any;
export interface Rec { id: string; createdAt: string; updatedAt?: string; lastActivityAt?: string | null; archivedAt: string | null; lastStatus?: string; labels: Record<string, string> }
export type Rule = "one-lead" | "gen-unique" | "retired-agree" | "closed-lead" | "claims";
export interface Finding { key: string; rule: Rule; level: "fail" | "warn" | "legacy"; text: string }

const id7 = (r: Rec): string => r.id.slice(0, 7);
const isLead = (r: Rec): boolean => r.labels.role === "lead";
const live = (r: Rec): boolean => r.archivedAt == null;

/** The findings of every mission that has agent records, in the order of the records. now: ms since the epoch. */
export function lifecycle(ledgers: Record<string, J[]>, recs: readonly Rec[], now: number): Finding[] {
  const by = new Map<string, Rec[]>();
  for (const r of recs) {
    const p = r.labels.project, s = r.labels.mission;
    if (!p || !s || (r.labels.role !== "lead" && r.labels.role !== "retired")) continue;
    const k = `${p}/${s}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const out: Finding[] = [];
  for (const [key, rs0] of by) {
    const rs = [...rs0].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), lines = ledgers[key] ?? [];
    const add = (rule: Rule, level: Finding["level"], text: string) => out.push({ key, rule, level, text });
    // one lead at a time
    const leads = rs.filter((r) => isLead(r) && live(r));
    if (leads.length > 1) add("one-lead", "fail", `${leads.length} leads not archived: ${leads.map((r) => `${id7(r)} (gen ${r.labels.gen ?? "?"}, ${r.lastStatus ?? "?"})`).join(", ")}`);
    // each lead its own gen (a record with no gen is from before gens: skipped). Not "rises by createdAt": adopt
    // makes a lead of an older chat, so the order of creation is not the order of the leads.
    const gens = rs.map((r) => (/^\d+$/.test(String(r.labels.gen ?? "")) ? Number(r.labels.gen) : 0)).filter((g) => g > 0);
    const twice = [...new Set(gens.filter((g, i) => gens.indexOf(g) !== i))];
    if (twice.length > 0) add("gen-unique", "fail", `gen ${twice.join(", ")} taken by more than one lead (gens: ${gens.join(", ")})`);
    // retired: Paseo and the ledger agree
    const ret = lines.filter((l) => l?.kind === "step" && typeof l.text === "string" && l.text.startsWith("retired: ")).map((l) => String(l.t)).at(-1) ?? "";
    // a lead began after the retire when it was made after it, or wrote the ledger after it (adopt: an older chat)
    const began = (r: Rec): boolean => Date.parse(r.createdAt) > Date.parse(ret)
      || lines.some((l) => [l?.by, l?.ran_by].some((w) => typeof w === "string" && w.includes(id7(r))) && Date.parse(String(l.t)) > Date.parse(ret));
    const afterRet = (r: Rec): boolean => ret !== "" && !began(r);
    if (rs.length > 0 && rs.every((r) => !live(r))) {
      // the leads with no retired line after them (each lead, not the newest made: adopt makes a lead of an older chat)
      const late = rs.filter((r) => !afterRet(r));
      if (late.length > 0) {
        if (late.every((r) => r.labels.role === "retired")) add("retired-agree", "legacy", "retired in Paseo, no retired line in the ledger (a retire from before that line)");
        else add("retired-agree", "fail", `every lead archived, but no retire: ${late.filter((r) => r.labels.role !== "retired").map(id7).join(", ")} kept role lead and the ledger has no retired line after it`);
      }
    } else for (const r of rs.filter((x) => live(x) && afterRet(x))) add("retired-agree", "fail", `the ledger says retired (${ret}) but lead ${id7(r)} is not archived (${r.lastStatus ?? "?"}): a retire that stopped half way`);
    // a closed lead is retired or started again
    for (const r of rs.filter((x) => isLead(x) && live(x) && x.lastStatus === "closed" && !afterRet(x))) {
      const since = Date.parse(r.lastActivityAt ?? r.updatedAt ?? r.createdAt);
      add("closed-lead", "warn", `lead ${id7(r)} is closed, not archived, not retired, for ${Math.round((now - since) / 3_600_000)} h`);
    }
    // no claims while no lead lives
    if (!rs.some((r) => isLead(r) && live(r))) {
      const held = new Set<string>();
      for (const l of lines) {
        const fs: unknown[] = Array.isArray(l?.files) ? l.files : [];
        if (l?.kind === "claim") for (const f of fs) held.add(String(f));
        if (l?.kind === "free") for (const f of fs) held.delete(String(f));
      }
      if (held.size > 0) add("claims", "fail", `no live lead, ${held.size} claims held: ${[...held].slice(0, 5).join(" ")}`);
    }
  }
  return out;
}

function readLedgers(dir: string): Record<string, J[]> {
  const out: Record<string, J[]> = {};
  if (!existsSync(dir)) return out;
  for (const p of readdirSync(dir, { withFileTypes: true })) {
    if (!p.isDirectory()) continue;
    for (const f of readdirSync(join(dir, p.name))) {
      if (!f.endsWith(".jsonl")) continue;
      out[`${p.name}/${f.slice(0, -6)}`] = readFileSync(join(dir, p.name, f), "utf8").split("\n").flatMap((s) => { try { return s ? [JSON.parse(s)] : []; } catch { return []; } });
    }
  }
  return out;
}

function readRecs(dir: string): Rec[] {
  const out: Rec[] = [];
  if (!existsSync(dir)) return out;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of readdirSync(join(dir, d.name))) {
      if (!f.endsWith(".json")) continue;
      try {
        const j = JSON.parse(readFileSync(join(dir, d.name, f), "utf8"));
        out.push({ id: String(j.id ?? ""), createdAt: String(j.createdAt ?? ""), updatedAt: j.updatedAt, lastActivityAt: j.lastActivityAt, archivedAt: j.archivedAt ?? null, lastStatus: j.lastStatus, labels: j.labels ?? {} });
      } catch { /* a record that is not JSON: not ours to judge */ }
    }
  }
  return out;
}

if (import.meta.main) {
  const a = process.argv.slice(2), home = process.env.HOME ?? "";
  const opt = (k: string, d: string): string => {
    const i = a.indexOf(k), v = a[i + 1];
    if (i === -1) return d;
    if (v === undefined || v.startsWith("--")) { console.error(`${k} needs a folder`); process.exit(2); }
    return v;
  };
  const ledgers = readLedgers(opt("--ledgers", join(home, ".local/share/mission"))), recs = readRecs(opt("--agents", join(home, ".paseo/agents")));
  const f = lifecycle(ledgers, recs, Date.now());
  if (a.includes("--json")) console.log(JSON.stringify(f, null, 1));
  else {
    console.log(`lifecycle: ${Object.keys(ledgers).length} ledgers, ${recs.length} agent records`);
    const w = Math.max(0, ...f.map((x) => x.key.length));
    for (const x of f) console.log(`${x.level.toUpperCase().padEnd(7)} ${x.key.padEnd(w)}  ${x.rule.padEnd(13)} ${x.text}`);
    const n = (l: string) => f.filter((x) => x.level === l).length;
    console.log(`summary: ${n("fail")} fail, ${n("warn")} warn, ${n("legacy")} legacy`);
  }
  process.exit(f.some((x) => x.level === "fail") ? 1 : 0);
}
