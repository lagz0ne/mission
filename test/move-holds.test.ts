// Who holds back while a person's move of an agent is open (docs/research/move-account.md, section 3): the memory that both account keepers
// share, compaction, and what else is under way on a Paseo. Doer recovery and held notes are in their own files' tests.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountMemory, ASKED_MS, memoryFile, PERSON_MOVES, PERSONS, START_MS } from "../server/account-memory.ts";
import { keepCompacts } from "../server/compact.ts";
import { loadConfig } from "../server/core/config.ts";
import type { MoveIntent } from "../server/interrupt.ts";
import { moveHolds } from "../server/move-holds.ts";
import { othersMove } from "../server/move-look.ts";
import { HOLD_MS, requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";

const T0 = Date.UTC(2026, 2, 1, 12), MIN = 60_000, dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = () => { const d = mkdtempSync(join(tmpdir(), "move-holds-")); dirs.push(d); return d; };
const save = (dir: string, more: Partial<Saved> = {}, digit = "a"): Saved => {
  const checkId = digit.repeat(64), id = requestIdOf(checkId), at = new Date(T0).toISOString();
  const s: Saved = { version: 1, sequence: 1, requestId: id, checkId, mission: "journal/index", part: "lead", from: "ink", to: "sky", place: "home", server: "local", agentId: "one", born: at, gen: "1", workspace: "work", logins: ["1", "2"],
    model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 1, at, since: at, looked: at, asked: "account-" + id, ...more };
  writeFileSync(join(dir, requestFile(id)), requestText(s));
  return s;
};
const agent = (more: Partial<PortAgent> = {}): PortAgent => ({ id: "one", provider: "ink", status: "idle", labels: { role: "lead", project: "journal", mission: "index" }, metadata: {}, ...more } as PortAgent);

test("what is held, and until when", () => {
  const dir = folder(), sent = new Date(T0).toISOString(); let now = T0;
  const h = moveHolds(dir, () => now), all = () => [h.agent("home", "one"), h.lead("journal/index"), h.moving("home")];
  expect(all()).toEqual([false, false, false]);
  save(dir); expect(all()).toEqual([true, true, false]); expect([h.agent("srv", "one"), h.agent("home", "two"), h.lead("journal/other")]).toEqual([false, false, false]);
  save(dir, { state: "moving", code: "switch", sent }); expect(all()).toEqual([true, true, true]); expect(h.moving("srv")).toBe(false);
  save(dir, { state: "unknown", code: "reply_lost", sent }); expect(all()).toEqual([true, true, false]);
  // its switch may still stand in Paseo's queue
  save(dir, { state: "unknown", code: "reply_lost", sent, queued: true }); expect(all()).toEqual([true, true, true]);
  now = T0 - HOLD_MS; expect(all()).toEqual([true, true, true]);
  now = T0 + HOLD_MS; expect(all()).toEqual([false, false, false]); now = T0;
  save(dir, { state: "unknown", code: "no_tools", sent, there: true }); expect(all()).toEqual([false, false, false]);
  save(dir, { state: "moved", code: "done", sent, there: true }); expect(all()).toEqual([false, false, false]);
  save(dir, { part: "doer", agentId: "two" }); expect([h.agent("home", "two"), h.lead("journal/index")]).toEqual([true, false]);
  writeFileSync(join(dir, ".account-move-" + "b".repeat(16) + ".json"), "{"); expect(h.agent("home", "two")).toBe(true);
});

describe("both account keepers, by their one memory", () => {
  const world = () => {
    const dir = folder(), w = { now: T0, a: agent(), sent: [] as string[] }, file = memoryFile(join(dir, "memory.json"));
    const open = () => accountMemory(() => w.now, file, undefined, moveHolds(dir, () => w.now));
    const port = { agents: async () => [structuredClone(w.a)], switching: async () => false };
    return Object.assign(w, { dir, open, port, move: (m: ReturnType<typeof open>, by: "rotation" | "Codex watch", to = "sun") => m.move(by, "home", port, w.a, to, async () => { w.sent.push(to); }) });
  };
  test("leave the agent, start none on a Paseo where one is moving, and go on after it", async () => {
    const w = world(), m = w.open();
    const s = save(w.dir);
    for (const by of ["rotation", "Codex watch"] as const) { expect(m.held(by, "home", w.a).why).toBe(PERSONS); expect(await w.move(m, by)).toBe(PERSONS); expect(await m.tell(by, "home", "one", async () => { w.sent.push("word"); })).toBe(false); }
    w.a = agent({ id: "two" }); save(w.dir, { state: "moving", code: "switch", sent: s.at });
    expect(await w.move(m, "rotation")).toBe(PERSON_MOVES); expect(m.held("rotation", "home", w.a).why).toBe("");
    // a word to go on is no move
    expect(await m.tell("rotation", "home", "two", async () => { w.sent.push("word"); })).toBe(true);
    save(w.dir, { state: "refused", code: "declined", sent: s.at }); w.now += 11 * MIN;
    expect(await w.move(m, "rotation")).toBe(""); expect(w.sent).toEqual(["word", "sun"]);
  });
  test("a person's move that begins while a keeper reads goes first", async () => {
    const w = world(), m = w.open(); w.a = agent({ id: "two" });
    const agents = w.port.agents; w.port.agents = async () => { const got = await agents(); save(w.dir, { state: "moving", code: "switch", sent: new Date(T0).toISOString(), queued: true }); return got; };
    expect(await w.move(m, "rotation")).toBe(PERSON_MOVES); expect(w.sent).toEqual([]); expect(m.under("home")).toEqual([]);
  });
  test("a person's move is kept over a restart: neither moves it on or back for 6 hours, unless its turn failed there", async () => {
    const w = world(); w.a.updatedAt = new Date(T0).toISOString(); w.open().person("home", w.a, "ink", "sky"); w.a.provider = "sky";
    const m = w.open(), at = new Date(T0).toISOString().slice(0, 16) + "Z";
    for (const by of ["rotation", "Codex watch"] as const) expect(m.held(by, "home", w.a)).toEqual({ why: "a person moved it to sky at " + at + ": it stays there for 6 h", not: ["ink"] });
    Object.assign(w.a, { lastError: "You've hit your session limit", updatedAt: new Date(T0 + MIN).toISOString() });
    expect(m.held("rotation", "home", w.a)).toEqual({ why: "", not: ["ink"] }); expect(await w.move(m, "rotation", "ink")).toContain("a person took it off ink");
    w.now += ASKED_MS; w.a.lastError = ""; expect(w.open().held("rotation", "home", w.a)).toEqual({ why: "", not: [] });
  });
  test("one that did not go leaves no trace", async () => {
    const w = world(), m = w.open(); m.person("home", w.a, "ink", "sky"); expect(await w.move(m, "rotation")).toBe("its move is asked already");
    m.personStays("home", "one"); expect(await w.move(w.open(), "rotation")).toBe("");
  });
  test("its failed switch is left to the keeper of the persons' moves", async () => {
    const w = world(), m = w.open(), out: string[] = []; m.person("home", w.a, "ink", "sky");
    const port = { ...w.port, failedSwitch: async () => ({ id: "account-x", to: "sky" }), withdrawQueued: async (_: string, id: string) => { out.push(id); return true; } };
    save(w.dir, { state: "moving", code: "switch", sent: new Date(T0).toISOString() }); expect(await m.failed("home", port, w.a)).toBe(""); expect(out).toEqual([]);
  });
});

test("compaction sends nothing to it", async () => {
  const dir = folder(), sent: string[] = [], at = new Date(T0 - 50 * MIN).toISOString(), row = (id: string) => agent({ id, provider: "claude", updatedAt: at, contextTokens: 200_000 });
  const cfg = { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "none") }), cacheDir: "", compact: { claude: { fromMin: 45, toMin: 58, minTokens: 100_000 }, skipLabels: [] } } as never;
  const port = { agents: async () => [row("one"), row("two")], send: async (id: string) => { sent.push(id); return {}; } } as unknown as PaseoPort;
  save(dir);
  const k = keepCompacts({ cfg, ports: async () => ({ ports: [{ name: "home", id: "home", port }], close: async () => {} }), held: moveHolds(dir, () => T0).agent, now: () => T0, everyMs: 0 });
  await k.look(); expect(sent).toEqual(["two"]);
  // asked for while its queue is read
  const late = folder(), k2 = keepCompacts({ cfg, ports: async () => ({ ports: [{ name: "home", id: "home", port: { ...port, queued: async (id: string) => { if (id === "one") save(late); return false; } } as unknown as PaseoPort }], close: async () => {} }), held: moveHolds(late, () => T0).agent, now: () => T0, everyMs: 0 });
  await k2.look(); expect(sent.splice(1)).toEqual(["two"]);
  save(dir, { state: "moved", code: "done", sent: new Date(T0).toISOString(), there: true }); await k.look(); expect(sent).toEqual(["two", "one"]);
});

test("what else is under way on a Paseo: a stopped turn, a doer recovery, a keeper's switch", async () => {
  const dir = folder(), cfg = { ledgerDir: dir } as never, id = "11111111-1111-1111-1111-111111111111", doer = agent({ id, labels: { role: "doer", project: "journal", mission: "index" } });
  let rows = [agent(), doer], queue = false; mkdirSync(join(dir, "journal"));
  const port = { agents: async () => rows, switching: async () => queue }, moves: MoveIntent[] = [], under: { id: string; from: string; at: number }[] = [];
  const look = (now = T0, place = "home") => othersMove({ cfg, memory: { under: (h) => (h === "home" ? under : []) }, moves: { list: () => moves } }, place, port, () => now), is = async (now = T0, place = "home") => (await look(now, place))();
  expect(await is()).toBe(false);
  moves.push({ host: "home" } as MoveIntent); expect([await is(), await is(T0, "srv")]).toEqual([true, false]); moves.length = 0;
  under.push({ id: "one", from: "ink", at: T0 }); expect(await is()).toBe(true); expect(await is(T0 + START_MS)).toBe(false); queue = true; expect(await is(T0 + START_MS)).toBe(true);
  // one that a keeper began after the queues were read
  under.length = 0; queue = false; const then = await look(); expect(then()).toBe(false); under.push({ id: "one", from: "ink", at: T0 }); expect(then()).toBe(true); under.length = 0; moves.push({ host: "home" } as MoveIntent); expect(then()).toBe(true); moves.length = 0; under.push({ id: "one", from: "ink", at: T0 }); queue = true;
  rows = [agent({ provider: "sun" }), doer]; expect(await is()).toBe(false); under.length = 0; queue = false;
  const { createHash } = await import("node:crypto"), marker = join(dir, "journal", "index.heal-" + createHash("sha256").update(JSON.stringify(id)).digest("hex"));
  const receipt = { version: 1, event: "e", at: new Date(T0).toISOString(), from: "ink", target: "sun" };
  for (const end of [".tmp", ""]) { writeFileSync(marker + end, JSON.stringify(receipt)); expect([end, await is(), await is(T0 + START_MS)]).toEqual([end, true, false]); if (end) rmSync(marker + end); }
  writeFileSync(marker, JSON.stringify({ ...receipt, taken: "now" })); expect(await is()).toBe(false);
  writeFileSync(marker, JSON.stringify(receipt)); rows = [{ ...doer, provider: "sun" }]; expect(await is()).toBe(false);
});

test("rotation cannot consume a personal withdrawal while it is still queued", async () => {
  const dir = folder(), file = memoryFile(join(dir, "memory.json"));
  const open = () => accountMemory(() => T0, file, undefined, moveHolds(dir, () => T0));
  save(dir, { state: "moving", code: "switch", queued: true, sent: new Date(T0).toISOString() });
  const first = open();
  first.person("home", agent(), "ink", "sky");
  first.takesOut("home", "one");
  const m = open();
  let calls = 0;
  const promote = async () => { calls++; return { n: 1, went: true }; };
  await m.behind("home", "one", promote);
  expect(calls).toBe(0);
  m.personStays("home", "one");
  await Promise.all([m.behind("home", "one", promote), m.behind("home", "one", promote)]);
  expect(calls).toBe(1);
  expect(await open().behind("home", "one", promote)).toBeNull();
});

test("a personal move needs a strictly later failure to waive its six hours", () => {
  const at = new Date(T0).toISOString();
  for (const updatedAt of ["", "bad", at]) {
    const m = accountMemory(() => T0);
    m.person("home", { id: "one", updatedAt }, "ink", "sky");
    const a = agent({ provider: "sky", updatedAt: at, lastError: "You've hit your session limit" });
    expect(m.personHeld("home", a).why).toContain("6 h");
  }
});

test("restart releases exactly the refused ask after a memory write failure", async () => {
  const dir = folder(), store = memoryFile(join(dir, "memory.json")), holds = moveHolds(dir, () => T0);
  const s = save(dir, { state: "moving", code: "switch", sent: new Date(T0).toISOString() });
  let fail = false;
  const m = accountMemory(() => T0, { read: store.read, write: x => { if (fail) throw Error("disk"); store.write(x); } }, undefined, holds);
  m.person("home", agent(), "ink", "sky", s.requestId);
  fail = true;
  m.personStays("home", "one");
  save(dir, { state: "refused", code: "declined", sent: s.sent });
  const port = { agents: async () => [agent()], switching: async () => false };
  const restored = accountMemory(() => T0 + 12 * MIN, store, undefined, holds);
  expect(await restored.move("rotation", "home", port, agent(), "sun", async () => {})).toBe("");
  restored.person("home", agent(), "ink", "sky", "move-bbbbbbbbbbbbbbbb");
  expect(await accountMemory(() => T0 + 13 * MIN, store, undefined, holds).move("rotation", "home", port, agent(), "sun", async () => {})).toBe("its move is asked already");
});

test("without letGo only a personal withdrawal waits, and a failed read always waits", async () => {
  const m = accountMemory(() => T0);
  m.takesOut("home", "one");
  expect(await m.behind("home", "one", async () => { throw new Error("offline"); })).toEqual({ n: -1, went: false });
  expect(await m.behind("home", "one", undefined)).toEqual({ n: 0, went: false });
  expect(await m.behind("home", "one", undefined)).toBeNull();
  m.takesOut("home", "one");
  m.personStays("home", "one");
  expect(await m.behind("home", "one", undefined)).toEqual({ n: -1, went: false });
  expect(await m.behind("home", "one", async () => ({ n: 1, went: true }))).toEqual({ n: 1, went: true });
});

test("an omitted automatic switch still guards its Paseo until the queue clears or six hours pass", async () => {
  const dir = folder(), cfg = { ledgerDir: dir } as Config, a = agent({ id: "two" });
  let at = T0, queued = true, sent = 0;
  const memory = accountMemory(() => at);
  await memory.move("rotation", "home", { agents: async () => [a], switching: async () => false }, a, "sky", async () => { sent++; });
  expect(sent).toBe(1);
  const port = { agents: async () => [agent()], switching: async (id: string) => id === a.id && queued };
  const check = async () => (await othersMove({ cfg, memory, moves: { list: () => [] } }, "home", port, () => at))();
  expect(await check()).toBe(true);
  at += START_MS;
  expect(await check()).toBe(true);
  queued = false;
  expect(await check()).toBe(false);
  queued = true;
  at = T0 + ASKED_MS;
  expect(await check()).toBe(false);
});

test("rollback keeps six hours even when only the memory remains", () => {
  const file = memoryFile(join(folder(), "memory.json"));
  let now = T0;
  const open = () => accountMemory(() => now, file);
  open().person("home", agent(), "ink", "sky");
  now -= 3 * MIN;
  const m = open(), a = agent({ provider: "sky" });
  expect(m.personHeld("home", a).why).toContain("6 h");
  now += ASKED_MS;
  expect(m.personHeld("home", a).why).toBe("");
});

test("rollback keeps account and model limits, refusals and an outstanding switch", () => {
  const at = T0 + 3 * MIN, until = T0 + 60 * MIN;
  const m = accountMemory(() => T0, { write: () => {}, read: () => ({
    version: 1, outs: [["home", [["sky", { at, until }]]]], models: [{ host: "home", id: "ink", model: "sonnet", at, until }],
    refused: [["home\nsun", { here: at, at }]], sent: [["home\none", { event: "x", from: "ink", to: "sky", at }]],
  }) });
  expect(m.limits("home", [], ["sky", "sun"]).map(x => x.id).sort()).toEqual(["sky", "sun"]);
  expect(m.models("home")).toEqual([{ id: "ink", model: "sonnet", until }]);
  expect(m.under("home")).toEqual([{ id: "one", from: "ink", at: T0 }]);
});

test("rollback cannot make a future reading of room clear a full window", () => {
  const m = accountMemory(() => T0);
  const read = (at: number, usedPct: number) => m.full("home", [{ id: "sky", status: "available", error: "", at,
    windows: [{ id: "weekly", usedPct, resetsAt: new Date(T0 + 60 * MIN).toISOString() }] }], 95);
  read(T0, 100); read(T0 + MIN, 30);
  expect(m.full("home", null, 95)).toHaveLength(1);
});

test("rollback prevents a future usage check from clearing a saved out", () => {
  const file = memoryFile(join(folder(), "memory.json")), open = () => accountMemory(() => T0, file);
  open().limits("home", [{ id: "sky", until: T0 + 60 * MIN }], ["sky"]);
  expect(open().limits("home", [], ["sky"], undefined, [{ id: "sky", at: T0 + 15 * MIN, reads: true }])).toHaveLength(1);
});
