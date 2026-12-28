// Idle compaction (server/compact.ts, src/mission/compact.ts): an idle Claude agent with a big context gets "/compact"
// once in each idle gap, 45..56 minutes after its last model call (its timeline's; updatedAt when there is none), from
// Mission's daemon and each linked host.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { compactOf } from "../../server/core/config.ts";
import { type CompactPort, keepCompacts } from "../../server/compact.ts";
import { portOn } from "../../server/daemon-port.ts";
import { compactCandidates, compactFamily, type Handled, type LastCall, lastModelCall, missionOver, planCompacts } from "../../src/mission/compact.ts";
import { cfg } from "../../src/mission/deps.ts";
import type { Config, Line, PortAgent, PortTimelineItem } from "../../src/mission/types.ts";

type PlanIn = { agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, Handled>; calls: Record<string, LastCall> };
const plan = operation({ label: "test.compact.plan", depends: { planCompacts }, run: ({ planCompacts }, { input }: { input: PlanIn }) => planCompacts.run({ input }) });
const pick = operation({ label: "test.compact.candidates", depends: { compactCandidates }, run: ({ compactCandidates }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string> } }) => compactCandidates.run({ input }) });
const family = operation({ label: "test.compact.family", depends: { compactFamily }, run: ({ compactFamily }, { input }: { input: { provider: string; bases: Record<string, string> } }) => compactFamily.run({ input }) });
const last = operation({ label: "test.compact.last", depends: { lastModelCall }, run: ({ lastModelCall }, { input }: { input: { items: PortTimelineItem[] } }) => lastModelCall.run({ input }) });
const ended = operation({ label: "test.compact.over", depends: { missionOver }, run: ({ missionOver }, { input }: { input: { lines: Line[] } }) => missionOver.run({ input }) });
const probe = capsule({ label: "probe", config: { cfg }, exports: { plan, pick, family, last, ended } });

const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const CLAUDE = { fromMin: 45, toMin: 56, minTokens: 100_000 }, CODEX = { fromMin: 26, toMin: 29, minTokens: 100_000 };
// Claude only, so the Claude cases read alone; both: the defaults of "compact": {}
const on: Config = { ...base, compact: { claude: CLAUDE, skipLabels: ["role=hub-queue-worker"] } };
const both: Config = { ...base, compact: { claude: CLAUDE, codex: CODEX, skipLabels: ["role=hub-queue-worker"] } };
const NOW = Date.parse("2026-12-21T09:00:00Z");
const ago = (min: number, now = NOW): string => new Date(now - min * 60_000).toISOString();

const LEAD = { role: "lead", project: "p", mission: "m" };
const agent = (id: string, o: Partial<PortAgent> = {}): PortAgent => ({ id, title: null, status: "idle", labels: LEAD, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: ago(600), background: false, provider: "claude/claude-opus-5-5", updatedAt: ago(50), contextTokens: 200_000, busy: false, ...o });

/** a scope of the probe that records its exits */
const open = async (c: Config) => {
  const p = probe({ cfg: c });
  return { p, live: await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready };
};
type Open = Awaited<ReturnType<typeof open>>;
/** runs one export of the probe in a scope that records its exits */
async function inScope<T>(c: Config, f: (live: Open["live"], p: Open["p"]) => T): Promise<T> {
  const { p, live } = await open(c);
  try { return f(live, p); } finally { await live.close(); }
}
const planned = (c: Config, agents: PortAgent[], o: Partial<PlanIn> = {}): Promise<string[]> =>
  inScope(c, (live, p) => live.run(p.plan, { input: { agents, bases: {}, now: NOW, handled: {}, calls: {}, ...o } }).map((d) => d.id));

test("no compact in the config: nothing is due, no candidate", async () => {
  expect(await planned(base, [agent("a1")])).toEqual([]);
  expect(await inScope(base, (live, p) => live.run(p.pick, { input: { agents: [agent("a1")], bases: {} } }))).toEqual([]);
});

test("the candidates, before the clock: idle Claude leads with a big context, whatever their last call", async () => {
  const lead = agent("a1", { updatedAt: ago(1) });
  const got = await inScope(on, (live, p) => live.run(p.pick, { input: { agents: [lead, agent("a2", { contextTokens: 5 })], bases: {} } }));
  expect(got).toEqual([lead]);
});

test("the due window: from fromMin (inside) to toMin (outside) after the last model call", async () => {
  const agents = [agent("early", { updatedAt: ago(44.9) }), agent("from", { updatedAt: ago(45) }), agent("mid", { updatedAt: ago(50) }),
    agent("last", { updatedAt: ago(55.9) }), agent("to", { updatedAt: ago(56) }), agent("late", { updatedAt: ago(120) }), agent("nodate", { updatedAt: undefined })];
  expect(await planned(on, agents)).toEqual(["from", "mid", "last"]);
});

test("the timeline's last call wins over updatedAt (a title or label change moves updatedAt); a compaction since: not due", async () => {
  // renamed 2 min ago, last model call 50 min ago: due by its call
  const renamed = agent("renamed", { updatedAt: ago(2) });
  expect(await planned(on, [renamed])).toEqual([]);
  expect(await planned(on, [renamed], { calls: { renamed: { at: ago(50), compacted: false } } })).toEqual(["renamed"]);
  expect(await planned(on, [renamed], { calls: { renamed: { at: ago(50), compacted: true } } })).toEqual([]);
  // no model item in the tail: updatedAt stands
  expect(await planned(on, [agent("old")], { calls: { old: { at: null, compacted: false } } })).toEqual(["old"]);
});

test("the last model call in a timeline tail: text, thinking or a tool call; a compaction after it is seen", async () => {
  const run = (items: PortTimelineItem[]): Promise<LastCall> => inScope(on, (live, p) => live.run(p.last, { input: { items } }));
  expect(await run([{ type: "user_message", at: "t1" }, { type: "tool_call", at: "t2" }, { type: "assistant_message", at: "t3" }, { type: "user_message", at: "t4" }]))
    .toEqual({ at: "t3", compacted: false });
  expect(await run([{ type: "reasoning", at: "t1" }, { type: "user_message", at: "t2" }, { type: "compaction", at: "t3" }])).toEqual({ at: "t1", compacted: true });
  expect(await run([{ type: "user_message", at: "t1" }])).toEqual({ at: null, compacted: false });
  expect(await run([])).toEqual({ at: null, compacted: false });
});

test("the context must be minTokens or more; no usage said: not due", async () => {
  expect(await planned(on, [agent("small", { contextTokens: 99_999 }), agent("edge", { contextTokens: 100_000 }), agent("none", { contextTokens: undefined })])).toEqual(["edge"]);
});

test("only an idle agent with nothing running, queued or waiting on a permission", async () => {
  expect(await planned(on, [agent("run", { status: "running" }), agent("err", { status: "error" }), agent("busy", { busy: true }), agent("idle")])).toEqual(["idle"]);
});

test("Claude: claude, a model after it, a profile whose extends chain leads to claude; with no codex window, codex and loops are skipped", async () => {
  const bases = { "claude-longterm": "claude", "claude-deep": "claude-longterm", "my-codex": "codex", loop1: "loop2", loop2: "loop1" };
  const agents = [agent("plain", { provider: "claude" }), agent("profile", { provider: "claude-longterm/claude-opus-5-5" }), agent("deep", { provider: "claude-deep" }),
    agent("codex", { provider: "codex/gpt-5.5" }), agent("other", { provider: "my-codex" }), agent("loop", { provider: "loop1" }), agent("none", { provider: undefined })];
  expect(await planned(on, agents, { bases })).toEqual(["plain", "profile", "deep"]);
  // with no bases from the daemon, a profile does not count
  expect(await planned(on, agents)).toEqual(["plain"]);
  expect(await inScope(on, (live, p) => live.run(p.family, { input: { provider: "self", bases: { self: "self" } } }))).toBe(null);
});

test("the harness: claude or codex by id or by an extends chain (a profile of a profile); others and loops are none", async () => {
  const bases = { "codex-work": "codex", "codex-deep": "codex-work", "claude-longterm": "claude", acp1: "acp", loop1: "loop2", loop2: "loop1" };
  const fam = (provider: string) => inScope(both, (live, p) => live.run(p.family, { input: { provider, bases } }));
  expect(await fam("codex/gpt-6.3-astra")).toBe("codex");
  expect(await fam("codex-deep/gpt-6.3-astra")).toBe("codex");
  expect(await fam("claude-longterm/claude-opus-5-5")).toBe("claude");
  expect(await fam("acp1")).toBe(null);
  expect(await fam("loop1")).toBe(null);
});

test("Codex: due 26..29 idle minutes after its last call with 100k tokens; Claude keeps 45..56", async () => {
  const bases = { "codex-work": "codex" };
  const cx = (id: string, o: Partial<PortAgent>) => agent(id, { provider: "codex/gpt-6.3-astra", ...o });
  const agents = [cx("early", { updatedAt: ago(25.9) }), cx("from", { updatedAt: ago(26) }), cx("last", { updatedAt: ago(28.9) }), cx("to", { updatedAt: ago(29) }), cx("late", { updatedAt: ago(33) }),
    cx("small", { updatedAt: ago(27), contextTokens: 99_999 }), cx("busy", { updatedAt: ago(27), busy: true }), cx("running", { updatedAt: ago(27), status: "running" }),
    agent("chain", { provider: "codex-work/gpt-6.3-astra", updatedAt: ago(27) }), agent("claude27", { updatedAt: ago(27) }), agent("claude50")];
  expect(await planned(both, agents, { bases })).toEqual(["from", "last", "chain", "claude50"]);
  // no codex window: no codex agent
  expect(await planned(on, agents, { bases })).toEqual(["claude50"]);
  const due = await inScope(both, (live, p) => live.run(p.plan, { input: { agents: [cx("x", { updatedAt: ago(27) })], bases: {}, now: NOW, handled: {}, calls: {} } }));
  expect(due).toEqual([{ id: "x", family: "codex", stamp: ago(27), tokens: 200_000, idleMin: 27 }]);
});

test("the context size: Codex with no context field goes by its input tokens; Claude with none is unknown, never due", async () => {
  const cx = (id: string, o: Partial<PortAgent>) => agent(id, { provider: "codex/gpt-6.3-astra", updatedAt: ago(27), contextTokens: undefined, ...o });
  const agents = [cx("cx-in", { inputTokens: 150_000 }), cx("cx-small", { inputTokens: 90_000 }), cx("cx-none", {}),
    agent("cl-in", { contextTokens: undefined, inputTokens: 900_000 }), agent("cl-ctx", { inputTokens: 5 })];
  expect(await planned(both, agents)).toEqual(["cx-in", "cl-ctx"]);
});

test("Codex timeline: the model call is the clock (a rename moves updatedAt); a compaction after it: not due", async () => {
  const renamed = agent("cx", { provider: "codex/gpt-6.3-astra", updatedAt: ago(1) });
  expect(await planned(both, [renamed])).toEqual([]);
  expect(await planned(both, [renamed], { calls: { cx: { at: ago(27), compacted: false } } })).toEqual(["cx"]);
  expect(await planned(both, [renamed], { calls: { cx: { at: ago(27), compacted: true } } })).toEqual([]);
});

test("Mission's leads only by default: a lead is compacted, a plain chat is not; everyone: true takes the chat", async () => {
  const agents = [agent("lead"), agent("chat", { labels: {} }), agent("half", { labels: { role: "lead", project: "p" } }), agent("worker", { labels: { role: "hub-queue-worker" } })];
  expect(await planned(on, agents)).toEqual(["lead"]);
  const all: Config = { ...on, compact: { claude: CLAUDE, skipLabels: ["role=hub-queue-worker"], everyone: true } };
  expect(await planned(all, agents)).toEqual(["lead", "chat", "half"]);
});

test("skipLabels leaves agents out: key=value, or key for any value", async () => {
  const agents = [agent("lead"), agent("tmp", { labels: { ...LEAD, scratch: "1" } }), agent("hub", { labels: { ...LEAD, role: "hub-queue-worker" } })];
  expect(await planned(on, agents)).toEqual(["lead", "tmp"]);
  const narrow: Config = { ...on, compact: { claude: CLAUDE, skipLabels: ["scratch"] } };
  expect(await planned(narrow, agents.slice(0, 2))).toEqual(["lead"]);
});

test("a mission is over when done, and a retired mission stays parked until start", async () => {
  const run = (lines: Line[]) => inScope(on, (live, p) => live.run(p.ended, { input: { lines } }));
  const leg = (id: string, state: string): Line => ({ t: "2026-12-21T08:00:00Z", by: "x", kind: "leg", leg: id, state, text: id });
  expect(await run([leg("a", "done"), leg("b", "cut")])).toEqual({ over: true, why: "its mission is done" });
  expect(await run([leg("a", "done"), leg("b", "next")])).toEqual({ over: false, why: "" });
  expect(await run([leg("a", "now"), { t: "x", by: "x", stream: "-", kind: "step", text: "retired: 0 open streams parked; claims freed: none" }])).toEqual({ over: true, why: "its mission is parked" });
  expect(await run([])).toEqual({ over: false, why: "" });
  // retire writes its worktree step after the retired line, at the same time: still parked
  const retired: Line = { t: "2026-12-21T08:30:00Z", by: "x", stream: "-", kind: "step", text: "retired: 0 open streams parked; claims freed: none" };
  const gone: Line = { t: "2026-12-21T08:30:00Z", by: "x", stream: "-", kind: "step", text: "worktree gone: /w" };
  expect(await run([leg("a", "now"), retired, gone])).toEqual({ over: true, why: "its mission is parked" });
  const later = { ...retired, t: "2026-12-21T09:00:00Z" };
  const notes = [retired, gone, { ...later, kind: "note", leg: "a", text: "human: yes A" }, leg("a", "now"),
    { ...later, text: "worktree made: /w on m; the next lead starts there" }];
  expect(await run(notes)).toEqual({ over: true, why: "its mission is parked" });
  expect(await run([...notes, { ...later, text: "worktree: /w on m", pending: true }])).toEqual({ over: true, why: "its mission is parked" });
  expect(await run([...notes, { ...later, text: "restarted: mission start" }])).toEqual({ over: false, why: "" });
  // Before explicit restart steps a worktree taken by start was its word.
  expect(await run([leg("a", "now"), retired, gone, { t: "2026-12-21T09:00:00Z", by: "y", stream: "-", kind: "step", text: "worktree: /w on m" }])).toEqual({ over: false, why: "" });
});

test("once in each idle gap: no second /compact until a new call (timeline: a call after the send)", async () => {
  const sent: Handled = { stamp: ago(100), sentAt: NOW - 50 * 60_000, low: 200_000 };
  // the timeline says the call handled: not due
  expect(await planned(on, [agent("a1", { updatedAt: ago(48) })], { handled: { a1: sent }, calls: { a1: { at: ago(100), compacted: false } } })).toEqual([]);
  // a call after the send: due
  expect(await planned(on, [agent("a1", { updatedAt: ago(46) })], { handled: { a1: sent }, calls: { a1: { at: ago(46), compacted: false } } })).toEqual(["a1"]);
});

test("with no timeline, the compaction that moves updatedAt is no new call: a rise from the least context, or a user message after the send, is", async () => {
  // sent 100 min ago; the compaction moved updatedAt to 50 min ago and left 150k (still over minTokens)
  const sent: Handled = { stamp: ago(150), sentAt: NOW - 100 * 60_000, low: 150_000 };
  const after = { updatedAt: ago(50), contextTokens: 150_000 };
  expect(await planned(on, [agent("a1", after)], { handled: { a1: sent } })).toEqual([]);
  // the "/compact" itself is a user message just after the send: still no new call
  expect(await planned(on, [agent("a1", { ...after, lastUserMessageAt: new Date(sent.sentAt + 5_000).toISOString() })], { handled: { a1: sent } })).toEqual([]);
  // a new turn: the context grew, or a user message came later
  expect(await planned(on, [agent("a1", { ...after, contextTokens: 160_000 })], { handled: { a1: sent } })).toEqual(["a1"]);
  expect(await planned(on, [agent("a1", { ...after, lastUserMessageAt: ago(60) })], { handled: { a1: sent } })).toEqual(["a1"]);
  // no change since the send: nothing
  expect(await planned(on, [agent("a1", { ...after, updatedAt: ago(100.5), contextTokens: 300_000 })], { handled: { a1: sent } })).toEqual([]);
});

test("the config word: {} gives both harnesses' defaults; a harness's window, false, null, 0 or off to turn it off; the flat form is Claude only", () => {
  const dflt = { claude: CLAUDE, codex: CODEX, skipLabels: ["role=hub-queue-worker"] };
  expect(compactOf({})).toEqual({ compact: dflt });
  expect(compactOf({ codex: { fromMin: 20, toMin: 29 }, claude: false })).toEqual({ compact: { codex: { fromMin: 20, toMin: 29, minTokens: 100_000 }, skipLabels: ["role=hub-queue-worker"] } });
  expect(compactOf({ claude: { minTokens: 200_000 }, codex: false })).toEqual({ compact: { claude: { ...CLAUDE, minTokens: 200_000 }, skipLabels: ["role=hub-queue-worker"] } });
  for (const off of [false, null, 0, "off"]) expect(compactOf({ codex: off })).toEqual({ compact: { claude: CLAUDE, skipLabels: ["role=hub-queue-worker"] } });
  // the flat form: Claude's window, and Codex off (an old config never turns it on beside the box plugin)
  expect(compactOf({ fromMin: 40, toMin: 50, minTokens: 200_000, skipLabels: ["role=lead", 3, ""] })).toEqual({ compact: { claude: { fromMin: 40, toMin: 50, minTokens: 200_000 }, skipLabels: ["role=lead"] } });
  expect(compactOf({ fromMin: 60, toMin: 50, minTokens: "x" })).toEqual({ compact: { claude: CLAUDE, skipLabels: ["role=hub-queue-worker"] } });
  expect(compactOf({ skipLabels: [] })).toEqual({ compact: { ...dflt, skipLabels: [] } });
  expect(compactOf({ everyone: true })).toEqual({ compact: { ...dflt, everyone: true } });
  expect(compactOf({ everyone: "yes" })).toEqual({ compact: dflt });
  expect(compactOf({ codex: { fromMin: 40, toMin: 30 } })).toEqual({ compact: dflt });
  expect(compactOf(undefined)).toEqual({});
  expect(compactOf(true)).toEqual({});
  expect(compactOf([])).toEqual({});
});

test("the daemon port gives the context tokens, busy, the providers' bases and the timeline tail", async () => {
  const snap = (id: string, o: Record<string, unknown>) => ({ agent: { id, title: null, status: "idle", labels: {}, cwd: "/w", createdAt: ago(9), provider: "claude", ...o } });
  const asked: unknown[] = [];
  const client = {
    fetchAgents: async () => ({ entries: [
      snap("a", { lastUsage: { contextWindowUsedTokens: 123_000 }, activeTurn: null, nextTurnPending: false, pendingPermissions: [], lastUserMessageAt: "u1" }),
      snap("b", { nextTurnPending: true, lastUsage: { inputTokens: 140_000 } }), snap("c", { pendingPermissions: [{ id: "p" }] }), snap("d", { activeTurn: { turnId: "t", startedAt: null } }),
      snap("e", { waitingOn: 2 }), snap("f", { backgroundWork: { count: 1, runningCount: 0 } }), snap("g", { waitingOn: 0, backgroundWork: { count: 0 } }),
      snap("h", { backgroundWork: { count: 1, runningCount: 0, heartbeatCount: 1 } }),
    ], pageInfo: {} }),
    getDaemonConfig: async () => ({ config: { providers: { "claude-longterm": { extends: "claude" }, codex: { enabled: true }, x: null } } }),
    fetchAgentTimeline: async (id: string, opts: unknown) => {
      asked.push([id, opts]);
      return { epoch: "e", gap: false, reset: false, staleCursor: false, hasNewer: false, hasOlder: false, entries: [{ item: { type: "assistant_message", text: "hi" }, timestamp: "t1", seqStart: 1 }, { item: { type: "compaction" }, timestamp: "t2", seqStart: 2 }] };
    },
  };
  let queue = { held: false, items: [] as unknown[] };
  const queued = { ...client, listAgentQueue: async () => queue };
  const port = portOn(queued);
  const got = await port.agents("all");
  expect(got.map((a) => [a.id, a.contextTokens ?? null, a.inputTokens ?? null, a.busy])).toEqual([["a", 123_000, null, false], ["b", null, 140_000, true], ["c", null, null, true],
    ["d", null, null, true], ["e", null, null, true], ["f", null, null, true], ["g", null, null, false], ["h", null, null, false]]);
  expect(got.map((a) => a.lastUserMessageAt ?? null)).toEqual(["u1", null, null, null, null, null, null, null]);
  expect(await port.providerBases?.()).toEqual({ "claude-longterm": "claude" });
  expect((await port.timeline?.("a", 30))?.entries).toEqual([{ type: "assistant_message", at: "t1", proof: "reply" }, { type: "compaction", at: "t2" }]);
  expect(asked).toEqual([["a", { direction: "tail", limit: 30, projection: "projected" }]]);
  expect(await port.queued?.("a")).toBe(false);
  queue = { held: true, items: [] };
  expect(await port.queued?.("a")).toBe(true);
  queue = { held: false, items: [{ id: "m" }] };
  expect(await port.queued?.("a")).toBe(true);
  // a daemon with no getDaemonConfig: no bases
  expect(await portOn({}).providerBases?.()).toEqual({});
});

/** A fake daemon: its agents, its providers' bases, timelines by agent, and the sends it got. */
const fakePort = (agents: () => PortAgent[], o: { bases?: Record<string, string>; fail?: string; timelines?: Record<string, PortTimelineItem[]> } = {}): CompactPort & { sent: string[]; reads: string[] } => {
  const sent: string[] = [], reads: string[] = [];
  return {
    sent, reads,
    agents: async () => agents(),
    providerBases: async () => o.bases ?? {},
    ...(o.timelines ? { timeline: async (id: string) => { reads.push(id); return { whole: true, entries: o.timelines?.[id] ?? [] }; } } : {}),
    send: async (id, text, how) => {
      if (o.fail) throw new Error(o.fail);
      sent.push(`${id} ${text} steer=${how.steer} from=${how.from}`);
      return {};
    },
  };
};

test("the keeper sends a raw, queued /compact once per gap, on each host, and says so", async () => {
  let clock = NOW;
  let home = [agent("aaaaaaa-1"), agent("bbbbbbb-2", { provider: "codex" })];
  const homePort = fakePort(() => home);
  const far = fakePort(() => [agent("ccccccc-3", { provider: "claude-longterm", updatedAt: ago(47), contextTokens: 150_400 })], { bases: { "claude-longterm": "claude" } });
  const said: string[] = [];
  let closes = 0;
  const k = keepCompacts({
    cfg: on,
    ports: async () => ({ ports: [{ name: "home", id: "home", port: homePort }, { name: "box", error: "its route did not open: no" }, { name: "far", id: "srv-f", port: far }], close: async () => { closes++; } }),
    say: (l) => said.push(l), now: () => clock, everyMs: 0,
  });
  expect((await k.look()).map((s) => `${s.host} ${s.id}`)).toEqual(["home aaaaaaa-1", "far ccccccc-3"]);
  expect(homePort.sent).toEqual(["aaaaaaa-1 /compact steer=false from="]);
  expect(far.sent).toEqual(["ccccccc-3 /compact steer=false from="]);
  expect(said).toEqual([
    "compact: sent to agent aaaaaaa on home (claude, context 200k tokens, idle 50 min)",
    "compact: box: its route did not open: no",
    "compact: sent to agent ccccccc on far (claude, context 150k tokens, idle 47 min)",
  ]);
  // a minute later, the same gap: nothing again
  clock += 60_000;
  expect(await k.look()).toEqual([]);
  expect(homePort.sent.length).toBe(1);
  // the compaction ends: updatedAt moves, the context stays over minTokens; 46 min later, no second /compact
  home = [agent("aaaaaaa-1", { updatedAt: ago(-2), contextTokens: 120_000 })];
  clock = NOW + 48 * 60_000;
  expect(await k.look()).toEqual([]);
  // the agent worked again (its context grew) and went idle: a new gap, a new /compact
  clock = NOW + 100 * 60_000;
  home = [agent("aaaaaaa-1", { updatedAt: ago(46, clock), contextTokens: 230_000 })];
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(closes).toBe(4);
  await k.close();
});

test("the keeper compacts an idle Codex lead in its own window, and says which harness", async () => {
  const said: string[] = [];
  const port = fakePort(() => [agent("ddddddd-4", { provider: "codex-work/gpt-6.3-astra", updatedAt: ago(27), contextTokens: 180_000 })], { bases: { "codex-work": "codex" } });
  const k = keepCompacts({ cfg: both, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((s) => s.family)).toEqual(["codex"]);
  expect(port.sent).toEqual(["ddddddd-4 /compact steer=false from="]);
  expect(said).toEqual(["compact: sent to agent ddddddd on home (codex, context 180k tokens, idle 27 min)"]);
});

test("the keeper reads a Codex timeline: due by its model call, not after a compaction", async () => {
  const cx = (id: string) => agent(id, { provider: "codex/gpt-6.3-astra", updatedAt: ago(1) });
  const port = fakePort(() => [cx("aaaaaaa-1"), cx("bbbbbbb-2")], { timelines: {
    "aaaaaaa-1": [{ type: "user_message", at: ago(30) }, { type: "tool_call", at: ago(28) }, { type: "assistant_message", at: ago(27) }],
    "bbbbbbb-2": [{ type: "assistant_message", at: ago(27) }, { type: "user_message", at: ago(2) }, { type: "compaction", at: ago(1) }],
  } });
  const k = keepCompacts({ cfg: both, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((s) => `${s.id} ${s.family} ${s.stamp}`)).toEqual([`aaaaaaa-1 codex ${ago(27)}`]);
  expect(port.reads).toEqual(["aaaaaaa-1", "bbbbbbb-2"]);
});

test("the keeper sends nothing while a message waits in the queue or the queue is held, nor when the queue cannot be read", async () => {
  const said: string[] = [];
  let q: boolean | Error = true;
  const port = { ...fakePort(() => [agent("aaaaaaa-1")]), queued: async () => { if (q instanceof Error) throw q; return q; } };
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect(await k.look()).toEqual([]);
  q = new Error("Failed to list the agent queue: unknown");
  expect(await k.look()).toEqual([]);
  expect(said).toEqual(["compact: not sent to agent aaaaaaa on home (claude, context 200k tokens, idle 50 min): Failed to list the agent queue: unknown"]);
  q = false;
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(port.sent.length).toBe(1);
});

test("the keeper reads the timeline once per snapshot change: a renamed agent is due by its last call, a compacted one is not", async () => {
  let clock = NOW;
  let agents = [agent("aaaaaaa-1", { updatedAt: ago(1) }), agent("bbbbbbb-2", { updatedAt: ago(1) }), agent("ccccccc-3", { updatedAt: ago(90) })];
  const port = fakePort(() => agents, { timelines: {
    "aaaaaaa-1": [{ type: "assistant_message", at: ago(50) }],
    "bbbbbbb-2": [{ type: "assistant_message", at: ago(50) }, { type: "user_message", at: ago(3) }, { type: "compaction", at: ago(2) }],
  } });
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => clock, everyMs: 0 });
  expect((await k.look()).map((s) => s.stamp)).toEqual([ago(50)]);
  // ccccccc-3 changed 90 min ago: its last call is older still, no read
  expect(port.reads).toEqual(["aaaaaaa-1", "bbbbbbb-2"]);
  clock += 60_000;
  expect(await k.look()).toEqual([]);
  expect(port.reads.length).toBe(2);
  // a change: read again
  agents = [agent("aaaaaaa-1", { updatedAt: ago(0) })];
  await k.look();
  expect(port.reads).toEqual(["aaaaaaa-1", "bbbbbbb-2", "aaaaaaa-1"]);
  await k.close();
});

test("the keeper leaves a lead whose mission is done (said once), and a lead of another controller", async () => {
  const said: string[] = [];
  const port = fakePort(() => [agent("aaaaaaa-1"), agent("bbbbbbb-2", { labels: { role: "lead", project: "p", mission: "done" } }), agent("ccccccc-3", { labels: { role: "lead", project: "p", mission: "far" } })]);
  const done: Line[] = [{ t: "x", by: "x", kind: "leg", leg: "a", state: "done", text: "a" }];
  let reads = 0;
  const k = keepCompacts({
    cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0,
    ours: (a) => a.labels.mission !== "far",
    ledger: (a) => { reads++; return a.labels.mission === "done" ? done : null; },
  });
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(said).toEqual(["compact: agent bbbbbbb on home (p/done) left: its mission is done", "compact: sent to agent aaaaaaa on home (claude, context 200k tokens, idle 50 min)"]);
  expect(reads).toBe(2);
  await k.look();
  expect(said.length).toBe(2);
  expect(port.sent).toEqual(["aaaaaaa-1 /compact steer=false from="]);
});

test("a timeline that fails: updatedAt stands, and the keeper says so", async () => {
  const said: string[] = [];
  const port: CompactPort = { ...fakePort(() => [agent("aaaaaaa-1")]), timeline: async () => { throw new Error("Failed to fetch the agent timeline: gone"); } };
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(said[0]).toBe("compact: agent aaaaaaa on home: Failed to fetch the agent timeline: gone; its updatedAt stands for its last call");
});

test("a timeline that fails is read again only when the agent changes, and said once", async () => {
  const said: string[] = [];
  let reads = 0, stamp = ago(30);
  const port: CompactPort = { ...fakePort(() => [agent("aaaaaaa-1", { updatedAt: stamp })]), timeline: async () => { reads++; throw new Error("gone"); } };
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  await k.look(); await k.look(); await k.look();
  expect(reads).toBe(1);
  expect(said.length).toBe(1);
  stamp = ago(20);
  await k.look();
  expect(reads).toBe(2);
});

test("a lead whose ours check throws is left; the others on that host go on", async () => {
  const port = fakePort(() => [agent("aaaaaaa-1", { labels: { role: "lead", project: "p", mission: "bad" } }), agent("bbbbbbb-2")]);
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => NOW, everyMs: 0,
    ours: (a) => { if (a.labels.mission === "bad") throw new Error("path has a NUL"); return true; } });
  expect((await k.look()).map((s) => s.id)).toEqual(["bbbbbbb-2"]);
});

test("close waits at most waitMs for a look stuck on a dead host", async () => {
  const k = keepCompacts({ cfg: on, ports: () => new Promise(() => {}), now: () => NOW, everyMs: 0 });
  void k.look();
  const t0 = Date.now();
  await k.close(20);
  expect(Date.now() - t0).toBeLessThan(1000);
});

test("the keeper with no compact does nothing; a send that fails is said and tried at the next look", async () => {
  let opened = 0;
  const none = keepCompacts({ cfg: base, ports: async () => { opened++; throw new Error("no"); }, everyMs: 0 });
  expect(await none.look()).toEqual([]);
  expect(opened).toBe(0);
  const said: string[] = [];
  const port = fakePort(() => [agent("aaaaaaa-1")], { fail: "Failed to send message: gone" });
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  await k.look(); await k.look();
  expect(said).toEqual([
    "compact: not sent to agent aaaaaaa on home (claude, context 200k tokens, idle 50 min): Failed to send message: gone",
    "compact: not sent to agent aaaaaaa on home (claude, context 200k tokens, idle 50 min): Failed to send message: gone",
  ]);
});

test("a keeper that reads its config at each look starts once compact is on; a file that breaks keeps the last", async () => {
  let c: Config = base, broken = false;
  const said: string[] = [];
  const port = fakePort(() => [agent("aaaaaaa-1")]);
  const k = keepCompacts({ cfg: () => { if (broken) throw new Error("bad json"); return c; }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect(await k.look()).toEqual([]);
  c = on; broken = true;
  expect(await k.look()).toEqual([]);
  broken = false;
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(said[0]).toBe("compact: bad json; the last config stays");
});

test("the timer looks by itself; close waits for the look in flight and stops the next", async () => {
  let opened = 0, release = (): void => {};
  const gate = new Promise<void>((r) => { release = r; });
  const port = fakePort(() => [agent("aaaaaaa-1")]);
  const k = keepCompacts({ cfg: on, ports: async () => { opened++; await gate; return { ports: [{ name: "home", port }], close: async () => {} }; }, now: () => NOW, everyMs: 5 });
  while (opened === 0) await Bun.sleep(2);
  let closed = false;
  const closing = k.close().then(() => { closed = true; });
  await Bun.sleep(20);
  // the look in flight holds close
  expect(closed).toBe(false);
  release();
  await closing;
  expect(port.sent).toEqual(["aaaaaaa-1 /compact steer=false from="]);
  await Bun.sleep(20);
  // no look after close
  expect(opened).toBe(1);
  expect(await k.look()).toEqual([]);
});

test("a visible compaction on a gapped page prevents another compact", async () => {
  const port = fakePort(() => [agent("one")]);
  port.timeline = portOn({ fetchAgentTimeline: async () => ({
    epoch: "e", gap: true, reset: false, staleCursor: false, hasOlder: false, hasNewer: false,
    entries: [{ timestamp: ago(51), item: { type: "assistant_message", text: "a" } }, { timestamp: ago(50), item: { type: "compaction" } }],
  }) }).timeline;
  const k = keepCompacts({ cfg: on, now: () => NOW, everyMs: 0, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: () => {} });
  await k.look();
  expect(port.sent).toEqual([]);
});
