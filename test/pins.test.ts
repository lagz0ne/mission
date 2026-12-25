// Pins (the human, 12-25): one line over the message box of a chat, its card, taken off by the human or an agent. On a
// scratch ledger only.
import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { compactScript, sessionStartHook, stopHook, turnFacts } from "../server/core/hooks.ts";
import { flock } from "../server/core/lock.ts";
import { cardPath, pinsOf, standing } from "../shared/pins.ts";
import { fakePort, loadState } from "./fake-paseo.ts";
import type { Ran } from "./golden-run.ts";
import { runApp } from "./tinker/run-app.ts";
import { NOW, STATE, worldConfig } from "./world.ts";

const key = "gamma/bgm", LEAD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", DOER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", BOSS = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MIN = 60_000, DAY = 24 * 60 * MIN;
let root: string, cwd: string, file: string, env: Record<string, string>;
const lines = (f = file): Record<string, unknown>[] => readFileSync(f, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
const pinned = (f = file): Record<string, unknown>[] => lines(f).filter((l) => l.kind === "pin" || l.kind === "unpin");
/** The file of a card, and its text there. */
const cardOf = (pin: string, card: string): string => `${pin}-${createHash("sha256").update(card).digest("hex").slice(0, 12)}.md`;
const kept = (name: unknown, f = file): string => readFileSync(join(f.replace(/\.jsonl$/, ".pins"), String(name)), "utf8");
const write = (...more: Record<string, unknown>[]): void => { for (const l of more) appendFileSync(file, JSON.stringify({ t: "2026-11-01T03:00:00Z", by: "human", ...l }) + "\n"); };
const agent = (id: string, role: string, mission = "bgm"): void => writeFileSync(join(root, ".paseo", "agents", "d1", id + ".json"),
  JSON.stringify({ id, labels: { project: "gamma", mission, role }, archivedAt: null, metadata: { mission: { key: `gamma/${mission}`, project: "gamma", slug: mission, role } } }));
const run = (argv: string[], agentId = LEAD, at = 0): Promise<Ran> => runApp({ argv, ...(agentId === "" ? {} : { agent: agentId }), cwd, env }, NOW + at);
const human = (argv: string[], at = 0): Promise<Ran> => run(argv, "", at);
const says = async (r: Promise<Ran>, line: string): Promise<void> => { expect(await r).toEqual({ code: 1, stdout: "", stderr: `mission: ${line}\n` }); };
const ok = async (r: Promise<Ran>, out: string): Promise<void> => { expect(await r).toEqual({ code: 0, stdout: out + "\n", stderr: "" }); };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pins-"));
  cwd = join(root, "proj", "gamma");
  file = join(root, "ledgers", key + ".jsonl");
  env = { HOME: root, MISSION_CONFIG: join(root, "config.json") };
  for (const d of [cwd, dirname(file), join(root, ".paseo", "agents", "d1"), dirname(STATE)]) mkdirSync(d, { recursive: true });
  writeFileSync(env.MISSION_CONFIG!, JSON.stringify({ projects: { gamma: cwd }, ledgerDir: join(root, "ledgers") }));
  writeFileSync(STATE, JSON.stringify({ agents: [], schedules: [], workspaces: [] }));
  agent(LEAD, "lead"); agent(DOER, "doer"); agent(BOSS, "lead", "reporter");
  write({ kind: "leg", leg: "build", state: "now", text: "build" }, { kind: "leg", leg: "color", state: "ask", text: "which color" });
});

describe("pin and unpin", () => {
  test("a pin, its card, a change that keeps the card, and an unpin: append only lines", async () => {
    writeFileSync(join(cwd, "card.md"), "# Which color?\n");
    await ok(run(["pin", key, "color", "Which color: red or blue?", "--card", "card.md"]), `pin ${key}: color, 1 of 5 stand`);
    await ok(run(["pin", key, "color", "Which color: red, blue or green?"], LEAD, MIN), `pin ${key}: color changed, 1 of 5 stand`);
    await ok(run(["pin", key, "rule", "No deploy on Friday"], LEAD, 2 * MIN), `pin ${key}: rule (no card), 2 of 5 stand`);
    expect(pinned()).toEqual([
      { t: "2026-12-01T04:00:00Z", by: "paseo-bbbbbbb", kind: "pin", pin: "color", text: "Which color: red or blue?", card: cardOf("color", "# Which color?\n") },
      { t: "2026-12-01T04:01:00Z", by: "paseo-bbbbbbb", kind: "pin", pin: "color", text: "Which color: red, blue or green?" },
      { t: "2026-12-01T04:02:00Z", by: "paseo-bbbbbbb", kind: "pin", pin: "rule", text: "No deploy on Friday" },
    ]);
    expect(standing(pinsOf(lines())).map((p) => [p.pin, p.text, p.card])).toEqual([["rule", "No deploy on Friday", ""], ["color", "Which color: red, blue or green?", cardOf("color", "# Which color?\n")]]);
    expect(kept(pinned()[0]?.card)).toBe("# Which color?\n");
    await ok(run(["unpin", key, "color"], LEAD, 3 * MIN), `unpin ${key}: color`);
    expect(pinned().at(-1)).toEqual({ t: "2026-12-01T04:03:00Z", by: "paseo-bbbbbbb", kind: "unpin", pin: "color", who: "agent" });
    await says(run(["unpin", key, "color"]), "the pin color is off already, since 12-01 04:03 UTC");
    await says(run(["unpin", key, "other"]), `no pin other on ${key}`);
    // a pin that was off starts new: its old card is gone
    await ok(run(["pin", key, "color", "Which color?"], LEAD, 4 * MIN), `pin ${key}: color (no card), 2 of 5 stand`);
  });

  test("a card file goes when no pin names it: at once for an older card, 3 days after its pin went off", async () => {
    const folder = file.replace(/\.jsonl$/, ".pins"), there = () => readdirSync(folder).sort();
    await run(["pin", key, "a", "one", "--card-text", "first"]);
    await run(["pin", key, "b", "two", "--card-text", "of b"]);
    writeFileSync(join(folder, "notes.md"), "a person's own");
    await run(["pin", key, "a", "one", "--card-text", "second"], LEAD, MIN);
    expect(there()).toEqual([cardOf("a", "second"), cardOf("b", "of b"), "notes.md"]);
    await human(["unpin", key, "a"], 2 * MIN);
    await run(["pin", key, "c", "three"], LEAD, 3 * DAY);
    expect(there()).toHaveLength(3);
    await run(["unpin", key, "c"], LEAD, 3 * DAY + 3 * MIN);
    expect(there()).toEqual([cardOf("b", "of b"), "notes.md"]);
  });

  test("the tidy does not follow a folder of cards that is a link: the files there stay", async () => {
    const folder = file.replace(/\.jsonl$/, ".pins"), other = join(root, "other");
    mkdirSync(other);
    writeFileSync(join(other, cardOf("z", "theirs")), "theirs");
    symlinkSync(other, folder);
    await run(["pin", key, "a", "one"]);
    await run(["unpin", key, "a"], LEAD, MIN);
    expect(readdirSync(other)).toEqual([cardOf("z", "theirs")]);
  });

  test("a card is a file beside the ledger, written before its line; a changed card is a new file, and one that is gone says so", async () => {
    const folder = file.replace(/\.jsonl$/, ".pins");
    await run(["pin", key, "a", "one", "--card-text", "first"]);
    await run(["pin", key, "a", "one", "--card-text", "second"], LEAD, MIN);
    expect(pinned().map((l) => l.card)).toEqual([cardOf("a", "first"), cardOf("a", "second")]);
    expect(kept(pinned()[1]?.card)).toBe("second");
    expect(readdirSync(folder)).toEqual([cardOf("a", "second")]);
    // refused: no line, and no file that no line names
    await run(["pin", key, "a", "one", "--card-text", "third", "--leg", "gone"]);
    expect(readdirSync(folder)).toHaveLength(1);
    rmSync(join(folder, cardOf("a", "second")));
    expect((await run(["pin", key])).stdout).toContain("  a · 12-01 04:01 by paseo-bbbbbbb · its card is gone\n    one\n");
    // the folder cannot be made: nothing is pinned
    rmSync(folder, { recursive: true });
    writeFileSync(folder, "in the way");
    await says(run(["pin", key, "b", "two", "--card-text", "x"]), "the card cannot be kept beside the ledger. Nothing is pinned");
    expect(pinned()).toHaveLength(2);
  });

  test("a line can name no file outside the folder of the cards", () => {
    expect(cardPath("/l/p/one.jsonl", "a-0123456789ab.md")).toBe("/l/p/one.pins/a-0123456789ab.md");
    for (const bad of ["", "../two.jsonl", "a/../../x-0123456789ab.md", "/etc/passwd", "a-0123456789ab.md/..", "a-0123456789ab.md\n", "a-0123456789ab"]) expect(cardPath("/l/p/one.jsonl", bad)).toBeNull();
  });

  test("the same pin again writes no line", async () => {
    await run(["pin", key, "a", "one", "--card-text", "x"]);
    await ok(run(["pin", key, "a", "one"]), `pin ${key}: a stands as it is`);
    expect(pinned()).toHaveLength(1);
  });

  test("the line: 120 signs, one line, not empty; the name; no wrong words", async () => {
    await ok(run(["pin", key, "a", "é".repeat(120)]), `pin ${key}: a (no card), 1 of 5 stand`);
    await says(run(["pin", key, "a", "é".repeat(121)]), "the line of a pin is at most 120 signs (this one: 121): put the rest in its card (--card <file>|-)");
    await says(run(["pin", key, "a", "one\ntwo"]), "a pin is one line: put the rest in its card (--card <file>|-)");
    for (const argv of [["a"], ["a", " "], ["a", "--card", "card.md"]]) expect((await run(["pin", key, ...argv])).stderr).toStartWith("mission: give the one line of the pin. usage: mission pin");
    for (const bad of ["a\tb", "a\x1b[31mred", "a\u{202e}b", "a\u{2066}b", "a\x7f"]) await says(run(["pin", key, "a", bad]), "the line of a pin holds a sign that does not show (a control sign, or one that turns the text): take it out");
    await says(run(["pin", key, "Bad Name", "x"]), "bad pin name (use a-z 0-9 . _ -, at most 24 signs)");
    await says(run(["pin", key, "a", "x", "--color", "red"]), "unknown: --color");
    await says(run(["pin", "gamma/none", "a", "x"], ""), "no ledger for gamma/none");
    expect(existsSync(join(root, "ledgers", "gamma", "none.jsonl"))).toBe(false);
    expect(pinned()).toHaveLength(1);
  });

  test("the card: 32 KB, text, not empty, a file that is there", async () => {
    writeFileSync(join(cwd, "big.md"), "é".repeat(16 * 1024) + "!");
    writeFileSync(join(cwd, "full.md"), "é".repeat(16 * 1024));
    writeFileSync(join(cwd, "none.md"), "\n");
    writeFileSync(join(cwd, "bin.md"), "a\0b");
    await says(run(["pin", key, "a", "x", "--card", "big.md"]), "the card is 32769 bytes: at most 32768 (32 KB)");
    await says(run(["pin", key, "a", "x", "--card-text", "é".repeat(16 * 1024) + "!"]), "the card is 32769 bytes: at most 32768 (32 KB)");
    await says(run(["pin", key, "a", "x", "--card", "none.md"]), "the card is empty. Leave --card out to keep the old card; unpin the pin to drop it");
    await says(run(["pin", key, "a", "x", "--card", "bin.md"]), "the card is no text");
    await says(run(["pin", key, "a", "x", "--card", "gone.md"]), "the card cannot be read: gone.md");
    // only a file, and no more of it than a card may hold: a device or a pipe would not end
    for (const odd of ["/dev/zero", cwd]) await says(run(["pin", key, "a", "x", "--card", odd]), `the card cannot be read: ${odd}`);
    spawnSync("mkfifo", [join(cwd, "fifo")]);
    await says(run(["pin", key, "a", "x", "--card", "fifo"]), "the card cannot be read: fifo");
    await says(run(["pin", key, "a", "x", "--card"]), "give a file, or - for the input, after --card");
    expect(pinned()).toEqual([]);
    await ok(run(["pin", key, "a", "x", "--card", "full.md"]), `pin ${key}: a, 1 of 5 stand`);
  });

  test("the card from the input, by the program itself", () => {
    const at = { ...process.env, ...env, MISSION_HUMAN: "1", MISSION_TELEMETRY: "off", PASEO_AGENT_ID: "" };
    const r = spawnSync(process.execPath, [join(import.meta.dir, "..", "cmds", "mission.ts"), "pin", key, "a", "from the input", "--card", "-"], { cwd, env: at, input: "**a card** é\n", encoding: "utf8" });
    expect([r.status, r.stderr, r.stdout]).toEqual([0, "", `pin ${key}: a, 1 of 5 stand\n`]);
    expect(pinned()[0]).toMatchObject({ by: "human", kind: "pin", pin: "a", card: cardOf("a", "**a card** é\n") });
    expect(kept(pinned()[0]?.card)).toBe("**a card** é\n");
    // the input has no size: it is read to one byte over the limit, no more
    const big = spawnSync("sh", ["-c", 'yes | "$0" "$@"', process.execPath, join(import.meta.dir, "..", "cmds", "mission.ts"), "pin", key, "b", "x", "--card", "-"], { cwd, env: at, encoding: "utf8", timeout: 30_000 });
    expect([big.status, big.stderr]).toEqual([1, "mission: the card is over 32768 bytes (32 KB)\n"]);
  });

  test("the 6th pin is refused with the names of the five; a change of one of them is not", async () => {
    for (const p of ["a", "b", "c", "d", "e"]) await run(["pin", key, p, "line " + p]);
    await says(run(["pin", key, "f", "line f"]), `5 pins stand: e, d, c, b, a. Take one off first: mission unpin ${key} <pin>`);
    await ok(run(["pin", key, "a", "new"]), `pin ${key}: a changed (no card), 5 of 5 stand`);
    await run(["unpin", key, "b"]);
    await ok(run(["pin", key, "f", "line f"]), `pin ${key}: f (no card), 5 of 5 stand`);
  });

  test("the human took it off: the same line is refused for the agent, a changed one is taken; the human may pin it", async () => {
    await run(["pin", key, "color", "Which color?"]);
    await ok(human(["unpin", key, "color"], MIN), `unpin ${key}: color`);
    expect(pinned().at(-1)).toMatchObject({ by: "human", kind: "unpin", pin: "color", who: "human" });
    const no = "The human took this off at 12-01 04:01 UTC. Pin it again only with a new fact.";
    await says(run(["pin", key, "color", "Which  color? ", "--card-text", "new"]), no);
    // the same words under another name, or with other signs and letters
    await says(run(["pin", key, "paint", "Which color?"]), no);
    await says(run(["pin", key, "color", "which color!!"]), no);
    await ok(run(["pin", key, "color", "Which color? Red is sold out"], LEAD, 2 * MIN), `pin ${key}: color (no card), 1 of 5 stand\nThe human took the last one off at 12-01 04:01 UTC.`);
    // back to the old line: still what the human took off
    await says(run(["pin", key, "color", "Which color?"], LEAD, 3 * MIN), no);
    await ok(human(["pin", key, "color", "Which color?"], 4 * MIN), `pin ${key}: color changed (no card), 1 of 5 stand`);
    // the human wants it again: the agent may give it a card, and pin it again after its own unpin
    await ok(run(["pin", key, "color", "Which color?", "--card-text", "new"], LEAD, 5 * MIN), `pin ${key}: color changed, 1 of 5 stand`);
    await run(["unpin", key, "color"], LEAD, 6 * MIN);
    await ok(run(["pin", key, "color", "Which color?"], LEAD, 7 * MIN), `pin ${key}: color (no card), 1 of 5 stand`);
  });

  test("a pin may have the name of a word that JavaScript knows", async () => {
    await ok(run(["pin", key, "constructor", "Who builds it?"]), `pin ${key}: constructor (no card), 1 of 5 stand`);
  });

  test("a pin with a leg ends when the leg leaves ask, with no line of its own", async () => {
    await says(run(["pin", key, "a", "x", "--leg", "gone"]), "no leg gone on the road");
    await run(["pin", key, "color", "Which color?", "--leg", "color"]);
    await run(["pin", key, "rule", "No deploy on Friday"]);
    const all = pinned().length;
    await run(["leg", key, "color", "next", "blue, the human said"], LEAD, MIN);
    expect(pinned()).toHaveLength(all);
    expect(standing(pinsOf(lines())).map((p) => p.pin)).toEqual(["rule"]);
    await run(["leg", key, "color", "cut"], LEAD, 2 * MIN);
    await says(run(["pin", key, "color", "Which color?", "--leg", "color"]), "leg color is cut: a pin on it would end at once");
    // pinned just before the leg is asked: next does not end it, the answer does
    await run(["leg", key, "size", "next", "size"]);
    await run(["pin", key, "size", "Which size?", "--leg", "size"]);
    expect(standing(pinsOf(lines())).map((p) => p.pin)).toEqual(["size", "rule"]);
    await run(["leg", key, "size", "ask", "Which size?"]);
    expect(standing(pinsOf(lines())).map((p) => p.pin)).toEqual(["size", "rule"]);
    await run(["leg", key, "size", "done", "big"], LEAD, 3 * MIN);
    expect(pinsOf(lines()).pins.find((p) => p.pin === "size")?.off).toEqual({ how: "leg", by: "paseo-bbbbbbb", at: "2026-12-01T04:03:00Z", state: "done" });
  });

  test("the list: what stands, and for 3 days what went off, by whom and when", async () => {
    await ok(run(["pin", key]), `Pins of ${key}: none.`);
    await run(["pin", key, "old", "an old one"], LEAD, -4 * DAY);
    await human(["unpin", key, "old"], -4 * DAY + MIN);
    await run(["pin", key, "color", "Which color?", "--leg", "color", "--card-text", "card"]);
    await run(["pin", key, "x", "line x"], LEAD, MIN); await run(["pin", key, "y", "line y"], LEAD, MIN); await run(["pin", key, "rule", "No deploy on Friday"], LEAD, MIN);
    await human(["unpin", key, "x"], 2 * MIN); await run(["unpin", key, "y"], LEAD, 3 * MIN);
    await ok(run(["pin", key], "", 4 * MIN), `Pins of ${key}: 2 of 5 stand over the message box, the newest first.
  rule · 12-01 04:01 by paseo-bbbbbbb
    No deploy on Friday
  color · 12-01 04:00 by paseo-bbbbbbb · leg color · has a card
    Which color?
Off in the last 3 days:
  y · 12-01 04:03 an agent took it off (paseo-bbbbbbb)
    line y
  x · 12-01 04:02 the human took it off
    line x`);
    await run(["leg", key, "color", "done", "blue"], LEAD, 5 * MIN);
    expect((await run(["pin", key], LEAD, 6 * MIN)).stdout).toContain("  color · 12-01 04:05 ended: the leg color is done\n    Which color?");
  });

  test("the list names at most 5 pins that went off, the newest first", async () => {
    for (const [i, p] of ["a", "b", "c", "d", "e", "f"].entries()) { await run(["pin", key, p, "line " + p], LEAD, i * MIN); await run(["unpin", key, p], LEAD, i * MIN); }
    expect((await run(["pin", key], LEAD, DAY)).stdout.match(/line ./g)).toEqual(["line f", "line e", "line d", "line c", "line b"]);
  });

  test("who may: the lead and the human; a doer and an agent of another mission may not, but all read", async () => {
    await says(run(["pin", key, "a", "x"], DOER), `a doer cannot pin a line in the chat of ${key}. Put it in your report to the lead.`);
    expect((await run(["pin", key, "a", "x"], BOSS)).code).toBe(1);
    await run(["pin", key, "a", "x"]);
    await says(run(["unpin", key, "a"], DOER), `a doer cannot take a pin off the chat of ${key}. Put it in your report to the lead.`);
    expect(pinned()).toHaveLength(1);
    expect((await run(["pin", key], DOER)).stdout).toContain("1 of 5 stand");
  });

  test("the Project chat has pins too, before it has a ledger", async () => {
    await ok(run(["pin", "gamma/reporter", "week", "Ship before Friday"], BOSS), "pin gamma/reporter: week (no card), 1 of 5 stand");
    expect(pinned(join(root, "ledgers", "gamma", "reporter.jsonl"))).toHaveLength(1);
  });
});

describe("two at once", () => {
  /** Runs a command while another one holds the lock, and lets that one write its line first. */
  const after = async (other: Record<string, unknown>[], argv: string[], id = LEAD): Promise<Ran> => {
    const free = await flock(file + ".road.lock", 0, () => { throw new Error("busy"); }), going = run(argv, id);
    await Promise.race([going, Bun.sleep(400)]);
    write(...other);
    await free();
    return going;
  };
  const four = ["a", "b", "c", "d"].map((pin) => ({ kind: "pin", pin, text: pin }));

  test("two agents pin at the same time: the second sees the first", async () => {
    write(...four);
    const r = await after([{ kind: "pin", pin: "e", text: "e" }], ["pin", key, "f", "f"]);
    expect(r.stderr).toStartWith("mission: 5 pins stand: e, d, c, b, a.");
    const both = await Promise.all([run(["pin", key, "a", "one"]), run(["pin", key, "b", "two"])]);
    expect(both.map((x) => x.code)).toEqual([0, 0]);
    expect(standing(pinsOf(lines())).map((p) => [p.pin, p.text]).sort()).toEqual([["a", "one"], ["b", "two"], ["c", "c"], ["d", "d"], ["e", "e"]]);
  });

  test("the human unpins while the agent changes it: the same line is refused, a new fact is a new pin", async () => {
    write({ kind: "pin", pin: "a", text: "old", card: "a-0123456789ab.md" });
    const off = { kind: "unpin", pin: "a", who: "human" };
    expect((await after([off], ["pin", key, "a", "old", "--card-text", "new card"])).stderr).toStartWith("mission: The human took this off at");
    expect((await after([], ["pin", key, "a", "a new fact"])).stdout).toBe(`pin ${key}: a (no card), 1 of 5 stand\nThe human took the last one off at 11-01 03:00 UTC.\n`);
  });
});

test("old readers pass over the lines: road, board, card, leg show, ledger, rules and the plugin's core", async () => {
  const plugin = (argv: string[]) => runCli(argv, { cwd, agentId: LEAD, cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  const reads = [["road", key], ["road", key, "--memory"], ["board", "gamma"], ["card", key, "color"], ["leg", "show", key, "color"], ["ledger", key, "--all"], ["rules", key]];
  const all = async () => [...await Promise.all(reads.map((r) => run(r))), ...await Promise.all(reads.filter((r) => r[1] !== "show").map(plugin))].map(({ code, stdout, stderr }) => [code, stdout, stderr]);
  // an open ask with a note, and a lead, so the board draws both
  const st = loadState(STATE), at = "2026-11-30T04:00:00.000Z";
  writeFileSync(STATE, JSON.stringify({ ...st, agents: [{ id: LEAD, title: "m: gamma/bgm", status: "idle", labels: { project: "gamma", mission: "bgm", role: "lead" }, archivedAt: null, cwd, createdAt: at, updatedAt: at }] }));
  write({ kind: "note", leg: "color", by: "paseo-bbbbbbb", t: "2026-12-01T04:00:00Z", text: "red is sold out" });
  // the human answered it on the board: it prints the lead's line after the answer
  writeFileSync(join(root, "ledgers", "gamma", "reporter.jsonl"), JSON.stringify({ t: "2026-12-01T03:30:00Z", by: "human", stream: "ask.bgm.color", kind: "close", text: "blue" }) + "\n");
  const before = await all();
  expect(before[2]?.[1]).toContain("red is sold out");
  await run(["pin", key, "color", "Which color?", "--leg", "color", "--card-text", "card"]);
  expect(pinned()[0]).toEqual({ t: "2026-12-01T04:00:00Z", by: "paseo-bbbbbbb", kind: "pin", pin: "color", text: "Which color?", ask: "color", card: cardOf("color", "card") });
  await human(["unpin", key, "color"]);
  await run(["pin", key, "b", "a fact"]);
  expect(pinned()).toHaveLength(3);
  expect(await all()).toEqual(before);
  const news = (await run(["news", "gamma", "--since", "2026-11-01T00:00:00Z"], LEAD, 5 * MIN)).stdout;
  expect(news).toContain("  04:00 pin color: Which color?\n  04:00 unpin color: \n  04:00 pin b: a fact\n");
  await expect(runCli(["news", "gamma", "--since", "2026-11-01T00:00:00Z"], { cwd, agentId: LEAD, cfg: worldConfig(env), now: () => NOW + 5 * MIN, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) }).then((r) => r.stdout)).resolves.toBe(news);
});

test("the start texts list the pins that stand, and the rules say to pin a thing once", async () => {
  const wake = (id: string) => sessionStartHook(worldConfig(env), id, async (argv) => { const r = await run(argv, id); return { code: r.code, stdout: r.stdout }; });
  const none = await wake(LEAD);
  expect(none).toContain('Ask once: put the question with its card on a pin. Do not say it again in a report. The pin goes when the leg is decided.\n  mission pin gamma/bgm <pin> "<one line>" --card <file> --leg <ask leg>\n');
  expect(none).toContain("Pin a standing fact the human must know, such as a server that is down. Unpin it when it is over: mission unpin gamma/bgm <pin>. What the human took off stays off: do not say it in words instead.\n");
  expect(none).not.toContain("Pins of");
  await run(["pin", key, "rule", "No deploy on Friday"]);
  await run(["pin", "gamma/reporter", "week", "Ship before Friday"], BOSS);
  const list = (await run(["pin", key])).stdout;
  const woke = await wake(LEAD);
  expect(woke).toContain(`\n\n${list}\n`);
  expect(woke.replace(`${list}\n`, "")).toBe(none);
  expect(await wake(BOSS)).toContain("Pins of gamma/reporter: 1 of 5 stand over the message box.\n  week");
  // the script of a lead in a private home says the same: it knows each command it runs
  expect(compactScript()).toContain('"pin":20');
  // a new lead of a parked mission
  mkdirSync(join(cwd, "docs", "handoff"), { recursive: true });
  writeFileSync(join(cwd, "docs", "handoff", "bgm.md"), "# bgm\n");
  const st = loadState(STATE);
  writeFileSync(STATE, JSON.stringify({ ...st, calls: [] }));
  expect(await run(["start", key], "")).toMatchObject({ code: 0 });
  expect(loadState(STATE).calls.findLast((c) => c.op === "run")?.prompt).toContain(`${list}Your first report to the human starts with: mission road ${key}.\n`);
});

test("an end line that names the pin of a question ends the turn, as one with the question does", async () => {
  await run(["leg", key, "build", "done", "built"]);
  const stop = (last: string) => stopHook(worldConfig(env), LEAD, JSON.stringify({ last_assistant_message: last }), () => NOW), road = "gamma/bgm · road · 12-01 04:00 UTC\n";
  expect(turnFacts(`${road}WAITING: human - the pin color, my pick: blue`, key)).toEqual({ end: "human", road: true, board: false });
  expect(stop(`${road}WAITING: human - the pin color, my pick: blue`)).toBe("");
  // the ask leg is still named to a lead that forgets it: the pin takes no reminder away
  expect(stop(`${road}WAITING: jobs - a build`)).toContain("Legs on your road wait on the human: color.");
  // a leg that is ready holds the turn, whatever the end line names
  await run(["leg", key, "next1", "next", "the next one"]);
  expect(stop(`${road}WAITING: human - the pin color, my pick: blue`)).toContain("Go on. Ready on your road: next1.");
});

test("the road as the command prints it, by both cores, counts as shown whole; without its last line it does not", async () => {
  const plugin = await runCli(["road", key], { cwd, agentId: LEAD, cfg: worldConfig(env), now: () => NOW, check: runCheckProcess, paseo: async () => fakePort(STATE, NOW) });
  for (const print of [(await run(["road", key])).stdout, (await run(["road", key, "--all"])).stdout, plugin.stdout]) {
    expect(turnFacts(`\`\`\`\n${print}\`\`\`\nWAITING: human - the pin color`, key)).toEqual({ end: "human", road: true, board: false, shown: "12-01 04:00" });
    expect(turnFacts(print.split("\n").slice(0, 3).join("\n"), key)).toEqual({ end: null, road: true, board: false });
  }
});

test("a line that is no right pin line is passed over", () => {
  const read = pinsOf([{ kind: "pin" }, { kind: "pin", pin: 3, text: "x" }, { kind: "pin", pin: "a", text: { x: 1 } }, { kind: "unpin", pin: "a" }, {}, { kind: "pin", pin: "constructor", text: "x", card: 5 }]);
  expect(read.pins.map((p) => [p.pin, p.card])).toEqual([["constructor", ""]]);
});
