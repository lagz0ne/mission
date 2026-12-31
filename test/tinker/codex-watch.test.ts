// The Codex usage watch (server/codex-watch.ts, src/mission/codex-watch.ts): slice 2 of the box jobs (the human, 12-21).
// It reads the weekly use of one Codex account, and at switchAt it rewrites a Codex config lead to Claude once, and moves
// the Codex leads and running Codex agents of Mission's daemon and each linked host to Claude, as the box timer did.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { codexWatchOf, watchedAccounts } from "../../server/core/config.ts";
import { type AccountMemory, accountMemory, memoryFile } from "../../server/account-memory.ts";
import { type CodexWatchPort, keepCodexWatch } from "../../server/codex-watch.ts";
import { portOn } from "../../server/daemon-port.ts";
import { keepKnown as keepAccounts } from "../known-kinds.ts";
import { type AccountRoom, type Limit, roomyAccounts } from "../../src/mission/accounts.ts";
import { assignTargets, type CodexWatchWord, codexConfigAfter, codexSwitches, codexWeek, codexWeekStep, type Proof, proveTargets, type UsageReport, type WatchState } from "../../src/mission/codex-watch.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../../src/mission/types.ts";
import type { Probe } from "../../server/probe.ts";

const NOW = Date.parse("2026-12-22T09:00:00Z");
const at = (ms: number): string => new Date(NOW + ms).toISOString();
const DAY = 86_400_000;

const WORD: CodexWatchWord = {
  account: "acct-a", plan: "pro", switchAt: 95, model: "claude-opus-5-5", thinking: "medium",
  modes: { "auto-review": "auto", "*": "default" }, to: { home: ["claude-longterm"], smith: ["claude-longterm"], vibea: ["claude"] },
  from: ["codex", "codex-mission"],
  config: { lead: "claude/claude-opus-5-5", thinking: "medium", mode: "auto", rotation: { accounts: ["claude-longterm"], switchAt: 95 } },
  dry: false,
};

const report = (usedPct: number | null, o: Partial<UsageReport> = {}, resetsAt = at(DAY)): UsageReport =>
  ({ source: "codex", account: "acct-a", plan: "pro", status: "available", fetchedAt: at(0), windows: [{ id: "weekly", usedPct, resetsAt }], ...o });

const agent = (id: string, o: Partial<PortAgent> = {}): PortAgent => ({ id, title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: at(-DAY), background: false, provider: "codex/gpt-6.3-astra", ...o });

/** an account's usage as the daemon reads it: one window, used that much */
const used = (id: string, usedPct: number): PortUsage => ({ id, status: "available", error: "", windows: [{ id: "weekly", usedPct, resetsAt: at(DAY) }] });

/** a daemon: four Codex leads (each status), a Codex worker a usage limit stopped, an idle Codex chat, a Claude lead; its
 *  Claude accounts are read, and empty of use */
function daemon(name: string, providers = ["claude", "claude-longterm"]) {
  const moves: { id: string; to: { provider: string; model: string | null; mode: string | null; thinking: string | null }; text: string }[] = [];
  const agents: PortAgent[] = [
    ...["idle", "closed", "paused", "error"].map((s) => agent(name + "-lead-" + s, { provider: "codex-mission/gpt-6.3-astra", labels: { role: "lead" }, mode: "auto-review", status: s === "paused" ? "idle" : s })),
    agent(name + "-worker", { status: "error", lastError: "You've hit your usage limit", updatedAt: at(-60_000) }),
    agent(name + "-chat"),
    agent(name + "-claude", { provider: "claude/claude-opus-5-5", labels: { role: "lead" } }),
  ];
  const port: CodexWatchPort = {
    agents: async () => agents,
    providers: async () => providers,
    usage: async () => providers.map((id) => used(id, 0)),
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
function watch(o: { word?: CodexWatchWord | undefined; hosts?: Host[]; config?: string; reports?: () => Promise<UsageReport[]>; callMs?: number; probes?: (host: string) => Probe[]; memory?: AccountMemory } = {}) {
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
    ...(o.probes ? { probes: o.probes } : {}),
    ...(o.memory ? { memory: o.memory } : {}),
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

test("at switchAt: the config lead goes to Claude once, the Codex leads and stopped agents move on each host, a second look moves nothing", async () => {
  const t = watch();
  t.box.pct = 95;
  await t.w.look();
  // the three live leads and the stopped worker on each of the three daemons; not the closed lead, not the idle chat, not
  // the Claude lead
  expect(t.moves().map((m) => m.id).sort()).toEqual(["home", "smith", "vibea"].flatMap((h) => ["-lead-error", "-lead-idle", "-lead-paused", "-worker"].map((s) => h + s)).sort());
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

test("a new Codex lead or stopped agent later in the same week moves too", async () => {
  const t = watch();
  t.box.pct = 97;
  await t.w.look();
  t.hosts[1]?.agents.push(agent("smith-late", { status: "error", lastError: "usage limit reached", updatedAt: at(0) }));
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
  h.port.queued = async (id) => id === "home-lead-paused";
  const t = watch({ hosts: [h] });
  t.box.pct = 99;
  await t.w.look();
  t.box.now = NOW + 6 * 3_600_000 + 1;
  await t.w.look();
  expect(asked).toHaveLength(7);
  expect(asked.slice(4)).not.toContain("home-lead-paused");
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
  const roleStarts = { missions: { "toy/test": { lead: { model: "work/gpt" } } } };
  raced.box.race = JSON.stringify({ lead: "codex/gpt-6.3-astra", mode: "plan", roleStarts });
  raced.box.pct = 99;
  await raced.w.look();
  expect(raced.box.writes).toBe(0);
  expect(raced.moves()).toEqual([]);
  expect(raced.box.said.some((l) => /changed during the look/.test(l))).toBe(true);
  await raced.w.look();
  expect(raced.box.writes).toBe(1);
  expect(JSON.parse(raced.box.config)).toMatchObject({ lead: "claude/claude-opus-5-5", mode: "auto", roleStarts });

  const none = watch({ word: undefined });
  none.box.pct = 99;
  await none.w.look();
  expect(none.moves()).toEqual([]);
  expect(none.box.said).toEqual([]);
});

// probe first, then plan (the human, 12-24): the box timer had sent eight agents to an account with no tokens
const beat = (id: string, ok: boolean | null, ago = 60_000, why = ""): Probe => ({ id, host: "home", by: "heartbeat", ok, why, at: NOW - ago });
/** one daemon whose accounts' usage is as given (null: the read fails), its word naming both accounts */
function twoAccounts(usage: PortUsage[] | null, o: { probes?: Probe[]; config?: string; word?: Partial<CodexWatchWord>; memory?: AccountMemory } = {}) {
  const h = daemon("home");
  h.port.usage = async () => { if (!usage) throw new Error("usage down"); return usage; };
  const t = watch({ hosts: [h], config: o.config, probes: () => o.probes ?? [], ...(o.memory ? { memory: o.memory } : {}), word: { ...WORD, to: { home: ["claude-longterm", "claude"] }, ...o.word } });
  t.box.pct = 99;
  return { ...t, h };
}
const CLAUDE_LEAD = JSON.stringify({ lead: "claude/claude-opus-5-5" });

test("the first account is out of tokens: the work goes to the next one that is proved, never to the empty one", async () => {
  for (const t of [
    // its usage says so
    twoAccounts([used("claude-longterm", 100), used("claude", 20)]),
    // its heartbeat failed on the limit (a long-term token reads no usage)
    twoAccounts([used("claude", 20)], { probes: [beat("claude-longterm", false, 60_000, "You've hit your weekly limit · resets Dec 26, 12am (UTC)")] }),
    // it is refused
    twoAccounts([{ id: "claude-longterm", status: "error", error: "403", windows: [] }, used("claude", 20)]),
  ]) {
    await t.w.look();
    expect(t.moves()).toHaveLength(4);
    expect(t.moves().every((m) => m.to.provider === "claude")).toBe(true);
    expect(t.box.said.some((l) => /probe: claude-longterm out, .*; claude has room/.test(l))).toBe(true);
  }
});

test("an agent on the target that stopped on the limit puts that account out, whatever its usage says", async () => {
  const t = twoAccounts([used("claude-longterm", 10), used("claude", 20)]);
  t.h.agents.push(agent("other", { provider: "claude-longterm", status: "error", lastError: "You've hit your weekly limit · resets Dec 26, 12am (UTC)", updatedAt: at(-60_000) }));
  await t.w.look();
  expect(t.moves().map((m) => m.to.provider)).toEqual(["claude", "claude", "claude", "claude"]);
});

test("a model's limit on the target counts when it is the model the agents move to, by an error or by its weekly window", async () => {
  for (const [name, id, taken] of [["Opus", "weekly_model_opus", false], ["Fable", "weekly_model_fable", true]] as const) {
    const hit = twoAccounts([used("claude-longterm", 10), used("claude", 20)]);
    hit.h.agents.push(agent("other", { provider: "claude-longterm", status: "error", lastError: `You've hit your ${name} limit · resets Dec 26, 12am (UTC)`, updatedAt: at(-60_000) }));
    const full = used("claude-longterm", 10), read = twoAccounts([{ ...full, windows: [...full.windows, { id, usedPct: 100, resetsAt: at(DAY) }] }, used("claude", 20)]);
    for (const t of [hit, read]) {
      await t.w.look();
      expect([name, t.moves().length, t.moves().some((m) => m.to.provider === "claude-longterm")]).toEqual([name, 4, taken]);
    }
  }
});

test("a refused sign-in puts the account out, over any reading and however old, until a turn that came later worked there", async () => {
  const refused = (ago: number) => agent("refused", { provider: "claude-longterm", status: "error", lastError: "Failed to authenticate. API Error: 401 OAuth access token is invalid.", updatedAt: at(-ago) });
  const now = twoAccounts([used("claude-longterm", 0), used("claude", 50)]);
  now.h.agents.push(refused(60_000));
  await now.w.look();
  expect(now.moves().every((m) => m.to.provider === "claude")).toBe(true);
  expect(now.moves()).toHaveLength(4);
  // the reading of the empty account says 0 %, and shows nothing of the login; a heartbeat before the refusal neither
  for (const [probes, back] of [[[], false], [[beat("claude-longterm", true, 3_700_000)], false], [[beat("claude-longterm", true, 60_000)], true]] as const) {
    const old = twoAccounts([used("claude-longterm", 0), used("claude", 50)], { probes: [...probes] });
    old.h.agents.push(refused(3_600_000));
    await old.w.look();
    expect(old.moves()).toHaveLength(4);
    expect([probes.length, old.moves().some((m) => m.to.provider === "claude-longterm")]).toEqual([probes.length, back]);
  }
});

test("no account is proved (none read, a stale heartbeat, a read that fails): nobody moves, the config stays, and it says so", async () => {
  for (const t of [
    twoAccounts([]),
    twoAccounts([], { probes: [beat("claude", true, 660_000)] }),
    twoAccounts([], { probes: [beat("claude", null)] }),
    twoAccounts(null),
    twoAccounts([used("claude-longterm", 96), used("claude", 88)]),
  ]) {
    await t.w.look();
    expect(t.moves()).toEqual([]);
    expect(t.box.config).toBe(CONFIG);
    expect(t.box.state?.pending ?? {}).toEqual({});
    expect(t.box.said.some((l) => /no account is proved/.test(l))).toBe(true);
  }
});

test("an account back with room takes the agents that stayed, at a later look", async () => {
  const usage = [used("claude", 100)];
  const t = twoAccounts(usage, { config: CLAUDE_LEAD });
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.said.some((l) => /on Codex still: /.test(l))).toBe(true);
  usage[0] = used("claude", 5);
  await t.w.look();
  expect(t.moves()).toHaveLength(4);
});

test("the agents spread over the free places, the leads first; those past the last place stay", async () => {
  // 95 - 72 = 23: two places; 95 - 84 = 11: one place
  const t = twoAccounts([used("claude-longterm", 84), used("claude", 72)], { config: CLAUDE_LEAD });
  await t.w.look();
  expect(t.moves().map((m) => m.to.provider).sort()).toEqual(["claude", "claude", "claude-longterm"]);
  expect(t.moves().map((m) => m.id)).not.toContain("home-worker");
  expect(t.box.said.some((l) => /on Codex still: home-wor/.test(l))).toBe(true);
});

test("an account that only answers its heartbeat takes one agent at a time", async () => {
  const t = twoAccounts([], { probes: [beat("claude", true)], config: CLAUDE_LEAD });
  await t.w.look();
  expect(t.moves()).toHaveLength(1);
  // that agent works there now: no second one beside it
  const moved = t.h.agents.find((a) => a.id === t.moves()[0]?.id);
  if (moved) moved.status = "running";
  await t.w.look();
  expect(t.moves()).toHaveLength(1);
});

test("a move that failed holds no place: the next agent takes it; one that still waits on the daemon keeps its place", async () => {
  for (const waits of [false, true]) {
    const t = twoAccounts([], { probes: [beat("claude", true)], config: CLAUDE_LEAD });
    const tried: string[] = [];
    t.h.port.switchProvider = async (id) => { tried.push(id); throw new Error("cut off"); };
    t.h.port.queued = async () => waits;
    await t.w.look();
    await t.w.look();
    expect(new Set(tried).size).toBe(waits ? 1 : 2);
    expect(tried).toHaveLength(waits ? 1 : 2);
  }
});

test("a running turn is not queued behind: its agent moves at the look after it ends, by that look's proofs", async () => {
  const usage = [used("claude-longterm", 0), used("claude", 50)];
  const t = twoAccounts(usage, { config: CLAUDE_LEAD });
  t.h.agents.splice(0, t.h.agents.length, agent("busy", { status: "running", labels: { role: "lead" } }));
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.state?.pending).toEqual({});
  // the account that was best is empty when the turn ends
  usage[0] = used("claude-longterm", 100);
  const busy = t.h.agents[0];
  if (busy) busy.status = "idle";
  await t.w.look();
  expect(t.moves().map((m) => [m.id, m.to.provider])).toEqual([["busy", "claude"]]);
});

// two keepers look at the same leads each minute (server/rotation.ts, server/codex-watch.ts): one switch, one handoff
const BASE: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
/** the rotation keeper beside the watch, on the watch's daemon and memory: Codex and one Claude account */
function beside(h: Host, memory: AccountMemory, now: () => number) {
  return keepAccounts({ cfg: { ...BASE, rotation: { accounts: ["codex-mission", "claude"], switchAt: 95 } }, ports: async () => ({ ports: [{ name: "home", id: "home", port: h.port as unknown as PaseoPort }], close: async () => {} }), now, everyMs: 0, memory });
}
const CODEX_LEAD = { provider: "codex-mission", model: "gpt-6.3-astra", labels: { role: "lead", project: "p", mission: "m" } };
const LIMIT_TEXT = "You've hit your usage limit";

test("the rotation and the watch both want to move one Codex lead: one switch is sent, whoever looks first, also at the same moment", async () => {
  for (const order of ["rotation first", "watch first", "together"]) {
    let clock = NOW;
    const memory = accountMemory(() => clock);
    const t = twoAccounts([used("codex-mission", 100), used("claude", 5)], { config: CLAUDE_LEAD, memory, word: { to: { home: ["claude"] } } });
    t.h.agents.splice(0, t.h.agents.length, agent("lead", { ...CODEX_LEAD, status: "error", lastError: LIMIT_TEXT, updatedAt: at(-60_000) }));
    t.h.port.providers = async () => ["codex-mission", "claude"];
    // the daemon takes the switch and does it later: the agent is on Codex still when the other keeper looks
    const sent: string[] = [];
    t.h.port.switchProvider = async (_id, _to, text) => { await Bun.sleep(1); sent.push(text); };
    const k = beside(t.h, memory, () => clock);
    if (order === "rotation first") { await k.look(); await t.w.look(); }
    if (order === "watch first") { await t.w.look(); await k.look(); }
    if (order === "together") await Promise.all([k.look(), t.w.look()]);
    expect([order, sent.length]).toEqual([order, 1]);
    clock += 60_000; t.box.now = clock;
    await k.look(); await t.w.look();
    expect([order, sent.length]).toEqual([order, 1]);
  }
});

test("the agent is read again right before its switch: one that changed account, went, runs again, or has a switch queued is left", async () => {
  const cases: [why: RegExp, (h: Host) => void][] = [
    [/is on claude\/x now/, (h) => { h.agents[0] = agent("lead", { ...CODEX_LEAD, provider: "claude/x" }); }],
    [/is gone/, (h) => { h.agents.length = 0; }],
    [/a turn runs again/, (h) => { h.agents[0] = agent("lead", { ...CODEX_LEAD, status: "running" }); }],
    [/a switch waits in its queue/, (h) => { h.port.switching = async () => true; }],
  ];
  for (const [why, change] of cases) {
    const t = twoAccounts([used("claude", 5)], { config: CLAUDE_LEAD });
    t.h.agents.splice(0, t.h.agents.length, agent("lead", CODEX_LEAD));
    // the change comes while the watch proves its accounts, after its first read of the agents
    t.h.port.usage = async () => { change(t.h); return [used("claude", 5)]; };
    const read = t.h.port.agents;
    t.h.port.agents = async (v) => structuredClone(await read(v));
    await t.w.look();
    expect(t.moves()).toEqual([]);
    expect(t.box.state?.pending).toEqual({});
    expect(t.box.said.some((l) => /agent lead is left: /.test(l) && why.test(l))).toBe(true);
  }
});

// the bounce the review of 12-24 reproduced: each keeper judges the other's account by its own limit, so a lead went to and
// fro each minute, with a handoff prompt each time
/** the rotation and the watch on one daemon and one memory: the rotation has claude and codex-b, the watch claude and
 *  claude-2. A switch lands at once. Each look finds the lead as its keeper wants it: in a turn for the rotation, at rest
 *  for the watch */
function keepers(o: { lead: Partial<PortAgent>; usage?: PortUsage[]; rotationAt?: number; watchAt?: number; accounts?: string[]; to?: string[]; memory?: AccountMemory; word?: Partial<CodexWatchWord> }) {
  const clock = { now: NOW }, memory = o.memory ?? accountMemory(() => clock.now), said: string[] = [], sent: string[] = [];
  const t = twoAccounts(o.usage ?? [used("claude", 82), used("codex-b", 10), used("claude-2", 82)], { config: CLAUDE_LEAD, memory, word: { switchAt: o.watchAt ?? 95, to: { home: o.to ?? ["claude", "claude-2"] }, ...o.word } });
  const lead = agent("lead", { labels: { role: "lead", project: "p", mission: "m" }, ...o.lead }), port = t.h.port as unknown as PaseoPort;
  t.h.agents.splice(0, t.h.agents.length, lead);
  // a copy at each read, as a daemon gives
  t.h.port.agents = async () => structuredClone(t.h.agents);
  t.h.port.providers = async () => ["claude", "claude-2", "codex-b"];
  t.h.port.providerBases = async () => ({ "codex-b": "codex", "claude-2": "claude", "claude-3": "claude" });
  port.providerModes = async () => ({ claude: ["auto"], "claude-2": ["auto"], "codex-b": ["auto", "auto-review"] });
  lead.mode ??= lead.provider === "codex-b" ? "auto-review" : "auto";
  const been = [lead.provider ?? ""];
  t.h.port.switchProvider = async (_id, to) => { been.push(to.provider); lead.provider = to.provider; lead.mode = to.mode ?? undefined; };
  port.send = async (id, text) => { sent.push(id + " " + text); return {} as never; };
  const k = keepAccounts({ cfg: { ...BASE, rotation: { accounts: o.accounts ?? ["claude", "codex-b"], switchAt: o.rotationAt ?? 80 } }, ports: async () => ({ ports: [{ name: "home", id: "home", port }], close: async () => {} }), now: () => clock.now, everyMs: 0, memory, say: (l) => { said.push(l); } });
  const rotation = async (status = "running") => { lead.status = status; await k.look(); };
  const watch1 = async (status = "idle") => { lead.status = status; t.box.now = clock.now; await t.w.look(); };
  return { ...t, clock, lead, port, been, said, sent, rotation, watch: watch1, memory };
}

test("the rotation and the watch never send one lead to and fro, however their two limits are set and whoever looks first", async () => {
  let most = 0;
  for (const provider of ["claude", "codex-b"]) for (const rotationAt of [60, 80, 95]) for (const watchAt of [70, 85, 95, 100]) for (const looks of [["rotation", "watch"], ["watch", "rotation"], ["rotation", "watch", "watch"]] as const) {
    // the third order: the watch sees its own move done before the rotation looks again
    const t = keepers({ lead: { provider }, rotationAt, watchAt });
    for (let i = 0; i < 12; i++) {
      for (const one of looks) await t[one]();
      t.clock.now += 60_000;
    }
    expect([provider, rotationAt, watchAt, looks, t.been.length <= 2]).toEqual([provider, rotationAt, watchAt, looks, true]);
    most = Math.max(most, t.been.length);
  }
  expect(most).toBe(2);
});

test("after the guard time the other keeper may move the lead again: once in 6 h at most", async () => {
  const t = keepers({ lead: { provider: "claude" } });
  for (let i = 0; i < 13 * 6; i++) { await t.rotation(); await t.watch(); await t.watch(); t.clock.now += 600_000; }
  expect(t.been.length - 1).toBeGreaterThan(1);
  expect(t.been.length - 1).toBeLessThanOrEqual(3);
});

test("a lead that one keeper moved and whose turn then failed there may be moved by the other, but not back to where it was", async () => {
  // the rotation moved it to codex-b; its limit stops it there: the watch takes claude-2, though claude has more room
  const t = keepers({ lead: { provider: "claude" }, usage: [used("claude", 82), used("codex-b", 10), used("claude-2", 84)] });
  await t.rotation();
  expect(t.been).toEqual(["claude", "codex-b"]);
  t.clock.now += 60_000;
  await t.watch();
  expect(t.been).toHaveLength(2);
  expect(t.box.said.some((l) => /agent lead is left: the rotation moved it to codex-b at 2026-12-22T09:00Z/.test(l))).toBe(true);
  Object.assign(t.lead, { lastError: LIMIT_TEXT, updatedAt: at(90_000) });
  t.clock.now += 60_000;
  await t.watch("error");
  expect(t.been).toEqual(["claude", "codex-b", "claude-2"]);

  // the other way: the watch moved it to claude, which runs out: the rotation takes claude-3, not codex-b again
  const u = keepers({ lead: { provider: "codex-b" }, to: ["claude"], accounts: ["codex-b", "claude", "claude-3"], rotationAt: 95, usage: [used("claude", 50), used("codex-b", 0), used("claude-3", 60)] });
  u.h.port.providers = async () => ["claude", "claude-3", "codex-b"];
  await u.watch();
  expect(u.been).toEqual(["codex-b", "claude"]);
  Object.assign(u.lead, { lastError: "You've hit your session limit · resets 1pm (UTC)", updatedAt: at(60_000) });
  u.clock.now += 120_000;
  await u.rotation("error");
  expect(u.been).toEqual(["codex-b", "claude", "claude-3"]);
});

/** A memory kept in a file, as the controller's is. restart: a new controller that has only the file. */
function keptMemory(now: () => number) {
  const file = join(mkdtempSync(join(tmpdir(), "account-memory-")), "memory.json"), open = () => accountMemory(now, memoryFile(file));
  const box = { m: open() };
  const memory: AccountMemory = {
    forgetWarnings: (...a) => box.m.forgetWarnings(...a),
    warning: (...a) => box.m.warning(...a), markWarning: (...a) => box.m.markWarning(...a),
    limits: (...a) => box.m.limits(...a), news: (...a) => box.m.news(...a), refused: (...a) => box.m.refused(...a), models: (...a) => box.m.models(...a), full: (...a) => box.m.full(...a), takesOut: (...a) => box.m.takesOut(...a), awaiting: (...a) => box.m.awaiting(...a), behind: (...a) => box.m.behind(...a), worked: (...a) => box.m.worked(...a), held: (...a) => box.m.held(...a), personHeld: (...a) => box.m.personHeld(...a), personOpen: (...a) => box.m.personOpen(...a), move: (...a) => box.m.move(...a), tell: (...a) => box.m.tell(...a), fine: (...a) => box.m.fine(...a), failed: (...a) => box.m.failed(...a), didNotGo: (...a) => box.m.didNotGo(...a), broke: (...a) => box.m.broke(...a), came: (...a) => box.m.came(...a), person: (...a) => box.m.person(...a), personStays: (...a) => box.m.personStays(...a), recent: (...a) => box.m.recent(...a) };
  return { file, memory, restart: () => { box.m = open(); } };
}

test("a restart of the controller at every look moves a lead no more often than one that runs on", async () => {
  for (const provider of ["claude", "codex-b"]) for (const looks of [["rotation", "watch"], ["watch", "rotation"], ["rotation", "watch", "watch"]] as const) {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), t = keepers({ lead: { provider }, memory: kept.memory });
    for (let i = 0; i < 8; i++) {
      for (const one of looks) { await t[one](); kept.restart(); }
      t.clock.now += 60_000; clock.now = t.clock.now;
    }
    expect([provider, looks, t.been.length]).toEqual([provider, looks, 2]);
  }
});

test("a limit known only from a turn's error, and who told or moved an agent, outlive a restart; a file that does not read is an empty memory", async () => {
  const clock = { now: NOW }, kept = keptMemory(() => clock.now), told: string[] = [];
  const a = agent("lead", { provider: "claude", status: "error", lastError: LIMIT_TEXT, updatedAt: at(-1000) });
  const port = { agents: async () => [structuredClone(a)] };
  kept.memory.limits("home", [{ id: "claude", until: NOW + 5 * 3_600_000 }], ["claude"], (l) => told.push(l.id));
  expect(await kept.memory.move("rotation", "home", port, a, "codex-b", async () => { a.provider = "codex-b"; })).toBe("");
  expect(await kept.memory.tell("rotation", "home", "other", async () => {})).toBe(true);
  kept.restart();
  clock.now += 60_000;
  expect(kept.memory.limits("home", [], ["claude"], (l) => told.push(l.id))).toEqual([{ id: "claude", until: NOW + 5 * 3_600_000 }]);
  expect(told).toEqual(["claude"]);
  expect(kept.memory.held("Codex watch", "home", a)).toEqual({ why: expect.stringContaining("the rotation moved it to codex-b"), not: ["claude"] });
  expect(await kept.memory.tell("Codex watch", "home", "other", async () => {})).toBe(false);
  expect(statSync(kept.file).mode & 0o777).toBe(0o600);
  expect(readFileSync(kept.file, "utf8")).not.toContain("usage limit");
  // the times still end
  clock.now += 6 * 3_600_000;
  kept.restart();
  expect(kept.memory.held("Codex watch", "home", a)).toEqual({ why: "", not: [] });
  expect(kept.memory.limits("home", [], ["claude"])).toEqual([]);
  for (const broken of ["{", "[]", "null", '{"version":1,"asks":[["home\\nlead",[{"by":"nobody"}]],3],"outs":7,"told":[["x",null]]}', '{"version":2}']) {
    writeFileSync(kept.file, broken);
    kept.restart();
    expect(kept.memory.held("Codex watch", "home", a)).toEqual({ why: "", not: [] });
  }
});

test("a limit read from the file holds a week at most from when it was found, however often the controller starts again", async () => {
  const DAY_MS = 86_400_000, clock = { now: NOW }, kept = keptMemory(() => clock.now), found = [{ id: "claude", until: NOW + 400 * DAY_MS }], out = () => kept.memory.limits("home", [], ["claude"]);
  kept.memory.limits("home", found, ["claude"]);
  for (let day = 1; day < 7; day++) {
    clock.now = NOW + day * DAY_MS;
    kept.restart();
    expect([day, out()]).toEqual([day, [{ id: "claude", until: NOW + 7 * DAY_MS }]]);
  }
  clock.now = NOW + 7 * DAY_MS;
  kept.restart();
  expect(out()).toEqual([]);
});

test("after a restart a newer reading or heartbeat with room drops a limit from the file; an older one, or an agent that still shows it, does not", async () => {
  const until = NOW + 5 * 3_600_000, one = (o: { restart?: boolean; at: number; again?: boolean }) => {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), back: string[] = [];
    kept.memory.limits("home", [{ id: "claude", until }], ["claude"]);
    if (o.restart !== false) kept.restart();
    clock.now = NOW + 3_600_000;
    const list = kept.memory.limits("home", o.again ? [{ id: "claude", until }] : [], ["claude"], undefined, [{ id: "claude", at: NOW + o.at }], (id) => back.push(id));
    return [list.length, back];
  };
  expect(one({ at: 600_000 })).toEqual([0, ["claude"]]);
  expect(one({ at: 599_000 })).toEqual([1, []]);
  expect(one({ at: 600_000, again: true })).toEqual([1, []]);
  // a limit this controller found itself: as before
  expect(one({ at: 600_000, restart: false })).toEqual([1, []]);
});

test("a wrong limit kept over a restart is dropped by both keepers' readings, with no strategy; a heartbeat that answered does it too", async () => {
  for (const by of ["rotation", "watch", "heartbeat"] as const) {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), said: string[] = [];
    kept.memory.limits("home", [{ id: "claude", until: NOW + 400 * 86_400_000 }], ["claude"]);
    kept.restart();
    clock.now = NOW + 3_600_000;
    const t = keepers({ lead: { provider: "codex-b" }, memory: kept.memory, usage: by === "heartbeat" ? [used("codex-b", 99)] : [used("codex-b", 99), used("claude", 10)] });
    t.clock.now = clock.now;
    if (by === "watch") await t.watch();
    else await keepAccounts({ cfg: { ...BASE, rotation: { accounts: ["claude", "codex-b"], switchAt: 80 } }, ports: async () => ({ ports: [{ name: "home", id: "home", port: t.port }], close: async () => {} }), now: () => clock.now, everyMs: 0, memory: kept.memory, say: (l) => { said.push(l); }, ...(by === "heartbeat" ? { beats: () => [{ id: "claude", at: clock.now - 1000 }] } : {}) }).look();
    expect([by, kept.memory.limits("home", [], ["claude"])]).toEqual([by, []]);
    expect([by, [...said, ...t.box.said].filter((l) => l.includes("claude on home has room: the limit kept")).length]).toEqual([by, 1]);
  }
});

test("a limit whose reset the error stated holds over a restart until that time; a reading or a heartbeat clears a guess only", async () => {
  const HOUR = 3_600_000, until = NOW + 5 * HOUR, room = [{ id: "claude", at: NOW + HOUR, turn: true }];
  const one = (first: Limit[], second: Limit[] = []) => {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), back: string[] = [];
    kept.memory.limits("home", first, ["claude"]);
    kept.memory.limits("home", second, ["claude"]);
    kept.restart();
    clock.now = NOW + HOUR;
    const read = () => kept.memory.limits("home", [], ["claude"], undefined, room, (id) => back.push(id)).map((l) => l.until);
    const now = read();
    clock.now = until;
    return [now, back, read()];
  };
  const stated = { id: "claude", until, stated: true as const };
  expect(one([stated])).toEqual([[until], [], []]);
  expect(one([{ id: "claude", until }])).toEqual([[], ["claude"], []]);
  // a guess beside it, before or after, longer or shorter: what was stated is left
  for (const h of [1.5, 9]) {
    const guess = { id: "claude", until: NOW + h * HOUR };
    expect([h, one([stated], [guess])]).toEqual([h, [[until], [], []]]);
    expect([h, one([guess], [stated])]).toEqual([h, [[until], [], []]]);
  }
});

// the review of 12-24: a lead at 97 % went to an account that was really out, once per restart of the controller
test("a lead at 97 %, the other account really out by its error: after a restart no reading that shows room moves it there", async () => {
  for (const by of ["rotation", "watch"] as const) for (const [text, moves] of [["You've hit your weekly limit · resets Dec 23, 9am (UTC)", false], ["Claude AI usage limit reached|" + (NOW / 1000 + 86_400), false], [LIMIT_TEXT, true]] as const) {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), lead = by === "watch" ? "codex-b" : "claude", other = by === "watch" ? "claude" : "codex-b";
    const t = keepers({ lead: { provider: lead }, memory: kept.memory, to: ["claude"], usage: [used(lead, 97), used(other, 99)] });
    const hit = agent("hit", { provider: other, status: "error", lastError: text, updatedAt: at(-1000), labels: {} });
    t.h.agents.push(hit);
    await t[by]();
    expect([by, text, t.been]).toEqual([by, text, [lead]]);
    // its error goes, the controller starts again, and a reading shows room: 45 minutes later, then an hour, then two
    t.h.agents.pop();
    t.h.port.usage = async () => [used(lead, 97), used(other, 10)];
    for (const minutes of [45, 60, 120]) { kept.restart(); t.clock.now = clock.now = NOW + minutes * 60_000; await t[by](); await t[by](); }
    expect([by, text, t.been]).toEqual([by, text, moves ? [lead, other] : [lead]]);
    // the time it stated has come (for the watch a new Codex week has begun by then: it moves nobody)
    if (by === "watch") continue;
    t.h.port.usage = async () => [{ ...used(lead, 97), windows: [{ id: "w", usedPct: 97, resetsAt: "" }] }, { ...used(other, 10), windows: [{ id: "w", usedPct: 10, resetsAt: "" }] }];
    kept.restart(); t.clock.now = clock.now = NOW + 25 * 3_600_000;
    await t[by]();
    expect([by, text, t.been]).toEqual([by, text, [lead, other]]);
  }
});

test("a refused login, and its end, outlive a restart; no reading and no time ends it, and that a week passed is said once", async () => {
  const HOUR = 3_600_000, clock = { now: NOW }, kept = keptMemory(() => clock.now), heard: string[] = [];
  const found: Limit = { id: "claude", until: NOW + 7 * 24 * HOUR, why: "login refused", refused: NOW, asked: NOW - 1000 };
  const look = (l: Limit[], good: { id: string; at: number; turn?: boolean }[] = []) => {
    const out = kept.memory.limits("home", l, ["claude"], (x) => heard.push("out " + x.why), good, (id, refused) => heard.push(id + " back " + refused), (id) => heard.push(id + " week")).map((x) => x.why);
    kept.restart();
    return [out, kept.memory.refused("home").map((r) => r.id)];
  };
  const out = [["login refused"], ["claude"]];
  expect(look([found])).toEqual(out);
  clock.now = NOW + HOUR;
  expect(look([], [{ id: "claude", at: clock.now }])).toEqual(out);
  expect(look([], [{ id: "claude", at: NOW - 1, turn: true }])).toEqual(out);
  expect(look([found], [{ id: "claude", at: NOW + 1, turn: true }])).toEqual([[], []]);
  // the agent that stands with that error, also when its last change moved on
  expect(look([found])).toEqual([[], []]);
  expect(look([{ ...found, refused: clock.now }])).toEqual([[], []]);
  expect(heard).toEqual(["out login refused", "claude back true"]);
  expect(look([{ ...found, refused: clock.now, asked: clock.now - 1000 }])).toEqual(out);
  for (const days of [7, 1, 30]) { clock.now += days * 24 * HOUR; expect([days, ...look([])]).toEqual([days, ...out]); }
  expect(heard.slice(2)).toEqual(["out login refused", "claude week"]);
  expect(look([], [{ id: "claude", at: clock.now, turn: true }])).toEqual([[], []]);
  expect(readFileSync(kept.file, "utf8")).not.toContain("refused\":[[");
});

test("a controller that stops inside a move's call may ask it again; the daemon's queue and provider decide", async () => {
  const clock = { now: NOW }, kept = keptMemory(() => clock.now), a = agent("lead", { provider: "claude", status: "error", updatedAt: at(-1000) });
  let queued = false, sent = 0;
  const port = { agents: async () => [structuredClone(a)], switching: async () => queued };
  void kept.memory.move("rotation", "home", port, a, "codex-b", () => new Promise(() => { sent++; }));
  await Bun.sleep(5);
  kept.restart();
  // the daemon has it: not again
  queued = true;
  expect(await kept.memory.move("rotation", "home", port, a, "codex-b", async () => { sent++; })).toBe("a switch waits in its queue and no turn runs");
  // it never came: asked once more
  queued = false;
  expect(await kept.memory.move("rotation", "home", port, a, "codex-b", async () => { sent++; })).toBe("");
  expect(sent).toBe(2);
});

test("a memory that cannot be written is said once, and the moves go on", async () => {
  const said: string[] = [], a = agent("lead", { provider: "claude", status: "error" });
  const m = accountMemory(() => NOW, { read: () => null, write: () => { throw new Error("disk full"); } }, (l) => said.push(l));
  expect(await m.move("rotation", "home", { agents: async () => [a] }, a, "codex-b", async () => {})).toBe("");
  expect(said).toEqual([expect.stringContaining("disk full")]);
});

test("a turn that failed right after the move is seen, however the host's clock stands to the controller's", async () => {
  for (const off of [-3 * 3_600_000, 0, 3 * 3_600_000]) {
    const m = accountMemory(() => NOW), a = agent("lead", { provider: "claude", status: "error", lastError: LIMIT_TEXT, updatedAt: at(off - 5000) });
    await m.move("rotation", "home", { agents: async () => [structuredClone(a)] }, a, "codex-b", async () => { a.provider = "codex-b"; });
    // the old error, no change since: no word on the new account
    expect([off, m.held("Codex watch", "home", a).why]).toEqual([off, expect.stringContaining("stays there")]);
    a.updatedAt = at(off + 1000);
    expect([off, m.held("Codex watch", "home", a).why]).toEqual([off, ""]);
  }
});

test("a lead that somebody moved back to the account it was taken off, and that stops there, is said once and moves after the guard time", async () => {
  const t = keepers({ lead: { provider: "claude" }, rotationAt: 80 });
  t.h.port.switching = async () => false;
  await t.rotation();
  expect(t.been).toEqual(["claude", "codex-b"]);
  Object.assign(t.lead, { provider: "claude", mode: "auto", lastError: LIMIT_TEXT, updatedAt: at(60_000) });
  for (let i = 0; i < 5; i++) { t.clock.now += 60_000; await t.rotation("error"); }
  expect(t.been).toHaveLength(2);
  expect(t.said.filter((l) => /lead lead \(p\/m\) on home stays on claude: the rotation asked its move to codex-b at 2026-12-22T09:00Z and it is on claude: no second move before 2026-12-22T15:00Z/.test(l))).toHaveLength(1);
  t.clock.now = NOW + 6 * 3_600_000;
  await t.rotation("error");
  expect(t.been).toHaveLength(3);
});

test("a lead the watch must leave holds no place from the next agent", async () => {
  const t = keepers({ lead: { provider: "claude" }, to: ["claude-2"], usage: [used("claude", 82), used("codex-b", 10), used("claude-2", 84)] });
  await t.rotation();
  t.h.agents.push(agent("next", { provider: "codex-b", labels: { role: "lead" } }));
  t.h.port.switchProvider = async (id, to) => { t.been.push(id + " " + to.provider); };
  await t.watch();
  expect(t.been.at(-1)).toBe("next claude-2");
});

test("a lead whose limit has reset gets a go-on or a handoff, not both within ten minutes", async () => {
  const back = { provider: "codex-b", lastError: "usage limit reached|" + String(NOW / 1000 - 5), updatedAt: at(-600_000) };
  for (const first of ["rotation", "watch"] as const) {
    const t = keepers({ lead: back, usage: [used("claude", 5), used("codex-b", 10)], to: ["claude"], rotationAt: 95 });
    // the daemon does the switch later: the lead is on Codex still when the other keeper looks
    t.h.port.switchProvider = async (_id, to) => { t.been.push(to.provider); };
    for (let i = 0; i < 2; i++) { await t[first]("error"); await t[first === "watch" ? "rotation" : "watch"]("error"); t.clock.now += 60_000; }
    expect([first, t.sent.length, t.been.length - 1]).toEqual(first === "rotation" ? [first, 1, 0] : [first, 0, 1]);
    if (first === "watch") continue;
    expect(t.box.said.some((l) => /agent lead is left: the rotation told it to go on at /.test(l))).toBe(true);
    // it went on and stands on Codex again: the watch moves it then
    delete t.lead.lastError;
    t.clock.now += 600_000;
    await t.watch();
    expect(t.been.at(-1)).toBe("claude");
  }
});

test("a move of the watch has a message id where the daemon takes one: the rotation takes it out when it failed there", async () => {
  for (const known of [true, false]) {
    const u = keepers({ lead: { provider: "codex-b" }, to: ["claude"], accounts: ["codex-b", "claude"], rotationAt: 95, usage: [used("claude", 50), used("codex-b", 0)] });
    const ids: unknown[] = [], out: string[] = [];
    let stands: { id: string; to: string } | null = null;
    Object.assign(u.h.port, { movesOnce: async () => known, switchProvider: async (...x: unknown[]) => { ids.push(x[3]); stands = { id: String(x[3] ?? "the daemon's"), to: "claude" }; },
      switching: async () => stands !== null, failedSwitch: async () => stands, withdrawQueued: async (_: string, id: string) => { out.push(id); stands = null; return true; } });
    await u.watch();
    expect(ids).toEqual([known ? expect.any(String) : undefined]);
    u.clock.now += 120_000;
    await u.rotation("idle"); await u.rotation("idle");
    expect(out).toEqual(known ? ids.map(String) : []);
    expect(u.said.filter((l) => (known ? /still: Paseo could not open it on claude/ : /has no message id that is known here/).test(l))).toHaveLength(1);
  }
});

test("a switch that did not start and waits in the queue is said by the rotation, once", async () => {
  const stuck = { provider: "claude", lastError: "You've hit your session limit · resets 1pm (UTC)", updatedAt: at(-60_000) };
  // the daemon takes the switch, or fails the call and keeps the item: the lead stays, with no turn
  for (const fails of [false, true]) {
    const t = keepers({ lead: stuck, rotationAt: 95 });
    let queued = false, asks = 0;
    t.h.port.switchProvider = async () => { asks++; queued = true; if (fails) throw new Error("no session"); };
    t.h.port.switching = async () => queued;
    for (let i = 0; i < 6; i++) { await t.rotation("error"); t.clock.now += 60_000; }
    expect(asks).toBe(1);
    expect(t.said.filter((l) => /lead lead \(p\/m\) on home stays on claude: a switch waits in its queue and no turn runs/.test(l))).toHaveLength(1);
  }
  // one that waits for the running turn's end is as it should be
  const t = keepers({ lead: stuck, rotationAt: 95 });
  t.h.port.switchProvider = async () => {};
  t.h.port.switching = async () => true;
  for (let i = 0; i < 6; i++) { await t.rotation("running"); t.clock.now += 60_000; }
  expect(t.said.filter((l) => /stays on/.test(l))).toEqual([]);
});

test("a daemon that has no queue call is no obstacle; one whose call failed this time holds the move, and it is said", async () => {
  const on = (features: Record<string, boolean>) => portOn({ getLastServerInfoMessage: () => ({ features }), listAgentQueue: async () => { throw new Error("no answer"); } } as never).switching?.("a");
  expect(await on({})).toBe(false);
  await expect(on({ agentMessageQueue: true })).rejects.toThrow("no answer");

  const t = keepers({ lead: { provider: "claude" } });
  let down = true;
  t.h.port.switching = async () => { if (down) throw new Error("no answer"); return false; };
  await t.rotation();
  expect(t.been).toHaveLength(1);
  expect(t.said.some((l) => /did not move to codex-b: no answer/.test(l))).toBe(true);
  down = false;
  await t.rotation();
  expect(t.been).toEqual(["claude", "codex-b"]);
});

test("a watch move asked long ago whose queue does not read holds that agent only, and says so", async () => {
  const t = keepers({ lead: { provider: "codex-b" }, usage: [used("claude", 5)], to: ["claude"] });
  t.box.state = { reset: at(DAY), changed: true, pending: { lead: NOW - DAY } };
  t.h.agents.push(agent("next", { provider: "codex-b", labels: { role: "lead" } }));
  t.h.port.switching = async (id) => { if (id === "lead") throw new Error("queue down"); return false; };
  t.h.port.switchProvider = async (id) => { t.been.push(id); };
  await t.watch();
  expect(t.been.slice(1)).toEqual(["next"]);
  expect(t.box.said.some((l) => /agent lead waits: queue down/.test(l))).toBe(true);
});

test("the config changes only when the account it will name is proved; the agents do not wait for it", async () => {
  const usage = [used("claude-longterm", 100), used("claude", 5)];
  const t = twoAccounts(usage), smith = daemon("smith");
  t.hosts.push(smith);
  await t.w.look();
  expect(t.box.config).toBe(CONFIG);
  expect(t.box.said.some((l) => /the config's Codex lead stays: no account is proved to have room for new leads \(claude-longterm\)/.test(l))).toBe(true);
  expect(t.h.moves.map((m) => m.to.provider)).toEqual(["claude", "claude", "claude", "claude"]);
  usage[0] = used("claude-longterm", 5);
  await t.w.look();
  expect(JSON.parse(t.box.config)).toMatchObject({ lead: "claude/claude-opus-5-5", rotation: { accounts: ["claude-longterm"] } });
  expect(t.box.writes).toBe(1);
  // the account the config names is not one the agents may move to: proved all the same, and no agent goes there
  const other = twoAccounts([used("claude-longterm", 5), used("claude", 50)], { word: { to: { home: ["claude"] } } });
  await other.w.look();
  expect(other.box.writes).toBe(1);
  expect(other.moves().every((m) => m.to.provider === "claude")).toBe(true);
  // a dry run says the same, and changes nothing
  const dry = twoAccounts([used("claude-longterm", 100), used("claude", 5)], { word: { dry: true } });
  await dry.w.look();
  expect(dry.box.said.some((l) => /\(dry run\): the config: its Codex lead would stay: no account is proved .*\(claude-longterm\)/.test(l))).toBe(true);
  expect([dry.box.config, dry.moves().length]).toEqual([CONFIG, 0]);
  // no rotation in the word's keys: the account of its lead
  for (const [pct, writes] of [[100, 0], [5, 1]] as const) {
    const lead = twoAccounts([used("claude-longterm", 5), used("claude", pct)], { word: { config: { lead: "claude/claude-opus-5-5" } } });
    await lead.w.look();
    expect([pct, lead.box.writes]).toEqual([pct, writes]);
  }
});

test("a limit the watch saw first, also in a dry run, is still said by the rotation", async () => {
  const t = keepers({ lead: { provider: "claude", lastError: "You've hit your session limit · resets 1pm (UTC)", updatedAt: at(-60_000) }, rotationAt: 95, word: { dry: true } });
  await t.watch("error");
  await t.rotation("error");
  await t.rotation("error");
  expect(t.said.filter((l) => /claude on home hit its usage limit: out until 2026-12-22T13:00/.test(l))).toHaveLength(1);
});

test("an old stopped agent that was only renamed today stays: its last message is what counts", async () => {
  const t = twoAccounts([used("claude", 5)], { config: CLAUDE_LEAD });
  const stopped = (id: string, last: number) => agent(id, { status: "error", lastError: LIMIT_TEXT, updatedAt: at(-60_000), lastUserMessageAt: at(-last) });
  t.h.agents.splice(0, t.h.agents.length, stopped("renamed", 2 * DAY), stopped("today", 3_600_000));
  await t.w.look();
  expect(t.moves().map((m) => m.id)).toEqual(["today"]);
});

test("a queue that does not read: nothing is sent, and the next look tries again", async () => {
  const t = twoAccounts([used("claude", 5)], { config: CLAUDE_LEAD });
  t.h.agents.splice(0, t.h.agents.length, agent("lead", CODEX_LEAD));
  let down = true;
  t.h.port.switching = async () => { if (down) throw new Error("queue down"); return false; };
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.state?.pending).toEqual({});
  expect(t.box.said.some((l) => /not moved: queue down/.test(l))).toBe(true);
  down = false;
  await t.w.look();
  expect(t.moves()).toHaveLength(1);
});

test("the daemon's queue: an item with a provider switch is a switch, a message or a held queue is not", async () => {
  const on = (q: unknown) => portOn({ listAgentQueue: async () => q } as never).switching?.("a");
  expect(await on({ held: true, items: [{ id: "1", text: "hello" }] })).toBe(false);
  expect(await on({ held: false, items: [{ id: "1" }, { id: "2", providerSwitch: { provider: "claude" } }] })).toBe(true);
});

test("the watch does not send a lead back to an account the rotation saw run out, once its error is gone", async () => {
  let clock = NOW;
  const memory = accountMemory(() => clock);
  // a long-term token: no usage read, a heartbeat that answered just before the limit
  const t = twoAccounts([used("codex-mission", 0)], { config: CLAUDE_LEAD, memory, word: { to: { home: ["claude"] } }, probes: [beat("claude", true, 0)] });
  t.h.port.providers = async () => ["codex-mission", "claude"]; (t.h.port as unknown as PaseoPort).providerModes = async () => ({ "codex-mission": ["auto-review"] });
  t.h.agents.splice(0, t.h.agents.length, agent("lead", { ...CODEX_LEAD, provider: "claude", mode: "auto", model: "claude-opus-5-5", status: "error", lastError: "You've hit your session limit · resets 1pm (UTC)", updatedAt: at(-60_000) }));
  const k = beside(t.h, memory, () => clock);
  expect((await k.look()).map((m) => m.to)).toEqual(["codex-mission"]);
  const moved = t.h.agents[0];
  if (moved) { moved.status = "idle"; delete moved.lastError; moved.provider = "codex-mission"; }
  clock += 60_000; t.box.now = clock;
  await t.w.look();
  expect(t.moves().map((m) => m.to.provider)).toEqual(["codex-mission"]);
  expect(t.box.said.some((l) => /probe: claude out, .*until 2026-12-22T13:00/.test(l))).toBe(true);
});

test("the watch remembers a limit it saw itself, also of an account the rotation does not have", async () => {
  const t = twoAccounts([used("claude-longterm", 0), used("claude", 50)], { config: CLAUDE_LEAD });
  t.h.agents.splice(0, t.h.agents.length, agent("other", { provider: "claude-longterm", status: "error", lastError: "You've hit your session limit · resets 1pm (UTC)", updatedAt: at(-60_000) }));
  await t.w.look();
  t.h.agents.splice(0, t.h.agents.length, agent("lead", CODEX_LEAD));
  t.box.now = NOW + 60_000;
  await t.w.look();
  expect(t.moves().map((m) => m.to.provider)).toEqual(["claude"]);
});

test("the watch reads a reset from the time of the error: a title set after it takes no account out for a day", async () => {
  // stopped at 07:30, over at 08:00, and its title set at 08:55 (NOW is 09:00)
  const text = "You've hit your weekly limit · resets 8am (UTC)", asked = at(-91 * 60_000), failed = at(-90 * 60_000);
  for (const [error, to] of [[failed, "claude-longterm"], [at(-10 * 60_000), "claude"]] as const) {
    const t = twoAccounts([used("claude-longterm", 0), used("claude", 50)], { config: CLAUDE_LEAD });
    t.h.port.timeline = async (id) => ({ whole: true, entries: id === "other" ? [{ type: "user_message", at: asked }, { type: "assistant_message", at: error, error: true, said: text }] : [] });
    t.h.agents.splice(0, t.h.agents.length, agent("other", { provider: "claude-longterm", status: "error", lastError: text, lastUserMessageAt: asked, updatedAt: at(-5 * 60_000) }), agent("lead", CODEX_LEAD));
    await t.w.look();
    expect([error, t.moves().map((m) => m.to.provider)]).toEqual([error, [to]]);
  }
});

test("a heartbeat chat, and an agent a limit stopped long ago, are left on Codex; one stopped within a day moves", async () => {
  const stopped = (id: string, o: Partial<PortAgent>) => agent(id, { status: "error", lastError: LIMIT_TEXT, ...o });
  const t = twoAccounts([used("claude", 5)], { config: CLAUDE_LEAD });
  t.h.agents.splice(0, t.h.agents.length,
    stopped("beat-stopped", { labels: { role: "heartbeat" }, updatedAt: at(-60_000) }),
    agent("beat-runs", { labels: { role: "heartbeat" }, status: "running" }),
    stopped("old", { updatedAt: at(-DAY - 60_000) }),
    stopped("no-date", {}),
    stopped("late", { updatedAt: at(-DAY + 3_600_000) }));
  // the heartbeat asked by an older version: not asked again either
  t.box.state = { reset: at(DAY), changed: true, pending: { "beat-stopped": NOW - DAY } };
  await t.w.look();
  expect(t.moves().map((m) => m.id)).toEqual(["late"]);
  expect(t.box.said.filter((l) => /beat|old|no-date/.test(l))).toEqual([]);
});

test("a dry run names each move, who waits for its turn, and who stays", async () => {
  const t = twoAccounts([used("claude", 78)], { word: { dry: true } });
  t.h.agents.push(agent("runs-now", { status: "running" }));
  await t.w.look();
  expect(t.moves()).toEqual([]);
  expect(t.box.said.some((l) => /would move 1 Codex agents: home-lea to claude; planned when the turn ends: runs-now; stays, no account is proved: /.test(l))).toBe(true);
});

test("the config word: account, switchAt, model and to are needed; the rest has its plain defaults", () => {
  expect(codexWatchOf(undefined)).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m" })).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 101, model: "m", to: { home: "claude" } })).toEqual({});
  // home moves first: a word with no home would wait for it for ever
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m", to: { smith: "claude" } })).toEqual({});
  expect(codexWatchOf({ account: "a", switchAt: 95, model: "m", to: { home: "claude", bad: 3 } })).toEqual({
    codexWatch: { account: "a", plan: "", switchAt: 95, model: "m", thinking: null, modes: {}, to: { home: ["claude"] }, from: [], dry: false },
  });
  expect(codexWatchOf({ ...WORD })).toEqual({ codexWatch: WORD });
  // a list of accounts to pick from; what is no name is left out, and an empty list is no host
  expect(codexWatchOf({ ...WORD, to: { home: ["a", 3, "", "b"], smith: [] } }).codexWatch?.to).toEqual({ home: ["a", "b"] });
});

test("the watch's accounts are probed and beaten beside the rotation's only when it can move work: not in a dry run", () => {
  expect(watchedAccounts(codexWatchOf({ ...WORD, to: { home: "claude", smith: "claude" }, config: undefined }).codexWatch)).toEqual({ home: ["claude"], smith: ["claude"] });
  // and the account the config will name at home: new leads start there
  expect(watchedAccounts(codexWatchOf({ ...WORD, to: { home: "claude", smith: "claude" } }).codexWatch)).toEqual({ home: ["claude", "claude-longterm"], smith: ["claude"] });
  expect(watchedAccounts(codexWatchOf({ ...WORD, to: { home: "claude" }, config: { lead: "claude-b/x" } }).codexWatch)).toEqual({ home: ["claude", "claude-b"] });
  expect(watchedAccounts(codexWatchOf({ ...WORD, dry: true }).codexWatch)).toEqual({});
  expect(watchedAccounts(undefined)).toEqual({});
});

// the operations, each exit seen
const week = operation({ label: "test.codex.week", depends: { codexWeek }, run: ({ codexWeek }, { input }: { input: { reports: UsageReport[]; now: number; word: CodexWatchWord } }) => codexWeek.run({ input }) });
const step = operation({ label: "test.codex.step", depends: { codexWeekStep }, run: ({ codexWeekStep }, { input }: { input: { previous: WatchState | null; resetsAt: string; usedPct: number; switchAt: number } }) => codexWeekStep.run({ input }) });
const plan = operation({ label: "test.codex.plan", depends: { codexSwitches }, run: ({ codexSwitches }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string>; pending: Record<string, number>; to: string[]; from: string[]; now: number } }) => codexSwitches.run({ input }) });
const after = operation({ label: "test.codex.config", depends: { codexConfigAfter }, run: ({ codexConfigAfter }, { input }: { input: { text: string; word: CodexWatchWord; bases: Record<string, string> } }) => codexConfigAfter.run({ input }) });
const prove = operation({ label: "test.codex.prove", depends: { proveTargets }, run: ({ proveTargets }, { input }: { input: { rooms: AccountRoom[]; beats: Probe[]; busy: Record<string, number>; switchAt: number; now: number } }) => proveTargets.run({ input }) });
const assign = operation({ label: "test.codex.assign", depends: { assignTargets }, run: ({ assignTargets }, { input }: { input: { agents: string[]; proofs: Proof[] } }) => assignTargets.run({ input }) });
const probe = capsule({ label: "codex-probe", exports: { week, step, plan, after, prove, assign } });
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
    const r = live.run(p.plan, { input: { agents, bases: { deep: "codex" }, pending: { held: 1, done: 2 }, to: ["claude-longterm"], from: ["codex", "work"], now: NOW } });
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

test("a reading with room: every window known and under the switch point; one that is out, unknown in part, empty or refused is none", async () => {
  const roomyOf = operation({ label: "codex-probe.roomy", depends: { roomyAccounts }, run: ({ roomyAccounts }, { input }: { input: { usage: PortUsage[] | null; now: number; switchAt: number } }) => roomyAccounts.run({ input }) });
  const p = capsule({ label: "codex-probe-roomy", exports: { roomyOf } })({});
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const one = (id: string, pcts: (number | null)[], status = "available", resetsAt = at(DAY)): PortUsage => ({ id, status, error: "", windows: pcts.map((usedPct, i) => ({ id: "w" + i, usedPct, resetsAt })) });
  const usage = [one("free", [10, 94]), one("full", [10, 95]), one("part", [10, null]), one("empty", []), one("refused", [10], "error"), one("reset", [99], "available", at(-1000))];
  try {
    expect(live.run(p.roomyOf, { input: { usage, now: NOW, switchAt: 95 } })).toEqual(["free", "reset"]);
    expect(live.run(p.roomyOf, { input: { usage: null, now: NOW, switchAt: 95 } })).toEqual([]);
  } finally { await live.close(); }
});

test("the proof: room is read, an answer to a heartbeat is one place, out is none, and nothing fresh is unproved; who runs there takes a place", async () => {
  await inScope((live, p) => {
    const room = (id: string, o: Partial<AccountRoom> = {}): AccountRoom => ({ id, out: false, room: null, back: "", why: "", ...o });
    const rooms = [room("free", { room: 40 }), room("taken", { room: 40 }), room("beats"), room("beats-busy"), room("old"), room("full", { out: true, room: 0, back: at(DAY), why: "weekly full" }), room("refused", { out: true, back: at(1), why: "heartbeat failed: 403" })];
    const beats = [beat("beats", true), beat("beats-busy", true), beat("old", true, 600_000)];
    expect(live.run(p.prove, { input: { rooms, beats, busy: { taken: 5, "beats-busy": 1 }, switchAt: 95, now: NOW } })).toEqual([
      { id: "free", state: "room", places: 3, why: "has room" },
      { id: "taken", state: "room", places: 0, why: "no free place" },
      { id: "beats", state: "works", places: 1, why: "works, its room is not known" },
      { id: "beats-busy", state: "works", places: 0, why: "works, one agent at a time" },
      { id: "old", state: "unproved", places: 0, why: "no fresh probe" },
      { id: "full", state: "out", places: 0, why: `weekly full until ${at(DAY)}` },
      { id: "refused", state: "out", places: 0, why: "heartbeat failed: 403" },
    ]);
  });
});

test("the plan: the most free places first, a read account before one that only answers, and null when no place is left", async () => {
  await inScope((live, p) => {
    const proofs: Proof[] = [{ id: "works", state: "works", places: 1, why: "" }, { id: "one", state: "room", places: 1, why: "" }, { id: "two", state: "room", places: 2, why: "" }, { id: "out", state: "out", places: 0, why: "" }];
    expect(live.run(p.assign, { input: { agents: ["a", "b", "c", "d", "e"], proofs } })).toEqual({ a: "two", b: "one", c: "two", d: "works", e: null });
  });
});

test("an account that was read full, and is read no more, takes no agent of the watch, also when its heartbeat is answered; the rotation's reading counts for it, over a restart too", async () => {
  for (const by of ["watch", "rotation"] as const) {
    const clock = { now: NOW }, kept = keptMemory(() => clock.now), usage = [used("claude", 98), used("codex-b", 10)];
    const t = keepers({ lead: { provider: "codex-b" }, memory: kept.memory, usage, to: ["claude"], rotationAt: 95, word: { from: ["codex-b"] } });
    // the first look moves nobody
    if (by === "watch") await t.watch(); else await t.rotation("idle");
    usage.splice(0, 1);
    kept.restart();
    const second = twoAccounts(usage, { config: CLAUDE_LEAD, memory: kept.memory, probes: [beat("claude", true)], word: { to: { home: ["claude"] } } });
    second.box.now = clock.now += 60_000;
    await second.w.look();
    expect([by, second.moves()]).toEqual([by, []]);
    expect(second.box.said.some((l) => l.includes("claude out, weekly was at 98 % when it was last read"))).toBe(true);
    // a reading with room: they go
    usage.push(used("claude", 20));
    second.box.now = clock.now += 60_000;
    await second.w.look();
    expect([by, second.moves().length > 0]).toEqual([by, true]);
  }
});

test("a reading with room and another reset time frees no account for the watch either, before readings have said so for 50 minutes", async () => {
  const clock = { now: NOW }, kept = keptMemory(() => clock.now), other = (): PortUsage => ({ id: "claude", status: "available", error: "", windows: [{ id: "weekly", usedPct: 2, resetsAt: at(3 * DAY) }] });
  const usage = [used("claude", 98), used("codex-b", 10)], t = keepers({ lead: { provider: "codex-b" }, memory: kept.memory, usage, to: ["claude"], rotationAt: 95, word: { from: ["codex-b"] } });
  await t.rotation("idle");
  usage[0] = other();
  // the rotation reads it first, then a new controller
  t.clock.now = clock.now += 60_000;
  await t.rotation("idle");
  kept.restart();
  const second = twoAccounts(usage, { config: CLAUDE_LEAD, memory: kept.memory, probes: [beat("claude", true)], word: { to: { home: ["claude"] } } });
  for (const [min, goes] of [[2, false], [50, false], [51, true]] as const) {
    second.box.now = clock.now = NOW + min * 60_000;
    await second.w.look();
    expect([min, second.moves().length > 0]).toEqual([min, goes]);
  }
});

test("both keepers remember a superseded stated reset after restart, without hiding a fresh error", async () => {
  for (const by of ["rotation", "watch"] as const) {
    const kept = keptMemory(() => NOW);
    const t = keepers({ lead: { provider: "codex-b" }, memory: kept.memory, to: ["claude"], usage: [used("claude", 10), used("codex-b", 10)] });
    const hit = agent("hit", { provider: "claude", status: "error", lastUserMessageAt: at(-50000), updatedAt: at(-40000),
      lastError: "Claude AI usage limit reached|" + (NOW / 1000 + 86400) });
    const good = agent("ok", { provider: "claude", lastUserMessageAt: at(-30000), updatedAt: at(-20000) });
    t.h.agents.push(hit);
    t.port.timeline = async id => ({ whole: true, entries: id === "hit" ? [{ type: "assistant_message", error: true, said: hit.lastError!, at: hit.updatedAt! }]
      : [{ type: "user_message", at: good.lastUserMessageAt!, proof: "prompt" }, { type: "assistant_message", at: at(-25000), proof: "reply" }] });
    const held = () => kept.memory.limits("home", [], ["claude"]).length;
    await t[by]();
    expect(held()).toBe(1);
    t.h.agents.push(good);
    await t[by]();
    expect([by, held()]).toEqual([by, 0]);
    t.h.agents.pop();
    kept.restart();
    await t[by === "watch" ? "rotation" : "watch"]();
    expect(held()).toBe(0);
    hit.lastUserMessageAt = at(-10000); hit.updatedAt = at(-5000);
    await t[by]();
    expect(held()).toBe(1);
  }
});

test("stated proof on a hanging host leaves the next host its watch", async () => {
  const home = daemon("home"), far = daemon("smith"), t = watch({ hosts: [home, far], callMs: 20 });
  t.box.pct = 99;
  home.agents.push(agent("hit", { provider: "claude-longterm", status: "error", lastError: "You've hit your session limit · resets 11am (UTC)", lastUserMessageAt: at(-50000), updatedAt: at(-40000) }),
    agent("ok", { provider: "claude-longterm", lastUserMessageAt: at(-30000), updatedAt: at(-20000) }));
  let release!: () => void, enter!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { enter = resolve; });
  let reached = false;
  home.port.timeline = async id => {
    if (id === "ok") { enter(); await gate; }
    return { whole: true, entries: id === "hit" ? [{ type: "assistant_message", error: true, said: "You've hit your session limit · resets 11am (UTC)", at: at(-40000) }] : [] };
  };
  far.port.agents = async () => { reached = true; return far.agents; };
  const look = t.w.look();
  try {
    await started;
    await Bun.sleep(120);
    expect(reached).toBe(true);
  } finally { release(); await look; }
});
