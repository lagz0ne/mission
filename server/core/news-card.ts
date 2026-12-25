import { answerErrors, heading, questionNumber, type Question } from "../../shared/questions.ts";
// news and card: what the reporter of a project reads. The tool sums up the ledgers, so the reporter's context
// holds only decisions.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { actor, type Ctx, die, globLedgers, lfile, scope, split } from "./ctx.ts";
import { collate, cut, cutChars, fromdate, groupBy, iso, last, mdhm, S, sl, unique } from "./jq.ts";
import { hasData, legs, type Line, readLedger } from "./ledger.ts";
import { jline } from "./ledger-cmds.ts";
import { CARD_LABELS, cardFrame } from "./texts.ts";

/** news <project> [--since <iso>] [--mark]: what changed in the missions of a project since its reporter's last read */
export async function cmdNews(c: Ctx, a: string[]): Promise<void> {
  if (!a[0] || a[0].startsWith("-")) die("give the project: mission news <project> [--since <iso>] [--mark]");
  const P = a[0];
  if (!c.cfg.projects[P]) die(`unknown project: ${P}`);
  const rf = join(c.cfg.ledgerDir, P, "reporter.jsonl");
  let since = "", mark = false;
  for (let i = 1; i < a.length; i++) {
    if (a[i] === "--since") since = a[++i] || die("give the time, such as 2026-11-29T06:00:00Z");
    else if (a[i] === "--mark") mark = true;
    else die(`unknown: ${a[i]}`);
  }
  if (since === "") since = last(readLedger(rf).filter((l) => l.kind === "seen").map((l) => l.upto)) ?? "";
  if (since === "") since = iso(c.now() - 6 * 3600 * 1000);
  const upto = iso(c.now() - 1000);
  c.w(`news since ${since.slice(5, 16)} UTC:`);
  for (const slug of globLedgers(join(c.cfg.ledgerDir, P))) {
    if (slug === "reporter") continue;
    const ps = `${P}/${slug}`, L = readLedger(lfile(c, { p: P, s: slug })).filter((l) => l.t > since);
    if (L.length === 0) continue;
    const n = L.filter((l) => l.kind === "step" && l.stream !== "-").length;
    c.w(`${ps}:`);
    for (const l of L) {
      if (l.kind === "step" && l.stream !== "-") continue;
      const body = l.kind === "leg" ? `road ${S(l.leg)} ${S(l.state)}: ${cut(S(l.text), 70)}`
        : l.kind === "result" ? `check ${S(l.stream)} ${S(l.res)} [${S(l.proof)}] at ${S(l.when)}`
        : l.kind === "step" ? `note: ${cut(S(l.text), 76)}`
        : `${S(l.kind)} ${S(l.stream ?? l.pin)}: ${cut(l.text ?? "", 70)}`;
      c.w(`  ${S(sl(l.t, 11, 16))} ${body}`);
    }
    if (n > 0) c.w(`  + ${n} log lines (to read them: mission ledger ${ps} --all)`);
  }
  if (mark) {
    scope(c, { p: P, s: "reporter" });
    mkdirSync(dirname(rf), { recursive: true });
    appendFileSync(rf, jline({ t: upto, by: actor(c), kind: "seen", upto }));
    c.w(`(marked as read to ${upto.slice(11, 16)})`);
  }
}

const hm = (t: unknown): string => S(sl(t as string | null, 5, 16)).replace("T", " ");
const age = (c: Ctx, t: unknown): string => {
  const m = Math.floor((c.now() / 1000 - fromdate(t)) / 60);
  return m < 120 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;
/** sed -n '/start/,/end/p' */
function range(lines: string[], start: RegExp, end: RegExp): string[] {
  const out: string[] = []; let on = false;
  for (const l of lines) {
    if (!on) { if (start.test(l)) { on = true; out.push(l); } }
    else { out.push(l); if (end.test(l)) on = false; }
  }
  return out;
}
/** grep -oiwE: the hits of a list of words, as whole words */
const hits = (text: string, list: string): string[] => text.match(new RegExp(`(?<![\\p{L}\\p{N}_])(${list})(?![\\p{L}\\p{N}_])`, "giu")) ?? [];
/** jq ascii_downcase: only A to Z change */
const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
const sortU = (xs: string[]): string => [...new Set(xs)].sort(collate).join(",");

/** The card has the standard shape. Gives the lines to print and if it is ok. */
export function cardLint(f: string, cid: string, question?: Question): { ok: boolean; lines: string[] } {
  if (!existsSync(f) || !statSync(f).isFile()) die(`no card file: ${f}. Make it with --new`);
  const body = readFileSync(f, "utf8").replace(/\n+$/, ""), L = body.split("\n"), e: string[] = [];
  const open = L.findIndex((l) => /<[^<>]{2,}>/u.test(l));
  if (open !== -1) e.push(`a <...> part is not filled: ${cutChars(`${open + 1}:${L[open]}`, 60)}`);
  let lastAt = 0;
  for (const l of CARD_LABELS) {
    const n = L.findIndex((x) => x.includes(`**${l}`)) + 1;
    if (n === 0) e.push(`no line "**${l}**"`); else if (n < lastAt) e.push(`"${l}" is out of order`); else lastAt = n;
  }
  const after = (label: string): string => (L.find((l) => l.includes(label)) ?? "").replace(new RegExp("^" + label.replace(/[*]/g, "\\*") + " *"), "");
  let x = after("**Decision:**");
  if (!x.endsWith("?")) e.push("Decision does not end with ?");
  if (words(x) > 30) e.push("Decision has more than 30 words");
  const facts = range(L, /^\*\*Facts\*\*/, /^\*\*Not known\*\*/).filter((l) => l.startsWith("- "));
  if (facts.filter((l) => l !== "").length < 2) e.push("fewer than 2 facts");
  for (const l of facts) {
    if (!/^- F[0-9]+ /.test(l)) e.push(`a fact has no F number: ${Array.from(l).slice(0, 50).join("")}`);
    if (!/\[(ledger|file|run|gh|doop|lead|human|url) [^\]]+\]$/.test(l)) e.push(`a fact does not end with its source [ledger|file|run|gh|doop|lead|human|url ...]: ${Array.from(l).slice(0, 50).join("")}`);
  }
  if (!range(L, /^\*\*Not known\*\*/, /^\*\*Options\*\*/).some((l) => /^- [\s\S]/.test(l))) e.push("Not known has no line (write: - none)");
  const opts = range(L, /^\*\*Options\*\*/, /^\*\*Lead/).filter((l) => l.startsWith("|"));
  const cols = ((opts[0] ?? "").match(/\| *[A-C]: *[^|]+/g) ?? []).length;
  if (cols !== 2 && cols !== 3) e.push("the Options head needs 2 or 3 options: | | A: name | B: name |");
  for (const l of ["Does", "Gain", "Cost", "Risk", "Undo"]) {
    const row = opts.find((o) => new RegExp(`^\\| *${l} *\\|`).test(o));
    if (row === undefined) { e.push(`Options has no row ${l}`); continue; }
    const cells = row.split("|"), n = cells.slice(2, cells.length - 1).filter((cell) => /[^ ]/.test(cell)).length;
    if (n !== cols) e.push(`Options row ${l}: a cell is empty`);
  }
  x = sortU(hits([...facts, ...opts].join("\n"), "obviously|clearly|of course|should|no-brainer|trivial|simply"));
  if (x !== "") e.push(`Facts and Options must be neutral. Take out: ${x}`);
  x = sortU(hits(opts.filter((o) => /^\| *(Cost|Gain|Risk) *\|/.test(o)).join("\n"), "small|minor|some|a bit|a few|low|high|big|large|many"));
  if (x !== "") e.push(`Cost, Gain and Risk need a number with its unit, or "not known". Take out: ${x}`);
  if (!L.some((l) => /^\*\*Lead's pick:\*\* (A|B|C|none)(?![\p{L}\p{N}_])/u.test(l))) e.push("Lead's pick starts with A, B, C or none");
  if (!L.some((l) => /^\*\*Reporter's view:\*\* (A|B|C|no view), confidence (low|medium|high) - [\s\S]/.test(l))) e.push("Reporter's view: \"<A, B or no view>, confidence <low, medium or high> - <reason>\"");
  if (words(after("**Against this view:**")) < 5) e.push("Against this view is too short (5 words or more)");
  e.push(...answerErrors(L, cid, question));
  if (L.filter((l) => l !== "").length > 45) e.push("the card has more than 45 lines");
  if (e.length > 0) return { ok: false, lines: [`card not ok: ${f}`, ...e.map((m) => `  - ${m}`)] };
  return { ok: true, lines: [`card ok: ${f}`] };
}

const NOT_STREAM = ["leg", "seen", "sent"];
/** card <project>/<mission> <leg|stream> [--new|--lint]: the ledger facts for one question to the human, and its decision card */
export async function cmdCard(c: Ctx, a: string[]): Promise<number> {
  const m = split(c, a[0] ?? die("give <project>/<mission>"));
  const id = a[1] ?? die("give the leg or the stream of the question"), mode = a[2] ?? "";
  const { p, s } = m;
  if (s === "reporter") die(`give the mission of the question, such as ${p}/model-a`);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) die(`bad leg or stream name: ${id}`);
  const cf = join(c.cfg.ledgerDir, "_reporter", p, "decisions", `${s}.${id}.md`);
  const A = readLedger(lfile(c, m)), question = { key: p + "/" + s + "." + id, q: questionNumber(A, id) };
  if (mode === "--lint") { const r = cardLint(cf, `${s}.${id}`, question); for (const l of r.lines) c.w(l); return r.ok ? 0 : 1; }
  if (mode === "--new") {
    if (existsSync(cf)) die(`the card is there: ${cf}. Update it, then: mission card ${p}/${s} ${id} --lint`);
    scope(c, { p, s: "reporter" });
    mkdirSync(dirname(cf), { recursive: true });
    writeFileSync(cf, cardFrame({ p, s, id, q: question.q, dir: m.dir, hd: m.hd }) + "\n");
    c.w(`card frame: ${cf}`); c.w(`Fill each <...>. Then: mission card ${p}/${s} ${id} --lint`);
    return 0;
  }
  if (mode !== "") die("use: mission card <project>/<mission> <leg> [--new|--lint]");
  c.w(`card ${p}/${s} ${id} · ledger facts · ${mdhm(c.now())} UTC`);
  if (question.q) c.w(heading(question));
  if (!hasData(lfile(c, m))) c.w(`no ledger for ${p}/${s}`);
  else {
    const L = legs(A);
    const SL = unique(A.filter((l) => l.kind === "open" && (l.leg || "") === id).map((l) => l.stream));
    const M = A.filter((l) => !NOT_STREAM.includes(l.kind)).filter((l) => {
      const x: string = l.stream || "";
      return x !== "" && (x === id || x.startsWith(id + ".") || x === "ask-" + id || x.startsWith("ask-" + id + ".") || SL.includes(x));
    });
    const H = A.filter((l) => l.kind === "leg" && l.leg === id), i = L.findIndex((l) => l.leg === id);
    if (H.length === 0) c.w(`Leg: no leg named ${id} on the road.`);
    else {
      const z = H[H.length - 1], f = H.find((l) => l.state === "ask");
      if (z.state === "ask") c.w(`State now: leg ${id} waits on the human. First set to ask ${hm(f!.t)} UTC (${age(c, f!.t)} ago).`);
      else c.w(`State now: leg ${id} is ${S(z.state)} since ${hm(z.t)} UTC. It is NOT a question now: do not ask again.`);
      c.w("Leg lines (the question, as the lead wrote it):");
      for (const l of H.slice(-5)) c.w(`  ${hm(l.t)} ${S(l.by)} ${S(l.state)}: ${S(l.text)}`);
      const N = A.filter((l) => l.kind === "note" && l.leg === id);
      if (N.length > 0) {
        c.w(`Notes on it (${Math.min(N.length, 6)} of ${N.length}, the oldest first; Context and See come from here):`);
        for (const l of N.slice(-6)) c.w(`  ${hm(l.t)} ${S(l.by)}: ${cut(S(l.text).replace(/\s*\n\s*/g, " "), 420)}`);
      }
    }
    if (M.length === 0) c.w("Streams on it: none.");
    else {
      c.w("Streams on it: " + unique(M.map((l) => l.stream)).map((n) => {
        const x = last(M.filter((l) => l.stream === n && l.kind !== "result"));
        return `${n} ${x?.kind === "close" ? `closed ${hm(x.t)}` : "open"}`;
      }).join(" · "));
      c.w(`Lines on it (${Math.min(M.length, 14)} of ${M.length}, the oldest first):`);
      for (const l of M.slice(-14)) {
        if (l.kind === "result") c.w(`  ${hm(l.t)} check ${S(l.res)} [${l.proof || "?"}] ${S(l.stream)}${(l.out || "") !== "" ? `: ${sl(l.out, 0, 120)}` : ""}`);
        else c.w(`  ${hm(l.t)} ${S(l.by)} ${S(l.kind)} ${S(l.stream)}: ${sl(l.text ?? "", 0, 420)}${l.check != null && l.check !== false ? `  (check: ${sl(l.check, 0, 140)})` : ""}`);
      }
    }
    if (M.length === 0 && H.length === 0) {
      const W = A.filter((l) => l.kind !== "result" && asciiLower(String(l.text ?? "")).includes(asciiLower(id)));
      c.w(`Lines with the word ${id} (${Math.min(W.length, 8)} of ${W.length}):`);
      for (const l of W.slice(-8)) c.w(`  ${hm(l.t)} ${S(l.by)} ${S(l.kind)} ${l.stream || l.leg || "-"}: ${S(sl(l.text, 0, 420))}`);
    }
    if (i !== -1) {
      const N = L.slice(i + 1).filter((l) => l.state !== "cut");
      if (N.length === 0) c.w("Legs after it on the road: none (it is the last leg).");
      else { c.w(`Legs after it on the road (${Math.min(N.length, 6)} of ${N.length}):`); for (const l of N.slice(0, 6)) c.w(`  ${l.leg} ${S(l.state)}: ${S(sl(l.text, 0, 110))}`); }
    }
  }
  const dots = (x: string): string => x.replace(/\./g, "\\.");
  const re = new RegExp(`(^|[^a-z0-9-])${dots(s)}[ ./:]+(ask[-.])?${dots(id)}([^a-z0-9]|$)`, "i");
  let n = 0;
  for (const o of globLedgers(join(c.cfg.ledgerDir, p))) {
    if (o === s || o === "reporter") continue;
    const found: string[] = [];
    for (const l of readLedger(lfile(c, { p, s: o }))) {
      if (l.kind === "result" || l.kind === "seen" || !re.test(l.text ?? "")) continue;
      found.push(...`${S(sl(l.t, 5, 16)).replace("T", " ")} ${S(l.kind)} ${l.stream || l.leg || "-"}: ${S(sl(l.text, 0, 300))}`.split("\n"));
    }
    for (const l of found.slice(-3)) { if (n++ === 0) c.w("Other missions that name it:"); c.w(`  ${p}/${o} ${l}`); }
  }
  if (n === 0) c.w(`Other missions that name it: none found (the search is for the words "${s} ${id}").`);
  const rf = join(c.cfg.ledgerDir, p, "reporter.jsonl");
  if (hasData(rf)) {
    const all = readLedger(rf), ps = `${p}/${s}`, st = `ask.${s}.${id}`;
    const Q = all.filter((l) => (l.stream || "") === st && l.kind !== "result"), T = all.filter((l) => l.kind === "sent" && l.to === ps).slice(-3);
    const parts = groupBy(all.filter((l) => String(l.stream || "").startsWith(st + ".") && l.kind !== "result"), (l) => l.stream)
      .map((g) => g[g.length - 1]).filter((l) => l.kind !== "close").map((l: Line) => (String(l.stream).startsWith("ask.") ? String(l.stream).slice(4) : String(l.stream)));
    let line = `Reporter: stream ${st} `;
    if (Q.length === 0) line += "not open yet.";
    else {
      const x = Q[Q.length - 1];
      if (x.kind === "close" && parts.length > 0) line += `closed ${hm(x.t)}: ${S(x.text)}\n  -> Split into cards that still wait on the human: ${parts.join(", ")}.`;
      else if (x.kind === "close") line += `closed ${hm(x.t)}: ${S(x.text)}\n  -> The human answered. Do not ask again. A leg that still says ask: the lead has not moved it yet.`;
      else line += `open since ${hm(Q[0].t)}, ${Q.length} lines.`;
    }
    c.w(line);
    if (T.length > 0) { c.w(`Sent to ${ps} (last ${T.length}):`); for (const l of T) c.w(`  ${hm(l.t)}${l.ask ? " (your question)" : ""}: ${S(sl(l.text, 0, 200))}`); }
  }
  if (existsSync(cf)) c.w(`Card file: ${cf} (${mdhm(statSync(cf).mtimeMs)} UTC). Check it: mission card ${p}/${s} ${id} --lint`);
  else c.w(`Card file: none yet. Make it: mission card ${p}/${s} ${id} --new`);
  return 0;
}
