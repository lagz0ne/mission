// A refused login over hours and days, with the keepers together as the controller has them (server/lead-mcp.ts): the
// rotation, the heartbeat, their shared memory and the probes between them, on a made-up daemon with a made-up clock.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountMemory, memoryFile, weekLine } from "../server/account-memory.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepHeartbeats } from "../server/heartbeat.ts";
import { probeBook } from "../server/probe.ts";
import { keepKnown as keepAccounts } from "./known-kinds.ts";
import { limitModel, sameModel } from "../shared/model-window.ts";
import { type Limit, LIMIT, MODEL_LIMIT, REFUSED } from "../src/mission/accounts.ts";
import type { Config, PaseoPort, PortAgent, PortTimelineItem, PortUsage } from "../src/mission/types.ts";

const NOW = Date.parse("2026-12-16T09:00:00Z"), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {}, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } };
const NO_LOGIN = "Claude Code can't use your Claude subscription, usually because your plan has ended";

/** One daemon with two accounts, both of which read their usage: claude with room, claude-b as full as b says. */
function box(b = 10, file?: string) {
  const w = { now: NOW, agents: [] as PortAgent[], items: {} as Record<string, PortTimelineItem[]>, usage: ["claude", "claude-b"], said: [] as string[], did: [] as string[],
    /** the accounts whose login is refused now */
    dead: new Set<string>(), beats: 0 };
  const line = (l: string): void => { w.said.push(l); };
  const add = (id: string, provider: string, status: string, more: Partial<PortAgent> = {}): PortAgent => {
    const a: PortAgent = { id, title: null, status, metadata: {}, workspaceId: "w", cwd: "/w", createdAt: iso(w.now), background: false, provider, model: "claude-opus-5-5", mode: "auto", thinking: "high",
      labels: { role: "lead", project: "p", mission: id }, ...more };
    w.agents.push(a);
    return a;
  };
  const item = (a: PortAgent, i: PortTimelineItem): void => { (w.items[a.id] ??= []).push(i); };
  /** a turn that its login ended, as the daemon keeps it: the error on the agent, and as a message of the model */
  const fail = (a: PortAgent, asked = w.now, text = NO_LOGIN): void => {
    Object.assign(a, { status: "error", lastError: text, lastUserMessageAt: iso(asked), updatedAt: iso(asked + 2000) });
    item(a, { type: "user_message", at: iso(asked) });
    item(a, { type: "assistant_message", at: iso(asked + 2000), error: true, said: text });
  };
  const answer = (a: PortAgent, asked = w.now): void => {
    Object.assign(a, { status: "idle", lastError: undefined, lastUserMessageAt: iso(asked), updatedAt: iso(asked + 3000) });
    item(a, { type: "user_message", at: iso(asked), proof: "prompt" });
    item(a, { type: "assistant_message", at: iso(asked + 2000), proof: "reply" });
  };
  const turn = (a: PortAgent): void => (w.dead.has(a.provider ?? "") ? fail(a) : answer(a));
  const read = (id: string, usedPct: number): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "w", usedPct, resetsAt: "" }] });
  const port = {
    agents: async () => structuredClone(w.agents), usage: async () => [read("claude", 5), read("claude-b", b)].filter((u) => w.usage.includes(u.id)),
    providers: async () => ["claude", "claude-b"], providerBases: async () => ({ "claude-b": "claude" }), queued: async () => false,
    timeline: async (id: string, limit: number) => ({ whole: true, entries: (w.items[id] ?? []).slice(-limit) }),
    heartbeat: async (h: { account: string }) => { w.beats++; turn(add("hb-" + h.account + "-" + w.beats, h.account, "idle", { cwd: "/tmp", model: "claude-haiku-5-5", mode: null, thinking: null, labels: { role: "heartbeat", account: h.account, owner: "me" } })); return "new"; },
    send: async (id: string) => {
      const a = w.agents.find((x) => x.id === id)!;
      if (a.labels.role === "heartbeat") { w.beats++; turn(a); return {}; }
      w.did.push("go on " + id);
      port.on(a);
      return {};
    },
    archiveAgent: async (id: string) => { w.agents = w.agents.filter((x) => x.id !== id); return ""; },
    switchProvider: async (id: string, to: { provider: string }) => {
      const a = w.agents.find((x) => x.id === id)!;
      w.did.push("switch " + id + " to " + to.provider);
      if (a.status === "running") return;
      a.provider = to.provider;
      port.on(a);
    },
    /** what an agent does that was moved, or told to go on */
    on: (a: PortAgent): void => turn(a),
  };
  const memory = accountMemory(() => w.now, file ? memoryFile(file) : undefined);
  const book = probeBook({}, (host) => memory.refused(host).map((r) => r.id), () => {}, (host) => memory.refused(host).filter((r) => w.now - r.at >= 7 * DAY).map((r) => r.id));
  const ports = async () => ({ ports: [{ name: "home", id: "home", port: port as unknown as PaseoPort }], close: async () => {} });
  const accounts = keepAccounts({ cfg: base, ports, memory, everyMs: 0, now: () => w.now, say: line, probes: (h, l) => book.put(h, l, true), outs: book.outs, beats: book.beats });
  const beats = keepHeartbeats({ cfg: base, ports, owner: "me", everyMs: 0, now: () => w.now, refused: memory.refused, say: line, probes: (h, l) => book.put(h, l, false) });
  /** the controller for so long: a look each minute, a beat each fourth */
  const run = async (ms: number, each?: (minute: number) => void): Promise<void> => {
    const from = w.now;
    for (let m = 0; m * MIN < ms; m++) {
      w.now = from + m * MIN;
      each?.(m);
      if (m % 4 === 1) await beats.beat();
      await accounts.look();
    }
    w.now = from + ms;
  };
  return { w, port, add, item, fail, answer, memory, book, look: accounts.look, run };
}

test("a running agent's answer after the refusal shows that the login works: an old error takes no account out, also when its agent was touched since", async () => {
  for (const type of ["assistant_message", "tool_call", "reasoning"]) for (const touched of [false, true]) {
    const t = box(), old = t.add("old", "claude", "error", { labels: { role: "reporter" } }), run = t.add("runs", "claude", "running", { lastUserMessageAt: iso(NOW - 8 * HOUR), updatedAt: iso(NOW - 5000), activeTurnId: "t1" });
    t.fail(old, NOW - 5 * HOUR);
    if (touched) old.updatedAt = iso(NOW - 1000);
    t.item(run, { type, at: iso(NOW - 10_000) });
    await t.run(5 * MIN);
    expect([type, touched, t.w.did, t.memory.refused("home"), t.w.said]).toEqual([type, touched, [], [], []]);
  }
});

test("what is no answer after the refusal shows nothing: the prompt, the daemon's word on a failed turn, an answer from before it", async () => {
  for (const [i, last] of ([{ type: "user_message", at: iso(NOW - 10_000) }, { type: "assistant_message", at: iso(NOW - 10_000), error: true }, { type: "assistant_message", at: iso(NOW - 6 * HOUR) }] as PortTimelineItem[]).entries()) {
    const t = box(), run = t.add("runs", "claude", "running", { lastUserMessageAt: iso(NOW - 8 * HOUR), updatedAt: iso(NOW - 5000), activeTurnId: "t1" });
    t.fail(t.add("old", "claude", "error", { labels: { role: "reporter" } }), NOW - 5 * HOUR);
    t.item(run, last);
    await t.look();
    expect([i, t.w.did]).toEqual([i, ["switch runs to claude-b"]]);
  }
});

test("the daemon's word on a failed turn, which it keeps as a message of the model, is marked in the timeline", async () => {
  const entries = [{ type: "user_message", text: "go" }, { type: "assistant_message", text: "[System Error] " + NO_LOGIN }, { type: "assistant_message", text: "It said [System Error] before" }].map((item) => ({ item, timestamp: iso(NOW) }));
  const port = portOn({ fetchAgentTimeline: async () => ({ epoch: "e", gap: false, reset: false, staleCursor: false, hasNewer: false, hasOlder: false, entries }) });
  expect((await port.timeline?.("a", 8))?.entries).toEqual([{ type: "user_message", at: iso(NOW), proof: "prompt" }, { type: "assistant_message", at: iso(NOW), error: true, said: NO_LOGIN }, { type: "assistant_message", at: iso(NOW), proof: "reply" }]);
});

test("an error whose prompt is older than a day starts no refusal, with nothing else known of the account", async () => {
  for (const [ago, out] of [[23, 1], [25, 0], [48, 0]] as const) {
    const t = box(), old = t.add("old", "claude", "error", { labels: { role: "reporter" } });
    t.fail(old, NOW - ago * HOUR);
    old.updatedAt = iso(NOW - 1000);
    t.add("runs", "claude", "running", { lastUserMessageAt: iso(NOW - MIN), updatedAt: iso(NOW), activeTurnId: "t1" });
    await t.look();
    expect([ago, t.w.did.length, t.memory.refused("home").length]).toEqual([ago, out, out]);
  }
});

test("a refusal that ended does not come back when another agent that failed in it is touched", async () => {
  const t = box(99), x = t.add("x", "claude", "error", { labels: { role: "reporter" } }), y = t.add("y", "claude", "error", { labels: { role: "reporter" } });
  // x failed last, and y was asked last
  t.fail(x, NOW - 10 * MIN); x.updatedAt = iso(NOW - 5 * MIN); t.w.items.x![1]!.at = iso(NOW - 5 * MIN);
  t.fail(y, NOW - 7 * MIN);
  await t.look();
  expect(t.memory.refused("home")).toHaveLength(1);
  t.w.now += MIN; t.answer(t.add("good", "claude", "idle"), NOW - 2 * MIN);
  await t.look();
  expect([t.memory.refused("home"), t.memory.worked("home")]).toEqual([[], [{ id: "claude", at: NOW - 2 * MIN + 2000 }]]);
  for (const a of [x, y]) { t.w.now += 30 * MIN; a.updatedAt = iso(t.w.now); await t.look(); }
  expect(t.memory.refused("home")).toEqual([]);
  expect(t.w.said.filter((l) => l.includes("refused: out"))).toHaveLength(1);
});

test("a lead that is refused wherever it runs is moved to each account once and then told to go on once an hour at most; the others are left alone", async () => {
  const t = box(), own = t.add("own", "claude", "error"), run = t.add("runs", "claude", "running", { activeTurnId: "t0" });
  t.port.on = (a) => (a === own ? t.fail(a) : t.answer(a));
  t.fail(own);
  await t.run(6 * HOUR, (m) => {
    // its turns are 20 minutes long, with an answer each minute
    if (m % 20 === 0) { run.lastUserMessageAt = iso(t.w.now); run.activeTurnId = "t" + m; }
    run.updatedAt = iso(t.w.now); t.item(run, { type: "tool_call", at: iso(t.w.now) });
  });
  const count = (d: string): number => t.w.did.filter((x) => x.startsWith(d)).length;
  expect([count("switch own"), count("switch runs")]).toEqual([1, 0]);
  expect(count("go on own")).toBeGreaterThan(0);
  expect(count("go on own")).toBeLessThanOrEqual(6);
  expect(t.w.said.some((l) => l.includes("lead own on home waits: its login was refused again after it was told to go on: no word before "))).toBe(true);
});

test("a turn that runs is not moved for a refusal alone in its first ten minutes, nor is a lead moved to that account; one that failed moves at once", async () => {
  const t = box(), failed = t.add("failed", "claude", "error");
  t.add("runs", "claude", "running", { lastUserMessageAt: iso(NOW - MIN), updatedAt: iso(NOW), activeTurnId: "t1" });
  t.w.dead.add("claude"); t.w.usage = ["claude-b"];
  t.fail(failed);
  await t.look();
  expect(t.w.did).toEqual(["switch failed to claude-b"]);
  // it holds: no turn worked there
  t.w.now += 11 * MIN;
  await t.look();
  expect(t.w.did).toEqual(["switch failed to claude-b", "switch runs to claude-b"]);
  // a full account's lead goes to neither: the other's login was refused just now
  const f = box(99), full = f.add("full", "claude-b", "running", { lastUserMessageAt: iso(NOW - MIN), updatedAt: iso(NOW), activeTurnId: "t1" });
  f.fail(f.add("other", "claude", "error", { labels: { role: "reporter" } }));
  await f.look();
  expect([full.provider, f.w.did]).toEqual(["claude-b", []]);
});

test("two accounts that refuse one after the other: the second move waits ten minutes, as a doer's does", async () => {
  const at = { now: NOW }, m = accountMemory(() => at.now), sent: string[] = [];
  const a: PortAgent = { ...box().add("lead", "claude", "error"), lastError: NO_LOGIN, updatedAt: iso(NOW) }, port = { agents: async () => [structuredClone(a)] };
  const move = (to: string) => m.move("rotation", "home", port, structuredClone(a), to, async () => { sent.push(to); a.provider = to; a.updatedAt = iso(at.now + 1000); });
  expect(await move("claude-b")).toBe("");
  at.now += MIN;
  expect(await move("claude-c")).toBe("it moved to claude-b at 2026-12-16T09:00Z: no second move before 2026-12-16T09:10Z");
  at.now += 10 * MIN;
  expect(await move("claude")).toBe("its login was refused on claude less than 6 h ago");
  expect(await move("claude-c")).toBe("");
  expect(sent).toEqual(["claude-b", "claude-c"]);
});

test("a heartbeat that is answered ends the refusal of an account whose usage reads, and its lead goes on", async () => {
  const t = box(99);
  t.w.dead.add("claude");
  t.fail(t.add("lead", "claude", "error"));
  await t.run(30 * MIN);
  expect([t.w.did, t.memory.refused("home").map((r) => r.id)]).toEqual([[], ["claude"]]);
  // what the app and mission start read: its heartbeat, not the usage that reads all the same
  expect(t.book.shown("home").map((p) => [p.id, p.by, p.ok])).toEqual([["claude", "heartbeat", false], ["claude-b", "usage", true]]);
  // somebody signs in
  t.w.dead.clear();
  await t.run(70 * MIN);
  expect(t.w.did).toEqual(["go on lead"]);
  expect(t.memory.refused("home")).toEqual([]);
  expect(t.w.said.filter((l) => l.includes("works again after its login was refused"))).toHaveLength(1);
  await t.run(DAY);
  expect(t.w.did).toEqual(["go on lead"]);
});

test("a turn that worked takes back a failed heartbeat of an account that reads no usage: nobody is moved off it until the next beat", async () => {
  const t = box();
  t.w.usage = ["claude-b"]; t.w.dead.add("claude");
  await t.run(40 * MIN);
  expect(t.memory.refused("home").map((r) => r.id)).toEqual(["claude"]);
  t.w.dead.clear();
  t.answer(t.add("human", "claude", "idle", { labels: {} }));
  t.add("runs", "claude", "running", { lastUserMessageAt: iso(t.w.now), updatedAt: iso(t.w.now + 1000), activeTurnId: "t1" });
  t.w.now += MIN;
  await t.look();
  expect([t.memory.refused("home"), t.w.did]).toEqual([[], []]);
});

test("a dead account is beaten each hour for a week and once a day from then on, over a restart too; it stays out, and one line names who waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "week-")), file = join(dir, "memory.json");
  try {
    let t = box(99, file);
    const days: number[] = [];
    t.w.dead.add("claude");
    t.fail(t.add("lead", "claude", "error"));
    // one that would go to claude if it could: its own account is full
    const full = t.add("full", "claude-b", "running", { lastUserMessageAt: iso(NOW), activeTurnId: "t1" });
    const day = async (): Promise<void> => { const was = t.w.beats; await t.run(DAY, () => { full.updatedAt = iso(t.w.now); }); days.push(t.w.beats - was); };
    for (let d = 0; d < 9; d++) await day();
    // quick for a quarter of an hour, then hourly
    expect(days[0]).toBeLessThanOrEqual(28);
    expect(days.slice(1, 7).every((n) => n >= 22 && n <= 24)).toBe(true);
    // its week ends on the eighth day
    expect(days.slice(7).every((n) => n === 1)).toBe(true);
    expect([t.memory.refused("home").map((r) => r.id), t.w.did]).toEqual([["claude"], []]);
    const week = "accounts: claude on home: its login is refused for 7 days: it stays out until a turn works there, and is asked once a day. Still waiting for it: lead lead (p/lead)";
    expect(t.w.said.filter((l) => l.includes("7 days"))).toEqual([week]);
    // mission start reads the file of the probes: that word holds until the next beat
    const shown = t.book.shown("home").find((p) => p.id === "claude")!;
    expect([shown.ok, shown.until! > t.w.now, shown.until! - shown.at]).toEqual([false, true, DAY + 10 * MIN]);
    // a restart: nothing is said or moved again
    const next = box(99, file);
    Object.assign(next.w, { now: t.w.now, agents: t.w.agents, items: t.w.items, beats: t.w.beats, dead: t.w.dead });
    t = next;
    days.length = 0;
    await day();
    expect([days, t.w.did, t.w.said.filter((l) => l.includes("7 days") || l.includes("refused: out"))]).toEqual([[1], [], []]);
    // somebody signs in: a beat shows it within a day
    t.w.dead.clear();
    await day();
    expect(t.memory.refused("home")).toEqual([]);
    // the one that waited goes on, and the one on the full account comes to it
    expect(t.w.did.toSorted()).toEqual(["go on lead", "switch full to claude"]);
    expect(t.w.said.filter((l) => l.includes("works again after its login was refused"))).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a turn that was asked a day ago or more, and is refused only now, starts a refusal: its error's own time counts", async () => {
  const t = box(), own = t.add("own", "claude", "error");
  t.fail(own, NOW - 25 * HOUR);
  // it worked for a day, and its login ended just now
  t.w.items.own![1]!.at = iso(NOW - 5000);
  own.updatedAt = iso(NOW - 5000);
  t.port.on = t.answer;
  await t.look();
  expect([t.memory.refused("home"), t.w.did]).toEqual([[{ id: "claude", at: NOW - 5000 }], ["switch own to claude-b"]]);
  // with no time of its own it may be as old as its prompt
  const u = box(), old = u.add("old", "claude", "error");
  u.fail(old, NOW - 25 * HOUR);
  old.updatedAt = iso(NOW - 5000);
  u.w.items.old = [];
  await u.look();
  expect([u.memory.refused("home"), u.w.did]).toEqual([[], []]);
});

test("a lead that is refused wherever it runs is told to go on three times, that is said once, and a turn of its own that ends well gives it new words", async () => {
  const t = box(), own = t.add("own", "claude", "error"), human = t.add("human", "claude", "idle", { labels: {} }), other = t.add("human-b", "claude-b", "idle", { labels: {} });
  let ill = true;
  t.port.on = (a) => (a === own && ill ? t.fail(a) : t.answer(a));
  t.fail(own);
  // both accounts work for others all the time
  const others = (m: number): void => { if (m % 15 === 7) { t.answer(human); t.answer(other); } };
  await t.run(2 * DAY, others);
  const goOns = (): number => t.w.did.filter((d) => d === "go on own").length, ends = (): number => t.w.said.filter((l) => l.includes("told no more")).length;
  expect([goOns(), ends()]).toEqual([3, 1]);
  await t.run(8 * DAY, others);
  expect([goOns(), ends()]).toEqual([3, 1]);
  // a person writes to it and it works; a later refusal is a new one
  ill = false;
  t.answer(own);
  await t.run(HOUR, others);
  ill = true;
  t.fail(own);
  await t.run(2 * DAY, others);
  expect([goOns(), ends()]).toEqual([6, 2]);
}, 60_000);

test("each sentence of the installed Claude Code and of Codex on a refused login puts its account out, and no other one", () => {
  const [claude, codex] = ["claude", "codex"].map((x) => readFileSync(join(import.meta.dir, "fixtures", x + "-login-words.txt"), "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#")).map((l) => l.split("\t")));
  expect([claude!.length > 40, codex!.length > 10]).toEqual([true, true]);
  const lines = [...claude!, ...codex!];
  expect(lines.map(([, text]) => [REFUSED.test(text!) ? "refused" : "other", text])).toEqual(lines);
});

test("each sentence on a limit is the account's, one model's, or none", () => {
  const lines = readFileSync(join(import.meta.dir, "fixtures", "limit-words.txt"), "utf8").split("\n").filter((l) => l !== "" && !l.startsWith("#")).map((l) => l.split("\t").slice(0, 2));
  expect(lines.length).toBeGreaterThan(30);
  expect(lines.map(([, text]) => [[LIMIT.test(text!) ? "account" : "", MODEL_LIMIT.test(text!) ? "model" : ""].join("") || "other", text])).toEqual(lines);
});

const FABLE = "You've reached your Fable limit for this week. Switch models?", OPUS = "claude-opus-5-6";

test("two token accounts, no usage read: who hits its model's limit moves on the error, the agents of its model go too, and the other models notice nothing", async () => {
  const t = box();
  t.w.usage = [];
  const one = t.add("one", "claude", "error", { model: "claude-fable-5-2" });
  t.add("two", "claude", "running", { model: "claude-fable-5-2", lastUserMessageAt: iso(NOW), activeTurnId: "t1" });
  t.add("opus", "claude", "running", { model: OPUS, lastUserMessageAt: iso(NOW), activeTurnId: "t2" });
  t.fail(one, NOW, FABLE);
  await t.run(30 * MIN);
  expect([...new Set(t.w.did)]).toEqual(["switch one to claude-b", "switch two to claude-b"]);
  // no reset in the words: the same guess as for an account, 5 h
  expect(t.w.said.filter((l) => l.includes(" limit: "))).toEqual([`accounts: claude on home hit its fable limit: out for agents on that model until ${iso(NOW + 2000 + 5 * HOUR)}`]);
  // an Opus agent on an account with a refused login goes to claude all the same
  t.fail(t.add("other", "claude-b", "error", { model: OPUS }), t.w.now);
  await t.look();
  expect(t.w.did.at(-1)).toBe("switch other to claude");
});

test("with no account to go to, who hit its model's limit waits for the reset its error stated and is told once to go on, over a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "model-limit-")), file = join(dir, "memory.json");
  try {
    let t = box(10, file);
    t.w.usage = [];
    // 09:00 now. claude is out for Fable for days; claude-b until 3pm. The one that found out claude moved, and its error went
    const gone = t.add("gone", "claude", "error", { model: "claude-fable-5-2" });
    t.fail(gone, NOW, "You've hit your Fable limit · resets Dec 20, 12am (UTC)");
    await t.look();
    expect(t.w.did).toEqual(["switch gone to claude-b"]);
    t.fail(gone, t.w.now + MIN, "You've hit your Fable limit · resets 3pm (UTC)");
    const next = box(10, file);
    Object.assign(next.w, { now: NOW + 2 * MIN, agents: t.w.agents, items: t.w.items, usage: [] });
    t = next;
    const opus = t.add("opus", "claude-b", "error", { model: OPUS });
    // it works on that account all the time
    t.answer(opus);
    await t.run(5 * HOUR);
    expect(t.w.did).toEqual([]);
    await t.run(2 * HOUR);
    expect(t.w.did).toEqual(["go on gone"]);
    expect(t.memory.models("home")).toEqual([{ id: "claude", model: "fable", until: Date.parse("2026-12-20T00:00:00Z") }]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a reset is read from the time of the error, not from its agent's last change: a title or a label after it makes no limit longer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "late-reset-")), fable = "claude-fable-5-2", reporter = { labels: { role: "reporter" } };
  try {
    // it stopped at 14:00; its title was set at the next times, and the controller looks then for the first time
    const cases: [text: string, touched: string, out: string][] = [
      ["You've hit your Fable limit · resets 3pm (UTC)", "2026-12-16T14:30:00Z", "2026-12-16T15:00:00.000Z"],
      ["You've hit your Fable limit · resets 3pm (UTC)", "2026-12-16T16:00:00Z", ""],
      ["You've hit your Fable limit", "2026-12-16T16:00:00Z", "2026-12-16T19:00:00.000Z"],
      ["You've hit your Fable limit", "2026-12-16T20:00:00Z", ""],
      ["You've hit your weekly limit · resets 3pm (UTC)", "2026-12-16T16:00:00Z", ""],
      ["You've hit your session limit · resets 3pm (UTC)", "2026-12-17T11:00:00Z", ""],
      ["You've hit your weekly limit · resets Dec 20, 12am (UTC)", "2026-12-16T16:00:00Z", "2026-12-20T00:00:00.000Z"],
    ];
    for (const [n, [text, touched, out]] of cases.entries()) {
      const file = join(dir, n + ".json");
      let t = box(10, file);
      t.w.usage = [];
      const hit = t.add("hit", "claude", "error", { model: fable, ...reporter });
      t.fail(hit, Date.parse("2026-12-16T13:59:58Z"), text);
      t.w.now = Date.parse(touched) + MIN;
      hit.updatedAt = touched;
      await t.look();
      const said = () => t.w.said.filter((l) => l.includes(" limit: ")).map((l) => l.split(" until ")[1]);
      expect([text, touched, said()]).toEqual([text, touched, out ? [out] : []]);
      // each touch after that tells no other time, also after a restart
      const next = box(10, file);
      Object.assign(next.w, { now: t.w.now, agents: t.w.agents, items: t.w.items, usage: [] });
      t = next;
      for (let i = 0; i < 3; i++) { t.w.now += 10 * MIN; hit.updatedAt = iso(t.w.now - 1000); await t.look(); }
      expect([text, touched, "again", said().filter((l) => l !== out)]).toEqual([text, touched, "again", []]);
      const lead = t.add("lead", "claude", "running", { model: fable, lastUserMessageAt: iso(t.w.now), activeTurnId: "t1" });
      await t.look();
      expect([text, touched, t.w.did]).toEqual([text, touched, out && Date.parse(out) > t.w.now ? ["switch lead to claude-b"] : []]);
      expect(lead.id).toBe("lead");
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("a timeline that does not show the error: the first reading of its reset holds, and it is asked for once", async () => {
  const t = box(), hit = t.add("hit", "claude", "error", { model: "claude-fable-5-2", labels: { role: "reporter" } });
  t.w.usage = [];
  t.fail(hit, NOW, FABLE);
  t.w.items.hit = [];
  let asked = 0;
  const read = t.port.timeline;
  t.port.timeline = async (id, limit) => { asked++; return read(id, limit); };
  await t.look();
  const until = NOW + 2000 + 5 * HOUR;
  expect(t.memory.models("home")).toEqual([{ id: "claude", model: "fable", until }]);
  for (let i = 0; i < 4; i++) { t.w.now += HOUR; hit.updatedAt = iso(t.w.now); await t.look(); }
  expect([t.memory.models("home"), asked]).toEqual([[{ id: "claude", model: "fable", until }], 1]);
  // a new prompt that fails is a new error
  t.fail(hit, t.w.now, FABLE);
  await t.look();
  expect(t.memory.models("home")).toEqual([{ id: "claude", model: "fable", until: t.w.now + 2000 + 5 * HOUR }]);
});

test("the memory's file keeps a model's limit apart from the account's: a file without them reads, and an older command's write drops only them", () => {
  const dir = mkdtempSync(join(tmpdir(), "model-file-")), file = join(dir, "memory.json"), open = () => accountMemory(() => NOW, memoryFile(file)), ids = ["claude", "claude-b"];
  try {
    const heard: string[] = [], hear = (l: Limit): void => { heard.push([l.id, l.model].join(" ")); };
    const both: Limit[] = [{ id: "claude", model: "fable", until: NOW + HOUR, stated: true }, { id: "claude-b", until: NOW + 2 * HOUR }];
    open().limits("home", both, ids, hear);
    const kept = JSON.parse(readFileSync(file, "utf8"));
    expect([kept.version, kept.outs.map(([h, l]: [string, [string, unknown][]]) => [h, l.map(([id]) => id)]), kept.models]).toEqual([1, [["home", ["claude-b"]]], [{ host: "home", id: "claude", model: "fable", until: NOW + HOUR, at: NOW, stated: NOW + HOUR }]]);
    // a reading of the account with room says nothing of the model
    expect(open().limits("home", [], ids, hear, [{ id: "claude", at: NOW + HOUR }]).map((l) => [l.id, l.model])).toEqual([["claude-b", undefined], ["claude", "fable"]]);
    expect(heard).toEqual(["claude fable", "claude-b "]);
    // as 3cf5327c writes it: what it knows, and the words it read
    const { models: _, ...older } = kept;
    writeFileSync(file, JSON.stringify(older));
    expect(open().models("home")).toEqual([]);
    expect(open().limits("home", both, ids, hear)).toHaveLength(2);
    expect(heard).toEqual(["claude fable", "claude-b ", "claude fable"]);
    // a damaged entry with no model would count for every agent whose model is not known
    writeFileSync(file, JSON.stringify({ ...older, models: [{ ...kept.models[0], model: "" }, { ...kept.models[0], until: 1e300 }] }));
    expect(open().models("home")).toEqual([{ id: "claude", model: "fable", until: NOW + 7 * 24 * HOUR }]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("the model whose limit an error says, and the agents it holds for", () => {
  expect([FABLE, "You've hit your weekly limit for Opus · resets 3pm", "Claude Opus 4 usage limit reached", "You’ve hit your usage limit for GPT-5.3-Codex-Spark. Switch to another model now, or try again later.", "You've hit your weekly limit", ""].map(limitModel))
    .toEqual(["fable", "opus", "opus", "gpt-5.3-codex-spark", "", ""]);
  expect([sameModel("fable", "claude-fable-5-2"), sameModel("fable", OPUS), sameModel("gpt-5.3-codex-spark", "gpt-5.3-codex-spark"), sameModel("gpt-5.3-codex-spark", "gpt-5.3"), sameModel("fable", null)]).toEqual([true, false, true, false, false]);
});

test("an agent whose model is not known counts every model's limit and full window; a window of a family we do not know counts for everybody", async () => {
  const run = { lastUserMessageAt: iso(NOW), activeTurnId: "t1" }, room = { id: "weekly", usedPct: 10, resetsAt: "" };
  const read = (id: string, more: object[] = []) => ({ id, status: "available", error: "", windows: [room, ...more] }) as PortUsage;
  for (const model of [null, "", "default", OPUS, "claude-fable-5-2"]) {
    const loose = !["claude-fable-5-2"].includes(model ?? "");
    // the window, with nobody's error
    const t = box();
    t.port.usage = async () => [read("claude", [{ id: "weekly_model_opus", usedPct: 100, resetsAt: iso(NOW + DAY) }]), read("claude-b")];
    t.add("runs", "claude", "running", { model, ...run });
    await t.look();
    expect([model, t.w.did]).toEqual([model, loose ? ["switch runs to claude-b"] : []]);
    // an agent's error, with nothing read
    const u = box();
    u.w.usage = [];
    u.fail(u.add("hit", "claude", "error", { model: OPUS }), NOW, "You've hit your Opus limit");
    u.add("runs", "claude", "running", { model, ...run });
    await u.look();
    expect([model, u.w.did.toSorted()]).toEqual([model, ["switch hit to claude-b", ...(loose ? ["switch runs to claude-b"] : [])]]);
  }
  for (const [id, moves] of [["weekly_model_omelette", 1], ["weekly_surface_cowork", 0]] as const) for (const model of [null, OPUS]) {
    const t = box();
    t.port.usage = async () => [read("claude", [{ id, usedPct: 100, resetsAt: iso(NOW + DAY) }]), read("claude-b")];
    t.add("runs", "claude", "running", { model, ...run });
    await t.look();
    expect([id, model, t.w.did.length]).toEqual([id, model, moves]);
  }
});

test("a full weekly window of one model takes the account out for agents on that model only; the account's own window for all", async () => {
  const windows = (id: string) => [{ id: "five_hour", usedPct: 5, resetsAt: "" }, { id: "weekly", usedPct: 20, resetsAt: "" }, { id, usedPct: 100, resetsAt: iso(NOW + DAY) }];
  for (const [id, moved] of [["weekly_model_fable", ["fable"]], ["weekly_model_claude-opus-5-6", ["opus"]], ["weekly_surface_cowork", []], ["weekly", ["fable", "opus"]]] as [string, string[]][]) {
    const t = box();
    t.port.usage = async () => [{ id: "claude", status: "available", error: "", windows: windows(id) }, { id: "claude-b", status: "available", error: "", windows: [{ id: "weekly", usedPct: 10, resetsAt: "" }] }];
    // its error names no limit: only the window tells
    t.fail(t.add("fable", "claude", "error", { model: "claude-fable-5-2" }), NOW, "API Error: 529 overloaded");
    t.add("opus", "claude", "running", { model: OPUS, lastUserMessageAt: iso(NOW), activeTurnId: "t1" });
    await t.look();
    expect([id, t.w.did.map((d) => d.split(" ")[1])]).toEqual([id, moved]);
  }
});

test("a heartbeat whose own model is at its limit takes no account out, and is said once", async () => {
  const t = box();
  t.w.usage = ["claude"];
  t.add("opus", "claude-b", "running", { model: OPUS, lastUserMessageAt: iso(NOW), activeTurnId: "t1" });
  const hb = t.add("hb", "claude-b", "error", { cwd: "/tmp", model: "claude-haiku-5-5", mode: null, thinking: null, labels: { role: "heartbeat", account: "claude-b", owner: "me" } });
  t.port.send = async (id: string) => { t.fail(t.w.agents.find((a) => a.id === id)!, t.w.now, "You've hit your Haiku limit"); return {}; };
  t.fail(hb, NOW, "You've hit your Haiku limit");
  await t.run(30 * MIN);
  expect([t.w.did, t.w.said.filter((l) => l.includes("heartbeat's model"))]).toEqual([[], ['accounts: claude-b on home: its heartbeat\'s model is at its own limit, which says nothing of the account: name another one in "probe"']]);
});

test("the week line says that the account is asked only when a heartbeat asks it", () => {
  const beat = (at: number): PortAgent => ({ id: "hb", title: null, status: "idle", metadata: {}, workspaceId: "w", cwd: "/tmp", createdAt: iso(NOW), background: false, provider: "claude", labels: { role: "heartbeat", account: "claude", owner: "me" }, lastUserMessageAt: iso(at) }) as unknown as PortAgent;
  const none = "and nothing asks it: after a new sign-in, send one message to an agent on it.";
  expect(weekLine("claude", "home", [beat(NOW - HOUR)], NOW)).toContain("and is asked once a day.");
  expect(weekLine("claude", "home", [], NOW)).toContain(none);
  expect(weekLine("claude", "home", [beat(NOW - 3 * DAY)], NOW)).toContain(none);
  expect(weekLine("claude-b", "home", [beat(NOW - HOUR)], NOW)).toContain(none);
});

// what the installed Claude Code (2.1.358) says to a refused request, and what other programs say of their own
test("only the login's own words, at the start of the error, are a refused login; only the account's own limit is one", () => {
  for (const text of [NO_LOGIN, "Failed to authenticate. API Error: 401 OAuth access token is invalid.", "Failed to authenticate: OAuth token revoked. Please run /login", "Not logged in · Please run /login",
    "Invalid API key · Fix external API key", "API Error: 401 {\"type\":\"error\"}", "API Error: 403 Your account does not have access to Claude Code. Please run /login.", "API Error: 400 This organization has been disabled.",
    "Your organization has disabled Claude subscription access · Use an API key", "Your ANTHROPIC_API_KEY belongs to a disabled organization · Unset it"]) expect([text, REFUSED.test(text)]).toEqual([text, true]);
  for (const text of ["Tool Bash failed: grep -rn oauth_org_not_allowed docs/ exited with 2", "Turn failed: MCP server mission returned: the README says oauth_org_not_allowed puts an account out",
    'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"This model is not available on your plan"}}', "API Error: 403 <html><title>403 Forbidden</title> cloudflare",
    "API Error: 403 Your API key does not have permission to use the specified resource.", "Not logged in to the GitHub CLI: gh auth login", "Invalid API key for the search tool", "The deploy tool answered: API Error: 403 on /v1/items",
    "Failed to authenticate through the broker"]) expect([text, REFUSED.test(text)]).toEqual([text, false]);
  for (const text of ["You've hit your weekly limit · resets Dec 26, 12am (UTC)", "You've hit your limit · resets 3pm", "You’ve hit your session limit", "Claude AI usage limit reached|1766700000", "You've hit your usage limit. Upgrade to Pro",
    "You have hit your usage limit", "You've reached your usage limit", "Error: You've hit your usage limit. Try again at 3:15 PM.", "The usage limit has been reached", "Error: Claude AI usage limit reached|1766700000"]) expect([text, LIMIT.test(text)]).toEqual([text, true]);
  for (const text of ["Tool Bash failed: the doc says a usage limit holds until its reset", "error: you have hit your rate limit on api.github.com", "You've hit your rate limit on api.github.com", "Error: You have reached your rate limit on api.github.com", "Error: the docs say you've hit your usage limit",
    "API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited"]) expect([text, LIMIT.test(text)]).toEqual([text, false]);
});

test("a refusal on a host whose clock is ahead lives through a restart; the word on it is not said again when an older end runs out", () => {
  const dir = mkdtempSync(join(tmpdir(), "refused-")), file = join(dir, "memory.json"), skew = 3 * MIN;
  try {
    let clock = NOW;
    const heard: string[] = [], open = () => accountMemory(() => clock, memoryFile(file));
    const found = (at: number): Limit => ({ id: "claude", until: at + 7 * DAY, why: "login refused", refused: at, asked: at - 1000 });
    const hear = (m: ReturnType<typeof open>, l: Limit[], good: { id: string; at: number; turn: boolean }[] = []) => m.limits("srv", l, ["claude"], (x) => heard.push("out " + x.id), good, (id) => heard.push("back " + id)).length;
    expect(hear(open(), [found(NOW + skew)])).toBe(1);
    clock += 30_000;
    expect(hear(open(), [])).toBe(1);
    // it works on the first day, and is refused again on the fifth: that end is a week old on the eighth
    clock = NOW + DAY;
    expect(hear(open(), [], [{ id: "claude", at: clock, turn: true }])).toBe(0);
    clock = NOW + 5 * DAY;
    expect(hear(open(), [found(clock)])).toBe(1);
    clock = NOW + 8 * DAY + HOUR;
    expect(hear(open(), [])).toBe(1);
    expect(heard).toEqual(["out claude", "back claude", "out claude"]);
  } finally { rmSync(dir, { recursive: true }); }
});

function partial(t: ReturnType<typeof box>) {
  t.port.timeline = portOn({ fetchAgentTimeline: async (id: string) => ({
    epoch: "e", gap: true, reset: false, staleCursor: false, hasOlder: false, hasNewer: false,
    entries: (t.w.items[id] ?? []).map(i => ({ timestamp: i.at, item: { type: i.type, text: i.error ? "[System Error] " + i.said : "yes" } })),
  }) }).timeline!;
}

test("rotation counts a visible running answer on a gapped page", async () => {
  const t = box(), old = t.add("old", "claude", "error", { labels: { role: "reporter" } });
  const run = t.add("runs", "claude", "running", { lastUserMessageAt: iso(NOW - 8 * HOUR), updatedAt: iso(NOW - 5000), activeTurnId: "t1" });
  t.fail(old, NOW - 5 * HOUR);
  t.item(run, { type: "assistant_message", at: iso(NOW - 10000) });
  partial(t);
  await t.look();
  expect(t.w.did).toEqual([]);
});

test("account memory counts a visible recent refusal on a gapped page", async () => {
  const t = box(), own = t.add("own", "claude", "error");
  t.fail(own, NOW - 25 * HOUR);
  t.w.items.own![1]!.at = own.updatedAt = iso(NOW - 5000);
  t.port.on = t.answer;
  partial(t);
  await t.look();
  expect(t.memory.refused("home")).toHaveLength(1);
});

const OPUS_RESET = "You've hit your Opus limit · resets Dec 17, 12am (UTC)";
const ACCOUNT_RESET = "You've hit your session limit · resets 11am (UTC)";

test("the account roster distinguishes the runtime model from a model setting", async () => {
  const entries = [undefined, "claude-haiku-5-5"].map(runtimeModel => ({ agent: {
    provider: "claude", model: OPUS, runtimeInfo: { model: OPUS, extra: { runtimeModel } },
  } }));
  const port = portOn({ fetchAgents: async () => ({ entries }) });
  expect((await port.agents("all")).map(a => a.runtimeModel)).toEqual([undefined, "claude-haiku-5-5"]);
});

test("a stated limit stops moving a lead once the profile answers a later prompt", async () => {
  for (const limit of [ACCOUNT_RESET, OPUS_RESET]) for (const answered of [false, true]) {
    const t = box(), old = t.add("old", "claude", "error", { labels: {} });
    t.fail(old, NOW - HOUR, limit);
    t.add("lead", "claude", "running", { activeTurnId: "turn" });
    if (answered) t.answer(t.add("good", "claude", "idle", { labels: {}, runtimeModel: OPUS }), NOW - MIN);
    await t.look();
    expect([limit, t.w.did]).toEqual([limit, answered ? [] : ["switch lead to claude-b"]]);
  }
});

test("only an answer after the error, on the profile and limited family, supersedes a stated reset", async () => {
  for (const why of ["earlier", "equal", "running", "busy", "profile", "model", "unknown model", "no error row", "no change time", "no reply", "system error", "tool", "switch", "unread", "heartbeat", "account"]) {
    const t = box(), old = t.add("old", "claude", "error", { labels: {} });
    t.fail(old, NOW - MIN, why === "account" ? ACCOUNT_RESET : OPUS_RESET);
    if (why === "no error row") t.w.items.old = [];
    if (why === "no change time") delete old.updatedAt;
    const a = t.add("good", why === "profile" ? "claude-b" : "claude", "idle", {
      labels: why === "heartbeat" ? { role: "heartbeat", account: "claude" } : {},
      runtimeModel: why === "unknown model" ? undefined : ["model", "account"].includes(why) ? "claude-haiku-5-5" : "claude-opus-5-5",
    });
    const error = NOW - MIN + 2000, prompt = error + (why === "earlier" ? -1 : why === "equal" ? 0 : 1);
    t.answer(a, prompt);
    if (why === "running") a.status = "running";
    if (why === "busy") a.busy = true;
    if (why === "no reply") t.w.items.good!.pop();
    if (why === "system error") t.w.items.good![1]!.error = true;
    if (why === "tool") t.w.items.good![1]!.type = "tool_call";
    if (why === "switch") t.w.items.good!.splice(1, 0, { type: "provider_switch", at: iso(prompt + 1) });
    if (why === "unread") {
      const read = t.port.timeline;
      t.port.timeline = async (id, n) => { if (id === a.id) throw new Error("offline"); return read(id, n); };
    }
    await t.look();
    expect([why, t.memory.limits("home", [], ["claude"]).length]).toEqual([why, ["heartbeat", "account", "running", "busy", "no error row"].includes(why) ? 0 : 1]);
  }
});

test("a reply after restart retires the old model error without clearing another error, guess or full window", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stated-")), file = join(dir, "memory.json");
  try {
    const first = box(10, file), old = first.add("old", "claude", "error", { labels: {} });
    first.fail(old, NOW - HOUR, OPUS_RESET);
    first.memory.limits("home", [{ id: "claude", model: "opus", until: NOW + MIN }], ["claude"]);
    await first.look();
    const t = box(10, file);
    const a = t.add("good", "claude", "idle", { labels: {}, runtimeModel: OPUS });
    t.answer(a, NOW - MIN);
    t.fail(t.add("new", "claude", "error", { labels: {} }), NOW - 5000, "You've hit your Opus limit · resets 11am (UTC)");
    t.w.usage = [];
    t.memory.full("home", [{ id: "claude", status: "available", error: "", windows: [{ id: "weekly", usedPct: 100, resetsAt: iso(NOW + HOUR) }] }], 95);
    await t.look();
    expect(t.memory.models("home")).toEqual([{ id: "claude", model: "opus", until: NOW + 2 * HOUR }]);
    t.answer(a, NOW - 2000);
    await t.look();
    expect(t.memory.models("home")).toEqual([{ id: "claude", model: "opus", until: NOW + MIN }]);
    expect(t.memory.full("home", null, 95)).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const mode of ["slash", "empty", "marked", "raw limit", "equal", "earlier", "missing", "wrong turn", "stopped", "progress", "running"]) {
  test("stated proof uses the timeline prompt and model text: " + mode, async () => {
    const t = box(), hit = t.add("hit", "claude", "error", { labels: {} });
    t.fail(hit, NOW - HOUR, ACCOUNT_RESET);
    const good = t.add("ok", "claude", mode === "running" ? "running" : "idle", {
      labels: {}, updatedAt: iso(NOW), lastUserMessageAt: iso(NOW - MIN),
    });
    const prompt = mode === "equal" ? NOW - HOUR + 2000 : mode === "earlier" ? NOW - HOUR + 1999 : NOW - MIN - 2;
    const entries = [
      { timestamp: iso(prompt), turnId: "t", item: { type: "user_message", text: mode === "slash" ? "/compact" : "go" } },
      { timestamp: iso(NOW - 500), turnId: mode === "wrong turn" ? "other" : "t", item: { type: "assistant_message",
        text: mode === "empty" ? " " : mode === "raw limit" ? ACCOUNT_RESET : "Working", isError: mode === "marked" } },
    ];
    if (mode === "missing") entries.shift();
    if (mode === "progress") entries.push({ timestamp: iso(NOW), turnId: "t", item: { type: "tool_call", text: "" } });
    const p = portOn({ fetchAgentTimeline: async () => ({ epoch: "e", gap: false, reset: false, staleCursor: false, hasOlder: false, hasNewer: false, entries }) });
    const read = t.port.timeline;
    t.port.timeline = async (id, n) => id === good.id ? p.timeline!(id, n) : read(id, n);
    await t.look();
    expect(t.memory.limits("home", [], ["claude"])).toHaveLength(["stopped", "progress", "running"].includes(mode) ? 0 : 1);
  });
}

for (const different of [false, true]) test("a later reply clears older changes even after a failed error read and restart, different prompt=" + different, async () => {
  const dir = mkdtempSync(join(tmpdir(), "undated-")), file = join(dir, "memory");
  try {
    const one = box(10, file), two = () => box(10, file);
    one.fail(one.add("hit", "claude", "error", { labels: {} }), NOW - HOUR, OPUS_RESET);
    one.port.timeline = async () => { throw new Error("offline"); };
    await one.look();
    expect(one.memory.models("home")).toHaveLength(1);
    const t = two();
    t.fail(t.add("hit", "claude", "error", { labels: {} }), NOW - HOUR + Number(different), OPUS_RESET);
    t.answer(t.add("good", "claude", "idle", { labels: {}, runtimeModel: OPUS }), NOW - MIN);
    await t.look();
    expect(two().memory.models("home")).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true }); }
});

test("stated proof reads only the newest four eligible replies in a look", async () => {
  const t = box(), reads: string[] = [];
  t.fail(t.add("hit", "claude", "error", { labels: {} }), NOW - HOUR, ACCOUNT_RESET);
  for (let i = 0; i < 25; i++) {
    const a = t.add("agent-" + i, "claude", "idle", { labels: {} });
    t.answer(a, NOW - MIN + i);
    t.w.items[a.id]!.pop();
  }
  const read = t.port.timeline;
  t.port.timeline = async (id, n) => { if (id !== "hit") reads.push(id); return read(id, n); };
  await t.look();
  expect(reads).toEqual(["agent-24", "agent-23", "agent-22", "agent-21"]);
});

for (const id of ["codex-mission", "claude-b"]) test("a later answer ends a five-hour guess on " + id, async () => {
  for (const legacy of [false, true]) {
    const t = box(), error = NOW - HOUR, until = error + 5 * HOUR;
    const hit = t.add("hit", id, "error");
    t.fail(hit, error - 2000, "You've hit your usage limit");
    const ok = t.add("ok", id, "idle");
    t.answer(ok, NOW - MIN);
    const m = accountMemory(() => NOW, legacy ? { read: () => ({ version: 1, outs: [["home", [[id, { at: error, until }]]]] }), write: () => {} } : undefined);
    const limit = { id, agent: hit.id, asked: error - 2000, changed: error, said: hit.lastError!, until: NOW + 5 * HOUR };
    const look = async (agents: PortAgent[]) => m.limits("home", await m.news("home", t.port, legacy ? [] : [limit], ({ at }) => at + 5 * HOUR, agents), [id]);
    expect(await look([hit])).toHaveLength(1);
    expect(await look([hit, ok])).toHaveLength(0);
  }
});

test("a guessed reset counts from the row with the words of that limit, not from a later row of another error", async () => {
  const t = box(), hit = t.add("hit", "claude", "error"), text = "You've hit your usage limit", at = NOW - 3 * HOUR;
  t.fail(hit, at - 2000, text);
  t.item(hit, { type: "assistant_message", at: iso(NOW - HOUR), error: true, said: "the network was gone" });
  const limit = { id: "claude", agent: hit.id, asked: at - 2000, changed: NOW, said: text, until: NOW + 5 * HOUR };
  expect((await accountMemory(() => NOW).news("home", t.port, [limit], (said) => said.at + 5 * HOUR, [hit])).map((l) => l.until)).toEqual([at + 5 * HOUR]);
});

for (const change of ["time", "text", "unread"]) test("a background failure cannot reuse an answered date after a change of " + change, async () => {
  const t = box(), hit = t.add("hit", "claude", "error", { labels: {} });
  t.fail(hit, NOW - HOUR, ACCOUNT_RESET);
  t.answer(t.add("ok", "claude", "idle", { labels: {} }), NOW - MIN);
  const held = () => t.memory.limits("home", [], ["claude"]);
  await t.look();
  expect(held()).toHaveLength(0);
  if (change === "text") hit.lastError = "You've hit your session limit · resets 1pm (UTC)";
  hit.updatedAt = iso(NOW - 1000);
  if (change === "unread") t.port.timeline = async () => { throw Error("offline"); };
  t.item(hit, { type: "assistant_message", at: iso(NOW - 1000), error: true, said: hit.lastError!, turnId: "background" });
  await t.look();
  expect(held()).toHaveLength(1);
});

test("a pending prompt leaves an earlier matching turn visible up to the last provider switch", async () => {
  for (const switched of [false, true]) {
    const t = box(), a = t.add("ok", "claude", "running", { labels: {}, lastUserMessageAt: iso(NOW) });
    t.fail(t.add("hit", "claude", "error", { labels: {} }), NOW - HOUR, ACCOUNT_RESET);
    t.item(a, { type: "user_message", at: iso(NOW - MIN), proof: "prompt", turnId: "a" });
    t.item(a, { type: "assistant_message", at: iso(NOW - 5000), proof: "reply", turnId: "a" });
    if (switched) t.item(a, { type: "provider_switch", at: iso(NOW - 3000) });
    t.item(a, { type: "user_message", at: iso(NOW), proof: "prompt", turnId: "b" });
    await t.look();
    expect(t.memory.limits("home", [], ["claude"])).toHaveLength(Number(switched));
  }
});

test("the same error with a newer change holds again without a new row and replaces its saved time", async () => {
  const dir = mkdtempSync(join(tmpdir(), "same-")), file = join(dir, "memory");
  try {
    const t = box(10, file), hit = t.add("hit", "claude", "error", { labels: {} }), ok = t.add("ok", "claude", "idle", { labels: {} });
    t.fail(hit, NOW - HOUR, ACCOUNT_RESET);
    t.answer(ok, NOW - MIN);
    const held = () => box(10, file).memory.limits("home", [], ["claude"]);
    await t.look();
    expect(held()).toHaveLength(0);
    for (const change of [NOW - MIN, NOW - 10000, NOW - 5000]) {
      hit.updatedAt = iso(change);
      await t.look();
      expect(held()).toHaveLength(1);
      expect(JSON.parse(readFileSync(file, "utf8")).outs[0][1][0][1].timed).toHaveLength(1);
    }
    t.answer(ok, NOW - 5000);
    await t.look();
    expect(held()).toHaveLength(1);
    t.answer(ok, NOW - 4999);
    await t.look();
    expect(held()).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true }); }
});
