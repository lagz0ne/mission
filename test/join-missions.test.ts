// join-missions (mission/mediator-2 leg join-now, 12-23): the open legs of other missions come onto one road. The
// script works on a folder of ledgers it is given; these tests make small ledgers and read them back with the real
// mission command.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  leg("2026-12-20T03:03:00Z", LEAD, "old-done", "done", "shipped abc"),
  leg("2026-12-20T03:04:00Z", LEAD, "work", "now", "build the thing"),
  note("2026-12-20T03:11:00Z", LEAD, "work", "decided: (lead) one slice"),
  note("2026-12-20T03:12:00Z", LEAD, "work", "a plain note"),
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
const join_ = (w: { home: string; dir: string; live: string }, more: string[] = []) => spawnSync("bun",
  [join(ROOT, "scripts/join-missions.ts"), w.dir, "--into", "create/a", "--from", "create/b=bx", "--keep-by", "paseo-70fdd9d", "--omit", "create/b:omitme", "--now", NOW, ...more],
  { cwd: ROOT, env: envOf(w.home, w.live), encoding: "utf8" });
const lines = (f: string) => readFileSync(f, "utf8").split("\n").filter((x) => x !== "").map((x) => JSON.parse(x) as L);
const mission = (w: { home: string; dir: string }, ...args: string[]) => spawnSync("bun", [join(ROOT, "cmds/mission.ts"), ...args],
  { cwd: w.home, env: envOf(w.home, w.dir), encoding: "utf8" });

describe("join-missions", () => {
  test("the open legs come over with their state, text, notes, waits and open streams; mail and claims stay", () => {
    const w = world(), r = join_(w);
    expect(r.stderr + r.stdout).not.toContain("error");
    expect(r.status).toBe(0);
    const a = lines(join(w.dir, "create", "a.jsonl")), added = a.slice(TARGET.length);
    expect(added.every((l) => l.t === NOW)).toBe(true);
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
    for (const id of ["bx.old-done", "bx.gone", "bx.end", "bx.omitme", "bx.mine", "bx.mine-kid"]) expect(legsOf(id)).toEqual([]);
    // notes keep their first writer and time; the kind word stays first
    const notes = added.filter((l) => l.kind === "note");
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx.work", "decided: (from create/b, 12-20 03:11, paseo-1ca7841) (lead) one slice"]);
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx.work", "(from create/b, 12-20 03:12, paseo-1ca7841) a plain note"]);
    // human: and decided: notes of done legs go on the parent; other notes of done legs stay
    expect(notes.map((l) => [l.leg, l.text])).toContainEqual(["bx", "human: (12-20 03:02) (from create/b leg old-done, 12-20 03:02, paseo-1ca7841) keep the blue"]);
    expect(notes.some((l) => String(l.text).includes("a plain fact"))).toBe(false);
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
      ["leg", "q", "cut", "moved to create/a bx.q"], ["leg", "par", "cut", "moved to create/a bx.par"], ["leg", "kid", "cut", "moved to create/a bx.kid"],
    ]);
    expect(r.stdout).toContain("left in create/b: mine, mine-kid (paseo-70fdd9d works on it), omitme (--omit)");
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
    const a = mission(w, "road", "create/a"), b = mission(w, "road", "create/b");
    expect(a.status).toBe(0);
    expect(a.stdout).toContain("bx.work");
    expect(a.stdout).toContain("bx.kid");
    expect(b.status).toBe(0);
    expect(b.stdout).toContain("mine");
  });
});
