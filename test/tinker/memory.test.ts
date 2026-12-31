// Memory and decay (docs/research/mediator-2/memory.md): what a lead or a doer recalls on wake. human: and decided: notes
// never decay; found:, how: and evidence: stay while their leg is open and 24 h after it is done; dead end: stays 7 days;
// mail is never memory. Both cores print the same block (mission road <key> --memory, the lead's yes 12-22 16:0x), and
// plain mission road says nothing of it.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCheckProcess } from "../../server/core/check.ts";
import { runCli } from "../../server/core/cli.ts";
import { DOER_ROLE } from "../../shared/doer-brief.ts";
import { HIDDEN_LINES } from "../../shared/hidden-lines.ts";
import { sessionStartHook } from "../../server/core/hooks.ts";
import { fakePort } from "../fake-paseo.ts";
import { runApp } from "./run-app.ts";
import { buildWorld, NOW, ROOT, STATE, settle, worldConfig } from "../world.ts";

const K = "gamma/solo", H = 3600_000, D = 24 * H;
const iso = (ago: number): string => new Date(NOW - ago).toISOString().slice(0, 19) + "Z";
const stamp = (ago: number): string => iso(ago).slice(5, 16).replace("T", " ");
const FILE = join(ROOT, "ledgers", "gamma", "solo.jsonl");
const reset = (): void => { mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true }); writeFileSync(FILE, ""); };
const put = (...ls: Record<string, unknown>[]): void => { mkdirSync(join(ROOT, "ledgers", "gamma"), { recursive: true }); appendFileSync(FILE, ls.map((l) => JSON.stringify(l) + "\n").join("")); };
const leg = (id: string, state: string, ago: number, text = id): Record<string, unknown> => ({ t: iso(ago), by: "x", kind: "leg", leg: id, state, text });
const note = (id: string, ago: number, text: string): Record<string, unknown> => ({ t: iso(ago), by: "x", kind: "note", leg: id, text });

/** gamma/solo with a note of each kind: the old human word, a decision on a cut leg, found notes of legs done 2 days and
 *  2 hours ago, dead ends of 3 and 8 days, a word to the doer, a word that replaces an older one, and mail. */
function fixture(): void {
  buildWorld();
  reset();
  put(leg("old", "now", 31 * D), note("old", 30.5 * D, "human: (11-01 00:00) keep the doers to one"), leg("old", "done", 30 * D),
    note("old", 20 * D, "human: (11-11 04:00) only one doer, the lead talks"),
    leg("side", "next", 10 * D), note("side", 9.5 * D, "decided: (lead) plan B for the cache"), leg("side", "cut", 9 * D),
    note("old", 8 * D, "dead end: the socket path is too long on macOS"),
    leg("d2", "now", 3 * D), note("d2", 2.5 * D, "found: f-old, two days done"), leg("d2", "done", 2 * D),
    leg("cur", "now", D), note("cur", 3 * D, "dead end: a lock file per leg races"),
    leg("d2h", "now", 5 * H), note("d2h", 3 * H, "found: f-new, done two hours ago"), note("d2h", 2.5 * H, "how: run bun test test/x.test.ts"), leg("d2h", "done", 2 * H),
    note("cur", 1.5 * H, "evidence: dist/x.png"), note("cur", 1.2 * H, "a note with no kind"),
    note("cur", H, `human: (replaces ${stamp(20 * D)}) at most 2 doers, a second with a reason`),
    note("cur", 0.5 * H, "human: (12-01 03:30, to the doer) 'stop the second doer'"),
    { t: iso(0.4 * H), by: "x", kind: "msg", id: "m1", from: "q/other", cls: "fold", text: "human: a mail note is no memory" },
    { t: iso(0.4 * H), by: "x", kind: "delivered", id: "m1" },
    { t: iso(0.3 * H), by: "x", kind: "batch", id: "b1", to: K, members: ["m1"], text: "decided: a batch is no memory" });
}
const app = async (argv: string[]) => { const r = await runApp({ argv }, NOW); settle(); return r; };
const core = (argv: string[]) => runCli(argv, { cfg: worldConfig(), cwd: ROOT, agentId: "", taskActor: "", now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });

describe("mission road --memory: the memory of a mission, in both cores", () => {
  test("human: and decided: never decay; found: goes 24 h after its leg is done; dead end: after 7 days; no mail", async () => {
    fixture();
    const r = await app(["road", K, "--memory"]), c = await core(["road", K, "--memory"]);
    expect(r.code).toBe(0);
    expect(c.stdout).toBe(r.stdout);
    const out = r.stdout;
    expect(out.startsWith(`Memory of ${K}: the human's words and the decisions, all legs, newest first. They do not decay.\n`)).toBe(true);
    // a human: note on a leg done 30 days ago; a decided: note on a cut leg
    expect(out).toContain("human: (11-01 00:00) keep the doers to one\n");
    expect(out).toContain("decided: (lead) plan B for the cache\n");
    // found: of a leg done 2 days ago goes; of a leg done 2 hours ago stays, with its how:
    expect(out).not.toContain("f-old");
    expect(out).toContain("found: f-new, done two hours ago\n");
    expect(out).toContain("how: run bun test test/x.test.ts\n");
    expect(out).toContain("evidence: dist/x.png\n");
    // dead end: of 3 days stays, of 8 days goes
    expect(out).toContain("dead end: a lock file per leg races\n");
    expect(out).not.toContain("socket path");
    // the word to the doer, with its mark
    expect(out).toContain("human: (12-01 03:30, to the doer) 'stop the second doer'\n");
    // a word that replaces an older one: only the newer shows
    expect(out).toContain(`human: (replaces ${stamp(20 * D)}) at most 2 doers`);
    expect(out).not.toContain("only one doer, the lead talks");
    // no mail, no note without a kind
    expect(out).not.toContain("no memory");
    expect(out).not.toContain("a note with no kind");
    expect(out).toContain("\nFresh: open legs, and legs done in the last 24 h. dead end: for 7 days.\n");
    expect(out.endsWith(`More: mission leg show ${K} <leg>\n`)).toBe(true);
    // newest first, one line each: the stamp, the leg, the note
    expect(out).toContain(`  ${stamp(0.5 * H)} cur  human: (12-01 03:30, to the doer)`);
  });

  test("past the budget the oldest decided: notes fold into one line; every human: note stays", async () => {
    buildWorld();
    reset();
    put(leg("a", "now", 40 * D));
    for (let i = 0; i < 120; i++) put(note("a", (30 - i / 10) * D, `decided: number ${String(i).padStart(3, "0")} ${"x".repeat(150)}`));
    for (let i = 0; i < 10; i++) put(note("a", (10 - i) * D, `human: word ${i} ${"y".repeat(150)}`));
    const r = await app(["road", K, "--memory"]), c = await core(["road", K, "--memory"]);
    expect(c.stdout).toBe(r.stdout);
    expect(Array.from(r.stdout).length).toBeLessThanOrEqual(16_000);
    for (let i = 0; i < 10; i++) expect(r.stdout).toContain(`human: word ${i} `);
    // the newest decision stays, the oldest folds
    expect(r.stdout).toContain("decided: number 119 ");
    expect(r.stdout).not.toContain("decided: number 000 ");
    expect(r.stdout).toMatch(/\n  … \d+ older decided: notes fold here: mission road gamma\/solo --memory --all\n/);
  });

  test("a mission with no memory says so in one line", async () => {
    buildWorld();
    reset();
    put(leg("a", "now", D), note("a", H, "a plain note"));
    const r = await app(["road", K, "--memory"]);
    expect(r.stdout).toBe(`Memory of ${K}: none yet (no human:, decided: or fresh note).\n`);
    expect((await core(["road", K, "--memory"])).stdout).toBe(r.stdout);
  });

  test("plain mission road has no memory in it, in both cores", async () => {
    fixture();
    const r = await app(["road", K]), c = await core(["road", K]);
    expect(r.stdout).toBe(PLAIN_ROAD);
    expect(c.stdout).toBe(PLAIN_ROAD);
  });
});

describe("the SessionStart hook recalls the memory", () => {
  const LEAD = "aaaaaaaa-0000-4000-8000-00000000me01", DOER = "bbbbbbbb-0000-4000-8000-00000000me02";
  const record = (id: string, role: string): void => {
    const dir = join(ROOT, "home", ".paseo", "agents", "d1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".json"), JSON.stringify({ id, labels: { project: "gamma", mission: "solo", role } }));
  };
  const run = (id: string) => async (argv: string[]) => runCli(argv, { cfg: worldConfig(), agentId: id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });

  test("a lead: the Memory block after its road, before its open streams", async () => {
    fixture(); record(LEAD, "lead");
    const out = await sessionStartHook(worldConfig(), LEAD, run(LEAD));
    expect(out).toContain(HIDDEN_LINES);
    const road = out.indexOf("· road ·"), mem = out.indexOf(`Memory of ${K}:`), rules = out.indexOf("Your mission rules");
    expect(road).toBeGreaterThan(-1);
    expect(mem).toBeGreaterThan(road);
    expect(rules).toBeGreaterThan(mem);
    expect(out).toContain("human: (12-01 03:30, to the doer) 'stop the second doer'");
  });

  test("a doer (no hook text before): the leg it took, the Memory block, the open streams of its leg only; no rules", async () => {
    fixture(); record(DOER, "doer");
    // cur is taken by this doer, side2 by another doer; one open stream on each
    put({ t: iso(0.3 * H), by: "x", kind: "leg", leg: "cur", state: "next", text: "build the cache" },
      { t: iso(0.2 * H), by: `paseo-${DOER.slice(0, 7)}`, kind: "leg", leg: "cur", state: "now", text: "build the cache" },
      { t: iso(0.2 * H), by: "paseo-zzzzzzz", kind: "leg", leg: "side2", state: "now", text: "the other doer's leg" },
      { t: iso(0.1 * H), by: `paseo-${DOER.slice(0, 7)}`, stream: "cur.1", kind: "open", text: "cache slice", leg: "cur" },
      { t: iso(0.1 * H), by: "paseo-zzzzzzz", stream: "side2.1", kind: "open", text: "not mine", leg: "side2" });
    const out = await sessionStartHook(worldConfig(), DOER, run(DOER));
    expect(out).toContain(HIDDEN_LINES);
    expect(out).toContain("Never mark a leg done or use mission send");
    expect(out).toContain("Your leg: cur (now): build the cache\nIts card: mission leg show gamma/solo cur\n");
    expect(out).toContain(`Memory of ${K}:`);
    expect(out).toContain("Your open streams:\n  · cur.1: cache slice\n");
    expect(out).not.toContain("side2");
    expect(out).not.toContain("Your mission rules");
    // a doer that holds no leg: it is told so, and still gets the memory
    const other = "cccccccc-0000-4000-8000-00000000me03";
    record(other, "doer");
    const none = await sessionStartHook(worldConfig(), other, run(other));
    expect(none).toContain(`No leg of ${K} is yours now: check your assignment against mission road ${K} --all. If none, ask your lead.\n`);
    expect(none).toContain("Your open streams:\n  none\n");
  });
  test("codex round 2: a stream with no --leg is the work of one doer, the leg the road gives it", async () => {
    fixture(); record(DOER, "doer");
    const other = "dddddddd-0000-4000-8000-00000000me04";
    record(other, "doer");
    put(leg("foo", "next", 0.5 * H), leg("bar", "next", 0.5 * H),
      { ...leg("foo", "now", 0.4 * H), by: `paseo-${DOER.slice(0, 7)}` }, { ...leg("bar", "now", 0.4 * H), by: `paseo-${other.slice(0, 7)}` },
      { t: iso(0.1 * H), by: "x", stream: "foo.bar", kind: "open", text: "one piece of work" });
    const a = await sessionStartHook(worldConfig(), DOER, run(DOER)), b = await sessionStartHook(worldConfig(), other, run(other));
    expect(a).toContain("Your open streams:\n  · foo.bar: one piece of work\n");
    expect(b).toContain("Your open streams:\n  none\n");
  });
  test("codex round 2: a step whose text is no string does not cost the doer its hook", async () => {
    fixture(); record(DOER, "doer");
    put({ ...leg("cur", "next", 0.3 * H), text: "build the cache" }, { ...leg("cur", "now", 0.2 * H), by: `paseo-${DOER.slice(0, 7)}`, text: 7 },
      { t: iso(0.1 * H), by: "x", stream: "cur.1", kind: "open", text: "slice", leg: "cur" }, { t: iso(0.05 * H), by: "x", stream: "cur.1", kind: "step", text: 7 },
      { t: iso(0.1 * H), by: "x", stream: "cur.2", kind: "open", text: "fine", leg: "cur" }, { t: iso(0.05 * H), by: "x", stream: "cur.2", kind: "step" });
    const out = await sessionStartHook(worldConfig(), DOER, run(DOER));
    expect(out).toContain("Your leg: cur (now): 7\n");
    expect(out).toContain("  · cur.1: 7\n");
    expect(out).toContain("  · cur.2: \n");
    expect(out).toContain("stop the second doer");
  });
});

describe("the doer notes the human's words at once (rule line, the lead's yes 12-22 16:0x)", () => {
  test("each doer gets the line with its role, so no lead has to put it in a brief", async () => {
    buildWorld();
    expect(DOER_ROLE).toContain(`Write each word the human says to you on your leg at once, whole, before you act: mission note <key> <leg> "human: (<MM-DD HH:MM>, to the doer) '<the words>'". Send the lead no message for it.`);
    const r = await app(["rules", K]), c = await core(["rules", K]);
    expect(r.stdout).not.toContain("Put this line in the brief");
    expect(c.stdout).toBe(r.stdout);
  });
});

describe("codex round 3 (memory-build)", () => {
  const LEAD3 = "eeeeeeee-0000-4000-8000-00000000me05", A = "ffffffff-0000-4000-8000-00000000me06", B = "abababab-0000-4000-8000-00000000me07";
  const record = (id: string, role: string): void => {
    const dir = join(ROOT, "home", ".paseo", "agents", "d1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".json"), JSON.stringify({ id, labels: { project: "gamma", mission: "solo", role } }));
  };
  const run = (id: string) => async (argv: string[]) => runCli(argv, { cfg: worldConfig(), agentId: id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  const hook = (id: string): Promise<string> => sessionStartHook(worldConfig(), id, run(id));
  const both = async (): Promise<string> => { const r = await app(["road", K, "--memory"]), c = await core(["road", K, "--memory"]); expect(c.stdout).toBe(r.stdout); return r.stdout; };
  const by = (id: string): string => `paseo-${id.slice(0, 7)}`;

  test("a stream with no --leg under a nested leg goes to the doer of the leg the road gives it (--under order)", async () => {
    buildWorld(); reset(); record(A, "doer"); record(B, "doer"); record(LEAD3, "lead");
    put(leg("parent", "next", 0.6 * H), leg("api", "next", 0.6 * H), { ...leg("api.v2", "next", 0.6 * H), under: "parent" },
      { ...leg("api", "now", 0.5 * H), by: by(A) }, { ...leg("api.v2", "now", 0.5 * H), by: by(B) },
      { t: iso(0.1 * H), by: "x", stream: "api.v2.tests", kind: "open", text: "the v2 tests" });
    // the road (--under): parent, then api.v2 under it, then api
    expect((await app(["road", K, "--all"])).stdout).toMatch(/parent[\s\S]*api\.v2[\s\S]*\n {2}\S+ +api /);
    expect(await hook(B)).toContain("Your open streams:\n  · api.v2.tests: the v2 tests\n");
    expect(await hook(A)).toContain("Your open streams:\n  none\n");
  });

  test("a leg line with no id or a number id, beside a loose stream, does not cost the doer its hook", async () => {
    buildWorld(); reset(); record(A, "doer");
    put(leg("cur", "next", 0.6 * H), { ...leg("cur", "now", 0.5 * H), by: by(A), text: "build the cache" },
      { t: iso(0.45 * H), by: "x", kind: "leg", state: "now", text: "no id" }, { t: iso(0.45 * H), by: "x", kind: "leg", leg: 7, state: "now", text: "number id" },
      { t: iso(0.3 * H), by: "x", stream: "loose", kind: "open", text: "no leg of its name" },
      { t: iso(0.2 * H), by: by(A), stream: "cur.1", kind: "open", text: "cache slice", leg: "cur" },
      note("cur", 0.1 * H, "human: (12-01 03:50, to the doer) 'keep it small'"));
    const out = await hook(A);
    expect(out).toContain("Your leg: cur (now): build the cache\n");
    expect(out).toContain("human: (12-01 03:50, to the doer) 'keep it small'");
    expect(out).toContain("Your open streams:\n  · cur.1: cache slice\n");
    expect(out).not.toContain("loose");
  });

  test("a step whose text is an object reads as JSON in the hook, even one with its own toString", async () => {
    buildWorld(); reset(); record(A, "doer");
    put(leg("cur", "next", 0.6 * H), { ...leg("cur", "now", 0.5 * H), by: by(A) },
      { t: iso(0.3 * H), by: by(A), stream: "cur.1", kind: "open", text: "deploy", leg: "cur" }, { t: iso(0.2 * H), by: "x", stream: "cur.1", kind: "step", text: { status: "deployed" } },
      { t: iso(0.3 * H), by: by(A), stream: "cur.2", kind: "open", text: "odd", leg: "cur" }, { t: iso(0.2 * H), by: "x", stream: "cur.2", kind: "step", text: { toString: "old" } });
    const out = await hook(A);
    expect(out).toContain('  · cur.1: {"status":"deployed"}\n');
    expect(out).toContain('  · cur.2: {"toString":"old"}\n');
    expect(out).not.toContain("[object Object]");
  });

  test("a leg record with no state between a cut and the leg's next use keeps the old life old, in both cores", async () => {
    buildWorld(); reset();
    put(leg("a", "now", 5 * H), leg("a", "cut", 4 * H), { t: iso(3.5 * H), by: "x", kind: "leg", leg: "a" }, note("a", 3 * H, "how: old procedure"),
      leg("a", "next", 2 * H), note("a", H, "how: new procedure"));
    const out = await both();
    expect(out).not.toContain("old procedure");
    expect(out).toContain("new procedure");
  });
});

describe("codex round 4 (memory-build)", () => {
  const A = "12121212-0000-4000-8000-00000000me08", B = "34343434-0000-4000-8000-00000000me09";
  const record = (id: string): void => {
    const dir = join(ROOT, "home", ".paseo", "agents", "d1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id + ".json"), JSON.stringify({ id, labels: { project: "gamma", mission: "solo", role: "doer" } }));
  };
  const hook = (id: string): Promise<string> => sessionStartHook(worldConfig(), id, async (argv: string[]) => runCli(argv, { cfg: worldConfig(), agentId: id, now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }));
  const by = (id: string): string => `paseo-${id.slice(0, 7)}`;
  const base = (): void => {
    buildWorld(); reset(); record(A); record(B);
    put(leg("cur", "next", 0.6 * H), { ...leg("cur", "now", 0.5 * H), by: by(A), text: "build the cache" },
      { t: iso(0.4 * H), by: by(A), stream: "cur.1", kind: "open", text: "cache slice", leg: "cur" },
      note("cur", 0.35 * H, "human: (12-01 03:40, to the doer) 'keep it small'"));
  };
  const intact = (out: string): void => {
    expect(out).toContain("Your leg: cur (now): build the cache\n");
    expect(out).toContain("keep it small");
    expect(out).toContain("  · cur.1: cache slice\n");
  };

  test("a leg row with no state, then a now again by another writer: the doer keeps its leg and its streams", async () => {
    base();
    put({ t: iso(0.3 * H), by: "x", kind: "leg", leg: "cur" });
    intact(await hook(A));
    put({ ...leg("cur", "now", 0.2 * H), by: by(B), text: "build the cache" });
    intact(await hook(A));
    expect(await hook(B)).toContain(`No leg of ${K} is yours now`);
  });

  test("a step with a number stream, or a number check on a closed stream, leaves the doer's work and memory", async () => {
    base();
    put({ t: iso(0.3 * H), by: by(A), stream: "7", kind: "open", text: "named seven", leg: "cur" }, { t: iso(0.25 * H), by: "x", stream: 7, kind: "step", text: "number" },
      { t: iso(0.3 * H), by: "x", stream: "old.1", kind: "open", text: "old", check: 7 }, { t: iso(0.25 * H), by: "x", stream: "old.1", kind: "close", text: "done" });
    const out = await hook(A);
    intact(out);
    expect(out).toContain("  · 7: named seven\n");
  });

  test("a leg name that is no leg name (bad[) beside a loose stream does not cost the doer its hook", async () => {
    base();
    put(leg("bad[", "next", 0.3 * H), { t: iso(0.25 * H), by: "x", stream: "loose", kind: "open", text: "no leg" });
    const out = await hook(A);
    intact(out);
    expect(out).not.toContain("loose");
  });
});

describe("codex round 2 (memory-build)", () => {
  const both = async (): Promise<string> => { const r = await app(["road", K, "--memory"]), c = await core(["road", K, "--memory"]); expect(c.stdout).toBe(r.stdout); return r.stdout; };
  test("a leg line with no leg id, or a leg id that is no string, is no leg of the memory in either core", async () => {
    buildWorld(); reset();
    put({ t: iso(5 * H), by: "x", kind: "leg", state: "now", text: "no id" }, note("null", 4 * H, "found: leg null"), note("undefined", 4 * H, "found: leg undefined"),
      leg("7", "now", 3 * H), { t: iso(2 * H), by: "x", kind: "leg", leg: 7, state: "cut", text: "number" }, note("7", H, "found: on the string 7"));
    const out = await both();
    expect(out).not.toContain("leg null");
    expect(out).not.toContain("leg undefined");
    expect(out).toContain("found: on the string 7");
  });
  test("a note written while its leg is cut is of the old life", async () => {
    buildWorld(); reset();
    put(leg("a", "now", 5 * H), leg("a", "cut", 4 * H), note("a", 3 * H, "how: old procedure"), leg("a", "next", 2 * H), note("a", H, "how: new procedure"));
    const out = await both();
    expect(out).not.toContain("old procedure");
    expect(out).toContain("new procedure");
  });
});

describe("codex round 1 (memory-build)", () => {
  const both = async (): Promise<string> => { const r = await app(["road", K, "--memory"]), c = await core(["road", K, "--memory"]); expect(c.stdout).toBe(r.stdout); return r.stdout; };
  test("a replace hides exactly one earlier word: two of that minute, or a date in passing, hide none; a chain hides each in turn", async () => {
    buildWorld(); reset();
    put(leg("a", "now", 10 * D), note("a", 5 * D, "human: (11-20 12:00) keep the tests"), note("a", 5 * D, "human: (11-20 12:00) ship today"),
      note("a", 4 * D, "human: (11-21 09:00) about the checklist (11-20 12:00) as before"),
      note("a", 3 * D, "human: (replaces 11-20 12:00) ship tomorrow"));
    let out = await both();
    for (const s of ["keep the tests", "ship today", "about the checklist", "ship tomorrow"]) expect(out).toContain(s);
    reset();
    put(leg("a", "now", 10 * D), note("a", 5 * D, "human: (11-20 12:00, to the doer) one doer"), note("a", 4 * D, "human: (replaces 11-20 12:00) two doers"),
      note("a", 3 * D, `human: (replaces ${stamp(4 * D)}) three doers`));
    out = await both();
    expect(out).not.toContain("one doer");
    expect(out).not.toContain("two doers");
    expect(out).toContain("three doers");
  });
  test("a leg used again after a cut: the findings of its earlier life are not fresh", async () => {
    buildWorld(); reset();
    put(leg("a", "now", 5 * H), note("a", 4 * H, "found: old life"), leg("a", "cut", 3 * H), leg("a", "next", 2 * H), note("a", H, "how: new life"),
      leg("b", "now", 5 * H), note("b", 4 * H, "found: b before done"), leg("b", "done", 3 * H), leg("b", "now", 2 * H));
    const out = await both();
    expect(out).not.toContain("old life");
    expect(out).toContain("how: new life");
    // done, then now again with no cut: the same life
    expect(out).toContain("found: b before done");
  });
  test("a note with no leg, or a leg that is no text, reads the same in both cores; it is never fresh", async () => {
    buildWorld(); reset();
    put(leg("null", "now", 5 * H), { t: iso(4 * H), by: "x", kind: "note", text: "human: no leg here" }, { t: iso(3 * H), by: "x", kind: "note", leg: null, text: "found: orphan" },
      { t: iso(2 * H), by: "x", kind: "note", leg: 7, text: "decided: odd leg" }, { t: iso(H), by: "x", kind: "note", leg: "null", text: 5 });
    const out = await both();
    expect(out).toContain("human: no leg here");
    expect(out).toContain("decided: odd leg");
    expect(out).not.toContain("orphan");
  });
  test("the budget counts the block as it prints: no fold while it fits, never over 16,000 signs, --all shows every note", async () => {
    buildWorld(); reset();
    put(leg("a", "now", 40 * D));
    for (let i = 0; i < 72; i++) put(note("a", (30 - i / 10) * D, `decided: ${String(i).padStart(3, "0")} ${"x".repeat(180)}`));
    let out = await both();
    expect(Array.from(out).length).toBeLessThanOrEqual(16_000);
    expect(out).not.toContain("fold here");
    for (let i = 72; i < 160; i++) put(note(`leg-${i % 4}-xxxxxxxxx`, (20 - i / 10) * D, `decided: ${String(i).padStart(3, "0")} ${"y".repeat(180)}`));
    for (let i = 0; i < 40; i++) put(note("a", (0.5 - i / 100) * D, `found: ${"z".repeat(190)}`));
    out = await both();
    expect(Array.from(out).length).toBeLessThanOrEqual(16_000);
    expect(out).toContain(`older decided: notes fold here: mission road ${K} --memory --all\n`);
    const every = await app(["road", K, "--memory", "--all"]);
    expect((await core(["road", K, "--memory", "--all"])).stdout).toBe(every.stdout);
    expect(every.stdout).toContain("decided: 000 ");
    expect(every.stdout).not.toContain("fold here");
  });
});

/** mission road gamma/solo of the fixture (both cores) */
const PLAIN_ROAD = "gamma/solo · road · 12-01 04:00 UTC\n███░  3 of 4 legs done · 0 proven by a run · now: cur\n\n  ▶  cur    cur                                                    ◀ now\n  ✔? old    old\n  ✔? d2     d2\n  ✔? d2h    d2h\n  ◎  end    Done when, in docs/missions/solo.md\n  ✔ = a run passed · ✔? = done, no run proves it · ✔☺ = the human's word\n";
