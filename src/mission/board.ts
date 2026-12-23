// board, status, list: the missions and their leads.
import { type Operation, operation } from "@tinkered/core";

import { contextTokens, lsRows } from "./agents.ts";
import { lfile, split } from "./ctx.ts";
import { cfg, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { legs, lstate, proven, readLedger } from "./ledger.ts";
import { worktreeGit } from "./lead-cmds.ts";
import { roadShort } from "./ledger-cmds.ts";
import { order, text } from "./text.ts";
import type { Line, PortAgent } from "./types.ts";
import { pageText } from "./doer-cap.ts";
import { doerCell, doerK, doerOf } from "./pair.ts";

interface Ask { leg: string; text: unknown; at: string; since: string; note: { t: unknown; text: unknown } | null }
interface Row {
  ps: string; slug: string; id: string; gen: string; st: string; ctx: number; done: number; n: number; proven: number; now: string[];
  asks: Ask[]; fails: { stream: string; proof: string; res: string }[]; notyet: number; open: number; last: string;
  /** the doer (pair.ts): its cell, and its context in k (null: none known) */
  doer: string; dctx: number | null;
}

/** One board row of a mission: its ledger is read once. */
export const brow = operation({
  label: "board.row",
  depends: { order, text, split, lfile, readLedger, lstate, legs, proven, contextTokens, doerOf, pageText, doerCell, doerK },
  run: (d, { input }: Operation.Ctx<{ key: string; id: string; gen: string; st: string; A?: readonly PortAgent[] }>): Row => {
    const t = d.text, cmp = d.order.cmp, m = d.split.run({ input: input.key });
    const all = d.readLedger.run({ input: d.lfile.run({ input: m }) }), S0 = d.lstate.run({ input: all });
    const R = d.legs.run({ input: all }).filter((l) => l.state !== "cut");
    const said = all.filter((l) => l.by !== "mission" && l.by != null);
    let lastT = "";
    for (const l of said) if (cmp(l.t ?? null, lastT) > 0) lastT = String(l.t);
    const doer = d.doerOf.run({ input: { A: input.A ?? [], m, page: d.pageText.run({ input: m }) } });
    return {
      doer: d.doerCell.run({ input: doer }), dctx: d.doerK.run({ input: doer }),
      ps: `${m.p}/${m.s}`, slug: m.s, id: input.id.slice(0, 7), gen: input.gen, st: input.st, ctx: Math.trunc(d.contextTokens.run({ input: input.id }) / 1000),
      done: R.filter((l) => l.state === "done").length, n: R.length,
      proven: R.filter((l) => l.state === "done" && d.proven.run({ input: { st: S0, leg: l.leg } })).length,
      now: R.filter((l) => l.state === "now").map((l) => l.leg),
      asks: R.filter((l) => l.state === "ask").map((l) => {
        const leg = l.leg;
        const hit = t.last(said.filter((x) => {
          if (x.kind === "result" || x.kind === "leg") return false;
          const st = t.txt(x.stream);
          return t.txt(x.leg) === leg || st === leg || st === `ask-${leg}` || st.startsWith(`${leg}.`) || st.startsWith(`ask-${leg}.`);
        }));
        return { leg, text: l.text, at: l.at, since: l.since, note: hit ? { t: hit.t ?? null, text: hit.text ?? null } : null };
      }),
      fails: S0.filter((x) => x.open && (x.res === "fail" || x.res === "timeout"))
        .filter((x) => x.res === "timeout" || all.some((l) => l.kind === "result" && l.stream === x.stream && l.res === "ok" && l.ran === x.check))
        .map((x) => ({ stream: x.stream, proof: x.proof, res: x.res })),
      notyet: S0.filter((x) => x.open && x.res === "fail").length, open: S0.filter((x) => x.open).length, last: lastT,
    };
  },
});

/** The ledgers changed in the last 48 hours, as <project>/<slug>: what the bash CLI asks find for
 *  (-mindepth 1 -maxdepth 1 -name '*.jsonl' -mmin -2880), read in this process. */
export const fresh = operation({
  label: "board.fresh",
  depends: { cfg, host: host.required, text },
  run: ({ cfg, host, text: t }, { input: P, clock }: Operation.Ctx<string>): string[] => {
    const h = host.get(), root = cfg.ledgerDir, now = clock.currentTimeMillis(), out: string[] = [];
    const dirs = P !== "" ? [P] : (h.list(root) ?? []).filter((x) => h.isDir(`${root}/${x}`));
    for (const d of dirs) {
      for (const n of h.list(`${root}/${d}`) ?? []) {
        if (!n.endsWith(".jsonl") || n.slice(0, -6) === "reporter") continue;
        const mt = h.mtime(`${root}/${d}/${n}`);
        if (mt !== null && now - mt < 2880 * 60_000) out.push(`${d}/${n.slice(0, -6)}`);
      }
    }
    return out.sort(t.collate);
  },
});

/** The state of the decision card of a question: "no card", "card decided", or the time of the newest card file. */
export const cardState = operation({
  label: "board.cardState",
  depends: { cfg, host: host.required, text },
  run: ({ cfg, host, text: t }, { input }: Operation.Ctx<{ p: string; slug: string; leg: string }>): string => {
    const h = host.get(), dir = `${cfg.ledgerDir}/_reporter/${input.p}/decisions`, base = `${input.slug}.${input.leg}`;
    const names = h.list(dir);
    if (names === null) return "no card";
    const mt = new Map(names.map((n) => [n, h.mtime(`${dir}/${n}`) ?? 0]));
    // ls -t: the newest first; the same time: by name
    let cfs = names.filter((n) => n.startsWith(base + ".") && n.endsWith(".md") && n.length >= base.length + 4)
      .sort((a, b) => (mt.get(b) ?? 0) - (mt.get(a) ?? 0) || t.collate(a, b));
    if (cfs.length === 0) cfs = names.filter((n) => n === base + ".md");
    const first = cfs[0];
    if (first === undefined) return "no card";
    const open = cfs.find((n) => { const body = h.read(`${dir}/${n}`); return body !== null && !/^\*\*Decided:\*\*/m.test(body); });
    return open === undefined ? "card decided" : t.iso(Math.floor((mt.get(first) ?? 0) / 1000) * 1000);
  },
});

/** The minutes since a time, as "12 min" or "3 h"; "-" for none. */
export const since = operation({
  label: "board.since",
  depends: { text },
  run: ({ text: t }, { input }: Operation.Ctx<{ at: string; now: number }>): string => {
    if (input.at === "") return "-";
    const n = Math.floor((input.now / 1000 - t.fromdate(input.at)) / 60);
    return n < 120 ? `${n} min` : `${Math.floor(n / 60)} h`;
  },
});

/** board [<project>]: the live missions of a project (or all) on one screen, in its reporter's order. */
export const cmdBoard = operation({
  label: "cmd.board",
  depends: { cfg, host: host.required, paseo: paseo.required, order, text, lsRows, brow, fresh, cardState, since, readLedger, legs },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const t = d.text, cmp = d.order.cmp, h = d.host.get(), cfg = d.cfg, now = clock.currentTimeMillis();
    const P = a[0] ?? "";
    if (P !== "" && !Object.hasOwn(cfg.projects, P)) throw new Die(`unknown project: ${P}`);
    const rows: Row[] = [], seen = new Set<string>();
    // when Paseo gives no leads, the bash CLI shows the line of the paseo CLI and a board with no live lead
    let leads: PortAgent[] = [], A: PortAgent[] = [];
    // a doer can run in the background: its finder reads every agent that is not archived (view all)
    try { const P = await d.paseo.get().open(); leads = d.lsRows.run({ input: { A: await P.agents("ls"), want: { role: "lead" } } }); A = await P.agents("all"); }
    catch (err) { if (!(err instanceof PaseoFail)) throw err; h.err(`Error: ${err.message}\n`); }
    for (const r of leads) {
      const [id = "", pr = "", mi = "", gen = "", st = ""] = t.tsvRead([r.id, r.labels.project, r.labels.mission, r.labels.gen ?? "?", r.status], 5);
      if (id === "" || mi === "reporter" || (P !== "" && pr !== P)) continue;
      if (!Object.hasOwn(cfg.projects, pr)) continue;
      rows.push(d.brow.run({ input: { key: `${pr}/${mi}`, id, gen, st, A } })); seen.add(`${pr}/${mi}`);
    }
    // the reporter's ledger, read once: its road gives the order, its lines the messages and the answers
    const rep: Line[] = P === "" ? [] : d.readLedger.run({ input: `${cfg.ledgerDir}/${P}/reporter.jsonl` });
    const order = d.legs.run({ input: rep }).filter((l) => l.state !== "cut").map((l) => l.leg);
    const idle = d.fresh.run({ input: P }).filter((m) => !seen.has(m)).join(" ");
    const cards = new Map<string, string>();
    for (const m of rows) for (const q of m.asks) cards.set(`${m.ps} ${q.leg}`, d.cardState.run({ input: { p: m.ps.split("/")[0] ?? "", slug: m.slug, leg: q.leg } }));
    const sent = rep.filter((l) => l.kind === "sent").slice(-20), ans = new Map<string, string>();
    const L = t.groupBy(rep.filter((l) => t.txt(l.stream).startsWith("ask.") && l.kind !== "result"), (l) => l.stream).map((g) => g[g.length - 1]).filter((l) => l !== undefined);
    const open = L.filter((l) => l.kind !== "close").map((l) => t.S(l.stream));
    for (const l of L) if (l.kind === "close" && !open.some((o) => o.startsWith(t.S(l.stream) + "."))) ans.set(t.S(l.stream), t.str(l.t));

    const cmax = Math.trunc(cfg.ctxMax / 1000), near = (k: number | null): boolean => k !== null && k * 10 >= cmax * 8;
    const ctxCell = (m: Row): string => `${m.ctx}k${near(m.ctx) ? "!" : ""}/${m.dctx === null ? "-" : `${m.dctx}k${near(m.dctx) ? "!" : ""}`}`;
    const place = new Map<string, number>();
    order.forEach((x, i) => { if (!place.has(x)) place.set(x, i); });
    const B = rows.map((r, i) => ({ r, i }))
      .sort((x, y) => (place.get(x.r.slug) ?? 999) - (place.get(y.r.slug) ?? 999) || cmp(x.r.ps, y.r.ps) || x.i - y.i).map((e) => e.r);
    h.say(`${P || "all projects"} · board · ${t.mdhm(now)} UTC · ${B.length} live leads`);
    h.say(`  ${t.pad("MISSION", 24)} ${t.pad("LEAD", 7)} ${t.pad("DOER", 15)} GEN ${t.pad("CTX", 12)} ${t.pad("ROAD", 30)} ${t.pad("PROVEN", 6)} LAST LINE`);
    for (const m of B) {
      const nw = m.now.join(","), road = m.n === 0 ? "no road" : `${t.rep("█", m.done)}${t.rep("░", m.n - m.done)} ${m.done}/${m.n} ▶${nw === "" ? "-" : nw}`;
      h.say(`  ${t.pad(t.cut(m.ps, 24), 24)} ${m.id} ${t.pad(m.doer, 15)} ${t.pad(m.gen, 3)} ${t.pad(ctxCell(m), 12)} ${t.pad(t.cut(road, 30), 30)} ${t.pad(`${m.proven}/${m.done}`, 6)} ${d.since.run({ input: { at: m.last, now } })}`);
    }
    h.say("");
    // the moves of a lead to another host in 48 h: a planned migrate apart from a recover after a host loss
    const moves: string[] = [];
    for (const k of [...new Set([...B.map((r) => r.ps), ...d.fresh.run({ input: P })])].sort(t.collate)) {
      const steps = d.readLedger.run({ input: `${cfg.ledgerDir}/${k}.jsonl` }).filter((l) => l.stream === "-" && l.kind === "step");
      let at = -1;
      steps.forEach((l, i) => { if (/^(host lost|migrate): host \S+ -> host \S+/.test(t.S(l.text))) at = i; });
      const cut = steps[at];
      if (!cut || cmp(t.S(cut.t), t.iso(now - 2880 * 60_000)) < 0) continue;
      const [, kind = "", from = "", to = ""] = /^(host lost|migrate): host (\S+) -> host (\S+?);?(?: |$)/.exec(t.S(cut.text)) ?? [];
      const after = steps.slice(at + 1).map((l) => t.S(l.text));
      const back = after.some((x) => /^(migrate|recover) failed;/.test(x));
      const parked = kind === "host lost" && !back && after.some((x) => x.startsWith("host lost: lead ")) && !after.some((x) => x.startsWith(`host lost: host ${from} answers again`));
      moves.push(`  ${k} · ${kind === "host lost" ? "host lost" : "planned migrate"}: ${from} -> ${to}${back ? " (moved back)" : ""} · ${d.since.run({ input: { at: t.S(cut.t), now } })}${parked ? ` · the old lead stays parked until ${from} answers: mission retire ${k}` : ""}`);
    }
    if (moves.length > 0) { h.say(`Host moves in 48 h (${moves.length}):`); for (const x of moves) h.say(x); }
    const done: string[] = [], waits: { at: string; line: string }[] = [];
    for (const m of B) for (const q of m.asks) {
      const w = ans.get(`ask.${m.slug}.${q.leg}`) ?? "";
      if (cmp(w, q.at) > 0) {
        const nt = q.note?.t || "";
        done.push(`  ${m.ps} ${q.leg}: answered ${t.S(t.sl(w, 11, 16))}. ` + (cmp(nt, w) > 0 ? `The lead after it, ${t.S(t.sl(t.S(nt), 11, 16))}: ${t.cut(t.S(q.note?.text), 150)}` : "No line from the lead on it after your answer."));
      } else {
        const cs = cards.get(`${m.ps} ${q.leg}`) || "no card";
        const card = /^20/.test(cs) ? (cmp(m.last, cs) > 0 ? "card (ledger lines after it: check with mission card)" : "card ok") : cs;
        waits.push({ at: q.since, line: `  ${m.ps} ${q.leg} · ${d.since.run({ input: { at: q.since, now } })} · ${card}: ${t.cut(t.S(q.text), 70)}` });
      }
    }
    if (waits.length > 0) { h.say(`Waits on you (${waits.length}, the oldest first):`); for (const x of t.sortBy(waits, (y) => y.at)) h.say(x.line); }
    else h.say("Waits on you: nothing");
    if (done.length > 0) {
      h.say(`Answered by you, but the lead has not moved the leg yet (${done.length}). Read the line of the lead: it can wait on you for a step only you can do`);
      for (const l of done) h.say(l);
    }
    const quiet = sent.filter((x) => B.some((m) => m.ps === x.to && cmp(m.last, x.t) < 0))
      .map((x) => `  ${t.S(t.sl(typeof x.t === "string" ? x.t : null, 11, 16))} to ${t.S(x.to)}${x.ask ? " (your question)" : ""}: ${t.cut(t.S(x.text), 70)}`);
    if (quiet.length > 0) { h.say(`Sent, no ledger line from the lead after it (${quiet.length}):`); for (const l of quiet) h.say(l); }
    const fails = B.flatMap((m) => m.fails.map((f) => ({ m, f })));
    if (fails.length > 0) { h.say(`Checks that passed before and fail now, or time out (${fails.length}):`); for (const { m, f } of fails) h.say(`  ${m.ps} ${f.stream}: ${f.res} [${f.proof}]`); }
    const ny = B.reduce((n, m) => n + m.notyet, 0), nf = fails.filter((x) => x.f.res === "fail").length;
    if (ny > nf) h.say(`Open streams whose check does not pass yet: ${ny - nf} (normal: the work is not done)`);
    const nr = B.filter((m) => m.n === 0).map((m) => m.ps);
    if (nr.length > 0) h.say(`No road yet: ${nr.join(", ")}`);
    if (idle !== "") h.say(`Ledger lines in 48 h, no live lead: ${idle}`);
    if (B.some((m) => near(m.ctx) || near(m.dctx))) h.say("! = context at 80% of the window");
    h.say("PROVEN = done legs with a run of the app or tests, of all done legs.");
    return 0;
  },
});

// DOER and the doer's half of CTX: the pair is first class (the human, 12-21 14:40; docs/handoff/mediator-2.md)
const STATUS_W = [7, 24, 8, 8, 20, 4, 10, 6];

/** status [project/slug] */
export const cmdStatus = operation({
  label: "cmd.status",
  depends: { cfg, host: host.required, paseo: paseo.required, text, split, lsRows, readLedger, legs, roadShort, contextTokens, git: worktreeGit, doerOf, pageText, doerCell, doerK },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const t = d.text, h = d.host.get(), now = clock.currentTimeMillis();
    const want: Record<string, string> = { role: "lead" };
    if (a.length > 0) { const m = d.split.run({ input: a[0] }); want.project = m.p; want.mission = m.s; }
    const head = ["PROJECT", "MISSION", "LEAD", "STATUS", "DOER", "GEN", "CTX", "AGE-H", "ROAD"];
    h.say(head.map((x, i) => (i < STATUS_W.length ? t.padBytes(x, STATUS_W[i] ?? 0) : x)).join(" "));
    // a doer can run in the background: its finder reads every agent that is not archived (view all)
    const P = await d.paseo.get().open(), A = await P.agents("ls"), all = await P.agents("all");
    for (const r of d.lsRows.run({ input: { A, want } })) {
      const [id = "", pr = "", mi = "", st = "", gen = ""] = t.tsvRead([r.id, r.labels.project, r.labels.mission, r.status, r.labels.gen ?? "?"], 5);
      const road = d.roadShort.run({ input: d.legs.run({ input: d.readLedger.run({ input: `${d.cfg.ledgerDir}/${pr}/${mi}.jsonl` }) }) });
      // the age in hours: floor((now - CreatedAt) / 3600)
      const born = Date.parse(r.createdAt.replace(/\.[0-9]+Z$/, "Z")), age = Number.isNaN(born) ? "" : String(Math.floor((now - born) / 3600_000));
      let page = "";
      try { page = d.pageText.run({ input: d.split.run({ input: `${pr}/${mi}` }) }); } catch (err) { if (!(err instanceof Die)) throw err; }
      const doer = d.doerOf.run({ input: { A: all, m: { p: pr, s: mi }, page } }), dk = d.doerK.run({ input: doer });
      const v = [pr, mi, id.slice(0, 7), st, d.doerCell.run({ input: doer }), gen, `${Math.trunc(d.contextTokens.run({ input: id }) / 1000)}k/${dk === null ? "-" : `${dk}k`}`, age, road];
      h.say(v.map((x, i) => (i < STATUS_W.length ? t.padBytes(x, STATUS_W[i] ?? 0) : x)).join(" "));
      let wl = "";
      try { wl = await d.git.status(d.cfg.home, d.split.run({ input: `${pr}/${mi}` })); } catch (err) { if (!(err instanceof Die)) throw err; }
      if (wl !== "") h.say(wl);
    }
    return 0;
  },
});

/** list: local handoffs and unarchived leads, one row per mission */
export const cmdList = operation({
  label: "cmd.list",
  depends: { cfg, host: host.required, paseo: paseo.required, text, lsRows },
  // list takes no argument: the ones it gets are left alone, as the bash CLI does
  run: async (d, _: Operation.Ctx<string[]>): Promise<number> => {
    const t = d.text, h = d.host.get(), rows = new Map<string, { p: string; s: string; ids: Set<string> }>();
    const row = (p: string, s: string) => {
      const key = JSON.stringify([p, s]);
      const entry = rows.get(key) ?? { p, s, ids: new Set<string>() };
      rows.set(key, entry);
      return entry.ids;
    };
    for (const [p, dir] of Object.entries(d.cfg.projects)) {
      // the handoff files of the project, in glob order
      const names = (h.list(`${dir}/docs/handoff`) ?? []).filter((n) => n.endsWith(".md") && !n.startsWith(".")).sort(t.collate)
        .map((n) => n.slice(0, -3)).filter((s) => s !== "README");
      for (const s of names) row(p, s);
    }
    // A linked or background lead can be the only evidence of its mission on this machine.
    let empty = "-";
    try {
      const A = await (await d.paseo.get().open()).agents("all");
      for (const { id, labels } of d.lsRows.run({ input: { A, want: { role: "lead" } } })) {
        const p = labels.project, s = labels.mission;
        if (![p, s, id].every((name) => typeof name === "string" && name.trim() !== "" && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) || /\s/.test(id)) continue;
        row(p, s).add(id);
      }
    } catch (err) {
      // Keep the blank ID and error per handoff when discovery fails.
      if (!(err instanceof PaseoFail) || rows.size === 0) throw err;
      empty = "";
      for (const _ of rows) h.err(`Error: ${err.message}\n`);
    }
    const out = Array.from(rows.values(), ({ p, s, ids }) => `${t.padBytes(p, 7)} ${t.padBytes(s, 28)} ${Array.from(ids, (id) => id.slice(0, 7)).join(",") || empty}`);
    for (const l of out.sort(t.collate)) h.say(l);
    return 0;
  },
});
