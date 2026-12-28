// The controller's side of a move that a person asked for (server/move-keeper.ts), on a made-up Paseo. No agent, no account, no timer:
// each test calls the looks itself and moves the clock.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tryFlock } from "../server/core/lock.ts";
import { keepMoves, type KeepMoves, type MovePort, moveWord } from "../server/move-keeper.ts";
import { RecoveryRefused } from "../server/recovery-receipt.ts";
import { answerOf, HOLD_MS, holds, requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import type { Review } from "../src/mission/move-check.ts";

const T0 = Date.UTC(2026, 2, 1, 12), MIN = 60_000, dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const born = new Date(T0 - 86_400_000).toISOString();
const agent = (id = "one") => ({ id, provider: "ink", status: "idle", busy: false, createdAt: born, workspaceId: "work", cwd: "/work", model: "sonnet", mode: "auto", thinking: "high", lastError: "", labels: { role: "lead" }, asks: [] as unknown[] });
function world() {
  const dir = mkdtempSync(join(tmpdir(), "move-keeper-")); dirs.push(dir);
  mkdirSync(join(dir, "journal"));
  const w = {
    dir, now: T0, agents: [agent()], calls: [] as string[], items: [] as object[], queue: [] as { id: string; to: string; failed?: true }[], seen: new Set<string>(), stands: "" as "" | "unread",
    // what the one switch does: it goes, it is refused, its answer is lost
    does: "goes" as "goes" | "lost" | "refused" | "nothing", up: true, withdraws: true, clear: true, other: false, called: 0, said: [] as string[], sent: [] as string[],
    models: [{ id: "sonnet", names: [] as string[], efforts: ["high"] }] as { id: string; names: string[]; efforts: string[] }[] | null, modes: ["auto"],
    look: { code: "account", ok: true, message: "ok" }, canMove: true, canWait: false, checkId: "", reviewed: 0, during: () => {},
    iso: (ms = 0) => new Date(w.now + ms).toISOString(),
  };
  const port = {
    agents: async () => structuredClone(w.agents),
    switchProvider: async (id: string, to: { provider: string }, text: string, message: string) => {
      w.calls.push([id, to.provider, message].join(" ")); w.during();
      if (w.does === "refused") throw new RecoveryRefused("declined");
      if (w.does === "nothing") throw new Error("cut");
      w.seen.add(message); w.queue.push({ id: message, to: to.provider });
      if (w.does === "lost") throw new Error("cut");
      expect(text).toBe(moveWord({ from: "ink", to: "sky" }));
    },
    switching: async () => w.queue.length > 0, failedSwitch: async () => { const q = w.queue[0]; return q?.failed ? { id: q.id, to: q.to } : null; },
    withdrawQueued: async (_: string, id: string) => { w.calls.push("withdraw " + id); if (w.withdraws) w.queue = w.queue.filter((q) => q.id !== id); return w.withdraws; },
    messageStands: async (_: string, id: string) => w.stands || (w.seen.has(id) ? "seen" : "none"),
    timeline: async () => structuredClone(w.items), moveModels: async () => { if (!w.models) throw new Error("no"); return w.models; }, providerModes: async () => ({ sky: w.modes }), moveQueueClear: async () => w.clear,
  } as unknown as MovePort;
  const keeper = (more: Partial<KeepMoves> = {}) => keepMoves({ ledgerDir: dir, everyMs: 0, now: () => w.now, say: (l) => { w.said.push(l); },
    ports: async () => ({ ports: w.up ? [{ name: "home", id: "home", port }] : [{ name: "home", error: "away" }], close: async () => {} }),
    review: async (s) => { w.reviewed++; return { agentId: s.agentId, from: "ink", to: "sky", checks: [w.look], stays: [], canMove: w.canMove, canWait: w.canWait, requestId: null, until: null, checkId: w.checkId || s.checkId } satisfies Review; },
    other: async () => w.other, sent: (s) => { w.sent.push(s.requestId); }, called: () => w.called, ...more });
  const save = (more: Partial<Saved> = {}, digit = "a"): Saved => {
    const checkId = digit.repeat(64), id = requestIdOf(checkId), at = w.iso();
    const s: Saved = { version: 1, requestId: id, checkId, mission: "journal/index", part: "lead", from: "ink", to: "sky", place: "home", server: "local", agentId: "one", born, gen: "1", workspace: "work", logins: ["sub:1", "sub:2"],
      model: "sonnet", mode: "auto", thinking: "high", state: "pending", code: "queued", revision: 1, at, since: at, looked: at, asked: "account-" + id, ...more };
    writeFileSync(join(dir, requestFile(id)), requestText(s), { mode: 0o600 });
    return s;
  };
  const got = (s: Saved): Saved => JSON.parse(readFileSync(join(dir, requestFile(s.requestId)), "utf8"));
  const says = (s: Saved): string => { const g = got(s); return g.state + " " + g.code; };
  /** Paseo carries the queued switch out: the agent is on the new account. */
  const carry = () => { const q = w.queue.shift()!; w.agents[0]!.provider = q.to; w.items = [{ type: "assistant_message", at: w.iso(-MIN) }, { type: "provider_switch", at: w.iso(), to: q.to }, { type: "user_message", at: w.iso() }]; };
  const road = () => w.items.push({ type: "tool_call", at: w.iso(), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "completed" } });
  const word = () => w.items.push({ type: "assistant_message", at: w.iso() });
  const no = (code: string, message = "no") => { w.look = { code, ok: false, message }; w.canMove = false; w.canWait = false; };
  return Object.assign(w, { keeper, save, got, says, carry, road, word, no, port });
}

describe("before the switch", () => {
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
    for (const [code, want] of [["host", "host"], ["daemon", "host"], ["read", "host"], ["unreadable", "host"], ["pending", "guard"], ["other", "other_move"]] as const) { w.no(code); await k.look(); expect(w.says(s)).toBe("pending " + want); }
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
    for (const [change, line] of [[(w: ReturnType<typeof world>) => { w.models = []; }, "The new account does not have this model."], [(w: ReturnType<typeof world>) => { w.models![0]!.efforts = ["low"]; }, "The new account does not have this effort for this model."],
      [(w: ReturnType<typeof world>) => { w.models = null; }, "The models of the new account could not be read."], [(w: ReturnType<typeof world>) => { w.modes = []; }, "The new account does not have this permission mode."]] as const) {
      const w = world(), s = w.save(); change(w); await w.keeper().look(); expect(w.says(s)).toBe("refused model"); expect(answerOf(w.got(s), w.now).reason.message).toBe(line); expect(w.calls).toEqual([]);
    }
  });
  test("a mission whose lock is held is left for the next look", async () => {
    const w = world(), s = w.save(), k = w.keeper(), free = await tryFlock(join(w.dir, "journal", ".index.lock"), 0);
    if (free === "busy") throw new Error("the lock was not free");
    await k.look(); expect(w.says(s)).toBe("pending queued"); expect(w.calls).toEqual([]);
    await free(); await k.look(); expect(w.says(s)).toBe("moving switch");
  });
  test("one that another command ended after the files were listed is not carried out", async () => {
    const w = world(), s = w.save(), k = w.keeper({ ports: async () => { w.save({ state: "refused", code: "ended" }); return { ports: [{ name: "home", id: "home", port: w.port }], close: async () => {} }; } });
    await k.look(); expect(w.says(s)).toBe("refused ended"); expect(w.calls).toEqual([]);
  });
  test("one at a time on a Paseo, in the order asked", async () => {
    const w = world(); w.agents.push(agent("two"));
    const first = w.save(); w.now += 1000; const second = w.save({ agentId: "two", part: "doer" }, "b"), k = w.keeper();
    await k.look(); expect([w.says(first), w.says(second)]).toEqual(["moving switch", "pending other_move"]); expect(w.calls.length).toBe(1);
    w.carry(); w.road(); w.word(); await k.look(); expect(w.says(first)).toBe("moved done"); expect(w.says(second)).toBe("moving switch"); expect(w.calls.length).toBe(2);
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
    for (const [more, want] of [[(w: ReturnType<typeof world>) => { w.road(); }, "unknown no_reply"], [(w: ReturnType<typeof world>) => { w.word(); }, "unknown no_tools"], [(w: ReturnType<typeof world>) => { w.word(); w.road(); w.agents[0]!.lastError = "limit"; }, "unknown no_reply"],
      [(w: ReturnType<typeof world>) => { w.items.push({ type: "assistant_message", at: w.iso(), error: true }); w.road(); }, "unknown no_reply"], [(w: ReturnType<typeof world>) => { w.word(); w.items.push({ type: "tool_call", at: w.iso(), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "failed" } }); }, "unknown no_tools"],
      [(w: ReturnType<typeof world>) => { w.word(); w.road(); w.agents[0]!.model = "haiku"; }, "unknown other_account"]] as const) {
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
    const b = await out(); b.w.carry(); b.w.items.unshift({ type: "tool_call", at: b.w.iso(-MIN), tool: { name: "mcp__mission__road", server: "mission", tool: "road", status: "completed" } }); b.w.word(); await b.k.look(); expect(b.w.says(b.s)).toBe("moving tools");
    b.w.called = b.w.now + 1; await b.k.look(); expect(b.w.says(b.s)).toBe("moved done");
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
    const b = await out(); b.w.carry(); b.w.word(); b.w.now += 10 * MIN; await b.k.look(); b.w.now += MIN; b.w.no("host"); const next = b.w.save({ from: "sky", to: "ink" }, "b"); b.w.road(); await b.k.look(); expect(b.w.says(b.s)).toBe("unknown no_tools"); expect(b.w.says(next)).toBe("pending host");
  });
  test("a daemon that does not answer for 10 minutes", async () => {
    const { w, s, k } = await out(); w.up = false; w.now += 9 * MIN; await k.look(); expect(w.says(s)).toBe("moving switch"); w.now += MIN; await k.look(); expect(w.says(s)).toBe("unknown reply_lost");
  });
});

describe("the files", () => {
  test("with none open no port is asked for; a final one goes after 30 days", async () => {
    const w = world(), s = w.save({ state: "moved", code: "done" }); let asked = 0; const k = w.keeper({ ports: async () => { asked++; return { ports: [], close: async () => {} }; } });
    w.now += 30 * 24 * 60 * MIN - 1; await k.look(); expect(existsSync(join(w.dir, requestFile(s.requestId)))).toBe(true); w.now++; await k.look(); expect(existsSync(join(w.dir, requestFile(s.requestId)))).toBe(false); expect(asked).toBe(0);
  });
  test("one that does not read is said once and stays, and the others go on", async () => {
    const w = world(), bad = join(w.dir, ".account-move-" + "c".repeat(16) + ".json"), s = w.save(), k = w.keeper(); writeFileSync(bad, "{"); await k.look(); await k.look();
    expect(w.said.filter((l) => l.includes("does not read")).length).toBe(1); expect(readFileSync(bad, "utf8")).toBe("{"); expect(w.says(s)).toBe("moving switch");
  });
});
