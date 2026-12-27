// board [<project>]: the live missions of a project (or all) on one screen, in its reporter's order.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listedContexts } from "../../shared/agent-context.ts";
import { contextTokens } from "./budget.ts";
import { type Ctx, die, lfile, type Mission, split } from "./ctx.ts";
import { cmp, collate, cut, fromdate, iso, mdhm, pad, rep, S, sl, sortBy, tsvRead, groupBy, last } from "./jq.ts";
import { hasData, legs, type Line, lstate, proven, readLedger } from "./ledger.ts";
import { lsRows, short } from "./lead-cmds.ts";
import { PaseoFail, type PortAgent } from "./port.ts";
import { doerCell, doerK, doerOf, pageText } from "./pair.ts";

interface Ask { leg: string; text: string; at: string; since: string; note: { t: any; text: any } | null }
interface Row {
  ps: string; slug: string; id: string; gen: string; st: string; ctx: number; done: number; n: number; proven: number; now: string[];
  asks: Ask[]; fails: { stream: string; proof: string; res: string }[]; notyet: number; open: number; last: string;
  /** the doer (pair.ts): its cell, and its context in k (null: none known) */
  doer: string; dctx: number | null;
}

/** One board row of a mission. */
function brow(c: Ctx, m: Mission, id: string, gen: string, st: string, A: readonly PortAgent[], ctxs?: ReadonlyMap<string, number>): Row {
  const all = readLedger(lfile(c, m)), S0 = lstate(all), R = legs(all).filter((l) => l.state !== "cut");
  const said = all.filter((l) => l.by !== "mission" && l.by != null);
  const noteOf = (leg: string): Ask["note"] => {
    const hit = last(said.filter((l) => l.kind !== "result" && l.kind !== "leg"
      && ((l.leg || "") === leg || [leg, `ask-${leg}`].includes(l.stream || "") || String(l.stream || "").startsWith(`${leg}.`) || String(l.stream || "").startsWith(`ask-${leg}.`))));
    return hit ? { t: hit.t ?? null, text: hit.text ?? null } : null;
  };
  let lastT = "";
  for (const l of said) if (cmp(l.t ?? null, lastT) > 0) lastT = l.t;
  const doer = doerOf(c.cfg, A, m, pageText(m), ctxs);
  return {
    doer: doerCell(doer), dctx: doerK(doer),
    ps: `${m.p}/${m.s}`, slug: m.s, id: short(id), gen, st, ctx: Math.trunc((ctxs?.get(id) ?? contextTokens(c.cfg, id)) / 1000),
    done: R.filter((l) => l.state === "done").length, n: R.length, proven: R.filter((l) => l.state === "done" && proven(S0, l.leg)).length,
    now: R.filter((l) => l.state === "now").map((l) => l.leg),
    asks: R.filter((l) => l.state === "ask").map((l) => ({ leg: l.leg, text: l.text, at: l.at, since: l.since, note: noteOf(l.leg) })),
    fails: S0.filter((x) => x.open && (x.res === "fail" || x.res === "timeout"))
      .filter((x) => x.res === "timeout" || all.some((l) => l.kind === "result" && l.stream === x.stream && l.res === "ok" && l.ran === x.check))
      .map((x) => ({ stream: x.stream, proof: x.proof, res: x.res })),
    notyet: S0.filter((x) => x.open && x.res === "fail").length, open: S0.filter((x) => x.open).length, last: lastT,
  };
}

/** The ledgers with a line in the last 48 hours: find -name '*.jsonl' -mmin -2880, as <project>/<slug>. */
function fresh(root: string, P: string): string[] {
  const out: string[] = [], since = Date.now() - 2880 * 60_000;
  const dirs = (d: string): string[] => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
  for (const p of P !== "" ? [P] : dirs(root)) {
    let names: string[] = [];
    try { names = readdirSync(join(root, p)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      try { if (statSync(join(root, p, n)).mtimeMs > since) out.push(`${p}/${n.slice(0, -6)}`); } catch { /* gone */ }
    }
  }
  return out.filter((x) => !x.endsWith("/reporter")).sort(collate);
}

/** The state of the decision card of a question: "no card", "card decided", or the time of the newest card file. */
function cardState(root: string, p: string, slug: string, leg: string): string {
  const dir = join(root, "_reporter", p, "decisions"), base = `${slug}.${leg}`;
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return "no card"; }
  const mt = (n: string): number => { try { return statSync(join(dir, n)).mtimeMs; } catch { return 0; } };
  // ls -t: the newest first; the same time: by name
  let cfs = names.filter((n) => n.startsWith(base + ".") && n.endsWith(".md") && n.length >= base.length + 4).sort((a, b) => mt(b) - mt(a) || collate(a, b));
  if (cfs.length === 0) cfs = names.filter((n) => n === base + ".md");
  if (cfs.length === 0) return "no card";
  const open = cfs.find((n) => { try { return !/^\*\*Decided:\*\*/m.test(readFileSync(join(dir, n), "utf8")); } catch { return false; } });
  return open === undefined ? "card decided" : iso(Math.floor(mt(cfs[0]) / 1000) * 1000);
}

export async function cmdBoard(c: Ctx, a: string[]): Promise<void> {
  const P = a[0] ?? "";
  if (P !== "" && !Object.hasOwn(c.cfg.projects, P)) die(`unknown project: ${P}`);
  const rows: Row[] = [], seen = new Set<string>();
  // when Paseo gives no leads, the bash CLI shows the line of the paseo CLI and a board with no live lead
  let leads: PortAgent[] = [], A: PortAgent[] = [], said: ReadonlyMap<string, number> | undefined;
  // a doer can run in the background: its finder reads every agent that is not archived (view all)
  try { const P = await c.paseo(); leads = lsRows(await P.agents("ls"), { role: "lead" }); A = await P.agents("all"); said = await listedContexts(P, [...leads, ...A]); } catch (err) { if (!(err instanceof PaseoFail)) throw err; c.e(`Error: ${err.message}`); }
  for (const r of leads) {
    const [id, pr, mi, gen, st] = tsvRead([r.id, r.labels.project, r.labels.mission, r.labels.gen ?? "?", r.status], 5);
    if (id === "" || mi === "reporter" || (P !== "" && pr !== P)) continue;
    if (!Object.hasOwn(c.cfg.projects, pr)) continue;
    rows.push(brow(c, split(c, `${pr}/${mi}`), id, gen, st, A, said)); seen.add(`${pr}/${mi}`);
  }
  const order = P === "" ? [] : legs(readLedger(join(c.cfg.ledgerDir, P, "reporter.jsonl"))).filter((l) => l.state !== "cut").map((l) => l.leg);
  const idle = fresh(c.cfg.ledgerDir, P).filter((m) => !seen.has(m)).join(" ");
  const cards = new Map<string, string>();
  for (const m of rows) for (const q of m.asks) cards.set(`${m.ps} ${q.leg}`, cardState(c.cfg.ledgerDir, m.ps.split("/")[0], m.slug, q.leg));
  let sent: Line[] = []; const ans = new Map<string, string>();
  const rf = join(c.cfg.ledgerDir, P, "reporter.jsonl");
  if (P !== "" && hasData(rf)) {
    const all = readLedger(rf);
    sent = all.filter((l) => l.kind === "sent").slice(-20);
    const L = groupBy(all.filter((l) => String(l.stream || "").startsWith("ask.") && l.kind !== "result"), (l) => l.stream).map((g) => g[g.length - 1]);
    const open = L.filter((l) => l.kind !== "close").map((l) => l.stream as string);
    for (const l of L) if (l.kind === "close" && !open.some((o) => o.startsWith(l.stream + "."))) ans.set(l.stream, l.t);
  }

  const cmax = Math.trunc(c.cfg.ctxMax / 1000), near = (k: number | null): boolean => k !== null && k * 10 >= cmax * 8;
  const full = (m: Row): boolean => near(m.ctx) || near(m.dctx);
  const ctxCell = (m: Row): string => `${m.ctx}k${near(m.ctx) ? "!" : ""}/${m.dctx === null ? "-" : `${m.dctx}k${near(m.dctx) ? "!" : ""}`}`;
  const mins = (t: string): string => {
    if (t === "") return "-";
    const n = Math.floor((c.now() / 1000 - fromdate(t)) / 60);
    return n < 120 ? `${n} min` : `${Math.floor(n / 60)} h`;
  };
  const at = (x: string): number => { const i = order.indexOf(x); return i === -1 ? 999 : i; };
  const B = rows.map((r, i) => ({ r, i })).sort((x, y) => at(x.r.slug) - at(y.r.slug) || cmp(x.r.ps, y.r.ps) || x.i - y.i).map((e) => e.r);
  const answered = (m: Row, q: Ask): string => ans.get(`ask.${m.slug}.${q.leg}`) ?? "";
  c.w(`${P || "all projects"} · board · ${mdhm(c.now())} UTC · ${B.length} live leads`);
  c.w(`  ${pad("MISSION", 24)} ${pad("LEAD", 7)} ${pad("DOER", 15)} GEN ${pad("CTX", 12)} ${pad("ROAD", 30)} ${pad("PROVEN", 6)} LAST LINE`);
  for (const m of B) {
    const now = m.now.join(","), road = m.n === 0 ? "no road" : `${rep("█", m.done)}${rep("░", m.n - m.done)} ${m.done}/${m.n} ▶${now === "" ? "-" : now}`;
    c.w(`  ${pad(cut(m.ps, 24), 24)} ${m.id} ${pad(m.doer, 15)} ${pad(m.gen, 3)} ${pad(ctxCell(m), 12)} ${pad(cut(road, 30), 30)} ${pad(`${m.proven}/${m.done}`, 6)} ${mins(m.last)}`);
  }
  c.w("");
  const done: string[] = [], waits: { at: string; line: string }[] = [];
  for (const m of B) for (const q of m.asks) {
    const w = answered(m, q);
    if (cmp(w, q.at) > 0) {
      const nt = q.note?.t || "";
      done.push(`  ${m.ps} ${q.leg}: answered ${S(sl(w, 11, 16))}. ` + (cmp(nt, w) > 0 ? `The lead after it, ${S(sl(nt, 11, 16))}: ${cut(S(q.note?.text), 150)}` : "No line from the lead on it after your answer."));
    } else {
      const cs = cards.get(`${m.ps} ${q.leg}`) || "no card";
      const card = /^20/.test(cs) ? (cmp(m.last, cs) > 0 ? "card (ledger lines after it: check with mission card)" : "card ok") : cs;
      waits.push({ at: q.since, line: `  ${m.ps} ${q.leg} · ${mins(q.since)} · ${card}: ${cut(S(q.text), 70)}` });
    }
  }
  if (waits.length > 0) { c.w(`Waits on you (${waits.length}, the oldest first):`); for (const x of sortBy(waits, (y) => y.at)) c.w(x.line); }
  else c.w("Waits on you: nothing");
  if (done.length > 0) {
    c.w(`Answered by you, but the lead has not moved the leg yet (${done.length}). Read the line of the lead: it can wait on you for a step only you can do`);
    for (const l of done) c.w(l);
  }
  const quiet = sent.filter((x) => B.some((m) => m.ps === x.to && cmp(m.last, x.t) < 0))
    .map((x) => `  ${S(sl(x.t, 11, 16))} to ${S(x.to)}${x.ask ? " (your question)" : ""}: ${cut(S(x.text), 70)}`);
  if (quiet.length > 0) { c.w(`Sent, no ledger line from the lead after it (${quiet.length}):`); for (const l of quiet) c.w(l); }
  const fails = B.flatMap((m) => m.fails.map((f) => ({ m, f })));
  if (fails.length > 0) { c.w(`Checks that passed before and fail now, or time out (${fails.length}):`); for (const { m, f } of fails) c.w(`  ${m.ps} ${f.stream}: ${f.res} [${f.proof}]`); }
  const ny = B.reduce((n, m) => n + m.notyet, 0), nf = fails.filter((x) => x.f.res === "fail").length;
  if (ny > nf) c.w(`Open streams whose check does not pass yet: ${ny - nf} (normal: the work is not done)`);
  const nr = B.filter((m) => m.n === 0).map((m) => m.ps);
  if (nr.length > 0) c.w(`No road yet: ${nr.join(", ")}`);
  if (idle !== "") c.w(`Ledger lines in 48 h, no live lead: ${idle}`);
  if (B.some(full)) c.w("! = context at 80% of the window");
  c.w("PROVEN = done legs with a run of the app or tests, of all done legs.");
}
