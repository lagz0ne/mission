// Two profiles of one harness: Paseo's list gives two reports with one id, so each profile's reading is asked of an agent that runs on it.
import { expect, test } from "bun:test";
import { portOn } from "../server/daemon-port.ts";
import { sayChanged } from "../server/profile-usage.ts";

const MAIL = "made-up@example.com", TWO = { claude: {}, "claude-b": { extends: "claude", env: { CLAUDE_CONFIG_DIR: "/made/up" } } };
const win = (usedPct: number) => [{ id: "weekly", usedPct, resetsAt: "" }], legacy = (providerId: string, usedPct: number) => ({ providerId, displayName: "Claude (" + MAIL + ")", planLabel: "Max", status: "available", windows: win(usedPct) });
const full = (sourceId: string, usedPct: number) => ({ id: sourceId + ":made-up", sourceId, account: { label: MAIL }, report: { status: "available", windows: win(usedPct) } });
type Agent = { id: string; provider: string; status?: string; updatedAt?: string; archivedAt?: string; usageScopeKey?: string };
/** a made-up daemon: its list, its agents, what waits in their queues, and its answer for one agent */
function daemon(o: { providers?: object; list?: object[]; agents?: Agent[]; queues?: Record<string, object[] | null>; says?: Record<string, () => unknown>; after?: Record<string, Partial<Agent>>; more?: object }) {
  const asked: string[] = [], lines: string[] = [], agents = (o.agents ?? []).map((a) => ({ status: "idle", labels: {}, cwd: "/x", createdAt: "", ...a }));
  const port = portOn({
    getDaemonConfig: async () => ({ config: { providers: o.providers ?? TWO } }),
    listProviderUsage: async () => ({ providers: o.list ?? [legacy("claude", 97), legacy("claude", 4)] }),
    fetchAgents: async () => ({ entries: agents.map((agent) => ({ agent })), pageInfo: {} }),
    fetchAgent: async (id: string) => ({ agent: { ...agents.find((a) => a.id === id), ...o.after?.[id] } }),
    listAgentQueue: async (id: string) => { if (o.queues?.[id] === null) throw new Error("no queue"); return { held: false, items: o.queues?.[id] ?? [] }; },
    listUsageReports: async (q: { agentId?: string }) => { asked.push(q.agentId ?? "all"); return { reports: await (o.says?.[q.agentId ?? ""]?.() ?? []) }; },
    ...o.more,
  }, false, (l) => lines.push(l));
  const read = async (pick?: boolean) => Object.fromEntries((await port.usage!(pick)).map((u) => [u.id, u.status === "available" ? u.windows[0]?.usedPct : u.status + ": " + u.error]));
  return { asked, lines, read, list: () => port.usage!(), port };
}
const A: Agent = { id: "a", provider: "claude" }, B: Agent = { id: "b", provider: "claude-b" }, both = { a: () => [full("claude", 4)], b: () => [full("claude", 97), full("codex", 50)] };

test("each profile has the reading of an agent of its own, the daemon's own login too, and no name of an account comes along", async () => {
  // the list has them the other way round
  const d = daemon({ agents: [A, B], says: both, list: [legacy("claude", 97), legacy("claude", 4), legacy("codex", 30)] }), all = await d.list();
  expect(all.map((u) => [u.id, u.windows[0]?.usedPct]).toSorted()).toEqual([["claude", 4], ["claude-b", 97], ["codex", 30]]);
  expect([d.asked.toSorted(), d.lines, JSON.stringify(all).includes(MAIL)]).toEqual([["a", "b"], [], false]);
  // built on another profile, and of Codex
  const c = daemon({ providers: { ...TWO, "claude-c": { extends: "claude-b" }, "codex-b": { extends: "codex" }, off: { extends: "claude", enabled: false } }, agents: [A, B, { id: "c", provider: "claude-c" }, { id: "x", provider: "codex-b" }, { id: "o", provider: "off" }],
    says: { ...both, c: () => [full("claude", 11)], x: () => [full("codex", 12)] }, list: [legacy("claude", 1), legacy("codex", 2)] });
  expect(await c.read()).toEqual({ claude: 4, "claude-b": 97, "claude-c": 11, "codex-b": 12 });
  expect(c.lines).toEqual(["no usage reading for codex (no open agent)"]);
});

test("one profile and one report: the list as before, and nobody is asked", async () => {
  for (const providers of [{}, { claude: {} }, { claude: {}, "claude-b": { extends: "claude", enabled: false } }]) { const d = daemon({ providers, agents: [A], says: both, list: [legacy("claude", 33)] }); expect([await d.read(), d.asked, d.lines]).toEqual([{ claude: 33 }, [], []]); }
  // two reports, or the one profile is not the harness's own: then it is asked
  const two = daemon({ providers: {}, agents: [A], says: both }); expect(await two.read()).toEqual({ claude: 4 });
  const own = daemon({ providers: { claude: { enabled: false }, "claude-b": { extends: "claude" } }, agents: [B], says: both, list: [legacy("claude", 33)] }); expect(await own.read()).toEqual({ "claude-b": 97 });
});

test("what cannot be told is no reading for that profile alone, with one line that has names only", async () => {
  const none = daemon({ agents: [A, { ...B, status: "closed" }, { ...B, id: "gone", archivedAt: "2026-12-27" }], says: both });
  expect([await none.read(), none.asked, none.lines]).toEqual([{ claude: 4 }, ["a"], ["no usage reading for claude-b (no open agent)"]]);
  // one report of the harness, not two and not none; one question, also when there is another agent
  for (const said of [[], [full("codex", 5)], [full("claude", 5), full("claude", 6)], [{ sourceId: "claude", report: { status: "not_fetched" } }]]) {
    const d = daemon({ agents: [A, B, { ...B, id: "b2" }], says: { ...both, b: () => said, b2: () => said } });
    expect([await d.read(), d.asked.length, d.lines]).toEqual([{ claude: 4 }, 2, ["no usage reading for claude-b (no single report)"]]);
  }
  for (const [more, line] of [
    [{ fetchAgents: async () => { throw new Error(MAIL); } }, "claude (its agents do not read), claude-b (its agents do not read)"],
    [{ listUsageReports: async () => { throw new Error(MAIL); } }, "claude (Paseo does not say), claude-b (Paseo does not say)"],
  ] as const) { const d = daemon({ agents: [A, B], more }); expect([await d.read(), d.lines]).toEqual([{}, ["no usage reading for " + line]]); }
  // a login that does not work is a reading: it says so
  const out = daemon({ agents: [A, B], says: { a: () => [{ sourceId: "claude", report: { status: "unavailable", problem: { kind: "rejected", status: 401 } } }], b: () => [{ sourceId: "claude", report: { status: "error", error: "HTTP 500" } }] } });
  expect(await out.read()).toEqual({ claude: "unavailable: Login rejected (HTTP 401). Sign in again.", "claude-b": "error: HTTP 500" });
  // the config does not read: nothing is known, as when the list does not
  await expect(daemon({ agents: [A, B], more: { getDaemonConfig: async () => { throw new Error("down"); } } }).read()).rejects.toThrow("Failed to list provider usage: down");
});

test("the agent that is asked stays on its profile: one with a move in its queue is passed over, and one that moved meanwhile does not count", async () => {
  const move = [{ id: "m", state: "queued", providerSwitch: { provider: "claude" } }], b2: Agent = { ...B, id: "b2" }, says = { ...both, b: () => [full("claude", 1)], b2: () => [full("claude", 97)] };
  for (const queue of [move, [{ id: "t", state: "queued" }, ...move], null]) {
    const d = daemon({ agents: [A, { ...B, status: "running" }, b2], queues: { b: queue }, says }); expect([await d.read(), d.asked.toSorted(), d.lines]).toEqual([{ claude: 4, "claude-b": 97 }, ["a", "b2"], []]);
    const only = daemon({ agents: [A, B], queues: { b: queue }, says }); expect([await only.read(), only.asked, only.lines]).toEqual([{ claude: 4 }, ["a"], ["no usage reading for claude-b (no agent that stays on it)"]]);
  }
  // a queue with plain messages is no move
  expect(await daemon({ agents: [A, B], queues: { b: [{ id: "t", state: "queued" }] }, says }).read()).toEqual({ claude: 4, "claude-b": 1 });
  for (const after of [{ provider: "claude" }, { usageScopeKey: "other" }, { status: "closed" }, { archivedAt: "2026-12-27" }, { id: "else" }]) { const d = daemon({ agents: [A, { ...B, usageScopeKey: "one" }], after: { b: after }, says }); expect([await d.read(), d.lines]).toEqual([{ claude: 4 }, ["no usage reading for claude-b (its agent moved)"]]); }
});

test("an agent whose move came into its queue while it was asked does not count", async () => {
  const queues: Record<string, object[] | null> = {}; for (const then of [[{ id: "m", state: "queued", providerSwitch: { provider: "claude" } }], null]) {
    delete queues.b; const d = daemon({ agents: [A, B], queues, says: { ...both, b: () => { queues.b = then; return [full("claude", 1)]; } } }); expect([await d.read(), d.lines]).toEqual([{ claude: 4 }, ["no usage reading for claude-b (its agent moved)"]]);
  }
});

test("all are asked at once, and one that does not answer takes away its own reading only", async () => {
  let ask = () => {}; const second = new Promise<void>((r) => { ask = r; });
  // a waits for b's question, b never answers
  const d = daemon({ agents: [A, B], says: { a: async () => { await second; return [full("claude", 4)]; }, b: () => { ask(); return new Promise(() => {}); } } });
  const from = Date.now(); expect(await d.read()).toEqual({ claude: 4 }); expect(Date.now() - from).toBeLessThan(15_000); expect([d.asked.toSorted(), d.lines]).toEqual([["a", "b"], ["no usage reading for claude-b (no answer in time)"]]);
}, 30_000);

test("the line in the log: once for a place, again when it changes or after an hour", () => {
  let at = 0; const said: string[] = [], say = sayChanged((l) => said.push(l), () => at);
  say("home", "x"); say("home", "x"); say("far", "x"); say("home", "y"); at = 3_599_999; say("home", "y"); expect(said).toEqual(["x", "x", "y"]); at = 3_600_000; say("home", "y"); expect(said.length).toBe(4);
});

// the client's words and code for a request with no answer
const silent = async () => { throw Object.assign(new Error("No response to a_request after 60000ms"), { code: "DAEMON_REQUEST_TIMEOUT" }); };

test("for a pick of an account, agents that give no answer are no answer, and one profile that gives none stays unknown", async () => {
  for (const fetchAgents of [silent, () => new Promise(() => {})]) {
    const d = daemon({ agents: [A, B], says: both, more: { fetchAgents } });
    await expect(d.read(true)).rejects.toThrow("the daemon's config does not read");
    // the app's page and the keepers ask with no such word: as before
    expect(await d.read()).toEqual({});
  }
  expect(await daemon({ agents: [A, B], says: { ...both, b: silent } }).read(true)).toEqual({ claude: 4 });
  expect(await daemon({ agents: [A, B], more: { fetchAgents: async () => { throw new Error("Unknown request"); } } }).read(true)).toEqual({});
}, 30_000);

test("for a pick, a mode list with no answer is no answer; else that login has no modes, as before", async () => {
  const d = daemon({ more: { listProviderModes: silent } });
  await expect(d.port.providerModes!(["claude"], true)).rejects.toThrow("No response");
  expect(await d.port.providerModes!(["claude"])).toEqual({ claude: [] });
  expect(await daemon({ more: { listProviderModes: async () => { throw new Error("Unknown request"); } } }).port.providerModes!(["claude"], true)).toEqual({ claude: [] });
});
