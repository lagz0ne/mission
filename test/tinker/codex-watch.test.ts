// The Codex usage watch (server/codex-watch.ts, src/mission/codex-watch.ts): slice 2 of the box jobs (the human, 12-21).
// It reads the weekly use of one Codex account, and at switchAt it rewrites a Codex config lead to Claude once, and moves
// the Codex leads and running Codex agents of Mission's daemon and each linked host to Claude, as the box timer did.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { codexWatchOf } from "../../server/core/config.ts";
import { type CodexWatchPort, keepCodexWatch } from "../../server/codex-watch.ts";
import { type CodexWatchWord, codexConfigAfter, codexSwitches, codexWeek, codexWeekStep, type UsageReport, type WatchState } from "../../src/mission/codex-watch.ts";
import type { PortAgent } from "../../src/mission/types.ts";

const NOW = Date.parse("2026-12-22T09:00:00Z");
const at = (ms: number): string => new Date(NOW + ms).toISOString();
const DAY = 86_400_000;

const WORD: CodexWatchWord = {
  account: "acct-a", plan: "pro", switchAt: 95, model: "claude-opus-5-5", thinking: "medium",
  modes: { "auto-review": "auto", "*": "default" }, to: { home: "claude-longterm", smith: "claude-longterm", vibea: "claude" },
  from: ["codex", "codex-mission"],
  config: { lead: "claude/claude-opus-5-5", thinking: "medium", mode: "auto", rotation: { accounts: ["claude-longterm"], switchAt: 95 } },
  dry: false,
};

const report = (usedPct: number | null, o: Partial<UsageReport> = {}, resetsAt = at(DAY)): UsageReport =>
  ({ source: "codex", account: "acct-a", plan: "pro", status: "available", fetchedAt: at(0), windows: [{ id: "weekly", usedPct, resetsAt }], ...o });

const agent = (id: string, o: Partial<PortAgent> = {}): PortAgent => ({ id, title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: at(-DAY), background: false, provider: "codex/gpt-6.3-astra", ...o });

/** a daemon: four Codex leads (each status), a running Codex worker, an idle Codex chat, a Claude lead */
function daemon(name: string, providers = ["claude", "claude-longterm"]) {
  const moves: { id: string; to: { provider: string; model: string | null; mode: string | null; thinking: string | null }; text: string }[] = [];
  const agents: PortAgent[] = [
    ...["idle", "closed", "running", "error"].map((status) => agent(name + "-lead-" + status, { provider: "codex-mission/gpt-6.3-astra", labels: { role: "lead" }, mode: "auto-review", status })),
    agent(name + "-worker", { status: "running" }),
    agent(name + "-chat"),
    agent(name + "-claude", { provider: "claude/claude-opus-5-5", labels: { role: "lead" } }),
  ];
  const port: CodexWatchPort = {
    agents: async () => agents,
    providers: async () => providers,
    providerBases: async () => ({ "codex-mission": "codex", "claude-longterm": "claude" }),
    switchProvider: async (id, to, text) => {
      moves.push({ id, to, text });
      const a = agents.find((x) => x.id === id);
      if (a) a.provider = to.provider + "/" + (to.model ?? "");
    },
  };
  return { name, port, moves, agents };
}

type Host = ReturnType<typeof daemon>;
const CONFIG = JSON.stringify({ lead: "codex/gpt-6.3-astra", mode: "auto-review", hosts: { smith: {} } });

/** the watch over home, smith and vibea, its config file and state in memory */
function watch(o: { word?: CodexWatchWord | undefined; hosts?: Host[]; config?: string; reports?: () => Promise<UsageReport[]>; callMs?: number } = {}) {
  const hosts = o.hosts ?? [daemon("home"), daemon("smith"), daemon("vibea", ["claude"])];
  const box = { pct: 50 as number | null, reports: null as UsageReport[] | null, now: NOW, config: o.config ?? CONFIG, writes: 0, kept: [] as string[], state: null as WatchState | null, said: [] as string[], offline: [] as string[], race: "", reads: 0 };
  const w = keepCodexWatch({
    word: () => ("word" in o ? o.word : WORD),
    reports: o.reports ?? (async () => box.reports ?? [report(box.pct, { fetchedAt: new Date(box.now).toISOString() })]),
    ports: async () => ({
      ports: hosts.map((h) => (box.offline.includes(h.name) ? { name: h.name, error: "its route did not open" } : { name: h.name, id: h.name, port: h.port })),
      close: async () => {},
    }),
    // race: the text another writer puts in the file right after the watch's first read
    config: { read: () => { box.reads++; if (box.race && box.reads === 2) { box.config = box.race; box.race = ""; } return box.config; }, write: (text) => { box.config = text; box.writes++; }, keep: (name, text) => { box.kept.push(name + " " + text); } },
    state: { read: () => box.state, write: (s) => { box.state = s; } },
    say: (l) => { box.said.push(l); },
    now: () => box.now,
    everyMs: 0,
    ...(o.callMs ? { callMs: o.callMs } : {}),
  });
  const moves = () => hosts.flatMap((h) => h.moves);
  return { w, box, hosts, moves };
}

test("below switchAt: nothing moves, the config stays, nothing is said each look", async () => {
  const t = watch();
  t.box.pct = 94.9;
  await t.w.look();
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.config).toBe(CONFIG);
  expect(t.box.said).toEqual([]);
});

test("at switchAt: the config lead goes to Claude once, the Codex leads and running agents move on each host, a second look moves nothing", async () => {
  const t = watch();
  t.box.pct = 95;
  await t.w.look();
  // the three live leads and the running worker on each of the three daemons; not the closed lead, not the idle chat, not
  // the Claude lead
  expect(t.moves().map((m) => m.id).sort()).toEqual(["home", "smith", "vibea"].flatMap((h) => ["-lead-error", "-lead-idle", "-lead-running", "-worker"].map((s) => h + s)).sort());
  expect(t.hosts[0]?.moves.every((m) => m.to.provider === "claude-longterm" && m.to.model === "claude-opus-5-5" && m.to.thinking === "medium")).toBe(true);
  expect(t.hosts[2]?.moves.every((m) => m.to.provider === "claude")).toBe(true);
  // the mode as the word maps it: auto-review is auto, any other the "*"
  expect(t.hosts[0]?.moves.find((m) => m.id === "home-lead-idle")?.to.mode).toBe("auto");
  expect(t.hosts[0]?.moves.find((m) => m.id === "home-worker")?.to.mode).toBe("default");
  expect(JSON.parse(t.box.config)).toEqual({ lead: "claude/claude-opus-5-5", mode: "auto", thinking: "medium", rotation: { accounts: ["claude-longterm"], switchAt: 95 }, hosts: { smith: {} } });
  expect(t.box.writes).toBe(1);
  expect(t.box.kept).toEqual(["config-before-" + Date.parse(at(DAY)) + " " + CONFIG]);
  const said = t.box.said.length;
  expect(said).toBeGreaterThan(0);

  // the next look, the week still over switchAt: nothing more, nothing said again but what changed (the moves confirmed)
  t.box.pct = 96;
  await t.w.look();
  expect(t.moves()).toHaveLength(12);
  expect(t.box.writes).toBe(1);
  expect(t.box.state?.pending).toEqual({});
  expect(t.box.said.slice(said).every((l) => /confirmed/.test(l))).toBe(true);
  await t.w.look();
  expect(t.box.said.length).toBe(said + 12);
});

test("the accounts are read every 10 minutes, not each look: a read in between is the last one's", async () => {
  let reads = 0;
  const box = { now: NOW };
  const t = watch({ reports: async () => { reads++; return [report(reads === 1 ? 50 : 99, { fetchedAt: new Date(box.now).toISOString() })]; } });
  const at = async (ms: number) => { box.now = NOW + ms; t.box.now = box.now; await t.w.look(); };
  await at(0);
  await at(60_000);
  await at(9 * 60_000);
  expect(reads).toBe(1);
  expect(t.moves()).toEqual([]);
  // ten minutes after the last read: read again, now at the switch point
  await at(10 * 60_000);
  expect(reads).toBe(2);
  expect(t.moves()).toHaveLength(12);
});

test("a report read up to 11 minutes ago is fresh: one 5 minutes old moves the work", async () => {
  const t = watch();
  t.box.reports = [report(99, { fetchedAt: at(-300_000) })];
  await t.w.look();
  expect(t.moves()).toHaveLength(12);
});

test("a closed Codex lead (a mission that ended) is not moved, nor asked again when it closed after its ask", async () => {
  const h = daemon("home");
  const asked: string[] = [];
  h.port.switchProvider = async (id) => { asked.push(id); };
  const t = watch({ hosts: [h] });
  t.box.pct = 99;
  await t.w.look();
  expect(asked).not.toContain("home-lead-closed");
  // asked, then its mission parked before the move: pending, closed, never asked again
  const idle = h.agents.find((a) => a.id === "home-lead-idle");
  if (idle) idle.status = "closed";
  t.box.now = NOW + 6 * 3_600_000 + 1;
  t.box.pct = 99;
  await t.w.look();
  expect(asked.filter((id) => id === "home-lead-idle")).toHaveLength(1);
});

test("a read with no week in it is not kept: the next look reads again", async () => {
  let reads = 0;
  const t = watch({ reports: async () => { reads++; return [report(99, { status: reads === 1 ? "error" : "available", fetchedAt: new Date(t.box.now).toISOString() })]; } });
  await t.w.look();
  expect(t.box.said[0]).toMatch(/no fresh weekly/);
  t.box.now = NOW + 60_000;
  await t.w.look();
  expect(reads).toBe(2);
  expect(t.moves()).toHaveLength(12);
});

test("a new Codex lead or running agent later in the same week moves too", async () => {
  const t = watch();
  t.box.pct = 97;
  await t.w.look();
  t.hosts[1]?.agents.push(agent("smith-late", { status: "running" }));
  t.box.pct = 20;
  await t.w.look();
  expect(t.moves().map((m) => m.id)).toContain("smith-late");
});

test("a host waits for home: home's account off, nothing moves anywhere; an offline host moves on a later look", async () => {
  const off = watch({ hosts: [daemon("home", ["claude"]), daemon("smith")] });
  off.box.pct = 99;
  await off.w.look();
  expect(off.moves()).toEqual([]);
  expect(off.box.config).toBe(CONFIG);
  expect(off.box.said.some((l) => /home/.test(l) && /claude-longterm/.test(l))).toBe(true);

  const t = watch();
  t.box.pct = 99;
  t.box.offline = ["vibea"];
  await t.w.look();
  expect(t.moves()).toHaveLength(8);
  t.box.offline = [];
  await t.w.look();
  expect(t.moves()).toHaveLength(12);
});

test("a failed move is said and kept pending (it may be queued): not asked again at the next look, only after RETRY_MS", async () => {
  const h = daemon("home");
  let tries = 0;
  h.port.switchProvider = async () => { tries++; throw new Error("no session"); };
  const t = watch({ hosts: [h] });
  t.box.pct = 99;
  await t.w.look();
  expect(t.box.said.filter((l) => /no session/.test(l))).toHaveLength(4);
  expect(Object.keys(t.box.state?.pending ?? {})).toHaveLength(4);
  await t.w.look();
  expect(tries).toBe(4);
  t.box.now = NOW + 6 * 3_600_000 + 1;
  await t.w.look();
  expect(tries).toBe(8);
});

test("past RETRY_MS, an agent whose queue still holds the move is not asked again", async () => {
  const h = daemon("home");
  const asked: string[] = [];
  h.port.switchProvider = async (id) => { asked.push(id); };
  h.port.queued = async (id) => id === "home-lead-running";
  const t = watch({ hosts: [h] });
  t.box.pct = 99;
  await t.w.look();
  t.box.now = NOW + 6 * 3_600_000 + 1;
  await t.w.look();
  expect(asked).toHaveLength(7);
  expect(asked.slice(4)).not.toContain("home-lead-running");
});

test("a move asked and not seen done is asked again only after RETRY_MS; a cut-off move waits too", async () => {
  // the daemon takes the move but the agent stays on Codex (its turn runs on, or the move was lost)
  const h = daemon("home");
  const asked: string[] = [];
  h.port.switchProvider = async (id) => { asked.push(id); };
  const t = watch({ hosts: [h] });
  t.box.pct = 99;
  await t.w.look();
  expect(asked).toHaveLength(4);
  t.box.now = NOW + 3_600_000;
  await t.w.look();
  expect(asked).toHaveLength(4);
  t.box.now = NOW + 6 * 3_600_000 + 1;
  await t.w.look();
  expect(asked).toHaveLength(8);

  // a move that hangs past the time limit may be sent: kept pending, not asked again at once
  const slow = daemon("home");
  let calls = 0;
  slow.port.switchProvider = () => { calls++; return new Promise(() => {}); };
  const s = watch({ hosts: [slow], callMs: 20 });
  s.box.pct = 99;
  await s.w.look();
  expect(calls).toBe(4);
  expect(Object.keys(s.box.state?.pending ?? {})).toHaveLength(4);
  expect(s.box.said.some((l) => /took longer than/.test(l))).toBe(true);
  await s.w.look();
  expect(calls).toBe(4);
});

test("a hung read ends the look with a line, and the next look runs", async () => {
  let n = 0;
  const t = watch({ callMs: 20, reports: () => (++n === 1 ? new Promise<UsageReport[]>(() => {}) : Promise.resolve([report(99, { fetchedAt: at(0) })])) });
  await t.w.look();
  expect(t.box.said.some((l) => /the usage read took longer than/.test(l))).toBe(true);
  expect(t.moves()).toEqual([]);
  await t.w.look();
  expect(t.moves()).toHaveLength(12);
});

test("a failed read of the bases fails the host's look: the config is not left for the week", async () => {
  const home = daemon("home");
  let fail = true;
  home.port.providerBases = async () => { if (fail) throw new Error("bases down"); return { "codex-mission": "codex", "claude-longterm": "claude" }; };
  const t = watch({ hosts: [home], config: JSON.stringify({ lead: "codex-mission/gpt-6.3-astra" }), word: { ...WORD, from: ["codex"] } });
  t.box.pct = 99;
  await t.w.look();
  expect(t.box.said.some((l) => /bases down/.test(l))).toBe(true);
  expect(t.box.writes).toBe(0);
  expect(t.box.state?.changed ?? false).toBe(false);
  fail = false;
  await t.w.look();
  expect(t.box.writes).toBe(1);
  expect(JSON.parse(t.box.config)).toMatchObject({ lead: "claude/claude-opus-5-5" });
});

test("the reset: a new week does not move anyone back nor put the config back; a reset date off by seconds is the same week", async () => {
  const t = watch();
  t.box.pct = 95;
  await t.w.look();
  const config = t.box.config;
  // the service rounds the reset date: a second off is the same week, still switching (the next read, 10 min on)
  const fresh = () => ({ fetchedAt: new Date(t.box.now).toISOString() });
  t.box.now += 600_000;
  t.box.reports = [report(10, fresh(), new Date(Date.parse(at(DAY)) + 1000).toISOString())];
  await t.w.look();
  expect(t.box.state?.changed).toBe(true);
  // a real new week, below switchAt: the watch only watches again
  t.box.now += 600_000;
  t.box.reports = [report(3, fresh(), at(8 * DAY))];
  await t.w.look();
  expect(t.box.state).toMatchObject({ reset: at(8 * DAY), changed: false });
  expect(t.moves()).toHaveLength(12);
  expect(t.box.config).toBe(config);
  // and a new Codex lead that week is left alone until switchAt again
  t.hosts[0]?.agents.push(agent("home-new", { labels: { role: "lead" } }));
  await t.w.look();
  expect(t.moves()).toHaveLength(12);
});

test("a stale report, another account, another plan, or none: no switch, said once", async () => {
  for (const bad of [report(99, { fetchedAt: at(-720_000) }), report(99, { account: "other" }), report(99, { plan: "plus" }), report(99, { status: "error" }), report(null)]) {
    const t = watch();
    t.box.reports = [bad];
    await t.w.look();
    await t.w.look();
    expect(t.moves()).toEqual([]);
    expect(t.box.said).toHaveLength(1);
    expect(t.box.said[0]).toMatch(/no fresh weekly/);
  }
});

test("a dry run reads the use and says what it would do, below switchAt too, and changes nothing", async () => {
  const t = watch({ word: { ...WORD, dry: true } });
  t.box.pct = 12;
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.config).toBe(CONFIG);
  expect(t.box.state).toBe(null);
  expect(t.box.said.join("\n")).toMatch(/dry run/);
  // below the switch point it says watch, at it switch (the box timer's words), still changing nothing
  expect(t.box.said.some((l) => /Codex weekly 12% of 95%.*: watch$/.test(l))).toBe(true);
  expect(t.box.said.some((l) => /home: at the switch point would move 4 /.test(l))).toBe(true);
  // the next read of the accounts, 10 min on
  t.box.pct = 96;
  t.box.now += 600_000;
  await t.w.look();
  expect(t.box.said.some((l) => /Codex weekly 96% of 95%.*: switch$/.test(l))).toBe(true);
  expect(t.moves()).toEqual([]);
  expect(t.box.said.some((l) => /home/.test(l) && /4/.test(l))).toBe(true);
  expect(t.box.said.some((l) => /config/.test(l))).toBe(true);
});

test("the config: a lead not on Codex is left; one with a rotation already is refused, and nothing moves; no word, no watch", async () => {
  const claude = watch({ config: JSON.stringify({ lead: "claude/claude-opus-5-5" }) });
  claude.box.pct = 99;
  await claude.w.look();
  expect(claude.box.writes).toBe(0);
  expect(claude.moves()).toHaveLength(12);

  const rotated = watch({ config: JSON.stringify({ lead: "codex/gpt-6.3-astra", rotation: { accounts: ["x"] } }) });
  rotated.box.pct = 99;
  await rotated.w.look();
  expect(rotated.box.writes).toBe(0);
  expect(rotated.moves()).toEqual([]);
  expect(rotated.box.said.some((l) => /rotation/.test(l))).toBe(true);
  // a refusal that blocks every move is said again each hour, not once for the week
  const once = rotated.box.said.filter((l) => /rotation/.test(l)).length;
  await rotated.w.look();
  expect(rotated.box.said.filter((l) => /rotation/.test(l))).toHaveLength(once);
  rotated.box.now = NOW + 3_600_000;
  await rotated.w.look();
  expect(rotated.box.said.filter((l) => /rotation/.test(l))).toHaveLength(2 * once);

  // the file written by someone else between the watch's read and its write: not written over, said, done on a later look
  const raced = watch();
  raced.box.race = JSON.stringify({ lead: "codex/gpt-6.3-astra", mode: "plan" });
  raced.box.pct = 99;
  await raced.w.look();
  expect(raced.box.writes).toBe(0);
  expect(raced.moves()).toEqual([]);
  expect(raced.box.said.some((l) => /changed during the look/.test(l))).toBe(true);
  await raced.w.look();
  expect(raced.box.writes).toBe(1);
  expect(JSON.parse(raced.box.config)).toMatchObject({ lead: "claude/claude-opus-5-5", mode: "auto" });

  const none = watch({ word: undefined });
  none.box.pct = 99;
  await none.w.look();
  expect(none.moves()).toEqual([]);
  expect(none.box.said).toEqual([]);
});

test("the config word: account, switchAt, model and to are needed; the rest has its plain defaults", () => {
  expect(codexWatchOf(undefined)).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m" })).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 101, model: "m", to: { home: "claude" } })).toEqual({});
  // home moves first: a word with no home would wait for it for ever
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m", to: { smith: "claude" } })).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m", to: { home: "claude", bad: 3 } })).toEqual({
    codexWatch: { account: "a", plan: "", switchAt: 95, model: "m", thinking: null, modes: {}, to: { home: "claude" }, from: [], dry: false },
  });
  expect(codexWatchOf({ ...WORD })).toEqual({ codexWatch: WORD });
});

// the operations, each exit seen
const week = operation({ label: "test.codex.week", depends: { codexWeek }, run: ({ codexWeek }, { input }: { input: { reports: UsageReport[]; now: number; word: CodexWatchWord } }) => codexWeek.run({ input }) });
const step = operation({ label: "test.codex.step", depends: { codexWeekStep }, run: ({ codexWeekStep }, { input }: { input: { previous: WatchState | null; resetsAt: string; usedPct: number; switchAt: number } }) => codexWeekStep.run({ input }) });
const plan = operation({ label: "test.codex.plan", depends: { codexSwitches }, run: ({ codexSwitches }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string>; pending: Record<string, number>; provider: string; from: string[] } }) => codexSwitches.run({ input }) });
const after = operation({ label: "test.codex.config", depends: { codexConfigAfter }, run: ({ codexConfigAfter }, { input }: { input: { text: string; word: CodexWatchWord; bases: Record<string, string> } }) => codexConfigAfter.run({ input }) });
const probe = capsule({ label: "codex-probe", exports: { week, step, plan, after } });
async function inScope<T>(f: (live: Awaited<ReturnType<typeof open>>, p: ReturnType<typeof probe>) => T): Promise<T> {
  const p = probe({});
  const live = await open(p);
  try { return f(live, p); } finally { await live.close(); }
}
const open = (p: ReturnType<typeof probe>) => createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;

test("the week: the one fresh weekly window of the account, or why none", async () => {
  await inScope((live, p) => {
    expect(live.run(p.week, { input: { reports: [report(40)], now: NOW, word: WORD } })).toEqual({ kind: "week", usedPct: 40, resetsAt: at(DAY) });
    expect(live.run(p.week, { input: { reports: [report(40), report(41)], now: NOW, word: WORD } }).kind).toBe("none");
    expect(live.run(p.week, { input: { reports: [report(40, {}, at(-1))], now: NOW, word: WORD } }).kind).toBe("none");
    // no plan in the word: any plan
    expect(live.run(p.week, { input: { reports: [report(40, { plan: "plus" })], now: NOW, word: { ...WORD, plan: "" } } }).kind).toBe("week");
  });
});

test("the step: the same week keeps its state, a new one starts watching again and keeps what is pending", async () => {
  await inScope((live, p) => {
    const was: WatchState = { reset: at(DAY), pending: { a: 1 }, changed: true };
    expect(live.run(p.step, { input: { previous: was, resetsAt: at(DAY + 3_599_000), usedPct: 1, switchAt: 95 } })).toEqual({ state: was, triggered: true, renewed: false });
    expect(live.run(p.step, { input: { previous: was, resetsAt: at(8 * DAY), usedPct: 1, switchAt: 95 } })).toEqual({ state: { reset: at(8 * DAY), pending: { a: 1 }, changed: false }, triggered: false, renewed: true });
    expect(live.run(p.step, { input: { previous: null, resetsAt: at(DAY), usedPct: 95, switchAt: 95 } })).toEqual({ state: { reset: at(DAY), pending: {}, changed: false }, triggered: true, renewed: true });
  });
});

test("the moves: Codex by the word's list or a base chain; leads in any state but closed, running or starting agents, and the pending; a pending one on the new account is confirmed", async () => {
  await inScope((live, p) => {
    const agents = [agent("lead", { labels: { role: "lead" } }), agent("starting", { status: "initializing" }), agent("idle"), agent("held", { provider: "work/gpt" }),
      agent("doer", { status: "running", labels: { role: "doer" } }), agent("relabeled", { status: "running", metadata: { mission: { role: "doer" } } }),
      agent("chain", { provider: "deep/gpt", status: "running" }), agent("done", { provider: "claude-longterm/claude-opus-5-5" }), agent("claude", { provider: "claude", status: "running" })];
    const r = live.run(p.plan, { input: { agents, bases: { deep: "codex" }, pending: { held: 1, done: 2 }, provider: "claude-longterm", from: ["codex", "work"] } });
    expect(r.targets.map((a) => a.id)).toEqual(["lead", "starting", "held", "chain"]);
    expect(r.confirmed).toEqual(["done"]);
  });
});

test("the config after: only a Codex lead is rewritten, with the word's keys; a rotation there already, or no JSON, is refused", async () => {
  await inScope((live, p) => {
    const run = (text: string, word = WORD) => live.run(p.after, { input: { text, word, bases: { "codex-mission": "codex" } } });
    expect(run(JSON.stringify({ lead: "codex-mission/gpt" })).kind).toBe("write");
    expect(run(JSON.stringify({ lead: "claude/x" })).kind).toBe("same");
    expect(run(JSON.stringify({ lead: "codex/gpt" }), { ...WORD, config: undefined }).kind).toBe("same");
    expect(run(JSON.stringify({ lead: "codex/gpt", rotation: {} })).kind).toBe("refuse");
    expect(run("{").kind).toBe("refuse");
  });
});
