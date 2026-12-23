#!/usr/bin/env bun
// join-missions (mission/mediator-2 leg join-now, 12-23): the open legs of other missions come onto the road of one
// mission, so the human talks to one lead. It works on the ledger folder it is given: first on a copy, the live
// folder only with --live, at the switch.
// Usage: bun scripts/join-missions.ts <ledger dir> --into <p>/<s> --from <p>/<s>=<prefix> [--from ...]
//          [--omit <p>/<s>:<leg>,<leg>] [--keep <p>/<s>:<leg>,<leg>] [--keep-by <agent>] [--now <iso with Z>] [--by <writer>] [--live]
//   such as: bun scripts/join-missions.ts /tmp/join-copy --into create/tool-max --from create/gym=gym \
//              --from create/design-from-app=design --omit create/design-from-app:s9c-look,cli-look --keep-by paseo-70fdd9d
// What moves: each leg that is not done, not cut and not the end, as <prefix>.<leg> under the leg <prefix>, with its
// state (now comes as next: no doer owns it on the new road), its text, the notes of its present life, its --waits and
// its open streams with their checks. An old parent stays by its order and by name in the text: the road nests one level.
// A note keeps its first writer and time in its text; a human: or decided: note of a done leg goes on <prefix>.
// What stays: mail (msg, batch, delivered, void: old mail could go out again), claims, done and cut legs, the legs
// --omit and --keep name, and each now leg that the agent --keep-by wrote on since it became now (with the legs under it).
// The old ledgers only grow: each moved leg gets a cut line "moved to <into> <new leg>". Every new line carries
// from: "<p>/<s>#<line>", so a second run adds nothing.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendLines } from "../server/core/append.ts";
import { loadConfig } from "../server/core/config.ts";
import { flock } from "../server/core/lock.ts";

type Line = Record<string, unknown>;
interface Row { n: number; o: Line }
interface Leg { id: string; state: string; text: string; last: Row; under: string | null; waits: string[] | null; seg: number; lastNow: number }
interface Stream { name: string; leg: string; open: Row | undefined; last: Row; check: string }
interface Source { key: string; prefix: string; file: string; rows: Row[]; legs: Leg[] }

const MAIL = ["msg", "batch", "delivered", "void"], NOT_STREAM = ["leg", "seen", "sent"];
const LEG_NAME = /^[a-z0-9][a-z0-9._-]{0,23}$/, STREAM_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const KIND_HEAD = /^((?:human|decided|found|how|evidence|dead end):\s*(?:\((?:\d\d-\d\d \d\d:\d\d|replaces )[^)]*\)\s*)?)/i;

const die = (s: string): never => { process.stderr.write(`mission: join: ${s}\n`); process.exit(1); };
const S = (x: unknown): string => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
const when = (t: unknown) => S(t).slice(5, 16).replace("T", " ");
const who = (by: unknown) => S(by).replace(/@.*$/, "");
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

// --- the arguments
const argv = process.argv.slice(2), opt = (k: string) => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
const all = (k: string) => argv.flatMap((x, i) => (x === k && argv[i + 1] != null ? [String(argv[i + 1])] : []));
const dir = argv[0] ?? "", into = opt("--into") ?? "";
if (!dir || dir.startsWith("--") || !into || all("--from").length === 0) die("usage: join-missions <ledger dir> --into <p>/<s> --from <p>/<s>=<prefix> [--from ...] [--omit <p>/<s>:<leg>,...] [--keep <p>/<s>:<leg>,...] [--keep-by <agent>] [--now <iso>] [--by <writer>] [--live]");
const NOW = opt("--now") ?? new Date().toISOString().replace(/\.\d+Z$/, "Z"), BY = opt("--by") ?? "mission", keepBy = opt("--keep-by");
const named = (k: string) => { const m = new Map<string, Set<string>>(); for (const x of all(k)) { const [key = "", legs = ""] = x.split(":"); m.set(key, new Set([...(m.get(key) ?? []), ...legs.split(",").filter(Boolean)])); } return m; };
const omit = named("--omit"), keep = named("--keep");
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (!argv.includes("--live") && real(String(dir)) === real(loadConfig(process.env).ledgerDir)) die(`${dir} is the live ledgers. Run on a copy; the switch gives --live.`);
const fileOf = (key: string) => join(String(dir), `${key}.jsonl`);

// --- reading a ledger: every line, with its number; a last line with no end (a write cut off) is left out
const read = (file: string): Row[] => {
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { die(`no ledger ${file}`); }
  const ls = raw.split("\n"), rows: Row[] = [];
  ls.forEach((l, i) => {
    if (l.trim() === "") return;
    try { rows.push({ n: i + 1, o: JSON.parse(l) as Line }); } catch { if (i < ls.length - 1) die(`${file}:${i + 1} is not JSON`); }
  });
  return rows;
};

/** The legs in road order, as the mission command folds them (src/mission/ledger.ts legs, legSpan). */
const fold = (rows: readonly Row[]): Leg[] => {
  const L = rows.filter((r) => r.o.kind === "leg" && !MAIL.includes(S(r.o.kind))), ids: string[] = [];
  for (const r of L) if (!ids.includes(S(r.o.leg))) ids.push(S(r.o.leg));
  const legs: (Leg & { after: string | null })[] = [];
  for (const id of ids) {
    const e = L.filter((r) => S(r.o.leg) === id), z = e[e.length - 1];
    if (!z) continue;
    let seg = -1, state = "", cut = false, lastNow = -1;
    for (const r of e) {
      const s = S(r.o.state);
      if (seg === -1 || (cut && s !== "cut")) { seg = r.n; lastNow = -1; }
      if ((s !== state || seg === r.n) && s === "now") lastNow = r.n;
      state = s; cut = s === "cut";
    }
    const life = e.filter((r) => r.n >= seg), wl = [...life].reverse().find((r) => typeof r.o.waits === "string"), ul = [...life].reverse().find((r) => typeof r.o.under === "string");
    const after = e.map((r) => r.o.after).find((x) => x != null && x !== false);
    legs.push({ id, state, text: S(z.o.text), last: z, under: ul && ul.o.under !== "" ? S(ul.o.under) : null, waits: wl ? S(wl.o.waits).split(",").filter(Boolean) : null, seg, lastNow, after: after == null ? null : S(after) });
  }
  let cur = legs;
  for (const m of legs.filter((x) => x.after != null)) { const r = cur.filter((x) => x.id !== m.id), i = r.findIndex((x) => x.id === m.after); if (i !== -1) cur = [...r.slice(0, i + 1), m, ...r.slice(i + 1)]; }
  const top = (x: Leg): boolean => x.under == null || !cur.some((p) => p.id === x.under && p.state !== "cut" && (p.under == null || !cur.some((q) => q.id === p.under && q.state !== "cut")));
  return cur.every(top) ? cur : cur.filter(top).flatMap((p) => [p, ...cur.filter((c) => !top(c) && c.under === p.id)]);
};

/** The streams of a ledger: open when the last line is not a close; the leg is its --leg, else its name says it. */
const streamsOf = (rows: readonly Row[]): Stream[] => {
  const by = new Map<string, Row[]>();
  for (const r of rows) { const s = S(r.o.stream); if (s === "" || s === "-" || NOT_STREAM.includes(S(r.o.kind)) || MAIL.includes(S(r.o.kind)) || r.o.kind === "result") continue; by.set(s, [...(by.get(s) ?? []), r]); }
  return [...by].flatMap(([name, e]) => {
    const last = e[e.length - 1];
    if (!last) return [];
    const leg = S([...e].reverse().map((r) => r.o.leg).find((x) => x != null && x !== false && x !== ""));
    return [{ name, leg, open: [...e].reverse().find((r) => r.o.kind === "open"), last, check: S([...e].reverse().map((r) => r.o.check).find((x) => x != null && x !== "")) }];
  });
};
const belongs = (s: Stream, id: string) => s.leg === id || (s.leg === "" && (s.name === id || s.name.startsWith(`${id}.`) || s.name.startsWith(`ask.${id}.`) || s.name === `ask-${id}`
  || new RegExp(`^[a-z]+\\.${id.replace(/\./g, "\\.")}(\\.|$)`).test(s.name)));

/** "(from <key>[ leg <leg>], MM-DD HH:MM, <writer>)" goes after the kind word and its time, so the recall still reads them. */
const tagged = (text: string, key: string, o: Line, leg?: string) => {
  const tag = `(from ${key}${leg ? ` leg ${leg}` : ""}, ${when(o.t)}, ${who(o.by)})`, head = KIND_HEAD.exec(text)?.[1] ?? "";
  return head === "" ? `${tag} ${text}` : `${head.trimEnd()} ${tag} ${text.slice(head.length)}`;
};

// --- the plan, under the road lock of each ledger (the lock a take of a leg holds)
const sources: Source[] = all("--from").map((f) => {
  const [key = "", prefix = ""] = f.split("=");
  if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(key) || !LEG_NAME.test(prefix)) die(`--from ${f}: give <p>/<s>=<prefix>`);
  return { key, prefix, file: fileOf(key), rows: [], legs: [] };
});
if (sources.some((s) => s.key === into)) die(`--into ${into} is also a --from`);
const files = [fileOf(into), ...sources.map((s) => s.file)];
const frees: (() => Promise<void>)[] = [];
for (const f of [...files].sort()) frees.push(await flock(`${f}.road.lock`, 20, () => die(`another write holds ${f}.road.lock. Try again.`)));
try {
  const target = read(fileOf(into)), had = new Set(target.map((r) => S(r.o.from)).filter(Boolean)), tlegs = fold(target);
  const out: Line[] = [], cuts = new Map<string, Line[]>(), report: string[] = [], undo: string[] = [];
  const add = (l: Line) => { if (!had.has(S(l.from))) { out.push(l); had.add(S(l.from)); } };
  for (const src of sources) {
    src.rows = read(src.file);
    src.legs = fold(src.rows);
    const streams = streamsOf(src.rows), byId = new Map(src.legs.map((l) => [l.id, l]));
    const isOpen = (l: Leg) => l.state !== "done" && l.state !== "cut" && l.id !== "end";
    const moved = src.legs.filter((l) => l.state === "cut" && l.text.startsWith(`moved to ${into} `));
    // the legs left behind, and why
    const why = new Map<string, string>(), mine = (l: Leg) => keepBy != null && l.state === "now" && src.rows.some((r) => r.n > l.lastNow && S(r.o.by).startsWith(keepBy)
      && (r.o.leg === l.id || (r.o.stream != null && streams.some((s) => s.name === r.o.stream && belongs(s, l.id)))));
    for (const l of src.legs.filter(isOpen)) {
      if (mine(l)) why.set(l.id, `${keepBy} works on it`);
      else if (omit.get(src.key)?.has(l.id)) why.set(l.id, "--omit");
      else if (keep.get(src.key)?.has(l.id)) why.set(l.id, "--keep");
    }
    for (const l of src.legs.filter(isOpen)) { const p = l.under ? why.get(l.under) : undefined; if (p && !why.has(l.id)) why.set(l.id, p); }
    const go = src.legs.filter((l) => isOpen(l) && !why.has(l.id)), goIds = new Set(go.map((l) => l.id)), nu = (id: string) => `${src.prefix}.${id}`;
    const bad = go.map((l) => nu(l.id)).filter((x) => !LEG_NAME.test(x));
    if (bad.length > 0) die(`these new leg names are too long or not a-z 0-9 . _ - (24 at most): ${bad.join(", ")}`);
    for (const l of go) { const t = tlegs.find((x) => x.id === nu(l.id)); if (t && !S(t.last.o.from).startsWith(`${src.key}#`)) die(`${into} has its own leg ${nu(l.id)}`); }
    const own = tlegs.find((x) => x.id === src.prefix);
    if (own && S(own.last.o.from) !== `${src.key}#join`) die(`${into} has its own leg ${src.prefix}`);
    // the parent leg, and the human: and decided: notes of done legs on it
    const end = byId.get("end");
    if (go.length > 0 || moved.length > 0) {
      add({ t: NOW, by: BY, kind: "leg", leg: src.prefix, state: "next", text: `the open legs of ${src.key}, moved here ${when(NOW).slice(0, 5)}${end ? `; its end: ${end.text}` : ""}`, from: `${src.key}#join` });
      for (const l of src.legs.filter((x) => x.state === "done"))
        for (const r of src.rows) if (r.o.kind === "note" && r.o.leg === l.id && r.n > l.seg && /^(human|decided):/i.test(S(r.o.text)))
          add({ t: NOW, by: BY, kind: "note", leg: src.prefix, text: tagged(S(r.o.text), src.key, r.o, l.id), from: `${src.key}#${r.n}` });
    }
    // each leg that moves: its line, its notes, its open streams
    for (const l of go) {
      const waits = l.waits ?? [], kept = waits.filter((w) => goIds.has(w)).map(nu), named = waits.filter((w) => !goIds.has(w) && !["done", "cut"].includes(byId.get(w)?.state ?? ""));
      const text = [l.state === "now" ? `(was now in ${src.key})` : "", l.under ? `(under ${l.under})` : "", l.text, named.length > 0 ? `(waits on ${src.key} ${named.join(", ")})` : ""].filter(Boolean).join(" ");
      add({ t: NOW, by: BY, kind: "leg", leg: nu(l.id), state: l.state === "now" ? "next" : l.state, text, under: src.prefix, ...(kept.length > 0 ? { waits: kept.join(",") } : {}), from: `${src.key}#${l.last.n}` });
      for (const r of src.rows) if (r.o.kind === "note" && r.o.leg === l.id && r.n > l.seg) add({ t: NOW, by: BY, kind: "note", leg: nu(l.id), text: tagged(S(r.o.text), src.key, r.o), from: `${src.key}#${r.n}` });
      for (const s of streams.filter((x) => x.last.o.kind !== "close" && belongs(x, l.id))) {
        const name = nu(s.name), o = s.open ?? s.last;
        if (!STREAM_NAME.test(name)) die(`the new stream name ${name} is too long or not a-z 0-9 . _ - (40 at most)`);
        add({ t: NOW, by: BY, stream: name, kind: "open", text: S(o.o.text), check: s.check, leg: nu(l.id), ...(o.o.proof != null ? { proof: o.o.proof } : {}), ...(o.o.baseline != null ? { baseline: o.o.baseline } : {}), from: `${src.key}#${o.n}` });
        if (s.last !== o) add({ t: NOW, by: BY, stream: name, kind: S(s.last.o.kind), text: tagged(S(s.last.o.text), src.key, s.last.o), from: `${src.key}#${s.last.n}` });
      }
      cuts.set(src.key, [...(cuts.get(src.key) ?? []), { t: NOW, by: BY, kind: "leg", leg: l.id, state: "cut", text: `moved to ${into} ${nu(l.id)}` }]);
      undo.push(`  mission leg ${src.key} ${l.id} ${l.state} ${sq(l.text)}; mission leg ${into} ${nu(l.id)} cut 'join undone'`);
    }
    // the counts, in and out
    const count = (ls: readonly { state: string }[]) => Object.entries(ls.reduce<Record<string, number>>((m, x) => ({ ...m, [x.state]: (m[x.state] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    const left = src.legs.filter((l) => isOpen(l) && why.has(l.id));
    report.push(`${src.key} → ${into} as ${src.prefix}: open legs ${count(src.legs.filter(isOpen))}; moving ${count(go)}; moved before ${moved.length}`);
    const groups = [...new Set(left.map((l) => why.get(l.id)))].sort((a, b) => (a?.startsWith("--") ? 1 : 0) - (b?.startsWith("--") ? 1 : 0)).map((w) => `${left.filter((l) => why.get(l.id) === w).map((l) => l.id).join(", ")} (${w})`);
    report.push(`left in ${src.key}: ${groups.join(", ") || "none"}`);
    const notOpen = [...(omit.get(src.key) ?? []), ...(keep.get(src.key) ?? [])].filter((x) => !src.legs.some((l) => l.id === x && isOpen(l)));
    if (notOpen.length > 0) report.push(`  named but not open in ${src.key}: ${notOpen.map((x) => `${x} (${byId.get(x)?.state ?? "no such leg"})`).join(", ")}`);
  }
  // --- the writes: the new road first, then the cut lines, so a run cut short is finished by the next one
  const writes: [string, Line[]][] = [[into, out], ...[...cuts].filter(([, ls]) => ls.length > 0)];
  for (const r of report) process.stdout.write(`${r}\n`);
  if (writes.every(([, ls]) => ls.length === 0)) { process.stdout.write("nothing to add: the join is done already\n"); process.exit(0); }
  const at: string[] = [];
  for (const [key, ls] of writes) {
    if (ls.length === 0) continue;
    const f = fileOf(key), size = statSync(f).size, n = readFileSync(f, "utf8").split("\n").filter((x) => x !== "").length;
    appendLines(f, ls.map((l) => JSON.stringify(l)).join("\n") + "\n");
    at.push(`  ${key}: ${ls.length} lines after line ${n} (the file had ${size} bytes); while nobody wrote after them: truncate -s ${size} ${f}`);
  }
  const outLegs = out.filter((l) => l.kind === "leg"), states = outLegs.reduce<Record<string, number>>((m, x) => ({ ...m, [S(x.state)]: (m[S(x.state)] ?? 0) + 1 }), {});
  process.stdout.write(`${into} gets ${outLegs.length} legs (${Object.entries(states).map(([k, v]) => `${k} ${v}`).join(", ")}), ${out.filter((l) => l.kind === "note").length} notes, ${out.filter((l) => l.kind === "open").length} open streams\n`);
  process.stdout.write(`undo: nothing was removed. The lines this run appended:\n${at.join("\n")}\n`);
  if (undo.length > 0) process.stdout.write(`  or, with the tool, leg by leg (the parent legs too: mission leg ${into} <prefix> cut 'join undone'):\n${undo.join("\n")}\n`);
} finally {
  for (const f of frees) await f();
}
