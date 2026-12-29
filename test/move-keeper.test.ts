// The controller's side of a move that a person asked for (server/move-keeper.ts), on a made-up Paseo. No agent, no account, no timer:
// each test calls the looks itself and moves the clock.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountMemory, memoryFile } from "../server/account-memory.ts";
import { tryFlock } from "../server/core/lock.ts";
import { portOn } from "../server/daemon-port.ts";
import { moveHolds } from "../server/move-holds.ts";
import { GATE_MS, keepMoves, type KeepMoves, type MovePort, moveWord } from "../server/move-keeper.ts";
import { QUESTION_MS } from "../server/profile-usage.ts";
import { RecoveryRefused } from "../server/recovery-receipt.ts";
import { answerOf, HOLD_MS, holds, requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import type { Review } from "../src/mission/move-check.ts";

const T0 = Date.UTC(2026, 2, 1, 12), MIN = 60_000, dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const born = new Date(T0 - 86_400_000).toISOString();
const agent = (id = "one", role = "lead") => ({ id, provider: "ink", status: "idle", busy: false, createdAt: born, updatedAt: born, workspaceId: "work", cwd: "/work", model: "sonnet", mode: "auto", thinking: "high", lastError: "", labels: { role, project: "journal", mission: "index", gen: "1" }, asks: [] as unknown[] });
function world() {
  const dir = mkdtempSync(join(tmpdir(), "move-keeper-")); dirs.push(dir);
  mkdirSync(join(dir, "journal"));
  const w = {
    dir, now: T0, agents: [agent()], calls: [] as string[], items: [] as object[], queue: [] as { id: string; to: string; failed?: true }[], seen: new Set<string>(), stands: "" as "" | "unread",
    // what the one switch does: it goes, it is refused, its answer is lost
    does: "goes" as "goes" | "lost" | "refused" | "nothing", up: true, withdraws: true, clear: true, other: false, called: 0, said: [] as string[], sent: [] as string[],
    agreed: {} as Partial<Saved>, models: [{ id: "sonnet", names: [] as string[], efforts: ["high"] }] as { id: string; names: string[]; efforts: string[] }[] | null, modes: ["auto"],
    look: { code: "account", ok: true, message: "ok" }, canMove: true, canWait: false, checkId: "", reviewed: 0, during: () => {}, server: "local", proof: true, slow: async () => {}, gate: async () => {},
    iso: (ms = 0) => new Date(w.now + ms).toISOString(),
  };
  const port = {
    moveReading: async () => ({ at: w.iso(), key: "sub:2", windows: [] }),
    moveProfiles: async () => ({ family: "claude", separate: true, enabled: true }), serverId: async () => w.server, moveAgents: async () => { await w.gate(); return structuredClone(w.agents); }, letGo: async () => { w.calls.push("let go"); return { n: 1, went: true }; },
    agents: async () => structuredClone(w.agents),
    switchProvider: async (id: string, to: { provider: string }, text: string, message: string) => {
      w.calls.push([id, to.provider, message].join(" ")); w.during();
      if (w.does === "refused") throw new RecoveryRefused("declined");
      if (w.does === "nothing") throw new Error("cut");
      w.seen.add(message); w.queue.push({ id: message, to: to.provider });
      if (w.does === "lost") throw new Error("cut");
      expect(text).toBe(moveWord({ from: "ink", to: "sky" }));
    },
    switching: async () => w.queue.length > 0, failedSwitch: async () => { const q = w.queue[0]; return q?.failed ? { id: q.id, to: q.to, mail: ["mail"] } : null; },
    withdrawQueued: async (_: string, id: string) => { w.calls.push("withdraw " + id); if (w.withdraws) w.queue = w.queue.filter((q) => q.id !== id); return w.withdraws; },
    messageStands: async (_: string, id: string) => w.stands || (w.seen.has(id) ? "seen" : "none"),
    timeline: async () => { await w.slow(); return { entries: structuredClone(w.items), whole: true }; }, moveModels: async () => { await w.slow(); if (!w.models) throw new Error("no"); return w.models; }, providerModes: async () => ({ sky: w.modes }), moveQueueClear: async () => w.clear,
  } as unknown as MovePort;
  const keeper = (more: Partial<KeepMoves> = {}) => keepMoves({ ledgerDir: dir, everyMs: 0, now: () => w.now, say: (l) => { w.said.push(l); },
    ports: async () => ({ ports: w.up ? [{ name: "home", id: "home", port }] : [{ name: "home", error: "away" }], close: async () => {} }),
    review: async (s, gate) => {
      if (!gate) { w.reviewed++; await w.slow(); }
      const rows = gate ? await port.moveAgents!() : await port.agents("all");
      const current = rows.find(a => a.id === s.agentId);
      const { mission, part, from, to, logins, server, place, agentId, born, gen, workspace, model, mode, thinking, last } = { ...s, ...w.agreed };
      return { ...(w.proof && current ? { proof: { files: new Map<string, string>(), agent: current, home: w.server, family: "claude", since: w.now, until: w.now + 10 * MIN } } : {}), agentId, from, to, checks: [w.look], stays: [], canMove: w.canMove && (!gate || w.clear), canWait: w.canWait, requestId: null, until: null, checkId: w.checkId || s.checkId, ...(w.canMove || w.canWait ? { at: { mission, part, from, to, logins, server, place, agentId, born, gen, workspace, model, mode, thinking, last } } : {}) } satisfies Review; },
    other: () => w.other, sent: (s) => { w.sent.push(s.requestId); }, called: () => w.called, ...more });
  const save = (more: Partial<Saved> = {}, digit = "a"): Saved => {
    const checkId = digit.repeat(64), id = requestIdOf(checkId), at = w.iso();
    const s: Saved = { version: 1, requestId: id, checkId, mission: "journal/index", part: "lead", from: "ink", to: "sky", place: "home", server: "local", agentId: "one", born, gen: "1", workspace: "work", logins: ["sub:1", "sub:2"],
      model: "sonnet", mode: "auto", thinking: "high", last: "", state: "pending", code: "queued", revision: 1, at, since: at, looked: at, asked: "account-" + id, ...more };
    writeFileSync(join(dir, requestFile(id)), requestText(s), { mode: 0o600 });
    return s;
  };
  const got = (s: Saved): Saved => JSON.parse(readFileSync(join(dir, requestFile(s.requestId)), "utf8"));
  const says = (s: Saved): string => { const g = got(s); return g.state + " " + g.code; };
  /** Paseo carries the queued switch out: the agent is on the new account. */
  const carry = () => { const q = w.queue.shift()!; w.agents[0]!.provider = q.to; w.items = [{ type: "assistant_message", at: w.iso(-MIN) }, { type: "user_message", at: w.iso(), messageId: q.id }, { type: "provider_switch", at: w.iso(), to: q.to }]; };
  const road = () => w.items.push({ type: "tool_call", at: w.iso(), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "completed" } });
  const word = () => w.items.push({ type: "assistant_message", at: w.iso() });
  const no = (code: string, message = "no") => { w.look = { code, ok: false, message }; w.canMove = false; w.canWait = false; };
  return Object.assign(w, { keeper, save, got, says, carry, road, word, no, port });
}

describe("before the switch", () => {
  test("a missing project lock during cleanup leaves the request alone and other moves go ahead", async () => {
    const w = world(), k = w.keeper();
    const missing = { mission: "gone/index", agentId: "old" };
    const old = w.save({ ...missing, at: w.iso(-61 * MIN) });
    w.save({ ...missing, last: old.requestId, state: "refused", code: "waited" }, "b");
    const live = w.save({}, "c");
    await k.look();
    expect(w.says(live)).toBe("moving switch");
    await k.look();
    expect(w.got(old)).toEqual(old);
    expect(w.said.filter(s => s.includes("move: gone/index:"))).toHaveLength(1);
    mkdirSync(join(w.dir, "gone"));
    await k.look();
    expect(w.says(old)).toBe("refused waited");
    expect(w.sent).toEqual([live.requestId]);
  });
  test("canMove without review proof waits for the host", async () => {
    const w = world(), s = w.save();
    w.proof = false;
    await w.keeper().look();
    expect(w.says(s)).toBe("pending host");
    expect(w.calls).toEqual([]);
  });
  test("a request at rest: one switch, on disk before it goes, then moved on all four proofs", async () => {
    const w = world(), s = w.save(), k = w.keeper();
    w.during = () => { expect(w.says(s)).toBe("moving switch"); expect(w.got(s).sent).toBe(w.iso()); expect(w.sent).toEqual([s.requestId]); };
    await k.look();
    expect(w.calls).toEqual(["one sky account-" + s.requestId]);
    expect(w.says(s)).toBe("moving switch"); expect(statSync(join(w.dir, requestFile(s.requestId))).mode & 0o777).toBe(0o600);
    await k.look(); expect(w.says(s)).toBe("moving switch");
    w.carry(); await k.look(); expect(w.says(s)).toBe("moving tools"); expect(w.got(s).there).toBe(true);
    w.road(); await k.look(); expect(w.says(s)).toBe("moving tools");
    w.word(); await k.look(); expect(w.says(s)).toBe("moved done");
    const rev = w.got(s).revision; w.reviewed = 0; await k.look(); expect(w.got(s).revision).toBe(rev); expect(w.calls.length).toBe(1);
    expect(readdirSync(w.dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
  test("it waits, says why, and goes when that is over", async () => {
    const w = world(), s = w.save(), k = w.keeper();
    for (const [code, want] of [["host", "host"], ["daemon", "host"], ["read", "host"], ["unreadable", "host"], ["pending", "guard"], ["other", "guard"]] as const) { w.no(code); await k.look(); expect(w.says(s)).toBe("pending " + want); }
    w.no("busy"); w.agents[0]!.asks = [{}]; await k.look(); expect(w.says(s)).toBe("pending permission");
    w.agents[0]!.asks = []; w.clear = false; await k.look(); expect(w.says(s)).toBe("pending messages");
    w.clear = true; w.canWait = true; w.look = { code: "running", ok: false, message: "in a turn" }; await k.look(); expect(w.says(s)).toBe("pending turn");
    const since = w.got(s).since; w.now += 2 * MIN; await k.look(); expect(w.got(s).since).toBe(since); expect(w.got(s).looked).toBe(w.iso()); expect(answerOf(w.got(s), w.now).stale).toBe(false);
    w.up = false; await k.look(); expect(w.says(s)).toBe("pending host"); w.up = true;
    w.look = { code: "account", ok: true, message: "ok" }; w.canMove = true; w.canWait = false; w.other = true; await k.look(); expect(w.says(s)).toBe("pending other_move");
    expect(w.calls).toEqual([]);
    w.other = false; await k.look(); expect(w.says(s)).toBe("moving switch"); expect(w.calls.length).toBe(1);
  });
  test("an agent that changed while it was looked at keeps its place", async () => {
    const w = world(), s = w.save(); w.no("changed"); await w.keeper().look(); expect(w.says(s)).toBe("pending queued");
  });
  test("after an hour it is taken back, also with no host", async () => {
    const w = world(), s = w.save(), k = w.keeper(); w.no("host"); w.now += 59 * MIN; await k.look(); expect(w.says(s)).toBe("pending host");
    w.now += MIN; w.up = false; await k.look(); expect(w.says(s)).toBe("refused waited"); expect(answerOf(w.got(s), w.now)).toMatchObject({ canRetry: true, stale: false }); expect(w.calls).toEqual([]);
  });
  test("a check that says no ends it with that check's words", async () => {
    const w = world(), s = w.save(); w.no("room", "The new account has reached a usage limit."); await w.keeper().look();
    expect(w.says(s)).toBe("refused room"); expect(answerOf(w.got(s), w.now).reason.message).toBe("The new account has reached a usage limit."); expect(w.calls).toEqual([]);
  });
  test("another thing than the person agreed to, at rest or in a turn", async () => {
    for (const turn of [false, true]) { const w = world(), s = w.save(); w.checkId = "b".repeat(64); w.canMove = !turn; w.canWait = turn; await w.keeper().look(); expect(w.says(s)).toBe("refused check"); expect(w.calls).toEqual([]); }
  });
  test("the new account without the model, the effort or the permission, or with no list", async () => {
    for (const [change, line, code] of [[(w: ReturnType<typeof world>) => { w.models = []; }, "The new account does not have this model.", "model"], [(w: ReturnType<typeof world>) => { w.models![0]!.efforts = ["low"]; }, "The new account does not have this effort for this model.", "effort"],
      [(w: ReturnType<typeof world>) => { w.models = null; }, "The models of the new account could not be read.", "models"], [(w: ReturnType<typeof world>) => { w.modes = []; }, "The new account does not have this permission mode.", "mode"]] as const) {
      const w = world(), s = w.save(); change(w); await w.keeper().look(); expect(w.says(s)).toBe("refused " + code); expect(answerOf(w.got(s), w.now).reason.message).toBe(line); expect(w.calls).toEqual([]);
    }
  });
  test("a mission whose lock is held is left for the next look", async () => {
    const w = world(), s = w.save(), k = w.keeper(), free = await tryFlock(join(w.dir, "journal", ".index.lock"), 0);
    if (free === "busy") throw new Error("the lock was not free");
    await k.look(); expect(w.says(s)).toBe("pending queued"); expect(w.calls).toEqual([]);
    await free(); await k.look(); expect(w.says(s)).toBe("moving switch");
  });
  test("the long look holds no lock: a command of the mission goes on beside it, and what it ends is not carried out", async () => {
    const w = world(), s = w.save(), k = w.keeper(); let looks = 0;
    // each long read: the check, the models
    w.slow = async () => { looks++; const free = await tryFlock(join(w.dir, "journal", ".index.lock"), 0); expect(free).not.toBe("busy"); if (free !== "busy") await free(); };
    await k.look(); expect(looks).toBe(2); expect(w.says(s)).toBe("moving switch");
    w.carry(); await k.look(); expect(looks).toBe(3);
    const x = world(), e = x.save(); x.slow = async () => { x.save({ state: "refused", code: "ended" }); }; await x.keeper().look(); expect(x.says(e)).toBe("refused ended"); expect(x.calls).toEqual([]);
  });
  test("the last look, directly before the switch: whatever is not as it was looked at, or does not read, sends nothing", async () => {
    type W = ReturnType<typeof world>;
    const cases: [string, (w: W) => void, string][] = [
      ["another mode", (w) => { w.agents[0]!.mode = "plan"; }, "pending host"], ["another model", (w) => { w.agents[0]!.model = "haiku"; }, "pending host"], ["another effort", (w) => { w.agents[0]!.thinking = "low"; }, "pending host"],
      ["on another account", (w) => { w.agents[0]!.provider = "sun"; }, "pending host"], ["born at another time", (w) => { w.agents[0]!.createdAt = w.iso(); }, "pending host"], ["another workspace", (w) => { w.agents[0]!.workspaceId = "else"; }, "pending host"],
      ["another generation", (w) => { w.agents[0]!.labels.gen = "2"; }, "pending host"], ["a turn", (w) => { w.agents[0]!.status = "running"; }, "pending host"], ["busy", (w) => { w.agents[0]!.busy = true; }, "pending host"],
      ["a question", (w) => { w.agents[0]!.asks = [{}]; }, "pending host"], ["a message in its queue", (w) => { w.clear = false; }, "pending host"], ["gone", (w) => { w.agents = []; }, "pending host"], ["another machine", (w) => { w.server = "elsewhere"; }, "pending host"],
      ["a keeper's switch", (w) => { w.other = true; }, "pending other_move"], ["the hour is over", (w) => { w.now += MIN; }, "refused waited"], ["it fails", (w) => { w.gate = async () => { throw new Error("cut"); }; }, "pending host"],
      // it began after the queues were read, and is seen all the same
      ["a keeper's switch in the last moment", (w) => { w.gate = async () => { await Promise.resolve(); w.other = true; }; }, "pending other_move"],
    ];
    for (const [what, change, want] of cases) {
      const w = world(), s = w.save(); w.now += 59 * MIN + 59_000;
      // while the models are read, which is the last of the long look
      let reads = 0; w.slow = async () => { if (++reads === 2) change(w); };
      await w.keeper().look(); expect([what, w.says(s)]).toEqual([what, want]); expect(w.calls).toEqual([]); expect(w.sent).toEqual([]);
    }
  });
  test("all calls of the last look have one time limit", async () => {
    const w = world(), s = w.save(); w.gate = () => new Promise(() => {}); const from = Date.now(); await w.keeper().look();
    expect(w.says(s)).toBe("pending host"); expect(w.calls).toEqual([]); expect(Date.now() - from).toBeLessThan(GATE_MS + 3_000);
  }, GATE_MS + 10_000);
  test("a request that names another thing than the one that was looked at: refused, field by field", async () => {
    for (const other of [{ agentId: "three" }, { born: new Date(T0).toISOString() }, { workspace: "else" }, { place: "srv" }, { server: "else" }, { gen: "2" }, { model: "haiku" }, { mode: "plan" }, { thinking: "low" }, { from: "sun" }, { last: "move-" + "f".repeat(16) }]) {
      const w = world(), s = w.save(); w.agents.push(agent("three")); w.agreed = other; await w.keeper().look(); expect([other, w.says(s)]).toEqual([other, "refused check"]); expect(w.calls).toEqual([]);
    }
  });
  test("the clock set back: a new request is taken up, does not expire early", async () => {
    const w = world(), old = w.save({ state: "refused", code: "waited" }); w.now -= 5 * MIN; const s = w.save({ last: old.requestId }, "b"), k = w.keeper(); w.no("host"); await k.look(); expect(w.says(s)).toBe("pending host");
    w.now -= 61 * MIN; await k.look(); expect(w.says(s)).toBe("pending host");
  });
  test("one that another command ended after the files were listed is not carried out", async () => {
    const w = world(), s = w.save(), k = w.keeper({ ports: async () => { w.save({ state: "refused", code: "ended" }); return { ports: [{ name: "home", id: "home", port: w.port }], close: async () => {} }; } });
    await k.look(); expect(w.says(s)).toBe("refused ended"); expect(w.calls).toEqual([]);
  });
  test("two controllers on one request send one switch", async () => {
    const w = world(), s = w.save(); await Promise.all([w.keeper().look(), w.keeper().look()]); expect(w.calls.length).toBe(1); expect(w.says(s)).toBe("moving switch");
    // the other one wrote it while this one looked
    const x = world(), t = x.save(); let reads = 0; x.slow = async () => { if (++reads === 2) x.save({ state: "moving", code: "switch", sent: x.iso(), queued: true }); }; await x.keeper().look(); expect(x.calls).toEqual([]); expect(x.says(t)).toBe("moving switch");
  });
  test("different agents on one Paseo can both switch in one look", async () => {
    const w = world(); w.agents.push(agent("two", "doer"));
    const first = w.save(), second = w.save({ agentId: "two", part: "doer" }, "b");
    const k = w.keeper();
    await k.look(); await k.look();
    expect([w.says(first), w.says(second)]).toEqual(["moving switch", "moving switch"]);
    expect(w.calls.sort()).toEqual(["one sky " + first.asked, "two sky " + second.asked]);
  });
});

describe("after the switch", () => {
  const out = async (more: (w: ReturnType<typeof world>) => void = () => {}) => { const w = world(), s = w.save(), k = w.keeper(); more(w); await k.look(); return { w, s, k }; };
  test("a controller that stopped at each write never sends a second one", async () => {
    const w = world(), s = w.save({ state: "moving", code: "switch", sent: new Date(T0).toISOString() });
    await w.keeper().look(); expect(w.calls).toEqual([]); expect(w.says(s)).toBe("moving switch");
    // stopped between the write and the call: it is nowhere, and the agent rests
    w.now += 10 * MIN; await w.keeper().look(); expect(w.says(s)).toBe("refused not_taken"); expect(w.calls).toEqual([]);
  });
  test("a lost answer: looked for, found, and never sent again", async () => {
    const { w, s, k } = await out((x) => { x.does = "lost"; });
    expect(w.says(s)).toBe("unknown reply_lost"); expect(holds(w.got(s), w.now)).toBe(true);
    w.now += 11 * MIN; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
    w.carry(); w.road(); w.word(); await k.look(); expect(w.says(s)).toBe("moved done"); expect(w.calls.length).toBe(1);
  });
  test("a lost answer that did not come is given back only on a proof", async () => {
    const { w, s, k } = await out((x) => { x.does = "nothing"; });
    w.now += 9 * MIN; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
    w.now += MIN; w.stands = "unread"; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
    w.stands = ""; w.agents[0]!.status = "running"; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
    w.agents[0]!.status = "idle"; await k.look(); expect(w.says(s)).toBe("refused not_taken"); expect(w.calls.length).toBe(1);
  });
  test("on the new account by another way: only this request's own switch is a proof", async () => {
    // the controller stopped after it wrote "moving"; a person moved the chat by hand then, and it works there
    for (const by of [[], [{ type: "provider_switch", at: new Date(T0).toISOString(), to: "sky" }]]) {
      const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true }), k = w.keeper(); w.now += MIN; w.agents[0]!.provider = "sky"; w.items = [...by, { type: "user_message", at: w.iso() }]; w.road(); w.word();
      await k.look(); expect(w.says(s)).toBe("moving tools"); w.now += 10 * MIN; await k.look(); expect(w.says(s)).toBe("unknown no_reply");
      // its message is in the queue still, and nowhere else
      w.seen.add(s.asked); w.queue.push({ id: s.asked, to: "sky" }); await k.look(); expect(w.says(s)).toBe("unknown no_reply");
      w.queue = []; w.items.push({ type: "user_message", messageId: s.asked }); await k.look(); expect(w.says(s)).toBe("unknown no_reply");
    }
  });
  test("a switch that may still stand in the queue holds the other movers back, also when it is not known where it is", async () => {
    const { w, s, k } = await out((x) => { x.does = "lost"; }), h = moveHolds(w.dir, () => w.now); expect(w.says(s)).toBe("unknown reply_lost"); expect(h.agent("home", "one")).toBe(true);
    await k.look(); expect(h.agent("home", "one")).toBe(true); w.up = false; w.now += 11 * MIN; await k.look(); expect(h.agent("home", "one")).toBe(true);
    // read, and not there: it holds its own agent only
    w.up = true; w.queue = []; w.agents[0]!.status = "running"; await k.look(); expect(w.says(s)).toBe("unknown reply_lost"); expect(h.agent("home", "one")).toBe(true);
  });
  test("that it did not go is told before the request says so, and what waited behind it is let go", async () => {
    const { w, s, k } = await out(); w.queue[0]!.failed = true; const said: string[] = [];
    const j = w.keeper({ mail: { ...accountMemory(), takesOut: () => { said.push("takes out " + w.queue.length); } }, back: async () => { said.push("back " + w.queue.length + " " + w.says(s)); } }); void k;
    await j.look(); expect(said).toEqual(["takes out 1", "back 0 moving switch"]); expect(w.says(s)).toBe("refused declined");
    // stopped after it was told: the next look finds the same again
    const x = await out(); x.w.queue = []; x.w.seen.clear(); x.w.now += 10 * MIN; await x.w.keeper({ back: async () => { throw new Error("stopped"); } }).look(); expect(x.w.says(x.s)).toBe("refused not_taken");
  });
  test("Paseo says no: its queue and the timeline are asked before that is believed", async () => {
    expect((({ w, s }) => w.says(s))(await out((x) => { x.does = "refused"; }))).toBe("refused declined");
    const q = await out((x) => { x.does = "refused"; x.seen.add("account-move-" + "a".repeat(16)); }); expect(q.w.says(q.s)).toBe("moving switch");
    const u = await out((x) => { x.does = "refused"; x.stands = "unread"; }); expect(u.w.says(u.s)).toBe("unknown reply_lost");
  });
  test("a switch that failed inside Paseo is taken out of the queue; one that does not come out stays unknown", async () => {
    const { w, s, k } = await out(); w.queue[0]!.failed = true; await k.look();
    expect(w.calls.at(-1)).toBe("withdraw account-" + s.requestId); expect(w.says(s)).toBe("refused declined"); expect(w.queue).toEqual([]);
    const x = await out(); x.w.queue[0]!.failed = true; x.w.withdraws = false; await x.k.look(); expect(x.w.says(x.s)).toBe("unknown reply_lost");
    const y = await out(); y.w.queue.unshift({ id: "a-keeper", to: "sun", failed: true }); await y.k.look(); expect(y.w.says(y.s)).toBe("moving switch"); expect(y.w.calls.length).toBe(1);
  });
  test("on the new account, with something missing for 10 minutes", async () => {
    for (const [more, want] of [[(w: ReturnType<typeof world>) => { w.road(); }, "unknown no_reply"], [(w: ReturnType<typeof world>) => { w.word(); }, "unknown no_tools"],
      // another server's tool with the word in its name
      [(w: ReturnType<typeof world>) => { w.word(); w.items.push({ type: "tool_call", at: w.iso(), tool: { name: "mcp__other__mission_control", server: "other", tool: "mission_control", status: "completed" } }); }, "unknown no_tools"], [(w: ReturnType<typeof world>) => { w.word(); w.road(); w.agents[0]!.lastError = "limit"; }, "unknown no_reply"],
      [(w: ReturnType<typeof world>) => { w.items.push({ type: "assistant_message", at: w.iso(), error: true }); w.road(); }, "unknown no_reply"], [(w: ReturnType<typeof world>) => { w.word(); w.items.push({ type: "tool_call", at: w.iso(), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "failed" } }); }, "unknown no_tools"],
      [(w: ReturnType<typeof world>) => { w.word(); w.road(); w.agents[0]!.model = "haiku"; }, "unknown settings"]] as const) {
      const { w, s, k } = await out(); w.carry(); more(w); await k.look(); expect(w.says(s)).toBe("moving tools");
      w.now += 10 * MIN; await k.look(); expect(w.says(s)).toBe(want);
      // seen there: no keeper is held back for it, and a person may move it again
      expect(holds(w.got(s), w.now)).toBe(false); expect(answerOf(w.got(s), w.now)).toMatchObject({ canRetry: true, stale: false });
      w.agents[0]!.lastError = ""; w.agents[0]!.model = "sonnet"; w.word(); w.road(); await k.look(); expect(w.says(s)).toBe("moved done");
    }
  });
  test("the short moment while the new account opens, as Paseo 0.22.3 shows it: no mode yet", async () => {
    const { w, s, k } = await out(), a = w.agents[0]!, mode = a.mode; w.carry(); Object.assign(a, { status: "initializing", mode: undefined }); await k.look(); expect(w.says(s)).toBe("moving tools");
    Object.assign(a, { status: "idle", mode }); w.road(); w.word(); await k.look(); expect(w.says(s)).toBe("moved done");
  });
  test("the tools by the plugin, by an old answer, and by the command of a doer on its lead's token", async () => {
    const a = await out(); a.w.carry(); a.w.word(); a.w.items.push({ type: "tool_call", at: a.w.iso(), tool: { name: "mcp__paseo__mission_road", server: "paseo", tool: "mission_road", status: "completed" } }); await a.k.look(); expect(a.w.says(a.s)).toBe("moved done");
    const b = { w: world() }; b.w.agents[0]!.labels.role = "doer"; const s = b.w.save({ part: "doer" }), k = b.w.keeper(); await k.look(); b.w.carry(); b.w.called = performance.now(); b.w.items.unshift({ type: "tool_call", at: b.w.iso(-MIN), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "completed" } }); b.w.word(); await k.look(); expect(b.w.says(s)).toBe("moving tools");
    b.w.called = performance.now(); await k.look(); expect(b.w.says(s)).toBe("moved done");
    const c = await out(); c.w.carry(); c.w.word(); c.w.items.push({ type: "tool_call", at: c.w.iso(), tool: { name: "Bash", server: "", tool: "", status: "completed" } }); await c.k.look(); expect(c.w.says(c.s)).toBe("moving tools");
  });
  test("gone, or on a third account", async () => {
    const a = await out(); a.w.agents = []; await a.k.look(); expect(a.w.says(a.s)).toBe("unknown gone");
    const b = await out(); b.w.agents[0]!.provider = "sun"; await b.k.look(); expect(b.w.says(b.s)).toBe("unknown other_account"); expect(holds(b.w.got(b.s), b.w.now)).toBe(true);
    // it was there, and somebody moved it back: that is not "did not arrive"
    const c = await out(); c.w.carry(); await c.k.look(); c.w.agents[0]!.provider = "ink"; c.w.seen.clear(); c.w.now += 10 * MIN; await c.k.look(); expect(c.w.says(c.s)).toBe("unknown other_account"); expect(holds(c.w.got(c.s), c.w.now)).toBe(false);
  });
  test("nobody looks at an unknown one after 6 hours, nor at one that a later request followed", async () => {
    const { w, s, k } = await out((x) => { x.does = "lost"; }); w.now += HOLD_MS; w.carry(); w.road(); w.word(); await k.look(); expect(w.says(s)).toBe("unknown reply_lost"); expect(answerOf(w.got(s), w.now)).toMatchObject({ canRetry: true, stale: true });
    const b = await out(); b.w.carry(); b.w.word(); b.w.now += 10 * MIN; await b.k.look(); b.w.now += MIN; b.w.no("host"); const next = b.w.save({ from: "sky", to: "ink", last: b.s.requestId }, "b"); b.w.road(); await b.k.look(); expect(b.w.says(b.s)).toBe("unknown no_tools"); expect(b.w.says(next)).toBe("pending host");
  });
  test("a daemon that does not answer for 10 minutes", async () => {
    const { w, s, k } = await out(); w.up = false; w.now += 9 * MIN; await k.look(); expect(w.says(s)).toBe("moving switch"); w.now += MIN; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
  });
});

describe("the files", () => {
  test("with none open no port is asked for; a final one goes after 30 days, but never the last one of an agent", async () => {
    const w = world(), s = w.save({ state: "moved", code: "done", sent: w.iso(), there: true }), next = w.save({ state: "refused", code: "waited", last: s.requestId }, "b"), there = (x: Saved) => existsSync(join(w.dir, requestFile(x.requestId)));
    let asked = 0; const k = w.keeper({ ports: async () => { asked++; return { ports: [], close: async () => {} }; } });
    w.now += 30 * 24 * 60 * MIN - 1; await k.look(); expect([there(s), there(next)]).toEqual([true, true]); w.now++; await k.look(); expect([there(s), there(next)]).toEqual([false, true]); expect(asked).toBe(0);
  });
  test("one under another one's name is not carried out: it does not read", async () => {
    const w = world(), s = w.save(), other = join(w.dir, requestFile(requestIdOf("c".repeat(64)))); renameSync(join(w.dir, requestFile(s.requestId)), other);
    await w.keeper().look(); expect(w.said.some((l) => l.includes("does not read"))).toBe(true); expect(w.calls).toEqual([]); expect(moveHolds(w.dir, () => w.now).agent("home", "one")).toBe(false);
  });
  test("one that does not read is said once and stays, and the others wait", async () => {
    const w = world(), bad = join(w.dir, ".account-move-" + "c".repeat(16) + ".json"), s = w.save(), k = w.keeper(); writeFileSync(bad, "{"); await k.look(); await k.look();
    expect(w.said.filter((l) => l.includes("does not read")).length).toBe(1); expect(readFileSync(bad, "utf8")).toBe("{"); expect(w.says(s)).toBe("pending host");
  });
});

test("two slow usage reads leave one waiting state, then a quick read sends once", async () => {
  const w = world(), s = w.save(), k = w.keeper(), free: boolean[] = [];
  let reads = 0;
  w.port.moveReading = async () => {
    const lock = await tryFlock(join(w.dir, "journal", ".index.lock"), 0);
    free.push(lock !== "busy");
    if (lock !== "busy") await lock();
    if (++reads <= 2) await Bun.sleep(QUESTION_MS + 100);
    return { at: w.iso(), key: "sub:2", windows: [] };
  };
  for (let i = 0; i < 2; i++) {
    await k.look();
    expect(w.says(s)).toBe("pending host");
    expect(w.got(s).revision).toBe(2);
    expect(w.calls).toHaveLength(0);
  }
  await k.look();
  expect(w.says(s)).toBe("moving switch");
  await Bun.sleep(200);
  expect(w.calls).toHaveLength(1);
  expect(free).toEqual([true, true, true]);
}, 2 * QUESTION_MS + 5_000);

test("usage has its own five seconds even when it takes longer than the gate", async () => {
  const w = world(), s = w.save(), read = w.port.moveReading!;
  w.port.moveReading = async (...args) => { await Bun.sleep(GATE_MS + 100); return read(...args); };
  await w.keeper().look();
  expect(w.says(s)).toBe("moving switch");
  expect(w.calls).toHaveLength(1);
}, QUESTION_MS + 3_000);

test("restart checks route, birth, workspace and failed destination before withdrawal", async () => {
  for (const change of ["server", "birth", "workspace", "destination"]) {
    const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
    w.now += 11 * MIN;
    if (change === "server") w.server = "other";
    if (change === "birth") w.agents[0]!.createdAt = w.iso();
    if (change === "workspace") w.agents[0]!.workspaceId = "other";
    if (change === "destination") w.queue.push({ id: s.asked, to: "sun", failed: true });
    await w.keeper().look();
    expect(w.says(s)).toBe("unknown reply_lost");
    expect(w.calls).toEqual([]);
  }
});

test("cleanup never cuts the middle, and a followed pending request still expires", async () => {
  const w = world(), a = w.save({ state: "unknown", code: "reply_lost", sent: w.iso() });
  const b = w.save({ last: a.requestId, state: "refused", code: "waited" }, "b");
  const c = w.save({ last: b.requestId }, "c");
  w.save({ last: c.requestId, state: "refused", code: "waited" }, "d");
  w.now += 31 * 24 * 60 * MIN;
  await w.keeper().look();
  expect(existsSync(join(w.dir, requestFile(b.requestId)))).toBe(true);
  expect(w.says(c)).toBe("refused waited");
  expect(() => w.save({ last: a.requestId })).toThrow();
});

test("an omitted agent and an arrival with the switch queued cannot prove completion", async () => {
  const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
  const h = moveHolds(w.dir, () => w.now), k = w.keeper();
  w.now += 11 * MIN;
  w.queue.push({ id: s.asked, to: s.to });
  const a = w.agents.shift()!;
  await k.look(); expect(h.agent("home", "one")).toBe(true);
  a.provider = s.to; w.agents.push(a);
  await k.look(); expect(w.says(s)).toBe("unknown no_reply");
  w.queue = []; await k.look(); expect(h.agent("home", "one")).toBe(false);
});

test("a broken middle cannot strand the latest moving or pending request", async () => {
  for (const state of ["moving", "pending"] as const) {
    const w = world(), a = w.save({ state: "refused", code: "waited" });
    const b = w.save({ last: a.requestId, state: "refused", code: "waited" }, "b");
    const c = w.save({ last: b.requestId, ...(state === "moving" ? { state, code: "switch", sent: w.iso(), queued: true } : {}) }, "c");
    writeFileSync(join(w.dir, requestFile(b.requestId)), "{");
    w.now += 61 * MIN;
    await w.keeper().look();
    expect(w.says(c)).toBe(state === "moving" ? "unknown reply_lost" : "refused waited");
    expect(w.calls).toEqual([]);
    w.now += HOLD_MS;
    expect(moveHolds(w.dir, () => w.now).agent("home", c.agentId)).toBe(false);
  }
});

test("a backward clock cannot prove absence early", async () => {
  const x = world(), lost = x.save({ state: "unknown", code: "reply_lost", sent: x.iso(), queued: true });
  x.now -= 11 * MIN;
  await x.keeper().look(); expect(x.says(lost)).toBe("unknown reply_lost");
});

const intact = { epoch: "e", reset: false, gap: false, staleCursor: false, hasNewer: false, hasOlder: false };
test("a gap on the first or an older page cannot prove not_taken or declined", async () => {
  for (const older of [false, true]) for (const declined of [false, true]) {
    const w = world(), s = w.save(declined ? {} : { state: "moving", code: "switch", sent: w.iso(), queued: true });
    w.now += 11 * MIN;
    w.does = "refused";
    w.port.messageStands = portOn({ listAgentQueue: async () => ({ items: [] }), fetchAgentTimeline: async (_: string, o: { direction: string }) => ({
      ...intact, entries: [{ timestamp: w.iso(), item: { type: "assistant_message", text: "ok" } }],
      ...(older && o.direction === "tail" ? { hasOlder: true, startCursor: { epoch: "e", seq: 5 } } : { gap: true }),
    }) }).messageStands;
    await w.keeper().look();
    expect([older, declined, w.says(s)]).toEqual([older, declined, "unknown reply_lost"]);
  }
});
test("a broken tail cannot prove done even with the switch, answer and successful tool call", async () => {
  for (const flag of ["gap", "reset", "staleCursor", "hasNewer"]) {
    const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
    w.agents[0]!.provider = s.to;
    const entries = [{ type: "user_message", clientMessageId: s.asked }, { type: "provider_switch", toProvider: s.to },
      { type: "assistant_message", text: "yes" }, { type: "tool_call", status: "completed", mcp: { server: "mission", tool: "road" } }].map(item => ({ timestamp: w.iso(), item }));
    w.port.timeline = portOn({ fetchAgentTimeline: async () => ({ ...intact, entries, [flag]: true }) }).timeline;
    await w.keeper().look();
    expect([flag, w.says(s)]).toEqual([flag, "moving tools"]);
    w.now += 11 * MIN;
    await w.keeper().look();
    expect([flag, w.says(s)]).toEqual([flag, "unknown no_reply"]);
  }
});

test("a damaged pending request with dispatch evidence cannot send a second switch", async () => {
  const w = world(), s = w.save();
  w.does = "lost";
  await w.keeper().look();
  expect(w.says(s)).toBe("unknown reply_lost");
  const file = join(w.dir, requestFile(s.requestId));
  writeFileSync(file, JSON.stringify({ ...w.got(s), state: "pending", code: "queued" }));
  w.queue = [];
  await w.keeper().look();
  expect(w.calls).toHaveLength(1);
  expect(w.said.some(l => l.includes("does not read"))).toBe(true);
});

test("one unread tail before the deadline waits for a whole one without going unknown", async () => {
  const w = world(), s = w.save(), k = w.keeper();
  await k.look(); w.carry(); w.road(); w.word();
  w.slow = async () => { throw new Error("timeline unavailable"); };
  await k.look();
  expect(w.says(s)).toBe("moving tools");
  expect(w.got(s).there).toBe(true);
  w.slow = async () => {};
  await k.look();
  expect(w.says(s)).toBe("moved done");
  expect(w.calls).toHaveLength(1);
});


test("a lost initial memory write cannot lose six hours after a completed move", async () => {
  const w = world(), s = w.save(), file = memoryFile(join(w.dir, "memory.json")), holds = moveHolds(w.dir, () => w.now);
  const m = accountMemory(() => w.now, { read: file.read, write: () => { throw new Error("full"); } }, undefined, holds);
  const k = w.keeper({ sent: x => m.person(x.place, { id: x.agentId, updatedAt: x.seen }, x.from, x.to, x.requestId) });
  await k.look(); w.carry(); w.road(); w.word(); await k.look();
  expect(w.says(s)).toBe("moved done");
  const restart = () => accountMemory(() => w.now, file, undefined, holds), a = w.agents[0]!;
  let sent = 0;
  expect(await restart().move("rotation", "home", w.port, a, "sun", async () => { sent++; })).toContain("6 h");
  expect(sent).toBe(0);
  w.now += HOLD_MS - 1;
  expect(restart().personHeld("home", a).why).toContain("6 h");
  w.now++;
  expect(restart().personHeld("home", a).why).toBe("");
});

for (const failure of ["refused", "offline", "unread"]) test("personal mail retry without rotation after restart, " + failure, async () => {
  const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
  const file = memoryFile(join(w.dir, "memory.json")), open = () => accountMemory(() => w.now, file, undefined, moveHolds(w.dir, () => w.now));
  const keeper = (m: ReturnType<typeof open>) => w.keeper({
    mail: m,
    back: async (x, p) => { m.personStays(x.place, x.agentId); await m.behind(x.place, x.agentId, p.letGo, x.requestId); },
  });
  const m = open();
  m.person(s.place, w.agents[0]!, s.from, s.to, s.requestId);
  w.queue.push({ id: s.asked, to: s.to, failed: true });
  let reads = 0, promoted = 0;
  w.port.letGo = portOn({
    listAgentQueue: async () => {
      reads++;
      if (reads === 1 && failure === "offline") throw new Error("offline");
      if (reads === 1 && failure === "unread") return {};
      return { items: [{ id: "mail", held: true }] };
    },
    promoteAgentQueueItem: async () => { if (failure === "refused" && reads === 2) return { promoted: false }; promoted++; return { promoted: true }; },
  }).letGo;
  await keeper(m).look();
  expect(w.says(s)).toBe("refused declined");
  const first = failure === "refused" ? 2 : 1;
  expect([reads, promoted]).toEqual([first, 0]);
  const k = keeper(open());
  w.server = "another"; await k.look(); expect(reads).toBe(first);
  w.server = s.server; await k.look(); await k.look(); await keeper(open()).look();
  expect([reads, promoted]).toEqual([first + 2, 1]);
  expect(w.calls).toEqual(["withdraw " + s.asked]);
});

for (const delay of [0, HOLD_MS + MIN]) test("mail outlives a lost withdrawal reply without changing the request, delay " + delay, async () => {
  const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
  const file = memoryFile(join(w.dir, "memory.json")), open = () => accountMemory(() => w.now, file, undefined, moveHolds(w.dir, () => w.now));
  const m = open(), a = w.agents[0]!;
  m.person(s.place, a, s.from, s.to, s.requestId);
  w.queue.push({ id: s.asked, to: s.to, failed: true });
  w.port.withdrawQueued = async () => { w.queue = []; throw new Error("reply lost"); };
  await w.keeper({ mail: m }).look();
  expect(w.says(s)).toBe("unknown reply_lost");
  w.now += delay;
  let queued = true, attempts = 0;
  a.lastError = "the turn failed";
  w.stands = "unread";
  w.port.letGo = portOn({
    listAgentQueue: async () => ({ items: [...(queued ? [{ id: s.asked, providerSwitch: { provider: s.to } }] : []), { id: "mail", held: true }] }),
    promoteAgentQueueItem: async () => ({ promoted: ++attempts > 1 }),
  }).letGo;
  const again = open(), k = w.keeper({ mail: again });
  await again.behind(s.place, a.id, w.port.letGo);
  await k.look();
  expect([attempts, again.awaiting(s.place, a.id, s.requestId)]).toEqual([0, true]);
  queued = false;
  if (delay) { a.provider = "other"; await k.look(); expect(attempts).toBe(0); }
  a.provider = s.from;
  const before = w.says(s);
  await k.look(); await k.look(); await k.look();
  expect([attempts, open().awaiting(s.place, a.id, s.requestId)]).toEqual([2, false]);
  expect(w.says(s)).toBe(before);
  expect(w.calls).toEqual([]);
});

for (const lost of ["withdraw", "promote"]) for (const left of ["gone", "one", "both", "unread ids"]) test("a personal reminder respects a later Stop, lost " + lost + ", originals " + left, async () => {
  const w = world(), s = w.save({ state: "moving", code: "switch", sent: w.iso(), queued: true });
  const file = memoryFile(join(w.dir, "memory.json")), open = () => accountMemory(() => w.now, file, undefined, moveHolds(w.dir, () => w.now));
  const m = open(), promoted: string[] = [];
  m.person(s.place, w.agents[0]!, s.from, s.to, s.requestId);
  const mail = (id: string) => ({ id, held: true, state: "queued" });
  let items: ReturnType<typeof mail>[] = [mail("first"), mail(left === "unread ids" ? "" : "second")];
  let queued = true;
  const port = portOn({
    listAgentQueue: async () => ({ held: true, items: queued ? [{ ...mail(s.asked), providerSwitch: { provider: s.to } }, ...items] : items }),
    withdrawAgentQueueItem: async () => { queued = false; if (lost === "withdraw") throw new Error("lost reply"); return { withdrawn: true }; },
    promoteAgentQueueItem: async (_: string, key: string) => { promoted.push(key); if (promoted.length === 1 && lost === "promote") throw new Error("lost reply"); return { promoted: true }; },
  });
  Object.assign(w.port, { failedSwitch: port.failedSwitch, switching: port.switching, withdrawQueued: port.withdrawQueued, letGo: port.letGo });
  await w.keeper({ mail: m,
    back: async (x, p) => { m.personStays(x.place, x.agentId); await m.behind(x.place, x.agentId, p.letGo, x.requestId); } }).look();
  expect(w.says(s)).toBe(lost === "withdraw" ? "unknown reply_lost" : "refused declined");
  const initial = lost === "promote" && left !== "unread ids" ? ["second"] : [];
  expect(promoted).toEqual(initial);
  expect(open().awaiting(s.place, s.agentId, s.requestId)).toBe(left !== "unread ids");
  w.now += HOLD_MS + MIN;
  const remain = left === "one" ? ["first"] : left === "both" ? ["first", "second"] : [];
  items = [...remain, "later-stop"].map(mail);
  await w.keeper({ mail: open() }).look();
  expect(promoted).toEqual(initial);
  expect(open().awaiting(s.place, s.agentId, s.requestId)).toBe(remain.length > 0);
  items = remain.map(mail);
  await w.keeper({ mail: open() }).look();
  expect(promoted).toEqual([...initial, ...remain.slice(-1)]);
  expect(open().awaiting(s.place, s.agentId, s.requestId)).toBe(false);
});

test("a personal reminder checks again for a Stop immediately before promoting", async () => {
  const m = accountMemory();
  m.takesOut("home", "one", { request: "request", ids: ["original"] });
  let reads = 0, promoted = 0;
  const p = portOn({
    listAgentQueue: async () => ({ items: (++reads === 1 ? ["original"] : ["original", "later-stop"]).map(id => ({ id, held: true })) }),
    promoteAgentQueueItem: async () => { promoted++; return { promoted: true }; },
  });
  await m.behind("home", "one", p.letGo, "request");
  expect([reads, promoted, m.awaiting("home", "one", "request")]).toEqual([2, 0, true]);
});
