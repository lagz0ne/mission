import { answerErrors, heading, questionNumber, type Question } from "../../shared/questions.ts";
// news and card: what the reporter of a project reads. The tool sums up the ledgers, so the reporter's context
// holds only decisions.
import { type Operation, operation } from "@tinkered/core";

import { actor, globLedgers, lfile, scope, split } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { hasData, legs, readLedger } from "./ledger.ts";
import { append } from "./ledger-cmds.ts";
import { text } from "./text.ts";
import { CARD_LABELS, cardFrame } from "./texts.ts";
import type { Line } from "./types.ts";

/** jq .[a:b] on a value of a ledger line: null stays null; a value that is not a text gives "". */
export const slv = operation({
  label: "card.sl",
  depends: { text },
  run: ({ text: t }, { input }: { input: { v: unknown; a: number; b?: number } }): string | null =>
    input.v == null ? null : typeof input.v === "string" ? t.sl(input.v, input.a, input.b) : "",
});

/** A time as "11-29 06:00". */
export const hm = operation({
  label: "card.hm",
  depends: { text, slv },
  run: ({ text: t, slv }, { input }: { input: unknown }): string => t.S(slv.run({ input: { v: input, a: 5, b: 16 } })).replace("T", " "),
});

/** How long ago a time was: "40 min" or "3 h 5 min". */
export const age = operation({
  label: "card.age",
  depends: { text },
  run: ({ text: t }, { input, clock }: Operation.Ctx<unknown>): string => {
    const m = Math.floor((clock.currentTimeMillis() / 1000 - t.fromdate(input)) / 60);
    return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  },
});

/** sed -n '/start/,/end/p' */
export const range = operation({
  label: "card.range",
  run: (_, { input }: { input: { lines: readonly string[]; start: RegExp; end: RegExp } }): string[] => {
    const out: string[] = []; let on = false;
    for (const l of input.lines) {
      if (!on) { if (input.start.test(l)) { on = true; out.push(l); } }
      else { out.push(l); if (input.end.test(l)) on = false; }
    }
    return out;
  },
});

/** grep -oiwE | sort -u: the hits of a list of words, as whole words, joined with commas. */
export const hits = operation({
  label: "card.hits",
  depends: { text },
  run: ({ text: t }, { input }: { input: { text: string; list: string } }): string => {
    const xs = input.text.match(new RegExp(`(?<![\\p{L}\\p{N}_])(${input.list})(?![\\p{L}\\p{N}_])`, "giu")) ?? [];
    return [...new Set(xs)].sort(t.collate).join(",");
  },
});

/** The rest of the first line with this label, after the label and its spaces. */
export const after = operation({
  label: "card.after",
  run: (_, { input }: { input: { L: readonly string[]; label: string } }): string => {
    const label = input.label;
    return (input.L.find((l) => l.includes(label)) ?? "").replace(new RegExp("^" + label.replace(/[*]/g, "\\*") + " *"), "");
  },
});

/** The card has the standard shape. Gives the lines to print and if it is ok. */
export const cardLint = operation({
  label: "card.lint",
  depends: { host: host.required, text, range, hits, after },
  run: (d, { input }: { input: { f: string; cid: string; question: Question } }): { ok: boolean; lines: string[] } => {
    const t = d.text, h = d.host.get(), { f, cid, question } = input;
    if (!h.exists(f) || h.isDir(f)) throw new Die(`no card file: ${f}. Make it with --new`);
    const body = (h.read(f) ?? "").replace(/\n+$/, ""), L = body.split("\n"), e: string[] = [];
    const open = L.findIndex((l) => /<[^<>]{2,}>/u.test(l));
    if (open !== -1) e.push(`a <...> part is not filled: ${t.cutChars(`${open + 1}:${L[open] ?? ""}`, 60)}`);
    let lastAt = 0;
    for (const l of CARD_LABELS) {
      const n = L.findIndex((x) => x.includes(`**${l}`)) + 1;
      if (n === 0) e.push(`no line "**${l}**"`); else if (n < lastAt) e.push(`"${l}" is out of order`); else lastAt = n;
    }
    let x = d.after.run({ input: { L, label: "**Decision:**" } });
    if (!x.endsWith("?")) e.push("Decision does not end with ?");
    if (x.split(/\s+/).filter(Boolean).length > 30) e.push("Decision has more than 30 words");
    const facts = d.range.run({ input: { lines: L, start: /^\*\*Facts\*\*/, end: /^\*\*Not known\*\*/ } }).filter((l) => l.startsWith("- "));
    if (facts.filter((l) => l !== "").length < 2) e.push("fewer than 2 facts");
    for (const l of facts) {
      if (!/^- F[0-9]+ /.test(l)) e.push(`a fact has no F number: ${Array.from(l).slice(0, 50).join("")}`);
      if (!/\[(ledger|file|run|gh|doop|lead|human|url) [^\]]+\]$/.test(l)) e.push(`a fact does not end with its source [ledger|file|run|gh|doop|lead|human|url ...]: ${Array.from(l).slice(0, 50).join("")}`);
    }
    if (!d.range.run({ input: { lines: L, start: /^\*\*Not known\*\*/, end: /^\*\*Options\*\*/ } }).some((l) => /^- [\s\S]/.test(l))) e.push("Not known has no line (write: - none)");
    const opts = d.range.run({ input: { lines: L, start: /^\*\*Options\*\*/, end: /^\*\*Lead/ } }).filter((l) => l.startsWith("|"));
    const cols = ((opts[0] ?? "").match(/\| *[A-C]: *[^|]+/g) ?? []).length;
    if (cols !== 2 && cols !== 3) e.push("the Options head needs 2 or 3 options: | | A: name | B: name |");
    for (const l of ["Does", "Gain", "Cost", "Risk", "Undo"]) {
      const row = opts.find((o) => new RegExp(`^\\| *${l} *\\|`).test(o));
      if (row === undefined) { e.push(`Options has no row ${l}`); continue; }
      const cells = row.split("|"), n = cells.slice(2, cells.length - 1).filter((cell) => /[^ ]/.test(cell)).length;
      if (n !== cols) e.push(`Options row ${l}: a cell is empty`);
    }
    x = d.hits.run({ input: { text: [...facts, ...opts].join("\n"), list: "obviously|clearly|of course|should|no-brainer|trivial|simply" } });
    if (x !== "") e.push(`Facts and Options must be neutral. Take out: ${x}`);
    x = d.hits.run({ input: { text: opts.filter((o) => /^\| *(Cost|Gain|Risk) *\|/.test(o)).join("\n"), list: "small|minor|some|a bit|a few|low|high|big|large|many" } });
    if (x !== "") e.push(`Cost, Gain and Risk need a number with its unit, or "not known". Take out: ${x}`);
    if (!L.some((l) => /^\*\*Lead's pick:\*\* (A|B|C|none)(?![\p{L}\p{N}_])/u.test(l))) e.push("Lead's pick starts with A, B, C or none");
    if (!L.some((l) => /^\*\*Reporter's view:\*\* (A|B|C|no view), confidence (low|medium|high) - [\s\S]/.test(l))) e.push("Reporter's view: \"<A, B or no view>, confidence <low, medium or high> - <reason>\"");
    if (d.after.run({ input: { L, label: "**Against this view:**" } }).split(/\s+/).filter(Boolean).length < 5) e.push("Against this view is too short (5 words or more)");
    e.push(...answerErrors(L, cid, question));
    if (L.filter((l) => l !== "").length > 45) e.push("the card has more than 45 lines");
    if (e.length > 0) return { ok: false, lines: [`card not ok: ${f}`, ...e.map((m) => `  - ${m}`)] };
    return { ok: true, lines: [`card ok: ${f}`] };
  },
});

/** news <project> [--since <iso>] [--mark]: what changed in the missions of a project since its reporter's last read */
export const cmdNews = operation({
  label: "cmd.news",
  depends: { cfg, host: host.required, text, globLedgers, lfile, readLedger, scope, append, actor },
  run: (d, { input: a, clock }: Operation.Ctx<string[]>): void => {
    const t = d.text, h = d.host.get(), P = a[0];
    if (!P || P.startsWith("-")) throw new Die("give the project: mission news <project> [--since <iso>] [--mark]");
    if (!d.cfg.projects[P]) throw new Die(`unknown project: ${P}`);
    const rf = `${d.cfg.ledgerDir}/${P}/reporter.jsonl`;
    let since = "", mark = false;
    for (let i = 1; i < a.length; i++) {
      if (a[i] === "--since") { const v = a[++i]; if (!v) throw new Die("give the time, such as 2026-11-29T06:00:00Z"); since = v; }
      else if (a[i] === "--mark") mark = true;
      else throw new Die(`unknown: ${a[i] ?? ""}`);
    }
    if (since === "") { const u = t.last(d.readLedger.run({ input: rf }).filter((l) => l.kind === "seen").map((l) => l.upto)); since = u == null ? "" : t.S(u); }
    if (since === "") since = t.iso(clock.currentTimeMillis() - 6 * 3600 * 1000);
    const upto = t.iso(clock.currentTimeMillis() - 1000);
    h.say(`news since ${since.slice(5, 16)} UTC:`);
    for (const slug of d.globLedgers.run({ input: `${d.cfg.ledgerDir}/${P}` })) {
      if (slug === "reporter") continue;
      const ps = `${P}/${slug}`, L = d.readLedger.run({ input: d.lfile.run({ input: { p: P, s: slug } }) }).filter((l) => typeof l.t === "string" && l.t > since);
      if (L.length === 0) continue;
      const n = L.filter((l) => l.kind === "step" && l.stream !== "-").length;
      h.say(`${ps}:`);
      for (const l of L) {
        if (l.kind === "step" && l.stream !== "-") continue;
        const body = l.kind === "leg" ? `road ${t.S(l.leg)} ${t.S(l.state)}: ${t.cut(t.S(l.text), 70)}`
          : l.kind === "result" ? `check ${t.S(l.stream)} ${t.S(l.res)} [${t.S(l.proof)}] at ${t.S(l.when)}`
          : l.kind === "step" ? `note: ${t.cut(t.S(l.text), 76)}`
          : `${t.S(l.kind)} ${t.S(l.stream ?? l.pin)}: ${t.cut(l.text == null ? "" : t.S(l.text), 70)}`;
        h.say(`  ${t.S(t.sl(t.S(l.t), 11, 16))} ${body}`);
      }
      if (n > 0) h.say(`  + ${n} log lines (to read them: mission ledger ${ps} --all)`);
    }
    if (mark) {
      d.scope.run({ input: { p: P, s: "reporter" } });
      d.append.run({ input: { file: rf, line: { t: upto, by: d.actor.run(), kind: "seen", upto } } });
      h.say(`(marked as read to ${upto.slice(11, 16)})`);
    }
  },
});

const NOT_STREAM = ["leg", "seen", "sent"];
/** card <project>/<mission> <leg|stream> [--new|--lint]: the ledger facts for one question to the human, and its decision card */
export const cmdCard = operation({
  label: "cmd.card",
  depends: { cfg, host: host.required, text, split, globLedgers, lfile, hasData, readLedger, legs, scope, cardFrame, cardLint, slv, hm, age },
  run: (d, { input: a, clock }: Operation.Ctx<string[]>): number => {
    const t = d.text, h = d.host.get();
    if (a[0] === undefined) throw new Die("give <project>/<mission>");
    const m = d.split.run({ input: a[0] });
    const id = a[1], mode = a[2] ?? "";
    if (id === undefined) throw new Die("give the leg or the stream of the question");
    const { p, s } = m;
    if (s === "reporter") throw new Die(`give the mission of the question, such as ${p}/model-a`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Die(`bad leg or stream name: ${id}`);
    const cdir = `${d.cfg.ledgerDir}/_reporter/${p}/decisions`, cf = `${cdir}/${s}.${id}.md`;
    const file = d.lfile.run({ input: m }), A = d.readLedger.run({ input: file });
    const question = { key: p + "/" + s + "." + id, q: questionNumber(A, id) };
    if (mode === "--lint") { const r = d.cardLint.run({ input: { f: cf, cid: `${s}.${id}`, question } }); for (const l of r.lines) h.say(l); return r.ok ? 0 : 1; }
    if (mode === "--new") {
      if (h.exists(cf)) throw new Die(`the card is there: ${cf}. Update it, then: mission card ${p}/${s} ${id} --lint`);
      d.scope.run({ input: { p, s: "reporter" } });
      h.mkdir(cdir);
      h.write(cf, d.cardFrame.run({ input: { p, s, id, q: question.q, dir: m.dir, hd: m.hd } }) + "\n");
      h.say(`card frame: ${cf}`); h.say(`Fill each <...>. Then: mission card ${p}/${s} ${id} --lint`);
      return 0;
    }
    if (mode !== "") throw new Die("use: mission card <project>/<mission> <leg> [--new|--lint]");
    h.say(`card ${p}/${s} ${id} · ledger facts · ${t.mdhm(clock.currentTimeMillis())} UTC`);
    if (question.q) h.say(heading(question));
    if (!d.hasData.run({ input: file })) h.say(`no ledger for ${p}/${s}`);
    else {
      const L = d.legs.run({ input: A });
      const SL = t.unique(A.filter((l) => l.kind === "open" && (l.leg || "") === id).map((l) => l.stream).filter((x): x is string => typeof x === "string"));
      const M = A.filter((l) => !NOT_STREAM.includes(t.S(l.kind))).filter((l) => {
        const x = l.stream ? t.S(l.stream) : "";
        return x !== "" && (x === id || x.startsWith(id + ".") || x === "ask-" + id || x.startsWith("ask-" + id + ".") || SL.includes(x));
      });
      const H = A.filter((l) => l.kind === "leg" && l.leg === id), i = L.findIndex((l) => l.leg === id);
      const z = t.last(H);
      if (z === null) h.say(`Leg: no leg named ${id} on the road.`);
      else {
        const f = H.find((l) => l.state === "ask");
        if (z.state === "ask") h.say(`State now: leg ${id} waits on the human. First set to ask ${d.hm.run({ input: f?.t })} UTC (${d.age.run({ input: f?.t })} ago).`);
        else h.say(`State now: leg ${id} is ${t.S(z.state)} since ${d.hm.run({ input: z.t })} UTC. It is NOT a question now: do not ask again.`);
        h.say("Leg lines (the question, as the lead wrote it):");
        for (const l of H.slice(-5)) h.say(`  ${d.hm.run({ input: l.t })} ${t.S(l.by)} ${t.S(l.state)}: ${t.S(l.text)}`);
        const N = A.filter((l) => l.kind === "note" && l.leg === id);
        if (N.length > 0) {
          h.say(`Notes on it (${Math.min(N.length, 6)} of ${N.length}, the oldest first; Context and See come from here):`);
          for (const l of N.slice(-6)) h.say(`  ${d.hm.run({ input: l.t })} ${t.S(l.by)}: ${t.cut(t.S(l.text).replace(/\s*\n\s*/g, " "), 420)}`);
        }
      }
      if (M.length === 0) h.say("Streams on it: none.");
      else {
        h.say("Streams on it: " + t.unique(M.map((l) => t.S(l.stream))).map((n) => {
          const x = t.last(M.filter((l) => t.S(l.stream) === n && l.kind !== "result"));
          return `${n} ${x?.kind === "close" ? `closed ${d.hm.run({ input: x.t })}` : "open"}`;
        }).join(" · "));
        h.say(`Lines on it (${Math.min(M.length, 14)} of ${M.length}, the oldest first):`);
        for (const l of M.slice(-14)) {
          if (l.kind === "result") h.say(`  ${d.hm.run({ input: l.t })} check ${t.S(l.res)} [${l.proof ? t.S(l.proof) : "?"}] ${t.S(l.stream)}${l.out ? `: ${t.S(d.slv.run({ input: { v: l.out, a: 0, b: 120 } }))}` : ""}`);
          else h.say(`  ${d.hm.run({ input: l.t })} ${t.S(l.by)} ${t.S(l.kind)} ${t.S(l.stream)}: ${t.S(d.slv.run({ input: { v: l.text ?? "", a: 0, b: 420 } }))}${l.check != null && l.check !== false ? `  (check: ${t.S(d.slv.run({ input: { v: l.check, a: 0, b: 140 } }))})` : ""}`);
        }
      }
      if (M.length === 0 && H.length === 0) {
        const low = id.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
        const W = A.filter((l) => l.kind !== "result" && String(l.text ?? "").replace(/[A-Z]/g, (ch) => ch.toLowerCase()).includes(low));
        h.say(`Lines with the word ${id} (${Math.min(W.length, 8)} of ${W.length}):`);
        for (const l of W.slice(-8)) h.say(`  ${d.hm.run({ input: l.t })} ${t.S(l.by)} ${t.S(l.kind)} ${t.S(l.stream || l.leg || "-")}: ${t.S(d.slv.run({ input: { v: l.text, a: 0, b: 420 } }))}`);
      }
      if (i !== -1) {
        const N = L.slice(i + 1).filter((l) => l.state !== "cut");
        if (N.length === 0) h.say("Legs after it on the road: none (it is the last leg).");
        else { h.say(`Legs after it on the road (${Math.min(N.length, 6)} of ${N.length}):`); for (const l of N.slice(0, 6)) h.say(`  ${l.leg} ${t.S(l.state)}: ${t.S(d.slv.run({ input: { v: l.text, a: 0, b: 110 } }))}`); }
      }
    }
    const re = new RegExp(`(^|[^a-z0-9-])${s.replace(/\./g, "\\.")}[ ./:]+(ask[-.])?${id.replace(/\./g, "\\.")}([^a-z0-9]|$)`, "i");
    let n = 0;
    for (const o of d.globLedgers.run({ input: `${d.cfg.ledgerDir}/${p}` })) {
      if (o === s || o === "reporter") continue;
      const found: string[] = [];
      for (const l of d.readLedger.run({ input: d.lfile.run({ input: { p, s: o } }) })) {
        if (l.kind === "result" || l.kind === "seen" || !re.test(String(l.text ?? ""))) continue;
        found.push(...`${d.hm.run({ input: l.t })} ${t.S(l.kind)} ${t.S(l.stream || l.leg || "-")}: ${t.S(d.slv.run({ input: { v: l.text, a: 0, b: 300 } }))}`.split("\n"));
      }
      for (const l of found.slice(-3)) { if (n++ === 0) h.say("Other missions that name it:"); h.say(`  ${p}/${o} ${l}`); }
    }
    if (n === 0) h.say(`Other missions that name it: none found (the search is for the words "${s} ${id}").`);
    const rf = `${d.cfg.ledgerDir}/${p}/reporter.jsonl`;
    if (d.hasData.run({ input: rf })) {
      const all: Line[] = d.readLedger.run({ input: rf }), ps = `${p}/${s}`, st = `ask.${s}.${id}`;
      const Q = all.filter((l) => (l.stream || "") === st && l.kind !== "result"), T = all.filter((l) => l.kind === "sent" && l.to === ps).slice(-3);
      const parts = t.groupBy(all.filter((l) => String(l.stream || "").startsWith(st + ".") && l.kind !== "result"), (l) => l.stream)
        .map((g) => t.last(g)).filter((l): l is Line => l !== null && l.kind !== "close")
        .map((l) => (String(l.stream).startsWith("ask.") ? String(l.stream).slice(4) : String(l.stream)));
      let line = `Reporter: stream ${st} `;
      const x = t.last(Q);
      if (x === null) line += "not open yet.";
      else if (x.kind === "close" && parts.length > 0) line += `closed ${d.hm.run({ input: x.t })}: ${t.S(x.text)}\n  -> Split into cards that still wait on the human: ${parts.join(", ")}.`;
      else if (x.kind === "close") line += `closed ${d.hm.run({ input: x.t })}: ${t.S(x.text)}\n  -> The human answered. Do not ask again. A leg that still says ask: the lead has not moved it yet.`;
      else line += `open since ${d.hm.run({ input: Q[0]?.t })}, ${Q.length} lines.`;
      h.say(line);
      if (T.length > 0) { h.say(`Sent to ${ps} (last ${T.length}):`); for (const l of T) h.say(`  ${d.hm.run({ input: l.t })}${l.ask ? " (your question)" : ""}: ${t.S(d.slv.run({ input: { v: l.text, a: 0, b: 200 } }))}`); }
    }
    if (h.exists(cf)) h.say(`Card file: ${cf} (${t.mdhm(h.mtime(cf) ?? 0)} UTC). Check it: mission card ${p}/${s} ${id} --lint`);
    else h.say(`Card file: none yet. Make it: mission card ${p}/${s} ${id} --new`);
    return 0;
  },
});
