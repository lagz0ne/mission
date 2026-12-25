// join-missions (mission/mediator-2 leg join-now, 12-23): the open legs of other missions come onto one road. The
// script works on a folder of ledgers it is given; these tests make small ledgers and read them back with the real
// mission command.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const NOW = "2026-12-23T05:00:00Z";
type L = Record<string, unknown>;
const j = (o: L) => JSON.stringify(o);
const leg = (t: string, by: string, leg: string, state: string, text: string, more: L = {}) => j({ t, by, kind: "leg", leg, state, text, ...more });
const note = (t: string, by: string, leg: string, text: string) => j({ t, by, kind: "note", leg, text });

const LEAD = "paseo-1ca7841@hostx", DOER = "paseo-70fdd9d@hostx";
const SOURCE = [
  leg("2026-12-20T03:00:00Z", LEAD, "end", "next", "Done when, in docs/missions/b.md"),
  leg("2026-12-20T03:01:00Z", LEAD, "old-done", "next", "first"),
  note("2026-12-20T03:02:00Z", LEAD, "old-done", "human: (12-20 03:02) keep the blue"),
  note("2026-12-20T03:02:30Z", LEAD, "old-done", "found: a plain fact that stays behind"),
  note("2026-12-20T03:02:40Z", LEAD, "old-done", "decided: a done decision that stays behind"),
  leg("2026-12-20T03:03:00Z", LEAD, "old-done", "done", "shipped abc"),
  leg("2026-12-20T03:04:00Z", LEAD, "work", "now", "build the thing"),
  note("2026-12-20T03:11:00Z", LEAD, "work", "decided: (lead) one slice"),
  note("2026-12-20T03:12:00Z", LEAD, "work", "a plain note"),
  note("2026-12-20T03:12:30Z", LEAD, "work", "human: (replaces 12-20 03:02) keep the red"),
  note("2026-12-20T03:12:40Z", LEAD, "old-done", "  human: indented words"),
  j({ t: "2026-12-20T03:13:00Z", by: LEAD, kind: "open", stream: "work.ship", text: "ship it", check: "test -f /nonexistent", leg: "work", proof: "proxy", baseline: "fail" }),
  j({ t: "2026-12-20T03:14:00Z", by: LEAD, kind: "step", stream: "work.ship", text: "half way" }),
  j({ t: "2026-12-20T03:14:30Z", by: LEAD, kind: "open", stream: "work.old", text: "old try", check: "true", leg: "work" }),
  j({ t: "2026-12-20T03:14:40Z", by: LEAD, kind: "close", stream: "work.old", text: "abc" }),
  leg("2026-12-20T03:15:00Z", LEAD, "after-work", "next", "then this", { waits: "work,old-done,mine" }),
  leg("2026-12-20T03:16:00Z", LEAD, "q", "ask", "the human picks a color"),
  leg("2026-12-20T03:17:00Z", LEAD, "par", "next", "a parent"),
  leg("2026-12-20T03:18:00Z", LEAD, "kid", "next", "a child", { under: "par" }),
  leg("2026-12-20T03:19:00Z", LEAD, "gone", "cut", "not needed"),
  leg("2026-12-20T03:20:00Z", LEAD, "omitme", "next", "left out by name"),
  leg("2026-12-20T03:21:00Z", LEAD, "mine", "now", "the doer works here"),
  note("2026-12-20T03:22:00Z", DOER, "mine", "shipped: def"),
  leg("2026-12-20T03:23:00Z", LEAD, "mine-kid", "next", "under the doer's leg", { under: "mine" }),
  j({ t: "2026-12-20T03:24:00Z", by: LEAD, kind: "msg", id: "m1", from: "create/a", cls: "now", text: "old mail" }),
  j({ t: "2026-12-20T03:24:01Z", by: "mission", kind: "batch", id: "b1", to: "create/b", members: ["m1"], text: "Mailbox" }),
  j({ t: "2026-12-20T03:24:02Z", by: "mission", kind: "delivered", id: "m1", to: "create/b" }),
  j({ t: "2026-12-20T03:24:03Z", by: "mission", kind: "void", id: "m2" }),
  j({ t: "2026-12-20T03:24:04Z", by: LEAD, kind: "claim", path: "/x/y", leg: "work" }),
  j({ t: "2026-12-20T03:24:05Z", by: LEAD, kind: "free", path: "/x/y" }),
  leg("2026-12-20T03:25:00Z", DOER, "took", "now", "the doer just took it"),
];
const TARGET = [
  leg("2026-12-20T02:00:00Z", "paseo-5e823ed", "end", "next", "Done when, in docs/missions/a.md"),
  leg("2026-12-20T02:01:00Z", "paseo-5e823ed", "own", "now", "the target's own work"),
];

const world = () => {
  const home = mkdtempSync(join(tmpdir(), "join-")), dir = join(home, "ledgers"), live = join(home, "live");
  mkdirSync(join(dir, "create"), { recursive: true });
  mkdirSync(live, { recursive: true });
  writeFileSync(join(dir, "create", "b.jsonl"), SOURCE.join("\n") + "\n");
  writeFileSync(join(dir, "create", "a.jsonl"), TARGET.join("\n") + "\n");
  writeFileSync(join(home, "config.json"), j({ ledgerDir: live, projects: { create: home } }));
  return { home, dir, live };
};
const envOf = (home: string, ledgers: string) => {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home, MISSION_CONFIG: join(home, "config.json"), MISSION_LEDGER_DIR: ledgers };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
};
const join_ = (w: { home: string; dir: string; live: string }, more: string[] = [], env: Record<string, string> = {}) => spawnSync("bun",
  [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/b=bx", "--keep-by", "paseo-70fdd9d", "--omit", "create/b:omitme", "--now", NOW, ...more],
  { cwd: ROOT, env: { ...envOf(w.home, w.live), ...env }, encoding: "utf8" });
const lines = (f: string) => readFileSync(f, "utf8").split("\n").filter((x) => x !== "").map((x) => JSON.parse(x) as L);
const mission = (w: { home: string; dir: string }, ...args: string[]) => spawnSync("bun", [join(ROOT, "cmds/mission.ts"), ...args],
  { cwd: w.home, env: envOf(w.home, w.dir), encoding: "utf8" });

describe("join-missions", () => {
  test("the open legs come over with their state, text, notes, waits and open streams; mail and claims stay", () => {
    const w = world(), r = join_(w);
    expect(r.stderr + r.stdout).not.toContain("error");
    expect(r.status).toBe(0);
    const a = lines(join(w.dir, "create", "a.jsonl")), added = a.slice(TARGET.length);
    // a leg and a stream are new here; a note keeps its time, for the recall
    expect(added.filter((l) => l.kind !== "note").every((l) => l.t === NOW)).toBe(true);
    expect(added.find((l) => l.kind === "note" && l.leg === "bx.work")?.t).toBe("2026-12-20T03:11:00Z");
    expect(added.some((l) => ["msg", "batch", "delivered", "void", "claim", "free"].includes(String(l.kind)))).toBe(false);
    const legsOf = (id: string) => added.filter((l) => l.kind === "leg" && l.leg === id);
    // the parent leg: next, named for the mission it holds
    expect(legsOf("bx")[0]).toMatchObject({ state: "next" });
    expect(String(legsOf("bx")[0]?.text)).toContain("create/b");
    // a now leg comes as next, under the parent; an ask stays an ask; an old parent stays by name in the text
    expect(legsOf("bx.work")[0]).toMatchObject({ state: "next", under: "bx" });
    expect(String(legsOf("bx.work")[0]?.text)).toContain("build the thing");
    expect(legsOf("bx.q")[0]).toMatchObject({ state: "ask", under: "bx" });
    expect(legsOf("bx.par")[0]).toMatchObject({ state: "next", under: "bx" });
    expect(legsOf("bx.kid")[0]).toMatchObject({ state: "next", under: "bx" });
    expect(String(legsOf("bx.kid")[0]?.text)).toContain("(under par)");
    // --waits: a moved leg by its new name; a done one is dropped; one left behind is named in the text
    expect(legsOf("bx.after-work")[0]?.waits).toBe("bx.work");
    expect(String(legsOf("bx.after-work")[0]?.text)).toContain("create/b mine");
    // done, cut, the end, an omitted leg and the doer's legs stay
    for (const id of ["bx.old-done", "bx.gone", "bx.end", "bx.omitme", "bx.mine", "bx.mine-kid", "bx.took"]) expect(legsOf(id)).toEqual([]);
    // notes keep their first writer and time; the kind word stays first
    const notes = added.filter((l) => l.kind === "note");
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx.work", "decided: (from create/b, 12-20 03:11, paseo-1ca7841) (lead) one slice"]);
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx.work", "(from create/b, 12-20 03:12, paseo-1ca7841) a plain note"]);
    // only the human: notes of done legs go on the parent; their decided: and other notes stay (the lead, 12-23)
    // a replaced human: note comes without its kind word in front; the replacing one names its mission
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx", "(replaced in create/b) human: (12-20 03:02) (from create/b leg old-done, 12-20 03:02, paseo-1ca7841) keep the blue"]);
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx.work", "human: (replaced 12-20 03:02 in create/b) (from create/b, 12-20 03:12, paseo-1ca7841) keep the red"]);
    expect(notes.some((l) => String(l.text).includes("a plain fact"))).toBe(false);
    expect(notes.some((l) => String(l.text).includes("a done decision"))).toBe(false);
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx", "human: (from create/b leg old-done, 12-20 03:12, paseo-1ca7841) indented words"]);
    // the open stream with its check; a closed one stays
    expect(added.filter((l) => l.kind === "open")).toEqual([expect.objectContaining({ stream: "bx.work.ship", leg: "bx.work", check: "test -f /nonexistent" })]);
    expect(added.some((l) => String(l.stream ?? "").includes("work.old"))).toBe(false);
  });

  test("the old ledger only grows: a cut line for each moved leg; the legs left behind are listed", () => {
    const w = world(), before = readFileSync(join(w.dir, "create", "b.jsonl"), "utf8"), r = join_(w);
    expect(r.status).toBe(0);
    const after = readFileSync(join(w.dir, "create", "b.jsonl"), "utf8");
    expect(after.startsWith(before)).toBe(true);
    const cuts = lines(join(w.dir, "create", "b.jsonl")).slice(SOURCE.length);
    expect(cuts.map((l) => [l.kind, l.leg, l.state, l.text])).toEqual([
      ["leg", "work", "cut", "moved to create/a bx.work"], ["leg", "after-work", "cut", "moved to create/a bx.after-work"],
      ["leg", "q", "cut", "moved to create/a bx.q"], ["leg", "kid", "cut", "moved to create/a bx.kid"], ["leg", "par", "cut", "moved to create/a bx.par"],
    ]);
    expect(r.stdout).toContain("left in create/b: mine, mine-kid, took (paseo-70fdd9d works on it), omitme (--omit)");
    expect(r.stdout).toContain("undo");
  });

  test("a second run adds nothing", () => {
    const w = world();
    expect(join_(w).status).toBe(0);
    const a1 = readFileSync(join(w.dir, "create", "a.jsonl"), "utf8"), b1 = readFileSync(join(w.dir, "create", "b.jsonl"), "utf8");
    const r = join_(w, ["--now", "2026-12-23T06:00:00Z"]);
    expect(r.status).toBe(0);
    expect(readFileSync(join(w.dir, "create", "a.jsonl"), "utf8")).toBe(a1);
    expect(readFileSync(join(w.dir, "create", "b.jsonl"), "utf8")).toBe(b1);
    expect(r.stdout).toContain("nothing to add");
  });

  test("the live ledger folder is refused", () => {
    const w = world(), r = spawnSync("bun", [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/b=bx", "--now", NOW],
      { cwd: ROOT, env: envOf(w.home, w.dir), encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("the live ledgers");
  });

  test("today's mission command reads both ledgers after the join: the new road and the old", () => {
    const w = world();
    expect(join_(w).status).toBe(0);
    const a = mission(w, "road", "create/a", "--all"), b = mission(w, "road", "create/b", "--all");
    expect(a.status).toBe(0);
    expect(a.stdout).toContain("bx.work");
    expect(a.stdout).toContain("bx.kid");
    expect(b.status).toBe(0);
    expect(b.stdout).toContain("mine");
  });

  test("the recall reads the moved notes as before: a newer human: note still hides the one it replaces", () => {
    const w = world();
    expect(join_(w).status).toBe(0);
    const m = mission(w, "road", "create/a", "--memory");
    expect(m.status).toBe(0);
    expect(m.stdout).toContain("keep the red");
    expect(m.stdout).not.toContain("keep the blue");
    expect(m.stdout).toContain("indented words");
  });

  test("a leg that stays keeps its parent with it", () => {
    const w = world(), r = join_(w, ["--omit", "create/b:kid"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("par (over kid, which stays)");
    const a = lines(join(w.dir, "create", "a.jsonl"));
    expect(a.some((l) => l.leg === "bx.par" || l.leg === "bx.kid")).toBe(false);
  });

  test("the human: notes of done legs come over when no open leg moves", () => {
    const w = world();
    writeFileSync(join(w.dir, "create", "c.jsonl"), [leg("2026-12-20T03:00:00Z", LEAD, "x", "next", "one"), note("2026-12-20T03:01:00Z", LEAD, "x", "human: (12-20 03:01) yes"), leg("2026-12-20T03:02:00Z", LEAD, "x", "done", "two")].join("\n") + "\n");
    const r = spawnSync("bun", [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/c=cx", "--now", NOW], { cwd: ROOT, env: envOf(w.home, w.live), encoding: "utf8" });
    expect(r.status).toBe(0);
    const added = lines(join(w.dir, "create", "a.jsonl")).slice(TARGET.length);
    expect(added.map((l) => [l.kind, l.leg])).toEqual([["leg", "cx"], ["note", "cx"]]);
  });

  test("a line cut off at the end of a ledger stops the run before any write", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + '{"t":"2026-12-20T04:00:00Z","by":"x","kind":"no');
    const before = [readFileSync(f, "utf8"), readFileSync(join(w.dir, "create", "a.jsonl"), "utf8")], r = join_(w);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("is not JSON");
    expect([readFileSync(f, "utf8"), readFileSync(join(w.dir, "create", "a.jsonl"), "utf8")]).toEqual(before);
  });

  test("a copy that is a hard link of a live ledger is refused", () => {
    const w = world();
    mkdirSync(join(w.live, "create"), { recursive: true });
    renameSync(join(w.dir, "create", "b.jsonl"), join(w.live, "create", "b.jsonl"));
    linkSync(join(w.live, "create", "b.jsonl"), join(w.dir, "create", "b.jsonl"));
    const r = join_(w);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("names: it can be a link to a live ledger");
  });

  test("a stream name the road has already is refused", () => {
    const w = world(), f = join(w.dir, "create", "a.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + j({ t: "2026-12-20T02:02:00Z", by: "paseo-5e823ed", kind: "open", stream: "bx.work.ship", text: "theirs", check: "true", leg: "own" }) + "\n");
    const r = join_(w);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("has its own stream bx.work.ship");
  });

  test("a run cut short after the new road is finished by the next run, as planned", () => {
    const clean = world(), w = world();
    expect(join_(clean).status).toBe(0);
    const cut = spawnSync("bun", [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/b=bx", "--keep-by", "paseo-70fdd9d", "--omit", "create/b:omitme", "--now", NOW],
      { cwd: ROOT, env: { ...envOf(w.home, w.live), MISSION_JOIN_CRASH_AFTER: "1" }, encoding: "utf8" });
    expect(cut.status).toBe(3);
    expect(lines(join(w.dir, "create", "b.jsonl")).length).toBe(SOURCE.length);
    const r = join_(w);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("finished a join cut short");
    expect(r.stdout).toContain("truncate -s");
    for (const k of ["a", "b"]) expect(readFileSync(join(w.dir, "create", `${k}.jsonl`), "utf8")).toBe(readFileSync(join(clean.dir, "create", `${k}.jsonl`), "utf8"));
  });

  test("a run cut short is finished only with the same choices", () => {
    const w = world();
    expect(join_(w, [], { MISSION_JOIN_CRASH_AFTER: "1" }).status).toBe(3);
    const b = readFileSync(join(w.dir, "create", "b.jsonl"), "utf8"), r = join_(w, ["--keep", "create/b:q"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("cut short with other choices");
    expect(readFileSync(join(w.dir, "create", "b.jsonl"), "utf8")).toBe(b);
  });

  test("a run cut short is refused when a ledger changed after its plan", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    expect(join_(w, [], { MISSION_JOIN_CRASH_AFTER: "1" }).status).toBe(3);
    writeFileSync(f, readFileSync(f, "utf8") + note("2026-12-23T05:30:00Z", LEAD, "work", "written after the plan") + "\n");
    const before = readFileSync(f, "utf8"), r = join_(w);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("changed after the plan");
    expect(readFileSync(f, "utf8")).toBe(before);
  });

  test("a copied (replaces T) never hides a human: note of the road", () => {
    const w = world(), f = join(w.dir, "create", "a.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + note("2026-12-20T03:02:00Z", "paseo-5e823ed", "own", "human: (12-20 03:02) the road's own word") + "\n");
    expect(join_(w).status).toBe(0);
    expect(mission(w, "road", "create/a", "--memory").stdout).toContain("the road's own word");
  });

  test("two things of one join never get the same name", () => {
    const w = world();
    writeFileSync(join(w.dir, "create", "c.jsonl"), leg("2026-12-20T03:00:00Z", LEAD, "y", "next", "one") + "\n");
    const before = readFileSync(join(w.dir, "create", "a.jsonl"), "utf8"), r = join_(w, ["--from", "create/c=bx.work"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("get the name bx.work");
    expect(readFileSync(join(w.dir, "create", "a.jsonl"), "utf8")).toBe(before);
  });

  test("a new life of a moved leg does not fold into the leg the road got before", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    expect(join_(w).status).toBe(0);
    writeFileSync(f, readFileSync(f, "utf8") + leg("2026-12-23T06:00:00Z", LEAD, "work", "next", "other work, same name") + "\n");
    const r = join_(w);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("older life of create/b work");
  });

  test("a parent with a done leg under it moves: as the command wants, the done leg is taken out first", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + leg("2026-12-20T03:30:00Z", LEAD, "kid2", "done", "shipped", { under: "par" }) + "\n");
    expect(join_(w).status).toBe(0);
    const cuts = lines(f).slice(SOURCE.length + 1).map((l) => [l.leg, l.state, l.under ?? null]);
    expect(cuts.slice(-3)).toEqual([["kid2", "done", ""], ["kid", "cut", null], ["par", "cut", null]]);
    expect(mission(w, "road", "create/b").status).toBe(0);
  });

  test("the road's lead may change the parent leg; a run again still adds nothing", () => {
    const w = world(), f = join(w.dir, "create", "a.jsonl");
    expect(join_(w).status).toBe(0);
    writeFileSync(f, readFileSync(f, "utf8") + leg("2026-12-23T06:00:00Z", "paseo-5e823ed", "bx", "now", "working the moved legs") + "\n");
    const a = readFileSync(f, "utf8"), r = join_(w);
    expect(r.status).toBe(0);
    expect(readFileSync(f, "utf8")).toBe(a);
  });

  test("a line of mail that comes after a crash stops the finish before any source is cut", () => {
    const w = world(), a = join(w.dir, "create", "a.jsonl"), b = join(w.dir, "create", "b.jsonl");
    expect(join_(w, [], { MISSION_JOIN_CRASH_AFTER: "0" }).status).toBe(3);
    writeFileSync(a, readFileSync(a, "utf8") + j({ t: "2026-12-23T05:20:00Z", by: "mission", kind: "msg", id: "m9", from: "create/x", text: "hi" }) + "\n");
    const before = readFileSync(b, "utf8"), r = join_(w);
    expect(r.status).not.toBe(0);
    expect(readFileSync(b, "utf8")).toBe(before);
  });

  test("a join runs once: new legs of a source moved before are refused", () => {
    const w = world();
    expect(join_(w).status).toBe(0);
    const r = spawnSync("bun", [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/b=bx", "--keep-by", "paseo-70fdd9d", "--now", NOW],
      { cwd: ROOT, env: envOf(w.home, w.live), encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("A join runs once");
  });

  test("a doer's line on a stream with no leg yet counts for the leg that was now then", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + [
      j({ t: "2026-12-20T03:40:00Z", by: DOER, kind: "step", stream: "loose", text: "doer works" }),
      j({ t: "2026-12-20T03:41:00Z", by: LEAD, kind: "step", stream: "loose", text: "moved", leg: "q" }),
    ].join("\n") + "\n");
    const r = join_(w);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("work, mine, mine-kid, took (paseo-70fdd9d works on it)");
  });

  test("a check given again unchanged keeps the proof and baseline of the line that set it", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + j({ t: "2026-12-20T03:42:00Z", by: LEAD, kind: "step", stream: "work.ship", text: "same check", check: "test -f /nonexistent" }) + "\n");
    expect(join_(w).status).toBe(0);
    const o = lines(join(w.dir, "create", "a.jsonl")).find((l) => l.kind === "open" && l.stream === "bx.work.ship");
    expect(o).toMatchObject({ check: "test -f /nonexistent", proof: "proxy", baseline: "fail" });
  });

  test("a reopen with no check keeps the check, not its old baseline", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + [
      j({ t: "2026-12-20T03:42:00Z", by: LEAD, kind: "close", stream: "work.ship", text: "abc" }),
      j({ t: "2026-12-20T03:43:00Z", by: LEAD, kind: "open", stream: "work.ship", text: "again", leg: "work" }),
    ].join("\n") + "\n");
    expect(join_(w).status).toBe(0);
    const o = lines(join(w.dir, "create", "a.jsonl")).find((l) => l.kind === "open" && l.stream === "bx.work.ship");
    expect(o).toMatchObject({ check: "test -f /nonexistent", text: "again" });
    expect(o?.baseline).toBeUndefined();
  });

  test("proof and baseline come from the line that set the check", () => {
    const w = world(), f = join(w.dir, "create", "b.jsonl");
    writeFileSync(f, readFileSync(f, "utf8") + j({ t: "2026-12-20T03:42:00Z", by: LEAD, kind: "step", stream: "work.ship", text: "new check", check: "bun test x" }) + "\n");
    expect(join_(w).status).toBe(0);
    const o = lines(join(w.dir, "create", "a.jsonl")).find((l) => l.kind === "open" && l.stream === "bx.work.ship");
    expect(o).toMatchObject({ check: "bun test x" });
    expect(o?.baseline).toBeUndefined();
    expect(o?.proof).toBeUndefined();
  });
});
