#!/usr/bin/env bun
// join-missions (mission/mediator-2 leg join-now, 12-23): the open legs of other missions come onto the road of one
// mission, so the human talks to one lead. It works on the ledger folder it is given: first on a copy, the live
// folder only with --live, at the switch, while the leads and doers of all these missions write nothing.
// Usage: bun scripts/join-missions.ts <ledger dir> --into <p>/<s> --from <p>/<s>=<prefix> [--from ...]
//          [--omit <p>/<s>:<leg>,<leg>] [--keep <p>/<s>:<leg>,<leg>] [--keep-by <agent>] [--now <iso with Z>] [--by <writer>] [--live]
//   such as: bun scripts/join-missions.ts /tmp/join-copy --into create/tool-max --from create/gym=gym \
//              --from create/design-from-app=design --omit create/design-from-app:s9c-look,cli-look --keep-by paseo-70fdd9d
// What moves: each leg that is not done, not cut and not the end, as <prefix>.<leg> under the leg <prefix>, with its
// state (now comes as next: no doer owns it on the new road), its text, the notes of its present life, its --waits and
// its open streams (the home the road gives them: src/mission/ledger-cmds.ts homeOf) with their checks. An old parent
// stays by its order and by name in the text: the road nests one level. A note keeps its line time and the order of its
// ledger, and its first writer and time go in its text after its kind word, so the recall reads it as before; a human:
// or decided: note of a done leg goes on <prefix>.
// What stays: mail (msg, batch, delivered, void: old mail could go out again), claims, done and cut legs, the legs
// --omit and --keep name, each now leg that the agent --keep-by took or wrote on since it became now, the legs under a
// leg that stays, and the parent of a leg that stays.
// The old ledgers only grow: each moved leg gets a cut line "moved to <into> <new leg>". Every new line carries
// from: "<p>/<s>#<line>", so a second run adds nothing. The plan is saved before the first write (<into ledger>.join.json):
// a run cut short is finished by the next one, as planned, or refused when a ledger changed after the plan.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { appendLines } from "../server/core/append.ts";
import { loadConfig } from "../server/core/config.ts";
import { flock } from "../server/core/lock.ts";

type Line = Record<string, unknown>;
interface Row { n: number; o: Line }
interface Leg { id: string; state: string; text: string; last: Row; under: string | null; waits: string[] | null; seg: number; lastNow: number }
interface Stream { name: string; leg: string; open: Row | undefined; last: Row; check: string; isOpen: boolean }
interface Write { key: string; file: string; size: number; text: string }

const MAIL = ["msg", "batch", "delivered", "void"], STREAM_KINDS = ["open", "step", "close"];
const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/, LEG_NAME = /^[a-z0-9][a-z0-9._-]{0,23}$/, STREAM_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
// the kind word of a note as src/mission/memory.ts reads it, and a time or "(replaces T)" right after it
const KIND = /^(human|decided|found|how|evidence|dead end):/i;
const KIND_HEAD = /^((?:human|decided|found|how|evidence|dead end):\s*(?:\((?:\d\d-\d\d \d\d:\d\d|replaces )[^)]*\)\s*)?)/i;

const die = (s: string): never => { process.stderr.write(`mission: join: ${s}\n`); process.exit(1); };
const S = (x: unknown): string => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
const when = (t: unknown) => S(t).slice(5, 16).replace("T", " ");
const who = (by: unknown) => S(by).replace(/@.*$/, "");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// --- the arguments
const argv = process.argv.slice(2), opt = (k: string) => { const i = argv.indexOf(k); return i === -1 ? undefined : argv[i + 1]; };
const all = (k: string) => argv.flatMap((x, i) => (x === k && argv[i + 1] != null ? [String(argv[i + 1])] : []));
const dir = argv[0] ?? "", into = opt("--into") ?? "";
if (dir === "" || dir.startsWith("--") || into === "" || all("--from").length === 0) die("usage: join-missions <ledger dir> --into <p>/<s> --from <p>/<s>=<prefix> [--from ...] [--omit <p>/<s>:<leg>,...] [--keep <p>/<s>:<leg>,...] [--keep-by <agent>] [--now <iso>] [--by <writer>] [--live]");
if (!KEY.test(into)) die(`--into ${into}: give <p>/<s>`);
const NOW = opt("--now") ?? new Date().toISOString().replace(/\.\d+Z$/, "Z"), BY = opt("--by") ?? "mission", keepBy = opt("--keep-by");
const named = (k: string) => { const m = new Map<string, Set<string>>(); for (const x of all(k)) { const [key = "", legs = ""] = x.split(":"); m.set(key, new Set([...(m.get(key) ?? []), ...legs.split(",").filter(Boolean)])); } return m; };
const omit = named("--omit"), keep = named("--keep");
const fileOf = (key: string) => join(dir, `${key}.jsonl`);
const sources = all("--from").map((f) => {
  const [key = "", prefix = ""] = f.split("=");
  if (!KEY.test(key) || !LEG_NAME.test(prefix)) die(`--from ${f}: give <p>/<s>=<prefix>`);
  return { key, prefix };
});
if (sources.some((s) => s.key === into)) die(`--into ${into} is also a --from`);
if (new Set(sources.map((s) => s.prefix)).size !== sources.length) die("two --from have the same prefix");
const files = [fileOf(into), ...sources.map((s) => fileOf(s.key))], JOURNAL = `${fileOf(into)}.join.json`;

// --- the live ledgers: refused by folder, by the real path of each file and by the file itself (a hard link)
if (!argv.includes("--live")) {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } }, live = real(loadConfig(process.env).ledgerDir);
  for (const f of [dir, ...files]) {
    const r = real(f);
    if (r === live || r.startsWith(`${live}/`)) die(`${f} is in the live ledgers (${live}). Run on a copy; the switch gives --live.`);
  }
  for (const [i, f] of files.entries()) {
    const key = i === 0 ? into : sources[i - 1]?.key ?? "", lf = join(live, `${key}.jsonl`);
    try { const a = statSync(f), b = statSync(lf); if (a.dev === b.dev && a.ino === b.ino) die(`${f} is the live ledger ${lf} (a link). Copy it with cp, not cp -l.`); } catch { /* no such file */ }
  }
}

// --- reading a ledger: every line with its number, from one read; a line that is not JSON stops the run before any write
const read = (file: string): { rows: Row[]; size: number } => {
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { die(`no ledger ${file}`); }
  const rows: Row[] = [];
  raw.split("\n").forEach((l, i) => {
    if (l.trim() === "") return;
    try { rows.push({ n: i + 1, o: JSON.parse(l) as Line }); } catch { die(`${file}:${i + 1} is not JSON (a write cut off?). Mend it by hand first; nothing was written.`); }
  });
  return { rows, size: Buffer.byteLength(raw) };
};

/** The legs in road order, as the mission command folds them (src/mission/ledger.ts legs, legSpan). */
const fold = (rows: readonly Row[]): Leg[] => {
  const L = rows.filter((r) => r.o.kind === "leg"), ids: string[] = [];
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

/** The streams of a ledger as src/mission/ledger.ts lstate reads them: open when its last line is not a close; its leg
 *  is the last leg field it has, an empty one too. */
const streamsOf = (rows: readonly Row[]): Stream[] => {
  const by = new Map<string, Row[]>();
  for (const r of rows) { const s = S(r.o.stream); if (s === "" || s === "-" || ["leg", "seen", "sent", "result", ...MAIL].includes(S(r.o.kind))) continue; by.set(s, [...(by.get(s) ?? []), r]); }
  return [...by].flatMap(([name, e]) => {
    const last = e[e.length - 1];
    if (!last) return [];
    const leg = S([...e].reverse().map((r) => r.o.leg).find((x) => x != null && x !== false));
    return [{ name, leg, open: [...e].reverse().find((r) => r.o.kind === "open"), last, isOpen: last.o.kind !== "close", check: S([...e].reverse().map((r) => r.o.check).find((x) => x != null && x !== "")) }];
  });
};
const byName = (s: string, id: string) => s === id || s.startsWith(`${id}.`) || s.startsWith(`ask.${id}.`) || s === `ask-${id}`;
const byWord = (s: string, id: string) => new RegExp(`^[a-z]+\\.${id.replace(/\./g, "\\.")}(\\.|$)`).test(s);
/** The one leg an open stream belongs to, as the road shows it (src/mission/ledger-cmds.ts homeOf). */
const homeOf = (x: Stream, R: readonly Leg[]) => (x.leg !== "" && R.some((l) => l.id === x.leg) ? x.leg
  : R.find((l) => byName(x.name, l.id))?.id ?? R.find((l) => byWord(x.name, l.id))?.id ?? R.find((l) => l.state === "now")?.id ?? "");

/** "(from <key>[ leg <leg>], MM-DD HH:MM, <writer>)" goes after the kind word and its time, so the recall still reads them. */
const tagged = (raw: string, key: string, o: Line, leg?: string) => {
  const text = KIND.test(raw.trimStart()) ? raw.trimStart() : raw;
  const tag = `(from ${key}${leg ? ` leg ${leg}` : ""}, ${when(o.t)}, ${who(o.by)})`, head = KIND_HEAD.exec(text)?.[1] ?? "";
  return head === "" ? `${tag} ${text}` : `${head.trimEnd()} ${tag} ${text.slice(head.length)}`;
};

// --- under the road lock of each ledger; the notes and logs of the leads take no lock: they must be quiet
const frees: (() => Promise<void>)[] = [];
for (const f of [...files].sort()) frees.push(await flock(`${f}.road.lock`, 20, () => die(`another write holds ${f}.road.lock. Try again.`)));
try {
  // a run cut short: finish its plan, or stop when a ledger changed after it
  if (existsSync(JOURNAL)) {
    const plan = JSON.parse(readFileSync(JOURNAL, "utf8")) as Write[];
    for (const w of plan) {
      const now = readFileSync(w.file, "utf8"), tail = Buffer.from(now).subarray(w.size).toString("utf8");
      if (tail !== "" && tail !== w.text && tail !== `\n${w.text}`) die(`${w.file} changed after the plan of a join cut short. Look at it by hand; then remove ${JOURNAL}.`);
    }
    for (const w of plan) if (statSync(w.file).size === w.size) appendLines(w.file, w.text);
    rmSync(JOURNAL);
    process.stdout.write(`finished a join cut short: ${plan.map((w) => w.key).join(", ")}\n`);
  }
  const tread = read(fileOf(into)), target = tread.rows, tlegs = fold(target), tstreams = streamsOf(target);
  const had = new Set(target.map((r) => S(r.o.from)).filter(Boolean)), sizes = new Map([[into, tread.size]]);
  const legLines: Line[] = [], notes: Line[] = [], streamLines: Line[] = [], cuts = new Map<string, Line[]>(), report: string[] = [];
  const add = (to: Line[], l: Line) => { if (!had.has(S(l.from))) { to.push(l); had.add(S(l.from)); } };
  for (const src of sources) {
    const sread = read(fileOf(src.key)), rows = sread.rows, legs = fold(rows), streams = streamsOf(rows), byId = new Map(legs.map((l) => [l.id, l]));
    sizes.set(src.key, sread.size);
    const R = legs.filter((l) => l.state !== "cut"), home = new Map(streams.filter((x) => x.isOpen).map((x) => [x.name, homeOf(x, R)]));
    const isOpen = (l: Leg) => l.state !== "done" && l.state !== "cut" && l.id !== "end";
    const moved = legs.filter((l) => l.state === "cut" && l.text.startsWith(`moved to ${into} `));
    // the legs left behind, and why: the doer took it or wrote on it since it became now; named; under or over one that stays
    const why = new Map<string, string>(), mine = (l: Leg) => keepBy != null && l.state === "now" && rows.some((r) => r.n >= l.lastNow && S(r.o.by).startsWith(keepBy)
      && (r.o.leg === l.id || (r.o.stream != null && home.get(S(r.o.stream)) === l.id)));
    for (const l of legs.filter(isOpen)) {
      if (mine(l)) why.set(l.id, `${keepBy} works on it`);
      else if (omit.get(src.key)?.has(l.id)) why.set(l.id, "--omit");
      else if (keep.get(src.key)?.has(l.id)) why.set(l.id, "--keep");
    }
    for (let more = true; more;) {
      more = false;
      for (const l of legs.filter((x) => isOpen(x) && !why.has(x.id))) {
        const up = l.under ? why.get(l.under) : undefined, down = legs.find((c) => c.under === l.id && isOpen(c) && why.has(c.id) && !S(why.get(c.id)).startsWith("under "));
        if (up) { why.set(l.id, up); more = true; } else if (down) { why.set(l.id, `over ${down.id}, which stays`); more = true; }
      }
    }
    const go = legs.filter((l) => isOpen(l) && !why.has(l.id)), goIds = new Set(go.map((l) => l.id)), nu = (id: string) => `${src.prefix}.${id}`;
    const bad = go.map((l) => nu(l.id)).filter((x) => !LEG_NAME.test(x));
    if (bad.length > 0) die(`these new leg names are too long or not a-z 0-9 . _ - (24 at most): ${bad.join(", ")}`);
    const ours = (l: Line) => S(l.from).startsWith(`${src.key}#`);
    for (const l of go) { const t = tlegs.find((x) => x.id === nu(l.id)); if (t && !ours(t.last.o)) die(`${into} has its own leg ${nu(l.id)}`); }
    const own = tlegs.find((x) => x.id === src.prefix);
    if (own && !ours(own.last.o)) die(`${into} has its own leg ${src.prefix}`);
    // the human: and decided: notes of done legs, on the parent; the notes of the legs that move; all in ledger order
    const doneOf = new Map(legs.filter((l) => l.state === "done").map((l) => [l.id, l]));
    const kindOf = (o: Line) => (KIND.exec(S(o.text).trimStart())?.[1] ?? "").toLowerCase();
    const want = rows.filter((r) => r.o.kind === "note" && (
      (goIds.has(S(r.o.leg)) && r.n > (byId.get(S(r.o.leg))?.seg ?? Infinity))
      || (doneOf.has(S(r.o.leg)) && r.n > (doneOf.get(S(r.o.leg))?.seg ?? Infinity) && ["human", "decided"].includes(kindOf(r.o)))));
    if (go.length > 0 || moved.length > 0 || want.length > 0) {
      const end = byId.get("end");
      add(legLines, { t: NOW, by: BY, kind: "leg", leg: src.prefix, state: "next", text: `the open legs of ${src.key}, moved here ${when(NOW).slice(0, 5)}${end ? `; its end: ${end.text}` : ""}`, from: `${src.key}#join` });
    }
    for (const r of want) {
      const id = S(r.o.leg), moving = goIds.has(id);
      add(notes, { t: r.o.t, by: BY, kind: "note", leg: moving ? nu(id) : src.prefix, text: tagged(S(r.o.text), src.key, r.o, moving ? undefined : id), from: `${src.key}#${r.n}` });
    }
    // each leg that moves: its line, its open streams; a stream name the road already has is refused
    for (const l of go) {
      const waits = l.waits ?? [], kept = waits.filter((w) => goIds.has(w)).map(nu), left = waits.filter((w) => !goIds.has(w) && !["done", "cut"].includes(byId.get(w)?.state ?? ""));
      const text = [l.state === "now" ? `(was now in ${src.key})` : "", l.under ? `(under ${l.under})` : "", l.text, left.length > 0 ? `(waits on ${src.key} ${left.join(", ")})` : ""].filter(Boolean).join(" ");
      add(legLines, { t: NOW, by: BY, kind: "leg", leg: nu(l.id), state: l.state === "now" ? "next" : l.state, text, under: src.prefix, ...(kept.length > 0 ? { waits: kept.join(",") } : {}), from: `${src.key}#${l.last.n}` });
      for (const s of streams.filter((x) => x.isOpen && home.get(x.name) === l.id)) {
        const name = nu(s.name), o = s.open ?? s.last, mark = `${src.key}#${o.n}`;
        if (!STREAM_NAME.test(name)) die(`the new stream name ${name} is too long or not a-z 0-9 . _ - (40 at most)`);
        const there = tstreams.find((x) => x.name === name);
        if (there && S(there.open?.o.from ?? there.last.o.from) !== mark) die(`${into} has its own stream ${name}`);
        add(streamLines, { t: NOW, by: BY, stream: name, kind: "open", text: S(o.o.text), check: s.check, leg: nu(l.id), ...(o.o.proof != null ? { proof: o.o.proof } : {}), ...(o.o.baseline != null ? { baseline: o.o.baseline } : {}), from: mark });
        if (s.last !== o && s.last.o.kind === "step") add(streamLines, { t: NOW, by: BY, stream: name, kind: "step", text: tagged(S(s.last.o.text), src.key, s.last.o), from: `${src.key}#${s.last.n}` });
      }
      cuts.set(src.key, [...(cuts.get(src.key) ?? []), { t: NOW, by: BY, kind: "leg", leg: l.id, state: "cut", text: `moved to ${into} ${nu(l.id)}` }]);
    }
    // the counts, in and out
    const count = (ls: readonly { state: string }[]) => Object.entries(ls.reduce<Record<string, number>>((m, x) => ({ ...m, [x.state]: (m[x.state] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    const stay = legs.filter((l) => isOpen(l) && why.has(l.id));
    report.push(`${src.key} → ${into} as ${src.prefix}: open legs ${count(legs.filter(isOpen))}; moving ${count(go)}; moved before ${moved.length}`);
    const groups = [...new Set(stay.map((l) => S(why.get(l.id))))].sort((a, b) => Number(a.startsWith("--")) - Number(b.startsWith("--"))).map((w) => `${stay.filter((l) => why.get(l.id) === w).map((l) => l.id).join(", ")} (${w})`);
    report.push(`left in ${src.key}: ${groups.join(", ") || "none"}`);
    const notOpen = [...(omit.get(src.key) ?? []), ...(keep.get(src.key) ?? [])].filter((x) => !legs.some((l) => l.id === x && isOpen(l)));
    if (notOpen.length > 0) report.push(`  named but not open in ${src.key}: ${notOpen.map((x) => `${x} (${byId.get(x)?.state ?? "no such leg"})`).join(", ")}`);
  }
  for (const r of report) process.stdout.write(`${r}\n`);
  // --- the writes: the plan first, then the new road, then the cut lines
  const out = [...legLines, ...notes, ...streamLines];
  const plan: Write[] = [[into, out] as const, ...[...cuts]].filter(([, ls]) => ls.length > 0)
    .map(([key, ls]) => ({ key, file: fileOf(key), size: sizes.get(key) ?? 0, text: ls.map((l) => JSON.stringify(l)).join("\n") + "\n" }));
  if (plan.length === 0) { process.stdout.write("nothing to add: the join is done already\n"); process.exit(0); }
  for (const w of plan) if (statSync(w.file).size !== w.size) die(`${w.file} changed while the join read it. Make the leads quiet, then run again; nothing was written.`);
  writeFileSync(JOURNAL, JSON.stringify(plan));
  // a test stops the run here, after so many writes, as a crash would (test/join-missions.test.ts)
  const stop = Number(process.env.MISSION_JOIN_CRASH_AFTER ?? Infinity);
  for (const [i, w] of plan.entries()) { if (i >= stop) process.exit(3); appendLines(w.file, w.text); }
  rmSync(JOURNAL);
  const legsIn = out.filter((l) => l.kind === "leg"), states = legsIn.reduce<Record<string, number>>((m, x) => ({ ...m, [S(x.state)]: (m[S(x.state)] ?? 0) + 1 }), {});
  process.stdout.write(`${into} gets ${legsIn.length} legs (${Object.entries(states).map(([k, v]) => `${k} ${v}`).join(", ")}), ${notes.length} notes, ${streamLines.filter((l) => l.kind === "open").length} open streams\n`);
  process.stdout.write("undo: nothing was removed. Each ledger ends with what this run appended; while it still does, cut it back:\n");
  for (const w of plan) {
    const tail = Buffer.from(readFileSync(w.file, "utf8")).subarray(w.size).toString("utf8");
    process.stdout.write(`  ${w.key}: ${w.text.split("\n").length - 1} lines; test "$(tail -c +${w.size + 1} ${w.file} | sha256sum | cut -d' ' -f1)" = ${sha(tail)} && truncate -s ${w.size} ${w.file}\n`);
  }
} finally {
  for (const f of frees) await f();
}
