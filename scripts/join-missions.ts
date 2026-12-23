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
// note of a done leg goes on <prefix> (its decided: notes stay in the old ledger).
// What stays: mail (msg, batch, delivered, void: old mail could go out again), claims, done and cut legs, the legs
// --omit and --keep name, each now leg that the agent --keep-by took or wrote on since it became now, the legs under a
// leg that stays, and the parent of a leg that stays.
// The old ledgers only grow: each moved leg gets a cut line "moved to <into> <new leg>". Every new line carries
// from: "<p>/<s>#<line>", so a second run adds nothing. The plan is saved before the first write (<into ledger>.join.json):
// a run cut short is finished by the next one, as planned, or refused when a ledger changed after the plan.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../server/core/config.ts";
import { flock } from "../server/core/lock.ts";

type Line = Record<string, unknown>;
interface Row { n: number; o: Line }
interface Leg { id: string; state: string; text: string; last: Row; under: string | null; waits: string[] | null; seg: number; lastNow: number }
interface Stream { name: string; leg: string; open: Row | undefined; last: Row; check: string; checkRow: Row | undefined; isOpen: boolean }
interface Write { key: string; file: string; size: number; prefix: string; append: string }
interface Journal { dir: string; args: string; writes: Write[] }

const MAIL = ["msg", "batch", "delivered", "void"], STREAM_KINDS = ["open", "step", "close"];
const KEY = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/, LEG_NAME = /^[a-z0-9][a-z0-9._-]{0,23}$/, STREAM_NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
// the kind word of a note as src/mission/memory.ts reads it, and a time or "(replaces T)" right after it
const KIND = /^(human|decided|found|how|evidence|dead end):/i;
const REPLACES = /^(human:\s*)\(replaces (\d\d-\d\d \d\d:\d\d)\)/i, SPOKEN = /^human:\s*\((\d\d-\d\d \d\d:\d\d)[,)]/i;
const KIND_HEAD = /^((?:human|decided|found|how|evidence|dead end):\s*(?:\((?:\d\d-\d\d \d\d:\d\d|replaces )[^)]*\)\s*)?)/i;

const die = (s: string): never => { process.stderr.write(`mission: join: ${s}\n`); process.exit(1); };
const S = (x: unknown): string => (x == null ? "" : typeof x === "string" ? x : JSON.stringify(x));
const when = (t: unknown) => S(t).slice(5, 16).replace("T", " ");
const who = (by: unknown) => S(by).replace(/@.*$/, "");
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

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
const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
// a plan cut short is finished only by a run with the same folder and the same choices (not --now, not --by)
const ARGS = JSON.stringify({ into, sources, omit: [...omit].map(([k, v]) => [k, [...v]]), keep: [...keep].map(([k, v]) => [k, [...v]]), keepBy: keepBy ?? "" });
if (!argv.includes("--live")) {
  const live = real(loadConfig(process.env).ledgerDir);
  for (const f of [dir, ...files]) {
    const r = real(f);
    if (r === live || r.startsWith(`${live}/`)) die(`${f} is in the live ledgers (${live}). Run on a copy; the switch gives --live.`);
  }
  // a copy has one name: a file with more than one is a link, maybe to a live ledger of another name
  for (const f of files) { let n = 1; try { n = statSync(f).nlink; } catch { /* no such file: read says so */ } if (n > 1) die(`${f} has ${n} names: it can be a link to a live ledger. Copy it with cp, not cp -l.`); }
}

// --- reading a ledger: every line with its number, from one read; a line that is not JSON stops the run before any write
const read = (file: string): { rows: Row[]; buf: Buffer } => {
  let buf = Buffer.alloc(0);
  try { buf = readFileSync(file); } catch { die(`no ledger ${file}`); }
  const raw = buf.toString("utf8");
  const rows: Row[] = [];
  raw.split("\n").forEach((l, i) => {
    if (l.trim() === "") return;
    try { rows.push({ n: i + 1, o: JSON.parse(l) as Line }); } catch { die(`${file}:${i + 1} is not JSON (a write cut off?). Mend it by hand first; nothing was written.`); }
  });
  return { rows, buf };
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
  // grouped by the raw value, as lstate does; only a stream with a name (a string) can move
  const by = new Map<unknown, Row[]>();
  for (const r of rows) { const s = r.o.stream; if (s == null || s === "-" || ["leg", "seen", "sent", "result", ...MAIL].includes(S(r.o.kind))) continue; by.set(s, [...(by.get(s) ?? []), r]); }
  return [...by].flatMap(([name, e]) => {
    const last = e[e.length - 1];
    if (!last || typeof name !== "string" || name === "") return [];
    const leg = S([...e].reverse().map((r) => r.o.leg).find((x) => x != null && x !== false));
    // the line that set the check: the first of the last run of lines with this same check, since the last open (a
    // reopen with no check of its own keeps the check, as lstate does, but no proof or baseline)
    const cs = e.filter((r) => r.o.check != null && r.o.check !== ""), since = [...e].reverse().find((r) => r.o.kind === "open")?.n ?? 0;
    let setAt = cs.length - 1;
    while (setAt > 0 && cs[setAt - 1]?.o.check === cs[setAt]?.o.check && (cs[setAt - 1]?.n ?? 0) >= since) setAt--;
    return [{ name, leg, open: [...e].reverse().find((r) => r.o.kind === "open") ?? e.find((r) => STREAM_KINDS.includes(S(r.o.kind))), last, isOpen: last.o.kind !== "close", check: S(cs[cs.length - 1]?.o.check), checkRow: (cs[setAt]?.n ?? 0) >= since ? cs[setAt] : undefined }];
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

/** The human: notes of a ledger that a newer one replaces, as src/mission/memory.ts memoryGone finds them. */
const goneIn = (rows: readonly Row[]): Set<number> => {
  const hs = rows.filter((r) => r.o.kind === "note" && typeof r.o.text === "string" && /^human:/i.test(r.o.text.trimStart())), gone = new Set<number>();
  hs.forEach((r, k) => {
    const t = S(r.o.text).trimStart(), x = REPLACES.exec(t)?.[2];
    if (x === undefined) return;
    const hits = hs.slice(0, k).filter((o) => (SPOKEN.exec(S(o.o.text).trimStart())?.[1] ?? when(o.o.t)) === x);
    if (hits.length === 1 && hits[0]) gone.add(hits[0].n);
  });
  return gone;
};

/** One planned append, then a check that the ledger is its planned prefix with it; a line of another writer stops the run. */
const appendAndCheck = (w: Write) => {
  if (w.append === "") return;
  appendFileSync(w.file, w.append);
  const b = readFileSync(w.file);
  if (!(b.length === w.size + Buffer.byteLength(w.append) && sha(b.subarray(0, w.size)) === w.prefix && b.subarray(w.size).equals(Buffer.from(w.append))))
    die(`another writer wrote to ${w.file} during the join. The plan stays in ${JOURNAL}; make the writers quiet, then run again.`);
};

/** The undo of a plan: each ledger ends with its append; while it still does, a checked truncate takes it off. */
const undoOf = (plan: readonly Write[]) => {
  process.stdout.write("undo: nothing was removed. Each ledger ends with what the join appended; while it still does, cut it back:\n");
  for (const w of plan.filter((x) => x.append !== "")) {
    const tail = readFileSync(w.file).subarray(w.size);
    if (!tail.equals(Buffer.from(w.append))) { process.stdout.write(`  ${w.key}: more was written after the join; undo it by hand\n`); continue; }
    process.stdout.write(`  ${w.key}: ${w.append.split("\n").length - 1} lines; test "$(tail -c +${w.size + 1} ${sq(w.file)} | sha256sum | cut -d' ' -f1)" = ${sha(w.append)} && truncate -s ${w.size} ${sq(w.file)}\n`);
  }
};

// --- under the road lock of each ledger; the notes and logs of the leads take no lock: they must be quiet
const frees: (() => Promise<void>)[] = [];
for (const f of [...files].sort()) frees.push(await flock(`${f}.road.lock`, 20, () => die(`another write holds ${f}.road.lock. Try again.`)));
try {
  // a run cut short: finish its plan when each ledger is still as it planned it, or with the plan's append; else stop
  if (existsSync(JOURNAL)) {
    const j = JSON.parse(readFileSync(JOURNAL, "utf8")) as Journal;
    if (j.dir !== real(dir) || j.args !== ARGS) die(`${JOURNAL} is the plan of a join cut short with other choices (${j.dir}: ${j.args}). Run that join again, or look at it by hand.`);
    for (const w of j.writes) {
      if (!files.includes(w.file) || w.file !== fileOf(w.key)) die(`${JOURNAL} names ${w.file}, which this join does not lock. Look at it by hand.`);
      const b = readFileSync(w.file), tail = b.subarray(w.size);
      if (b.length < w.size || sha(b.subarray(0, w.size)) !== w.prefix || (tail.length > 0 && !tail.equals(Buffer.from(w.append))))
        die(`${w.file} changed after the plan of a join cut short. Look at it by hand; then remove ${JOURNAL}.`);
    }
    for (const w of j.writes) {
      // each in order: the planned prefix alone gets the append; the prefix with the append is done; any other stops
      // the run before the next file, so no source is cut without its new road
      const b = readFileSync(w.file), done = b.length === w.size + Buffer.byteLength(w.append) && b.subarray(w.size).equals(Buffer.from(w.append));
      if (!done && !(b.length === w.size && sha(b) === w.prefix)) die(`${w.file} changed while the join cut short was finished. Look at it by hand; then remove ${JOURNAL}.`);
      if (!done) appendAndCheck(w);
    }
    process.stdout.write(`finished a join cut short: ${j.writes.filter((w) => w.append !== "").map((w) => w.key).join(", ")}\n`);
    undoOf(j.writes);
    rmSync(JOURNAL);
  }
  const tread = read(fileOf(into)), target = tread.rows, tstreams = streamsOf(target), bufs = new Map([[into, tread.buf]]);
  const had = new Set(target.map((r) => S(r.o.from)).filter(Boolean)), planned = new Set<string>();
  const legLines: Line[] = [], notes: Line[] = [], streamLines: Line[] = [], cuts = new Map<string, Line[]>(), report: string[] = [];
  const add = (to: Line[], l: Line) => { if (!had.has(S(l.from))) { to.push(l); had.add(S(l.from)); } };
  // a name goes to one thing of the plan; a name the road has must be one an earlier run of this join gave
  const reserve = (name: string) => { if (planned.has(name)) die(`two things of this join get the name ${name}`); planned.add(name); };
  const fromOf = (l: Line) => /^(.*)#(\d+|join)$/.exec(S(l.from));
  for (const src of sources) {
    const sread = read(fileOf(src.key)), rows = sread.rows, legs = fold(rows), streams = streamsOf(rows), byId = new Map(legs.map((l) => [l.id, l]));
    bufs.set(src.key, sread.buf);
    const extra: string[] = [];
    const R = legs.filter((l) => l.state !== "cut"), home = new Map(streams.map((x) => [x.name, homeOf(x, R)]));
    const isOpen = (l: Leg) => l.state !== "done" && l.state !== "cut" && l.id !== "end";
    const moved = legs.filter((l) => l.state === "cut" && l.text.startsWith(`moved to ${into} `));
    // the legs left behind, and why: the doer took it or wrote on it since it became now (on the leg or on a stream the
    // road gives it, closed ones too); named; under a leg that stays; over an open leg that stays (the command refuses
    // to cut a parent with a leg under it that is not cut)
    // a line on a stream counts for the leg the stream had at that line (its last leg field so far), else its home now
    // the home the road gave the stream at that line: the ledger up to it, read as the road reads it
    const legAt = (r: Row) => {
      const s = r.o.stream;
      if (typeof s !== "string") return "";
      const upTo = rows.filter((x) => x.n <= r.n), x = streamsOf(upTo).find((y) => y.name === s);
      return x ? homeOf(x, fold(upTo).filter((l) => l.state !== "cut")) : "";
    };
    const why = new Map<string, string>(), mine = (l: Leg) => keepBy != null && l.state === "now" && rows.some((r) => r.n >= l.lastNow && S(r.o.by).startsWith(keepBy)
      && (r.o.leg === l.id || legAt(r) === l.id));
    for (const l of legs.filter(isOpen)) {
      if (mine(l)) why.set(l.id, `${keepBy} works on it`);
      else if (omit.get(src.key)?.has(l.id)) why.set(l.id, "--omit");
      else if (keep.get(src.key)?.has(l.id)) why.set(l.id, "--keep");
    }
    for (let more = true; more;) {
      more = false;
      for (const l of legs.filter((x) => isOpen(x) && !why.has(x.id))) {
        const up = l.under ? why.get(l.under) : undefined;
        const down = legs.find((c) => c.under === l.id && isOpen(c) && why.has(c.id));
        if (up) { why.set(l.id, up); more = true; } else if (down) { why.set(l.id, `over ${down.id}, which stays`); more = true; }
      }
    }
    const go = legs.filter((l) => isOpen(l) && !why.has(l.id)), goIds = new Set(go.map((l) => l.id)), nu = (id: string) => `${src.prefix}.${id}`;
    const bad = go.map((l) => nu(l.id)).filter((x) => !LEG_NAME.test(x));
    if (bad.length > 0) die(`these new leg names are too long or not a-z 0-9 . _ - (24 at most): ${bad.join(", ")}`);
    // a leg of the road with a new name: none, or one an earlier run gave from this life of the leg
    const history = (id: string) => target.filter((r) => r.o.kind === "leg" && r.o.leg === id && r.o.from != null);
    for (const l of go) {
      const h = history(nu(l.id)), clash = target.some((r) => r.o.kind === "leg" && r.o.leg === nu(l.id)) && (h.length === 0 || h.some((r) => { const m = fromOf(r.o); return !m || m[1] !== src.key || Number(m[2]) < l.seg; }));
      if (clash) die(`${into} has its own leg ${nu(l.id)}, or one from an older life of ${src.key} ${l.id}. Give one of them another name by hand.`);
    }
    if (target.some((r) => r.o.kind === "leg" && r.o.leg === src.prefix) && !history(src.prefix).some((r) => S(r.o.from) === `${src.key}#join`)) die(`${into} has its own leg ${src.prefix}`);
    // the human: notes of done legs, on the parent (their decided: notes stay readable in the old ledger: the lead,
    // 12-23, to keep the recall small); every note of the legs that move; all in ledger order.
    // A human: note a newer one replaced keeps no kind word in front; a "(replaces T)" names its mission: the recall of
    // the road hides the same notes as before and never one of the road's own.
    const doneOf = new Map(legs.filter((l) => l.state === "done").map((l) => [l.id, l])), gone = goneIn(rows);
    const kindOf = (o: Line) => (KIND.exec(S(o.text).trimStart())?.[1] ?? "").toLowerCase();
    const want = rows.filter((r) => r.o.kind === "note" && (
      (goIds.has(S(r.o.leg)) && r.n > (byId.get(S(r.o.leg))?.seg ?? Infinity))
      || (doneOf.has(S(r.o.leg)) && r.n > (doneOf.get(S(r.o.leg))?.seg ?? Infinity) && kindOf(r.o) === "human")));
    if (go.length > 0 || moved.length > 0 || want.length > 0) {
      const end = byId.get("end");
      reserve(src.prefix);
      add(legLines, { t: NOW, by: BY, kind: "leg", leg: src.prefix, state: "next", text: `the open legs of ${src.key}, moved here ${when(NOW).slice(0, 5)}${end ? `; its end: ${end.text}` : ""}`, from: `${src.key}#join` });
    }
    for (const r of want) {
      const id = S(r.o.leg), moving = goIds.has(id), t = tagged(S(r.o.text), src.key, r.o, moving ? undefined : id);
      const text = gone.has(r.n) ? `(replaced in ${src.key}) ${t}` : t.replace(REPLACES, (_m, h: string, x: string) => `${h}(replaced ${x} in ${src.key})`);
      add(notes, { t: r.o.t, by: BY, kind: "note", leg: moving ? nu(id) : src.prefix, text, from: `${src.key}#${r.n}` });
    }
    // each leg that moves: its line, its open streams; a stream name the road has is refused
    for (const l of go) {
      const waits = l.waits ?? [], kept = waits.filter((w) => goIds.has(w)).map(nu), left = waits.filter((w) => !goIds.has(w) && !["done", "cut"].includes(byId.get(w)?.state ?? ""));
      const text = [l.state === "now" ? `(was now in ${src.key})` : "", l.under ? `(under ${l.under})` : "", l.text, left.length > 0 ? `(waits on ${src.key} ${left.join(", ")})` : ""].filter(Boolean).join(" ");
      reserve(nu(l.id));
      add(legLines, { t: NOW, by: BY, kind: "leg", leg: nu(l.id), state: l.state === "now" ? "next" : l.state, text, under: src.prefix, ...(kept.length > 0 ? { waits: kept.join(",") } : {}), from: `${src.key}#${l.last.n}` });
      for (const s of streams.filter((x) => x.isOpen && home.get(x.name) === l.id)) {
        const o = s.open;
        if (!o) { extra.push(`  ${src.key} ${s.name}: no open line; it stays`); continue; }
        const name = nu(s.name), mark = `${src.key}#${o.n}`;
        if (!STREAM_NAME.test(name)) die(`the new stream name ${name} is too long or not a-z 0-9 . _ - (40 at most)`);
        reserve(`stream ${name}`);
        const there = tstreams.find((x) => x.name === name);
        if (there && S(there.open?.o.from ?? there.last.o.from) !== mark) die(`${into} has its own stream ${name}`);
        // proof and baseline go with the line that set the check
        const c = s.checkRow?.o ?? {};
        add(streamLines, { t: NOW, by: BY, stream: name, kind: "open", text: S(o.o.text), check: s.check, leg: nu(l.id), ...(c.proof != null ? { proof: c.proof } : {}), ...(c.baseline != null ? { baseline: c.baseline } : {}), ...(c.baseline_why != null ? { baseline_why: c.baseline_why } : {}), from: mark });
        if (s.last !== o && s.last.o.kind === "step") add(streamLines, { t: NOW, by: BY, stream: name, kind: "step", text: tagged(S(s.last.o.text), src.key, s.last.o), from: `${src.key}#${s.last.n}` });
      }
      // as the command wants it: a done leg under it is taken out (--under "") first; legs under it are cut before it
      const out = legs.filter((c) => c.under === l.id && c.state === "done").map((c) => ({ t: c.last.o.t, by: BY, kind: "leg", leg: c.id, state: "done", text: c.text, under: "" }));
      const mineCuts = [...out, { t: NOW, by: BY, kind: "leg", leg: l.id, state: "cut", text: `moved to ${into} ${nu(l.id)}` }];
      cuts.set(src.key, l.under && goIds.has(l.under) ? [...(cuts.get(src.key) ?? []).slice(0, -1), ...mineCuts, ...(cuts.get(src.key) ?? []).slice(-1)] : [...(cuts.get(src.key) ?? []), ...mineCuts]);
    }
    // the join runs once: after it moved legs of a source, new legs or notes of that source are moved by hand (their
    // waits on legs moved before, their parent and the notes they replace would need the first run's choices)
    const fresh = [...legLines, ...notes, ...streamLines].filter((l) => S(l.from).startsWith(`${src.key}#`)).length;
    if (moved.length > 0 && fresh > 0) die(`an earlier join moved ${moved.length} legs of ${src.key}; this one would add ${fresh} lines more. A join runs once: move the rest by hand.`);
    // the counts, in and out
    const count = (ls: readonly { state: string }[]) => Object.entries(ls.reduce<Record<string, number>>((m, x) => ({ ...m, [x.state]: (m[x.state] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    const stay = legs.filter((l) => isOpen(l) && why.has(l.id));
    report.push(...[
      `${src.key} → ${into} as ${src.prefix}: open legs ${count(legs.filter(isOpen))}; moving ${count(go)}; moved before ${moved.length}`,
      `left in ${src.key}: ${[...new Set(stay.map((l) => S(why.get(l.id))))].sort((a, b) => Number(a.startsWith("--")) - Number(b.startsWith("--"))).map((w) => `${stay.filter((l) => why.get(l.id) === w).map((l) => l.id).join(", ")} (${w})`).join(", ") || "none"}`,
      ...[[...(omit.get(src.key) ?? []), ...(keep.get(src.key) ?? [])].filter((x) => !legs.some((l) => l.id === x && isOpen(l)))].filter((x) => x.length > 0)
        .map((x) => `  named but not open in ${src.key}: ${x.map((y) => `${y} (${byId.get(y)?.state ?? "no such leg"})`).join(", ")}`),
    ], ...extra);
  }
  for (const r of report) process.stdout.write(`${r}\n`);
  // --- the writes: the plan first, then the new road, then the cut lines
  const out = [...legLines, ...notes, ...streamLines];
  // every ledger the join read is in the plan, one with nothing to append too: a run cut short checks them all
  const plan: Write[] = [[into, out] as const, ...sources.map((s) => [s.key, cuts.get(s.key) ?? []] as const)].map(([key, ls]) => {
    const b = bufs.get(key) ?? Buffer.alloc(0), lead = b.length > 0 && b[b.length - 1] !== 10 ? "\n" : "";
    return { key, file: fileOf(key), size: b.length, prefix: sha(b), append: ls.length === 0 ? "" : lead + ls.map((l) => JSON.stringify(l)).join("\n") + "\n" };
  });
  if (plan.every((w) => w.append === "")) { process.stdout.write("nothing to add: the join is done already\n"); process.exit(0); }
  for (const w of plan) if (!readFileSync(w.file).equals(bufs.get(w.key) ?? Buffer.alloc(0))) die(`${w.file} changed while the join read it. Make the leads quiet, then run again; nothing was written.`);
  writeFileSync(JOURNAL, JSON.stringify({ dir: real(dir), args: ARGS, writes: plan } satisfies Journal));
  // a test stops the run here, after so many writes, as a crash would (test/join-missions.test.ts)
  const stop = Number(process.env.MISSION_JOIN_CRASH_AFTER ?? Infinity);
  for (const [i, w] of plan.filter((x) => x.append !== "").entries()) { if (i >= stop) process.exit(3); appendAndCheck(w); }
  const legsIn = out.filter((l) => l.kind === "leg"), states = legsIn.reduce<Record<string, number>>((m, x) => ({ ...m, [S(x.state)]: (m[S(x.state)] ?? 0) + 1 }), {});
  process.stdout.write(`${into} gets ${legsIn.length} legs (${Object.entries(states).map(([k, v]) => `${k} ${v}`).join(", ")}), ${notes.length} notes, ${streamLines.filter((l) => l.kind === "open").length} open streams\n`);
  undoOf(plan);
  rmSync(JOURNAL);
} finally {
  for (const f of frees) await f();
}
