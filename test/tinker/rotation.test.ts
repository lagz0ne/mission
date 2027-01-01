// The account a new lead runs on (src/mission/accounts.ts): the one with the most room; out ones are skipped until their
// window resets; no rotation in the config: the lead as before.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { portOn } from "../../server/daemon-port.ts";
import { expect, jest, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { type Limit, pickAccount, planMoves, planResumes, roomsAt, turnLimits } from "../../src/mission/accounts.ts";
import { cfg } from "../../src/mission/deps.ts";
import { rotationOf } from "../../server/core/config.ts";
import { accountMemory, memoryFile } from "../../server/account-memory.ts";
import { withTokenRoom } from "../../server/token-room.ts";
import { KINDS, keepKnown as keepAccounts } from "../known-kinds.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../../src/mission/types.ts";

const pick = operation({
  label: "test.pick",
  depends: { pickAccount },
  // the daemon says what each account is built on: one it cannot say takes no lead's model
  run: ({ pickAccount }, { input }: { input: { lead: string; usage: PortUsage[] | null; now: number } }) => pickAccount.run({ input: { bases: KINDS, ...input } }),
});
const moves = operation({
  label: "test.moves",
  depends: { planMoves },
  run: ({ planMoves }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits?: Limit[]; bases?: Record<string, string>; modes?: Record<string, string[]> | null; held?: (lead: string, why: string) => void } }) => planMoves.run({ input: { bases: KINDS, ...input } }),
});
const goOn = operation({
  label: "test.resumes",
  depends: { planResumes },
  run: ({ planResumes }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number; limits?: Limit[] } }) => planResumes.run({ input }),
});
const pickHave = operation({
  label: "test.pick.have",
  depends: { pickAccount },
  run: ({ pickAccount }, { input }: { input: { lead: string; usage: PortUsage[] | null; now: number; have: string[] } }) => pickAccount.run({ input: { bases: KINDS, ...input } }),
});
const roomOf = operation({ label: "test.rooms", depends: { roomsAt }, run: ({ roomsAt }, { input }: { input: { usage: PortUsage[] | null; now: number; ids: string[]; switchAt: number } }) => roomsAt.run({ input }) });
const probe = capsule({ label: "probe", config: { cfg }, exports: { pick, moves, goOn, pickHave, roomOf } });

const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const NOW = Date.parse("2026-12-16T09:00:00Z");
const at = (h: number): string => new Date(NOW + h * 3_600_000).toISOString();

async function picked(rotation: Config["rotation"], usage: PortUsage[] | null) {
  const p = probe({ cfg: { ...base, ...(rotation ? { rotation } : {}) } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.pick, { input: { lead: base.lead, usage, now: NOW } });
  await live.close();
  return out;
}
const used = (id: string, ...windows: [number | null, string][]): PortUsage =>
  ({ id, status: "available", error: "", windows: windows.map(([usedPct, resetsAt], i) => ({ id: `w${i}`, usedPct, resetsAt })) });
const rot = { accounts: ["claude", "claude-b", "claude-c"], switchAt: 95 };

test("no rotation in the config: the lead runs where it did", async () => {
  expect(await picked(undefined, [used("claude", [99, at(1)])])).toEqual({ provider: "claude/claude-opus-5-5", why: "" });
});

test("the account with the most room, by its fullest window; the model stays", async () => {
  const usage = [used("claude", [56, at(1)], [54, at(90)]), used("claude-b", [10, at(2)], [70, at(50)]), used("claude-c", [30, at(3)])];
  expect(await picked(rot, usage)).toEqual({ provider: "claude-c/claude-opus-5-5", why: "" });
});

test("a new lead counts the weekly window of its own model, and no other model's", async () => {
  const usage = [{ ...used("claude"), windows: [{ id: "weekly", usedPct: 10, resetsAt: at(50) }, { id: "weekly_model_opus", usedPct: 100, resetsAt: at(50) }] },
    { ...used("claude-b"), windows: [{ id: "weekly", usedPct: 40, resetsAt: at(50) }, { id: "weekly_model_fable", usedPct: 100, resetsAt: at(50) }] }];
  expect(await picked({ accounts: ["claude", "claude-b"], switchAt: 95 }, usage)).toEqual({ provider: "claude-b/claude-opus-5-5", why: "" });
});

test("an out account is skipped: a window at switchAt, or a sign-in the daemon refuses; one the daemon says nothing of comes after those with room", async () => {
  const usage: PortUsage[] = [used("claude", [96, at(1)]), { id: "claude-b", status: "error", error: "token expired", windows: [] }, used("claude-c", [80, at(1)])];
  expect(await picked(rot, usage)).toEqual({ provider: "claude-c/claude-opus-5-5", why: "" });
  expect(await picked({ accounts: ["claude", "claude-b", "claude-x"], switchAt: 95 }, usage)).toEqual({ provider: "claude-x/claude-opus-5-5", why: "" });
});

test("a window whose reset has passed counts as empty: the account is back", async () => {
  expect(await picked(rot, [used("claude", [100, at(-1)]), used("claude-b", [40, at(2)]), used("claude-c", [96, at(2)])])).toEqual({ provider: "claude/claude-opus-5-5", why: "" });
});

test("every account out: the one back first, and the human is told until when; one that waits on a sign-in is last", async () => {
  const usage: PortUsage[] = [used("claude", [100, at(3)]), used("claude-b", [97, at(1)], [99, at(2)]), { id: "claude-c", status: "error", error: "token expired", windows: [] }];
  expect(await picked(rot, usage)).toEqual({ provider: "claude-b/claude-opus-5-5", why: `every account is out; claude-b is back first, at ${at(2)}: the lead waits until then` });
  expect(await picked({ accounts: ["claude-c"], switchAt: 95 }, usage)).toEqual({ provider: "claude-c/claude-opus-5-5", why: "every account is out; claude-c waits on a sign-in (token expired)" });
});

test("no usage from the daemon: the first account of the rotation", async () => {
  expect(await picked(rot, null)).toEqual({ provider: "claude/claude-opus-5-5", why: "" });
});

const lead = (id: string, provider: string, status: string): PortAgent => ({ id, title: null, status, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: "2026-12-16T00:00:00Z", background: false, provider, model: "claude-opus-5-5", mode: "bypassPermissions", thinking: "high", labels: { role: "lead", project: "p", mission: "m" } });
async function moved(leads: PortAgent[], usage: PortUsage[] | null) {
  const p = probe({ cfg: { ...base, rotation: rot } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.moves, { input: { leads, usage, now: NOW } });
  await live.close();
  return out.map((m) => `${m.id} ${m.from}>${m.to} ${m.model}`);
}

test("a lead whose account is out moves to the account with the most room: one that runs (after its turn) or whose turn failed; an idle one stays", async () => {
  const usage = [used("claude", [97, at(1)]), used("claude-b", [20, at(2)]), used("claude-c", [60, at(2)])];
  const leads = [lead("run", "claude", "running"), lead("err", "claude", "error"), lead("idle", "claude", "idle"), lead("fine", "claude-c", "running")];
  expect(await moved(leads, usage)).toEqual(["run claude>claude-b claude-opus-5-5", "err claude>claude-b claude-opus-5-5"]);
});

test("the move's prompt says from where, why, until when, and to read the road", async () => {
  const p = probe({ cfg: { ...base, rotation: rot } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const [one] = await live.run(p.moves, { input: { leads: [lead("run", "claude", "running")], usage: [used("claude", [97, at(1)])], now: NOW } });
  await live.close();
  expect(one?.text).toBe(`Mission moved you from account claude (out: w0 full until ${at(1)}) to claude-b. Your context is a handoff of your last turns: read your road and the ledger, then go on with your work.`);
});

test("no move: every account out (the lead waits), no account out, a lead on an account outside the rotation, no rotation", async () => {
  const allOut = [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [100, at(3)])];
  expect(await moved([lead("run", "claude", "running")], allOut)).toEqual([]);
  expect(await moved([lead("run", "claude", "running")], [used("claude", [50, at(1)])])).toEqual([]);
  expect(await moved([lead("run", "codex", "running")], [used("codex", [100, at(1)])])).toEqual([]);
  const p = probe({ cfg: base });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  expect(await live.run(p.moves, { input: { leads: [lead("run", "claude", "running")], usage: allOut, now: NOW } })).toEqual([]);
  await live.close();
});

test("a lead is not moved back when its first account resets", async () => {
  // it moved to claude-b; claude reset and has more room now, but claude-b is not out: it stays
  expect(await moved([lead("run", "claude-b", "running")], [used("claude", [0, at(5)]), used("claude-b", [70, at(2)])])).toEqual([]);
});

test("the keeper moves a running lead once, after its turn, and says so; a second look does not ask again", async () => {
  const said: string[] = [], switched: string[] = [];
  const port = {
    usage: async () => [used("claude", [97, at(1)]), used("claude-b", [20, at(2)])],
    agents: async () => [lead("aaaaaaa-1", "claude", "running"), { ...lead("bbbbbbb-1", "claude", "running"), labels: {} }],
    switchProvider: async (id: string, to: { provider: string; model: string | null; mode: string | null; thinking: string | null }, text: string) => { switched.push(`${id} ${to.provider} ${to.model} ${to.mode} ${to.thinking} ${text.slice(0, 40)}`); },
  } as unknown as PaseoPort;
  let closes = 0;
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => { closes++; } }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((m) => m.id)).toEqual(["aaaaaaa-1"]);
  expect(await k.look()).toEqual([]);
  k.close();
  // the move keeps the lead's model, permission mode and thinking
  expect(switched).toEqual(["aaaaaaa-1 claude-b claude-opus-5-5 bypassPermissions high Mission moved you from account claude (o"]);
  expect(said).toEqual(["accounts: lead aaaaaaa (p/m) on home moves from claude to claude-b"]);
  expect(closes).toBe(2);
});

test("the keeper with no rotation does nothing; a switch that fails is said, and asked again at the next look", async () => {
  let opened = 0;
  const none = keepAccounts({ cfg: base, ports: async () => { opened++; throw new Error("no"); }, everyMs: 0 });
  expect(await none.look()).toEqual([]);
  expect(opened).toBe(0);
  const said: string[] = [];
  const port = {
    usage: async () => [used("claude", [97, at(1)])],
    agents: async () => [lead("aaaaaaa-1", "claude", "error")],
    switchProvider: async () => { throw new Error("Failed to switch provider: busy"); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  await k.look(); await k.look();
  expect(said).toEqual(["accounts: lead aaaaaaa (p/m) on home did not move to claude-b: Failed to switch provider: busy", "accounts: lead aaaaaaa (p/m) on home did not move to claude-b: Failed to switch provider: busy"]);
});

test("out accounts rank by when they are back, not by room", async () => {
  // claude is fuller but back sooner: it goes first
  const usage = [used("claude", [100, at(1)]), used("claude-b", [96, at(4)]), used("claude-c", [97, at(5)])];
  expect(await picked(rot, usage)).toEqual({ provider: "claude/claude-opus-5-5", why: `every account is out; claude is back first, at ${at(1)}: the lead waits until then` });
});

test("a reset time that is no date keeps the window live; windows with no used % give no room", async () => {
  // claude's full window says "soon": still out. claude-b says no % at all: not known, after claude-c with room
  const usage = [used("claude", [99, "soon"]), used("claude-b", [null, at(1)]), used("claude-c", [70, at(1)])];
  expect(await picked(rot, usage)).toEqual({ provider: "claude-c/claude-opus-5-5", why: "" });
  expect(await picked({ accounts: ["claude", "claude-b"], switchAt: 95 }, usage)).toEqual({ provider: "claude-b/claude-opus-5-5", why: "" });
});

test("the keeper asks once while the lead is still on the out account, even when the best target changes; again after 6 h", async () => {
  let clock = NOW, target = "claude-b";
  const switched: string[] = [];
  const port = {
    usage: async () => [used("claude", [97, at(10)]), used("claude-b", [target === "claude-b" ? 10 : 80, at(12)]), used("claude-c", [target === "claude-c" ? 10 : 80, at(12)])],
    agents: async () => [lead("aaaaaaa-1", "claude", "running")],
    switchProvider: async (_id: string, to: { provider: string }) => { switched.push(to.provider); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => clock, everyMs: 0 });
  await k.look();
  target = "claude-c"; clock += 3600_000;
  await k.look();
  clock += 6 * 3600_000;
  await k.look();
  expect(switched).toEqual(["claude-b", "claude-c"]);
});

test("the keeper looks at each host with its own accounts; a host that fails is said, and the next goes on", async () => {
  const said: string[] = [], switched: string[] = [];
  const home = {
    usage: async () => [] as PortUsage[],
    agents: async () => [],
    switchProvider: async () => { throw new Error("no lead here"); },
  } as unknown as PaseoPort;
  const down = { usage: async () => { throw new Error("route down"); }, agents: async () => [], switchProvider: async () => {} } as unknown as PaseoPort;
  const box = {
    usage: async () => [used("claude", [100, at(1)]), used("claude-b", [5, at(2)])],
    agents: async () => [lead("ccccccc-1", "claude", "running")],
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "home", port: home }, { name: "far", port: down }, { name: "box", port: box }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((m) => m.id)).toEqual(["ccccccc-1"]);
  expect(switched).toEqual(["ccccccc-1 claude-b"]);
  expect(said).toEqual(["accounts: far: route down", "accounts: lead ccccccc (p/m) on box moves from claude to claude-b"]);
});

test("a host whose route did not open is said; a lead of another controller is not moved", async () => {
  const said: string[] = [], switched: string[] = [];
  const box = {
    usage: async () => [used("claude", [100, at(1)]), used("claude-b", [5, at(2)])],
    agents: async () => [lead("ddddddd-1", "claude", "running"), { ...lead("eeeeeee-1", "claude", "running"), labels: { role: "lead", project: "x", mission: "y" } }],
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort;
  const k = keepAccounts({
    cfg: { ...base, rotation: rot },
    ports: async () => ({ ports: [{ name: "gone", error: "its route did not open: refused" }, { name: "box", port: box }], close: async () => {} }),
    ours: (a) => a.labels.project !== "x",
    say: (l) => said.push(l), now: () => NOW, everyMs: 0,
  });
  expect((await k.look()).map((m) => m.id)).toEqual(["ddddddd-1"]);
  expect(switched).toEqual(["ddddddd-1 claude-b"]);
  expect(said).toEqual(["accounts: gone: its route did not open: refused", "accounts: lead ddddddd (p/m) on box moves from claude to claude-b"]);
});

test("a host plans with only the accounts it has", async () => {
  const switched: string[] = [];
  const box = {
    usage: async () => [used("claude", [100, at(1)]), used("claude-b", [5, at(2)])],
    agents: async () => [lead("fffffff-1", "claude", "running")],
    providers: async () => ["claude", "claude-c", "codex"],
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "box", port: box }], close: async () => {} }), now: () => NOW, everyMs: 0 });
  expect((await k.look()).map((m) => `${m.id} ${m.to}`)).toEqual(["fffffff-1 claude-c"]);
  expect(switched).toEqual(["fffffff-1 claude-c"]);
});


// A sign-in by token shows no usage in Paseo (the human, 12-17): the keeper reads the usage limit a turn stopped on.
const z = (s: string): number => Date.parse(s);
const limitsOf = operation({
  label: "test.limits",
  depends: { turnLimits },
  run: ({ turnLimits }, { input }: { input: { agents: PortAgent[]; now: number } }) => turnLimits.run({ input }),
});
const limitProbe = capsule({ label: "probe-limits", exports: { limitsOf } });
test("usage limit: when Claude's limit text resets", async () => {
  const cases: [text: string, at: number, until: number][] = [
    // a session limit: the first such time after the error, in the zone it names
    ["You've hit your session limit · resets 3pm (UTC)", z("2026-12-16T14:50:00Z"), z("2026-12-16T15:00:00Z")],
    ["You've hit your session limit · resets 2:30am (UTC)", z("2026-12-16T23:10:00Z"), z("2026-12-17T02:30:00Z")],
    ["You've hit your session limit · resets 3pm (Asia/Saigon)", z("2026-12-16T07:00:00Z"), z("2026-12-16T08:00:00Z")],
    // the agent changed a little after the reset (someone read it): the reset has passed, not tomorrow's
    ["You've hit your session limit · resets 3pm (UTC)", z("2026-12-16T15:10:00Z"), z("2026-12-16T15:00:00Z")],
    // a weekly limit names its day; in the next year when the day has passed
    ["You've hit your weekly limit · resets Dec 21, 12am (UTC)", z("2026-12-16T10:00:00Z"), z("2026-12-21T00:00:00Z")],
    ["You've hit your weekly limit · resets Jan 2, 5am (UTC)", z("2026-12-30T10:00:00Z"), z("2027-01-02T05:00:00Z")],
    // the agent changed days after the weekly reset: that reset has passed, not next year's
    ["You've hit your weekly limit · resets Dec 21, 12am (UTC)", z("2026-12-24T10:00:00Z"), z("2026-12-21T00:00:00Z")],
    ["You've hit your weekly limit · resets Dec 28, 12am (UTC)", z("2027-01-03T10:00:00Z"), z("2026-12-28T00:00:00Z")],
    // from a week before the new year the day is in the coming one, said without a year or with it; a year that is said is taken
    ["You've hit your weekly limit · resets Jan 1, 12am (UTC)", z("2026-12-28T10:00:00Z"), z("2027-01-01T00:00:00Z")],
    ["You've hit your weekly limit · resets Jan 1, 2027, 12am (UTC)", z("2026-12-28T10:00:00Z"), z("2027-01-01T00:00:00Z")],
    ["You've hit your weekly limit · resets Jan 1, 2027, 5:30am (Asia/Saigon)", z("2027-01-02T10:00:00Z"), z("2026-12-31T22:30:00Z")],
    ["You've hit your weekly limit · resets Dec 30, 2026, 5pm (UTC)", z("2027-12-27T00:00:00Z"), z("2026-12-30T17:00:00Z")],
    // one of the week or of a model may be a day ahead with no day said; read a little after the reset, it has passed
    ["You've hit your weekly limit · resets 3pm (UTC)", z("2026-12-16T07:00:00Z"), z("2026-12-16T15:00:00Z")],
    ["You've hit your Opus limit · resets 3pm (UTC)", z("2026-12-16T16:00:00Z"), z("2026-12-17T15:00:00Z")],
    ["You've hit your Opus limit · resets 3pm (UTC)", z("2026-12-16T15:02:00Z"), z("2026-12-16T15:00:00Z")],
    ["Claude weekly usage limit reached · resets 3pm (UTC)", z("2026-12-16T16:00:00Z"), z("2026-12-17T15:00:00Z")],
    // the limit's own name says of what it is, not a word on the week after it
    ["You've hit your session limit · resets 3pm (UTC) · 80% of your weekly limit used", z("2026-12-16T16:00:00Z"), z("2026-12-16T15:00:00Z")],
    // the older text with an epoch; a limit with no reset: 5 h; a zone no one knows: UTC
    ["Claude AI usage limit reached|1766000000", NOW, 1766000000_000],
    ["You've hit your limit", NOW, NOW + 5 * 3_600_000],
    ["You've hit your session limit · resets 3pm (Mars/Base)", z("2026-12-16T14:50:00Z"), z("2026-12-16T15:00:00Z")],
  ];
  const agents = cases.map(([text, at], i) => ({ ...lead(`a${i}`, `claude-${i}`, "idle"), lastError: text, updatedAt: new Date(at).toISOString() }));
  // not a limit, and no provider: nothing
  agents.push({ ...lead("x", "claude-x", "error"), lastError: "API Error: 529 overloaded", updatedAt: at(0) });
  const p = limitProbe({});
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const got = await live.run(p.limitsOf, { input: { agents, now: NOW } });
  await live.close();
  expect(got.map((l) => [l.id, new Date(l.until).toISOString()])).toEqual(cases.map(([, , until], i) => [`claude-${i}`, new Date(until).toISOString()]));
  // each says its reset, but the one with no reset in it
  expect(cases.filter((_, i) => !got[i]?.stated).map(([text]) => text)).toEqual(["You've hit your limit"]);
});

const hit = (id: string, provider: string, status: string, h = 0): PortAgent =>
  ({ ...lead(id, provider, status), lastError: "You've hit your session limit · resets 11am (UTC)", updatedAt: at(h) });
test("usage limit: a lead stopped on it moves now, a running one on that account after its turn; an idle one stays", async () => {
  const p = probe({ cfg: { ...base, rotation: rot } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const leads = [hit("hit", "claude-b", "idle"), lead("run", "claude-b", "running"), lead("idle", "claude-b", "idle")];
  const out = await live.run(p.moves, { input: { leads, usage: null, now: NOW, limits: [{ id: "claude-b", until: NOW + 2 * 3_600_000 }] } });
  await live.close();
  // no usage for any account: the first one that is not out
  expect(out.map((m) => `${m.id} ${m.from}>${m.to}`)).toEqual(["hit claude-b>claude", "run claude-b>claude"]);
  expect(out[0]?.text).toContain(`out: usage limit until ${at(2)}`);
});

test("usage limit: the keeper keeps the account out after the lead left it, and tells a lead that waits on it to go on after the reset", async () => {
  let clock = NOW;
  const said: string[] = [], switched: string[] = [], sent: string[] = [];
  // claude-b stopped a turn at 09:00, reset 11am; claude and claude-c stopped too, later reset
  let agents: PortAgent[] = [hit("aaaaaaa-1", "claude-b", "idle")];
  const port = {
    agents: async () => agents,
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
    send: async (id: string, text: string) => { sent.push(`${id} ${text.slice(0, 40)}`); return {}; },
  } as unknown as PaseoPort;
  let waits: Record<string, number | "unknown"> = {};
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "box", port }], close: async () => {} }), say: (l) => said.push(l), now: () => clock, everyMs: 0,
    waits: snapshot => { waits = snapshot; } });
  // 1: claude-b is out until 11:00; the lead moves to claude
  expect((await k.look()).map((m) => `${m.id} ${m.to}`)).toEqual(["aaaaaaa-1 claude"]);
  // 2: the lead went; a running lead on claude-b moves too: the keeper still knows claude-b is out
  clock += 60_000;
  agents = [{ ...lead("aaaaaaa-1", "claude", "running") }, lead("bbbbbbb-1", "claude-b", "running")];
  expect((await k.look()).map((m) => `${m.id} ${m.to}`)).toEqual(["bbbbbbb-1 claude"]);
  // 3: every account stops on its limit: no move, the leads wait; claude-b resets first (11:00)
  clock += 60_000;
  agents = [{ ...hit("aaaaaaa-1", "claude", "idle"), lastError: "You've hit your session limit · resets 1pm (UTC)" },
    { ...hit("ccccccc-1", "claude-c", "idle"), lastError: "You've hit your session limit · resets 2pm (UTC)" }];
  expect(await k.look()).toEqual([]);
  expect(waits).toEqual({ "p/m": NOW + 2 * 3_600_000 });
  // 4: 11:00 passed: claude-b is back; both leads move there (each once), none is told to go on where it is
  clock = NOW + 2 * 3_600_000 + 60_000;
  expect((await k.look()).map((m) => `${m.id} ${m.to}`)).toEqual(["aaaaaaa-1 claude-b", "ccccccc-1 claude-b"]);
  expect(waits).toEqual({});
  // 5: 13:00 passed; a lead that still waits on claude is told to go on there, once in 10 min
  clock = NOW + 4 * 3_600_000 + 60_000;
  agents = [{ ...hit("ddddddd-1", "claude", "idle", 3), lastError: "You've hit your session limit · resets 1pm (UTC)" }];
  await k.look(); await k.look();
  k.close();
  expect(switched).toEqual(["aaaaaaa-1 claude", "bbbbbbb-1 claude", "aaaaaaa-1 claude-b", "ccccccc-1 claude-b"]);
  expect(sent).toEqual(["ddddddd-1 Mission: account claude is back (its usa"]);
  expect(said.filter((l) => l.includes("usage limit"))).toEqual([
    `accounts: claude-b on box hit its usage limit: out until ${at(2)}`,
    `accounts: claude on box hit its usage limit: out until ${at(4)}`,
    `accounts: claude-c on box hit its usage limit: out until ${at(5)}`,
  ]);
});

test("usage limit: a lead that stopped on it goes on where it is once its account is back; not while it runs, nor while the account is out", async () => {
  const p = probe({ cfg: { ...base, rotation: rot } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const leads = [hit("back", "claude", "idle", -3), hit("runs", "claude", "running", -3), hit("out", "claude-b", "idle"), hit("away", "codex", "idle", -3), lead("fine", "claude", "idle")];
  const out = await live.run(p.goOn, { input: { leads, usage: null, now: NOW, limits: [{ id: "claude-b", until: NOW + 3_600_000 }] } });
  await live.close();
  expect(out.map((r) => `${r.id} ${r.account}`)).toEqual(["back claude"]);
  expect(out[0]?.text).toBe("Mission: account claude is back (its usage limit reset). Your last turn stopped on that limit: read your road and the ledger, check where you stopped, then go on with your work.");
});

const NO_LOGIN = "Claude Code can't use your Claude subscription, usually because your plan has ended (oauth_org_not_allowed)";
const refusedAt = (id: string, provider: string, status = "error", h = 0, lastError = NO_LOGIN): PortAgent => ({ ...lead(id, provider, status), lastError, updatedAt: at(h), lastUserMessageAt: at(h - 0.01) });

test("a refused login: the errors that say so, not a tool's 403, nor an answer that speaks of one; a clean turn there later takes it back", async () => {
  const p = limitProbe({});
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const of = async (agents: PortAgent[]) => (await live.run(p.limitsOf, { input: { agents, now: NOW } })).map((l) => [l.id, l.why, l.refused]);
  const yes = [NO_LOGIN, "Claude Code cannot use your Claude subscription", "Failed to authenticate. API Error: 401 OAuth access token is invalid.", "API Error: 403 Your account does not have access to Claude Code. Please run /login.", "OAuth token revoked · Please run /login", "Login expired · Please run /login", "Invalid API key · Fix external API key"];
  for (const text of yes) expect([text, await of([refusedAt("a", "claude", "error", 0, text)])]).toEqual([text, [["claude", "login refused", NOW]]]);
  for (const text of ["API Error: 529 overloaded", "The deploy tool answered: API Error: 403 on /v1/items", "MCP server x: 401 Unauthorized", "API Error: 403 {\"error\":\"forbidden\"}", "The last answer was: " + NO_LOGIN]) expect([text, await of([refusedAt("a", "claude", "error", 0, text)])]).toEqual([text, []]);
  const later = (h: number, more: Partial<PortAgent> = {}): PortAgent => ({ ...lead("b", "claude", "idle"), lastUserMessageAt: at(h), updatedAt: at(h + 0.1), ...more });
  expect(await of([refusedAt("a", "claude"), later(1)])).toEqual([]);
  for (const b of [later(-1), later(1, { provider: "claude-b" }), later(1, { status: "running" }), later(1, { lastError: "x" })]) expect(await of([refusedAt("a", "claude"), b])).toHaveLength(1);
  await live.close();
});

test("a refused login: the lead moves with that word and no time; with no other account it waits, and is never told to go on at a reset", async () => {
  for (const other of [10, 99]) {
    let clock = NOW;
    const agents = [refusedAt("aaaaaaa-1", "claude")], said: string[] = [], told: string[] = [], waits: Record<string, number | "unknown">[] = [];
    // its reading shows room all the while: a reading tells nothing of the login
    const port = { agents: async () => structuredClone(agents), usage: async () => [used("claude", [5, ""]), used("claude-b", [other, ""])], send: async () => { told.push("go on"); return {}; },
      switchProvider: async (_id: string, to: { provider: string }, text: string) => { told.push(to.provider + ": " + text); } } as unknown as PaseoPort;
    const k = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } }, ports: async () => ({ ports: [{ name: "box", port }], close: async () => {} }), say: (l) => said.push(l), now: () => clock, everyMs: 0, waits: (w) => { waits.push(w); } });
    for (const h of [0, 0.1, 5.5, 30]) { clock = NOW + h * 3_600_000; await k.look(); }
    k.close();
    expect(said.filter((l) => l.includes("claude on box"))).toEqual(["accounts: claude on box: its login is refused: out until a turn works there again"]);
    expect(said.some((l) => l.includes("limit"))).toBe(false);
    if (other === 99) { expect([told, waits.at(-1)]).toEqual([[], { "p/m": "unknown" }]); continue; }
    expect(told[0]).toStartWith("claude-b: Mission moved you from account claude (out: login refused) to claude-b.");
  }
});

test("a refused login ends when a turn that came later was answered there, not when one was stopped; the agent that stands with the old error does not start it again", async () => {
  let clock = NOW;
  const said: string[] = [], old = refusedAt("aaaaaaa-1", "claude"), agents: PortAgent[] = [old], items: Record<string, { type: string; at: string }[]> = {};
  const port = { agents: async () => structuredClone(agents), usage: async () => [used("claude", [5, ""]), used("claude-b", [99, ""])], timeline: async (id: string) => ({ whole: true, entries: items[id] ?? [] }), send: async () => ({}), switchProvider: async () => {} } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } }, ports: async () => ({ ports: [{ name: "box", port }], close: async () => {} }), say: (l) => said.push(l), now: () => clock, everyMs: 0 });
  const word = () => said.filter((l) => l.includes("claude on box")).map((l) => (l.includes("works again") ? "works" : l.includes("refused") ? "refused" : l));
  await k.look();
  agents.push({ ...lead("bbbbbbb-1", "claude", "idle"), lastUserMessageAt: at(1), updatedAt: at(1.1) });
  items["bbbbbbb-1"] = [{ type: "user_message", at: at(1) }];
  clock = NOW + 2 * 3_600_000;
  await k.look();
  expect(word()).toEqual(["refused"]);
  items["bbbbbbb-1"].push({ type: "assistant_message", at: at(1.05) });
  await k.look();
  expect(word()).toEqual(["refused", "works"]);
  // somebody opened the old agent: its last change moves on, its turn does not
  old.updatedAt = at(1.9);
  await k.look();
  expect(word()).toEqual(["refused", "works"]);
  // a new turn, refused again
  Object.assign(old, { lastUserMessageAt: at(1.95), updatedAt: at(1.96) });
  await k.look();
  k.close();
  expect(word()).toEqual(["refused", "works", "refused"]);
});

test("a lead that waits on a refused login is said once by each controller, and told to go on once when a turn is answered there: over a restart, and again only after a new refusal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "worked-")), file = join(dir, "memory.json");
  try {
    let clock = NOW, fails = 1;
    const said: string[] = [], told: { id: string; text: string; messageId?: string }[] = [], one = refusedAt("aaaaaaa-1", "claude"), other: PortAgent = { ...lead("bbbbbbb-1", "claude", "idle"), lastUserMessageAt: at(-1), updatedAt: at(-0.9) };
    const items: { type: string; at: string }[] = [];
    const port = { agents: async () => structuredClone([one, other]), usage: async () => [used("claude", [5, ""]), used("claude-b", [99, ""])], timeline: async (id: string) => ({ whole: true, entries: id === other.id ? items : [] }), switchProvider: async () => { throw new Error("not to be moved"); },
      send: async (id: string, text: string, o: { messageId?: string }) => { told.push({ id, text, messageId: o.messageId }); if (fails-- > 0) throw new Error("no answer"); return {}; } } as unknown as PaseoPort;
    // each look by a controller that has only the file
    const look = async (h: number) => { clock = NOW + h * 3_600_000; const k = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } }, ports: async () => ({ ports: [{ name: "box", port }], close: async () => {} }), say: (l) => said.push(l), now: () => clock, everyMs: 0, memory: accountMemory(() => clock, memoryFile(file)) }); await k.look(); const again = k.look; return { again, close: k.close }; };
    const first = await look(0);
    await first.again(); first.close();
    expect(said.filter((l) => l.includes("aaaaaaa"))).toEqual(["accounts: lead aaaaaaa (p/m) on box stays on claude: its login is refused, and no account it may go to has room: it waits, and is told to go on when that login works again"]);
    (await look(6)).close();
    expect(said.filter((l) => l.includes("aaaaaaa"))).toHaveLength(2);
    expect(told).toEqual([]);
    Object.assign(other, { lastUserMessageAt: at(7), updatedAt: at(7.1) }); items.push({ type: "assistant_message", at: at(7.05) });
    // the first call fails: it is sent again ten minutes later, under the same id
    for (const h of [7.2, 7.3, 7.5, 7.8, 9, 30]) (await look(h)).close();
    expect(told.map((t) => t.id)).toEqual([one.id, one.id]);
    expect(new Set(told.map((t) => t.messageId)).size).toBe(1);
    expect(told[0]?.messageId).toHaveLength(64);
    expect(told[0]?.text).toBe("Mission: account claude works again (its login was refused). Your last turn stopped on that: read your road and the ledger, check where you stopped, then go on with your work.");
    // it went on, and is refused again: it waits, then is told once more
    Object.assign(one, { lastUserMessageAt: at(31), updatedAt: at(31.1) });
    (await look(31.2)).close();
    expect(told).toHaveLength(2);
    Object.assign(other, { lastUserMessageAt: at(32), updatedAt: at(32.1) }); items.push({ type: "assistant_message", at: at(32.05) });
    for (const h of [32.2, 32.5, 33]) (await look(h)).close();
    expect(told).toHaveLength(3);
    expect(told[2]?.messageId).not.toBe(told[0]?.messageId);
  } finally { rmSync(dir, { recursive: true }); }
});

test("usage limit: the keeper keeps what it saw by host id, so two hosts with one name do not share it", async () => {
  const switched: string[] = [];
  const box = (agents: PortAgent[]) => ({
    usage: async () => [] as PortUsage[], agents: async () => agents,
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort);
  const k = keepAccounts({
    cfg: { ...base, rotation: rot },
    ports: async () => ({ ports: [{ name: "box", id: "s1", port: box([hit("aaaaaaa-1", "claude-b", "idle")]) }, { name: "box", id: "s2", port: box([lead("bbbbbbb-1", "claude-b", "running")]) }], close: async () => {} }),
    now: () => NOW, everyMs: 0,
  });
  expect((await k.look()).map((m) => `${m.id} ${m.to}`)).toEqual(["aaaaaaa-1 claude"]);
  k.close();
  expect(switched).toEqual(["aaaaaaa-1 claude"]);
});

test("a keeper that reads its config at each look moves a lead once rotation is on; a file that breaks keeps the last", async () => {
  const said: string[] = [], switched: string[] = [];
  const port = {
    usage: async () => [used("claude", [97, at(10)]), used("claude-b", [10, at(12)])],
    agents: async () => [lead("ddddddd-1", "claude", "running")],
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort;
  let file: Config | Error = base;
  const k = keepAccounts({
    cfg: () => { if (file instanceof Error) throw file; return file; },
    ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0,
  });
  expect(await k.look()).toEqual([]);
  file = { ...base, rotation: rot };
  expect((await k.look()).map((m) => m.to)).toEqual(["claude-b"]);
  file = new Error("config file x is not JSON");
  await k.look();
  expect(switched).toEqual(["ddddddd-1 claude-b"]);
  expect(said).toContain("accounts: config file x is not JSON; the last config stays");
});

test("rotation turned off in the file: the keeper clears the account waits it wrote", async () => {
  const waits: Record<string, number | "unknown">[] = [];
  const port = { usage: async () => [], agents: async () => [], switchProvider: async () => {} } as unknown as PaseoPort;
  let file: Config = { ...base, rotation: rot };
  const k = keepAccounts({
    cfg: () => file,
    ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), waits: (w) => waits.push(w), now: () => NOW, everyMs: 0,
  });
  await k.look();
  file = base;
  await k.look();
  expect(waits.at(-1)).toEqual({});
  expect(waits).toHaveLength(2);
});

test("every rolling account out: a fallback that is not out, on its own defaults; none: the lead waits", async () => {
  const usage = [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)]), used("codex", [20, at(5)])];
  expect(await picked({ ...rot, fallback: ["codex"] }, usage)).toEqual({ provider: "codex", why: "", fallback: true });
  const tired = [...usage.slice(0, 3), used("codex", [99, at(5)])];
  expect((await picked({ ...rot, fallback: ["codex"] }, tired)).why).toContain("every account is out");
});

test("a lead whose rolling is all out moves to a fallback of the other kind with no model or thinking of its own", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, fallback: ["codex"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const usage = [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)]), used("codex", [20, at(5)])];
  const got = await live.run(p.moves, { input: { leads: [{ ...lead("eeeeeee-1", "claude", "running"), mode: "auto" }], usage, now: NOW, modes: { codex: ["auto-review"] } } });
  await live.close();
  expect(got.map((m) => [m.to, m.model, m.mode, m.thinking])).toEqual([["codex", null, "auto-review", null]]);
});

test("a lead goes to the other kind only from auto to auto-review or back, where the target lists it; elsewhere, or with no list, it stays", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, fallback: ["codex", "kimi"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const as = (id: string, provider: string, mode: string) => ({ ...lead(id, provider, "running"), mode });
  const modes = { codex: ["read-only", "auto", "auto-review", "full-access"], "claude-b": ["plan", "default", "acceptEdits", "auto", "bypassPermissions"] };
  const out = [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)]), used("codex", [20, at(5)])];
  const back = [used("claude", [97, at(1)]), used("claude-b", [20, at(2)]), used("claude-c", [96, at(3)]), used("codex", [99, at(5)])];
  const held: string[] = [], run = (leads: PortAgent[], usage: PortUsage[], m?: Record<string, string[]> | null) => live.run(p.moves, { input: { leads, usage, now: NOW, held: (id, why) => { held.push(id + " " + why); }, ...(m === undefined ? {} : { modes: m }) } });
  const to = await run([as("aaaaaaa-1", "claude", "auto"), as("bbbbbbb-1", "claude", "bypassPermissions")], out, modes);
  const home = await run([as("ccccccc-1", "codex", "auto"), as("ddddddd-1", "codex", "full-access"), as("ggggggg-1", "codex", "auto-review"), as("hhhhhhh-1", "codex", "")], back, modes);
  const stays = held.splice(0);
  const none = [await run([as("eeeeeee-1", "claude", "auto")], out), await run([as("eeeeeee-1", "claude", "auto")], out, null), await run([as("eeeeeee-1", "claude", "auto")], out, { codex: [] })];
  // a move between rolling accounts keeps the mode as before, list or none
  const rolling = await run([as("fffffff-1", "claude", "bypassPermissions")], [used("claude", [97, at(1)]), used("claude-b", [20, at(2)])], { "claude-b": [] });
  // a kind that is not known, on either side
  const lists = { ...modes, kimi: ["auto", "auto-review"] }, unlisted = held.splice(0);
  const odd = [await run([as("iiiiiii-1", "claude", "auto")], [...out.slice(0, 3), used("codex", [99, at(1)]), used("kimi", [5, at(1)])], lists), await run([as("iiiiiii-1", "kimi", "auto")], [...back, used("kimi", [99, at(1)])], lists)];
  await live.close();
  expect(to.map((m) => [m.id, m.to, m.model, m.mode, m.thinking])).toEqual([["aaaaaaa-1", "codex", null, "auto-review", null]]);
  expect(home.map((m) => [m.id, m.to, m.model, m.mode, m.thinking])).toEqual([["ggggggg-1", "claude-b", null, "auto", null]]);
  expect(stays).toEqual(["bbbbbbb-1 its mode bypassPermissions has no equal on Codex: no move to codex", "ccccccc-1 its mode auto has no equal on Claude: no move to claude-b", "ddddddd-1 its mode full-access has no equal on Claude: no move to claude-b", "hhhhhhh-1 its mode (none) has no equal on Claude: no move to claude-b"]);
  expect(none).toEqual([[], [], []]);
  expect(unlisted).toEqual(Array(3).fill("eeeeeee-1 the modes of codex do not read: no move to codex"));
  expect([odd, held]).toEqual([[[], []], ["iiiiiii-1 the kind of account kimi is not known: no move to kimi", "iiiiiii-1 the kind of account kimi is not known: no move to claude-b"]]);
  expect(rolling.map((m) => [m.to, m.model, m.mode, m.thinking])).toEqual([["claude-b", "claude-opus-5-5", "bypassPermissions", "high"]]);
});

test("mixed rolling accounts drop model and thinking on a harness change", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, accounts: ["claude", "codex"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  try {
    for (const [from, to, mode, want] of [["claude", "codex", "auto", "auto-review"], ["codex", "claude", "auto-review", "auto"]]) {
      const input = { leads: [{ ...lead("aaaaaaa-1", from, "running"), mode }], usage: [used(from, [99, at(1)]), used(to, [10, at(2)])], now: NOW, modes: { [to]: [want] } };
      const moves = await live.run(p.moves, { input });
      expect(moves.map(m => [m.mode, m.model, m.thinking])).toEqual([[want, null, null]]);
    }
  } finally { await live.close(); }
});

test("auto review follows the base harness on the daemon that moves the lead", async () => {
  const rotation = { ...rot, accounts: ["primary"], fallback: ["reserve"] };
  const moves: (string | null)[] = [];
  let back = false;
  const port = {
    usage: async () => [used("primary", [back ? 10 : 99, at(1)]), used("reserve", [back ? 99 : 10, at(2)])],
    agents: async () => [{ ...lead("aaaaaaa-1", back ? "reserve" : "primary", "running"), mode: back ? "auto-review" : "auto" }],
    providerBases: async () => ({ primary: "claude", reserve: "codex" }),
    providerModes: async () => ({ primary: ["auto"], reserve: ["auto", "auto-review"] }),
    switchProvider: async (_id: string, to: { mode: string | null }) => { moves.push(to.mode); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => NOW, everyMs: 0 });
  try { await k.look(); back = true; await k.look(); } finally { k.close(); }
  expect(moves).toEqual(["auto-review", "auto"]);
});

test("the keeper reads the accounts' modes only with a fallback; with a list that fails or is slow the lead stays", async () => {
  const out = async () => [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)]), used("codex", [20, at(5)])];
  const keep = async (rotation: typeof rot & { fallback?: string[] }, modes: (ids: string[]) => Promise<Record<string, string[]>>) => {
    const switched: (string | null)[] = [], asked: string[][] = [];
    const port = { usage: out, agents: async () => [{ ...lead("aaaaaaa-1", "claude", "running"), mode: "auto" }],
      providerModes: (ids: string[]) => { asked.push(ids); return modes(ids); },
      switchProvider: async (_id: string, to: { mode: string | null }) => { switched.push(to.mode); } } as unknown as PaseoPort;
    const k = keepAccounts({ cfg: { ...base, rotation }, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), now: () => NOW, everyMs: 0 });
    await k.look();
    k.close();
    return { switched, asked };
  };
  const codex = async () => ({ codex: ["auto", "auto-review"] });
  expect(await keep({ ...rot, fallback: ["codex"] }, codex)).toEqual({ switched: ["auto-review"], asked: [["claude"], ["claude-b"], ["claude-c"], ["codex"]] });
  expect((await keep({ ...rot, fallback: ["codex"] }, async () => { throw new Error("no list"); })).switched).toEqual([]);
  expect((await keep({ ...rot, fallback: ["codex"] }, () => new Promise(() => {}))).switched).toEqual([]);
  // no fallback: no list is read (every rolling account out here: the lead waits)
  expect(await keep(rot, codex)).toEqual({ switched: [], asked: [] });
}, 15000);

test("the config's fallback: strings only, and an account of the rotation is no fallback", () => {
  expect(rotationOf({ accounts: ["a", "b"], fallback: ["b", "c", 3, ""] })).toEqual({ rotation: { accounts: ["a", "b"], switchAt: 95, fallback: ["c"] } });
  expect(rotationOf({ accounts: ["a"], fallback: "c" })).toEqual({ rotation: { accounts: ["a"], switchAt: 95 } });
});

test("a lead on a fallback that is out moves back to a rolling account with room, on that account's own defaults", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, fallback: ["codex", "codex-b"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const on = { ...lead("fffffff-1", "codex", "running"), mode: "auto-review" }, modes = { "claude-b": ["auto"] }, bases = { ...KINDS, "codex-b": "codex" };
  const usage = [used("claude", [97, at(1)]), used("claude-b", [20, at(2)]), used("claude-c", [96, at(3)]), used("codex", [99, at(5)])];
  const got = await live.run(p.moves, { input: { leads: [on], usage, now: NOW, modes, bases } });
  // every rolling account out too: the next fallback
  const still = [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)]), used("codex", [99, at(5)])];
  const next = await live.run(p.moves, { input: { leads: [on], usage: still, now: NOW, modes, bases } });
  await live.close();
  expect(got.map((m) => [m.from, m.to, m.model, m.mode, m.thinking])).toEqual([["codex", "claude-b", null, "auto", null]]);
  // of the same kind: its mode stays, and no list is needed for it
  expect(next.map((m) => [m.from, m.to, m.mode])).toEqual([["codex", "codex-b", "auto-review"]]);
});

test("a lead on a fallback whose usage limit reset is told to go on", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, fallback: ["codex"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const waiting = { ...lead("ggggggg-1", "codex", "idle"), lastError: "You've hit your usage limit" };
  const got = await live.run(p.goOn, { input: { leads: [waiting], usage: [used("codex", [10, at(5)])], now: NOW } });
  await live.close();
  expect(got.map((r) => r.account)).toEqual(["codex"]);
});

test("the keeper on a host moves a lead only to a fallback that host has", async () => {
  const switched: string[] = [];
  const port = {
    usage: async () => [used("claude", [97, at(1)]), used("claude-b", [99, at(2)]), used("claude-c", [96, at(3)])],
    agents: async () => [lead("hhhhhhh-1", "claude", "running")],
    providers: async () => ["claude", "claude-b", "claude-c", "claude-x"],
    switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); },
  } as unknown as PaseoPort;
  const k = keepAccounts({ cfg: { ...base, rotation: { ...rot, fallback: ["codex", "claude-x"] } }, ports: async () => ({ ports: [{ name: "far", port }], close: async () => {} }), now: () => NOW, everyMs: 0 });
  await k.look();
  k.close();
  expect(switched).toEqual(["hhhhhhh-1 claude-x"]);
});

test("a host with none of the rolling accounts: a fallback it has; none: the lead as it is", async () => {
  const p = probe({ cfg: { ...base, rotation: { ...rot, fallback: ["codex"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const on = await live.run(p.pickHave, { input: { lead: base.lead, usage: [used("codex", [20, at(5)])], now: NOW, have: ["codex"] } });
  // one that nothing shows to work takes no lead of the other kind; a lead that was asked for that kind starts as before
  const dark = await live.run(p.pickHave, { input: { lead: base.lead, usage: null, now: NOW, have: ["codex"] } });
  const asked = await live.run(p.pickHave, { input: { lead: "codex/gpt-5", usage: null, now: NOW, have: ["codex"] } });
  const none = await live.run(p.pickHave, { input: { lead: base.lead, usage: null, now: NOW, have: ["kimi"] } });
  await live.close();
  expect(on).toEqual({ provider: "codex", why: "", fallback: true });
  expect(none).toEqual({ provider: base.lead, why: "" });
  expect(dark).toEqual({ provider: base.lead, why: "codex gives no usage reading and no answer: the lead does not start there" });
  expect(asked).toEqual({ provider: "codex", why: "", fallback: true });
});

test("known room ranks ahead of an earlier unknown login", async () => {
  expect((await picked(rot, [used("claude-b", [94, at(1)])])).provider).toBe("claude-b/claude-opus-5-5");
});

test("rolling reads the app's 97% token window for the current host and login, and queues one move", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rolling-")), probeFile = join(dir, "account-probes.json");
  const key = "tok:" + createHash("sha256").update("fake-b").digest("hex").slice(0, 12);
  const window = { id: "5h", usedPct: 97, status: "allowed", resetsAt: at(1) };
  const probe = { key, at: at(-0.25), windows: [window], failed: null };
  const switches: string[] = [];
  const linked = (name: string, token: string) => {
    const providers = { "claude-b": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: token } } };
    const port: PaseoPort = {
      ...portOn({
        getDaemonConfig: async () => ({ config: { providers } }),
        listAgentQueue: async () => ({ held: false, items: [] }),
        switchAgentProvider: async (id: string, to: { provider: string; activeTurnBehavior: string }) => {
          switches.push([id, to.provider, to.activeTurnBehavior].join(" "));
        },
      }),
      usage: async () => [used("claude", [20, at(1)])],
      providers: async () => rot.accounts,
      agents: async () => [lead(name, "claude-b", "running")],
    };
    return { name, id: name, port };
  };
  const ports = [linked("home", "different"), linked("other", "fake-b")];
  const options = { cfg: { ...base, rotation: rot }, probeFile, ports: async () => ({ ports, close: async () => {} }), now: () => NOW, everyMs: 0 };
  const k = keepAccounts(options);
  try {
    for (const invalid of [{ ...probe, at: at(-2) }, { ...probe, at: at(1) }, { ...probe, failed: { why: "miss", at: at(0) } },
      { ...probe, windows: [{ ...window, resetsAt: at(-0.1) }] }, { ...probe, windows: [{ ...window, usedPct: 94 }] }]) {
      writeFileSync(probeFile, JSON.stringify({ probes: [invalid] }));
      expect(await k.look()).toEqual([]);
    }
    writeFileSync(probeFile, JSON.stringify({ probes: [probe] }));
    expect((await k.look()).map(m => m.id)).toEqual(["other"]);
    expect(await k.look()).toEqual([]);
    expect(switches).toEqual(["other claude queue"]);
  } finally { k.close(); rmSync(dir, { recursive: true }); }
});

test("a legacy Claude subscription row must not mask the login shared by two token profiles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "alias-")), probeFile = join(dir, "account-probes.json");
  const env = { CLAUDE_CODE_OAUTH_TOKEN: "fake-shared" };
  const key = "tok:" + createHash("sha256").update(env.CLAUDE_CODE_OAUTH_TOKEN).digest("hex").slice(0, 12);
  const providers = { claude: { env }, "claude-b": { extends: "claude", env }, "claude-c": { extends: "claude" } };
  const sent: string[] = [], said: string[] = [];
  let legacy = 98;
  const port: PaseoPort = {
    ...portOn({
      getDaemonConfig: async () => ({ config: { providers } }),
      listAgentQueue: async () => ({ held: false, items: [] }),
      listProviderUsage: async () => ({ providers: [
        { providerId: "claude", status: "available", windows: [{ id: "five_hour", usedPct: legacy, resetsAt: at(1) }] },
      ] }),
    }),
    providers: async () => rot.accounts,
    agents: async () => ["claude", "claude-b"].map(id => lead(id, id, "running")),
    switchProvider: async (id, to) => { sent.push(id + ">" + to.provider); },
  };
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, probeFile, everyMs: 0, now: () => NOW,
    say: line => said.push(line), ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }) });
  const write = (usedPct: number) => writeFileSync(probeFile, JSON.stringify({ probes: [
    { key, at: at(0), failed: null, windows: [{ id: "5h", usedPct, status: "allowed", resetsAt: at(1) }] },
  ] }));
  try {
    write(20);
    await k.look();
    const first = sent.splice(0);
    legacy = 10;
    write(97);
    const moves = await k.look();
    expect({ first, sent }).toEqual({ first: [], sent: ["claude>claude-c", "claude-b>claude-c"] });
    for (const secret of [key, env.CLAUDE_CODE_OAUTH_TOKEN]) expect(JSON.stringify([moves, said]).includes(secret)).toBe(false);
  } finally { k.close(); rmSync(dir, { recursive: true }); }
});

test("partial reads cannot bounce a lead between two full accounts; a slow profile still moves it to a free one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "partial-")), probeFile = join(dir, "account-probes.json");
  const key = "tok:" + createHash("sha256").update("fake").digest("hex").slice(0, 12);
  const window = { id: "5h", usedPct: 97, status: "allowed", resetsAt: at(1) };
  writeFileSync(probeFile, JSON.stringify({ probes: [{ key, at: at(0), failed: null, windows: [window] }] }));
  let tick = 0, on = "claude-b";
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const sent: string[] = [];
  const port: PaseoPort = {
    ...portOn({ listAgentQueue: async () => ({ held: false, items: [] }), getDaemonConfig: async () => {
      if (tick === 1) throw new Error("config unavailable");
      if (tick === 2) await new Promise(done => { setTimeout(done, 5100); started(); });
      return { config: { providers: { "claude-b": { extends: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "fake" } } } } };
    } }),
    agents: async () => [lead("one", on, "running")],
    providers: async () => ["claude", "claude-b"],
    usage: async () => {
      if (!tick) throw new Error("usage unavailable");
      return [used("claude", [tick === 1 ? 99 : 20, at(1)])];
    },
    switchProvider: async (_, to) => { sent.push(on + ">" + to.provider); on = to.provider; },
  };
  const k = keepAccounts({ cfg: { ...base, rotation: rot }, probeFile, everyMs: 0, now: () => NOW + tick * 60_000,
    ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }) });
  try {
    await k.look();
    tick++;
    await k.look();
    const partial = sent.splice(0);
    tick++;
    jest.useFakeTimers();
    try {
      const slow = k.look();
      await reading;
      jest.advanceTimersByTime(5101);
      await slow;
    } finally { jest.useRealTimers(); }
    expect({ partial, sent }).toEqual({ partial: [], sent: ["claude-b>claude"] });
  } finally { k.close(); rmSync(dir, { recursive: true }); }
});

/** A machine whose accounts read what usage says at each look, by a controller that has only the memory's file when it starts
 *  again: one lead on claude-b. */
function lookers(accounts: string[], model = "claude-opus-5-5") {
  const dir = mkdtempSync(join(tmpdir(), "stays-full-")), said: string[] = [], sent: string[] = [], one: PortAgent = { ...lead("aaaaaaa-1", "claude-b", "running"), model };
  const box = { hour: 0, usage: [] as PortUsage[] | null, profiles: true, keys: new Map<string, string>() };
  const port = { agents: async () => [structuredClone(one)], usage: async () => { if (!box.usage) throw new Error("usage down"); return box.usage; },
    rotationProfiles: async () => { if (!box.profiles) throw new Error("config down"); return { bases: KINDS, keys: box.keys }; },
    switchProvider: async (_id: string, to: { provider: string }) => { sent.push(to.provider); } } as unknown as PaseoPort;
  /** what the app's probe of claude says now, in place of Paseo's reading */
  const probe = (windows: object[]): void => { box.keys = new Map([["claude", "k"]]); writeFileSync(join(dir, "account-probes.json"), JSON.stringify({ probes: [{ key: "k", at: at(box.hour - 1 / 60), windows }] })); };
  const start = () => keepAccounts({ cfg: { ...base, rotation: { accounts, switchAt: 95 } }, probeFile: join(dir, "account-probes.json"), ports: async () => ({ ports: [{ name: "box", id: "srv", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW + box.hour * 3_600_000, everyMs: 0,
    memory: accountMemory(() => NOW + box.hour * 3_600_000, memoryFile(join(dir, "memory.json"))) });
  return { box, said, sent, one, start, probe, file: join(dir, "memory.json"), end: () => { rmSync(dir, { recursive: true }); } };
}
const week = (id: string, usedPct: number | null, h: number | null, window = "weekly"): PortUsage => ({ id, status: "available", error: "", windows: [{ id: window, usedPct, resetsAt: h === null ? "" : at(h) }] });
const KEPT_WORD = "takes no lead until";

test("a window read full stays full while nothing newer reads, over a restart too: no lead goes there, said once; a reading with room counts at once", async () => {
  for (const restart of [false, true]) {
    const t = lookers(["claude", "claude-b"]);
    try {
      let k = t.start();
      const look = async (h: number, usage: PortUsage[] | null) => { Object.assign(t.box, { hour: h, usage }); if (restart) k = t.start(); await k.look(); };
      // 98 % of its week; the lead's own account has room still
      await look(0, [week("claude", 98, 82), week("claude-b", 40, 90)]);
      // then no reading of it (no open agent), and the lead's account fills up
      await look(1, [week("claude-b", 97, 90)]);
      await look(1.1, null);
      // listed, but with nothing said of it, or not read: no reading
      await look(1.2, [week("claude", null, 82), week("claude-b", 97, 90)]);
      await look(1.3, [{ id: "claude", status: "unavailable", error: "", windows: [] }, week("claude-b", 97, 90)]);
      await look(1.4, [week("claude-b", 97, 90)]);
      expect([restart, t.sent]).toEqual([restart, []]);
      const words = t.said.filter((l) => l.includes(KEPT_WORD));
      expect(new Set(words)).toEqual(new Set([`accounts: claude on box takes no lead until ${at(82)}: weekly was at 98 % when it was last read, and nothing newer reads. So aaaaaaa (p/m) stays on claude-b`]));
      // once by each controller
      if (!restart) expect(words).toHaveLength(1);
      await look(2, [week("claude", 10, 82), week("claude-b", 97, 90)]);
      expect([restart, t.sent]).toEqual([restart, ["claude"]]);
      expect(readFileSync(t.file, "utf8")).not.toContain("srv\\nclaude\"");
    } finally { t.end(); }
  }
});

test("a full window is kept until its own reset and no longer; one with no reset time, or an account never read, is as before", async () => {
  // what the first look reads of claude, when the second comes with no reading of it, and whether the lead goes there
  const cases: [string, PortUsage[], number, boolean][] = [
    ["before the reset", [week("claude", 98, 5)], 4.9, false], ["after the reset", [week("claude", 98, 5)], 5.1, true],
    ["no reset time", [week("claude", 98, null)], 1, true], ["never read", [], 1, true], ["under switchAt", [week("claude", 94, 82)], 1, true],
    ["refused by a reading", [{ id: "claude", status: "error", error: "token expired", windows: [] }], 1, true]];
  for (const [what, first, h, goes] of cases) {
    const t = lookers(["claude", "claude-b"]);
    try {
      const k = t.start();
      t.box.usage = [...first, week("claude-b", 40, 90)];
      await k.look();
      Object.assign(t.box, { hour: h, usage: [week("claude-b", 97, 90)] });
      await k.look();
      expect([what, t.sent, t.said.some((l) => l.includes(KEPT_WORD))]).toEqual([what, goes ? ["claude"] : [], !goes]);
    } finally { t.end(); }
  }
});

test("a model's own window that was read full stays full for leads on that model only", async () => {
  for (const [model, window, goes] of [["claude-fable-5-2", "weekly_model_fable", false], ["claude-opus-5-5", "weekly_model_fable", true], ["claude-opus-5-5", "weekly_model_omelette", false], ["claude-opus-5-5", "weekly_surface_web", true]] as const) {
    const t = lookers(["claude", "claude-b"], model);
    try {
      const k = t.start();
      // haiku's is full too: no reason of this lead's
      t.box.usage = [{ ...week("claude", 100, 82, window), windows: [week("claude", 100, 82, "weekly_model_haiku"), week("claude", 100, 82, window)].flatMap((u) => u.windows) }, week("claude-b", 40, 90)];
      await k.look();
      t.box.usage = [week("claude-b", 97, 90)];
      await k.look();
      expect([model, window, t.sent, t.said.filter((l) => l.includes(KEPT_WORD)).map((l) => l.split(": ")[2]?.split(" was ")[0])]).toEqual([model, window, goes ? ["claude"] : [], goes ? [] : [window]]);
    } finally { t.end(); }
  }
});

test("a lead on an account that was read full leaves it also when that account reads no more; another account that is known to have room takes it, with no word", async () => {
  const t = lookers(["claude", "claude-b", "claude-c"]);
  try {
    const k = t.start();
    t.one.status = "idle";
    t.box.usage = [week("claude", 98, 82), week("claude-b", 97, 90), week("claude-c", 20, 90)];
    await k.look();
    t.one.status = "running";
    t.box.usage = [week("claude-c", 20, 90)];
    await k.look();
    expect(t.sent).toEqual(["claude-c"]);
    expect(t.said.filter((l) => l.includes(KEPT_WORD))).toEqual([]);
  } finally { t.end(); }
});

test("a look that cannot tell whose login a reading is neither ends nor makes a kept window", async () => {
  for (const [pct, first] of [[10, 98], [98, 10]] as const) {
    const t = lookers(["claude", "claude-b"]);
    try {
      const k = t.start();
      t.box.usage = [week("claude", first, 82), week("claude-b", 40, 90)];
      await k.look();
      Object.assign(t.box, { profiles: false, usage: [week("claude", pct, 82), week("claude-b", 40, 90)] });
      await k.look();
      Object.assign(t.box, { profiles: true, usage: [week("claude-b", 97, 90)] });
      await k.look();
      expect([first, t.sent]).toEqual([first, first === 98 ? [] : ["claude"]]);
    } finally { t.end(); }
  }
});

test("a full window does not go by a reading with another reset time or without it, as Paseo gives when an agent has just left the account; it goes when readings say so for 50 minutes, over a restart too", async () => {
  const MIN = 1 / 60, free = [week("claude-b", 97, 90)];
  // as seen on 12-28: the week and the five hours are the new account's, the model's week is the old one's own
  const mixed = { ...week("claude", 2, 160), windows: [...week("claude", 2, 160).windows, { id: "five_hour", usedPct: 5, resetsAt: at(4) }, { id: "weekly_model_fable", usedPct: 68, resetsAt: at(82) }] };
  const right = week("claude", 98, 82), reset = week("claude", 1, 168), none = week("claude", 0, null), five = week("claude", 5, 4, "five_hour");
  // what claude reads and when, in minutes, and whether the lead goes there at the last of them
  const cases: [string, [number, PortUsage | null][], boolean][] = [
    ["mixed", [[0, right], [10, mixed], [11, mixed], [12, null], [13, mixed]], false],
    ["mixed for as long as Paseo can keep it", [[0, right], [10, mixed], [40, mixed], [59, mixed]], false],
    ["mixed, then right", [[0, right], [10, mixed], [12, right], [65, null]], false],
    ["mixed twice, right between", [[0, right], [10, mixed], [12, right], [61, mixed]], false],
    ["a real early reset", [[0, right], [10, reset], [30, null], [60, reset]], true],
    ["a real early reset, with no reset time until it is used", [[0, right], [10, none], [60, reset]], true],
    ["a lower use before the same reset", [[0, right], [10, week("claude", 10, 82 + MIN)]], true],
    ["mixed, and its own reset is before the 50 minutes", [[0, week("claude", 98, 20 * MIN)], [10, mixed], [19, mixed], [21, mixed]], true],
    ["its own time is back, with no percentage", [[0, right], [10, five], [40, { ...five, windows: [...week("claude", null, 82).windows, ...five.windows] }], [61, mixed]], false],
    ["its own time is back, with no percentage and no other window", [[0, right], [10, mixed], [40, week("claude", null, 82)], [61, mixed]], false],
    ["the week is not listed, once", [[0, right], [10, five], [11, null]], false],
    ["the week is not listed, for 50 minutes", [[0, right], [10, five], [59, five], [60, five]], true],
    ["full until another time", [[0, week("claude", 98, 20)], [10, week("claude", 99, 82)], [11, null], [12, null]], false],
    ["the app's names, a lower use before the same reset", [[0, right], [10, week("claude", 10, 82, "7d")]], true],
    ["the app's names, another reset", [[0, week("claude", 98, 82, "7d")], [10, week("claude", 1, 168)]], false]];
  for (const restart of [false, true]) for (const [what, looks, goes] of cases) {
    const t = lookers(["claude", "claude-b"]);
    try {
      let k = t.start(), sent: string[] = [];
      for (const [min, claude] of looks) {
        expect([restart, what, min, sent]).toEqual([restart, what, min, []]);
        Object.assign(t.box, { hour: min * MIN, usage: [...(claude ? [claude] : []), ...free] });
        if (restart) k = t.start();
        await k.look();
        sent = t.sent;
      }
      expect([restart, what, sent]).toEqual([restart, what, goes ? ["claude"] : []]);
      const words = t.said.filter((l) => l.includes(KEPT_WORD)), line = (until: number, from: number) => `accounts: claude on box takes no lead until ${at(until)}: weekly was at 98 %, and a reading that says otherwise counts from ${at(from)} on. So aaaaaaa (p/m) stays on claude-b`;
      // over all of its looks once by each controller; its own reset when that is the earlier one
      if (what === "mixed") expect(words).toEqual(Array(restart ? 4 : 1).fill(line(82, 1)));
      if (what === "full until another time") expect(new Set(words)).toEqual(new Set([`accounts: claude on box takes no lead until ${at(82)}: weekly was at 99 % when it was last read, and nothing newer reads. So aaaaaaa (p/m) stays on claude-b`]));
      if (what.startsWith("mixed, and its own reset")) expect(new Set(words)).toEqual(new Set([line(20 * MIN, 20 * MIN)]));
    } finally { t.end(); }
  }
});

test("a probe of the app that does not say how much of a window is used neither ends nor ages it, however long that lasts, over a restart too", async () => {
  const other = [week("claude-b", 97, 90)], RESET = 5, h5 = (usedPct: number | null, h = RESET + 1) => ({ id: "5h", usedPct, resetsAt: at(h) }), d7 = (usedPct: number | null, h = 82) => ({ id: "7d", usedPct, resetsAt: at(h) });
  // what is kept as full, what the probes say after it, and whether they are room at once
  const cases: [string, PortUsage, object[], boolean][] = [
    ["week with null", week("claude", 98, RESET), [h5(10), d7(null, RESET)], false],
    ["week with null and no reset time", week("claude", 98, RESET), [h5(10), { ...d7(null), resetsAt: "" }], false],
    ["week not listed", week("claude", 98, RESET), [h5(10)], false],
    ["the app's name, with null", week("claude", 98, RESET, "7d"), [h5(10), d7(null, RESET)], false],
    ["the app's name, not listed", week("claude", 98, RESET, "7d"), [h5(10)], false],
    ["five hours with null", week("claude", 98, RESET, "five_hour"), [h5(null), d7(10)], false],
    ["five hours not listed", week("claude", 98, RESET, "5h"), [d7(10)], false],
    ["nothing said of either", week("claude", 98, RESET), [h5(null), d7(null)], false],
    ["a model's own week, which no probe lists", week("claude", 100, RESET, "weekly_model_opus"), [h5(10), d7(10)], false],
    ["the same week, with room", week("claude", 98, RESET), [h5(10), d7(20, RESET)], true]];
  for (const restart of [false, true]) for (const [what, full, says, room] of cases) {
    const t = lookers(["claude", "claude-b"]);
    try {
      let k = t.start();
      t.box.usage = [full, week("claude-b", 40, 90)];
      await k.look();
      t.box.usage = other;
      // after a restart a probe counts when it is more than 10 minutes later than the file says
      for (const min of room ? [restart ? 12 : 1] : [1, 11, 30, 49, 51, 56, 62, 90, 110, 200, RESET * 60 - 1]) {
        t.box.hour = min / 60;
        t.probe(says);
        if (restart) k = t.start();
        await k.look();
        expect([restart, what, min, t.sent]).toEqual([restart, what, min, room ? ["claude"] : []]);
      }
      if (room) continue;
      t.box.hour = RESET + 1 / 60;
      t.probe(says);
      await k.look();
      expect([restart, what, t.sent]).toEqual([restart, what, ["claude"]]);
    } finally { t.end(); }
  }
});

test("an account whose probe does not say how full its week is, comes after one that is known to have room, and is still taken when there is no other", async () => {
  for (const [others, to] of [[[week("claude-c", 60, 90)], "claude-c"], [[week("claude-c", 97, 90)], "claude"]] as const) {
    const t = lookers(["claude", "claude-c", "claude-b"]);
    try {
      t.box.usage = [week("claude-b", 97, 90), ...others];
      t.probe([{ id: "5h", usedPct: 10, resetsAt: at(4) }, { id: "7d", usedPct: null, resetsAt: at(82) }]);
      // it reads, and says nothing of its room
      const usage = await withTokenRoom(join(t.file, "..", "account-probes.json"), t.box.keys, [], NOW), p = probe({ cfg: base }), live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
      expect(usage?.map((u) => u.windows.map((w) => [w.id, w.usedPct]))).toEqual([[["5h", 10]]]);
      expect(await live.run(p.roomOf, { input: { usage, now: NOW, ids: ["claude"], switchAt: 95 } })).toEqual([{ id: "claude", out: false, room: null, back: "", why: "" }]);
      await live.close();
      await t.start().look();
      expect(t.sent).toEqual([to]);
    } finally { t.end(); }
  }
});

test("a doubtful reading by itself: each host has its own, a window full until another time is one too, and a time that the file cannot have starts anew", () => {
  const dir = mkdtempSync(join(tmpdir(), "mixed-windows-")), path = join(dir, "memory.json"), MIN = 60_000, until = NOW + 82 * 3_600_000;
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path));
  try {
    let m = open();
    const full = (host: string, usage: PortUsage[] | null) => m.full(host, usage, 95).map((l) => [l.id, l.until, l.doubt ?? false]);
    for (const host of ["home", "srv"]) expect(full(host, [week("claude", 98, 82)])).toEqual([]);
    clock = NOW + 10 * MIN;
    // home reads another account's numbers, srv a lower use of the same week
    expect([full("home", [week("claude", 2, 160)]), full("srv", [week("claude", 50, 82)])]).toEqual([[["claude", until, true]], []]);
    m = open();
    expect([full("home", null), full("srv", null)]).toEqual([[["claude", until, true]], []]);
    clock = NOW + 60 * MIN;
    // asked without a look, then by one
    expect(m.full("home", [week("claude", 2, 160)], 95, false)).toEqual([]);
    expect([full("home", null), full("home", [week("claude", 2, 160)]), full("home", null)]).toEqual([[["claude", until, true]], [], []]);
    // full until another time: the first one holds beside it until that is believed
    for (const [min, usage, holds] of [[65, week("claude", 98, 82), []], [66, week("claude", 99, 20), [["claude", until, true]]], [116, week("claude", 99, 20), []], [117, null, [["claude", NOW + 20 * 3_600_000, false]]]] as const) {
      clock = NOW + min * MIN;
      expect([min, full("home", usage && [usage])]).toEqual([min, holds as never]);
    }
    // the week that ends then began 7 days before
    for (const since of ["x", clock + 60 * MIN, null, -1, -1e300, until - 7 * 24 * 60 * MIN - 3 * MIN]) {
      writeFileSync(path, JSON.stringify({ version: 1, full: [["home\nclaude", { at: clock, from: 95, windows: [{ id: "weekly", usedPct: 98, until, since }] }]] }));
      m = open();
      expect([since, full("home", null), full("home", [week("claude", 2, 160)])]).toEqual([since, [["claude", until, false]], [["claude", until, true]]]);
    }
    // a window of five hours began five hours before its end, by Paseo's name and by the app's
    for (const id of ["five_hour", "5h"]) for (const [h, frees] of [[6, false], [4.9, true]] as const) {
      const ends = clock + 60 * MIN;
      writeFileSync(path, JSON.stringify({ version: 1, full: [["home\nclaude", { at: clock, from: 95, windows: [{ id, usedPct: 98, until: ends, since: ends - h * 60 * MIN }] }]] }));
      m = open();
      expect([id, h, m.full("home", [week("claude", 2, 160, id)], 95).length]).toEqual([id, h, frees ? 0 : 1]);
    }
    // nor a reset that is no time: the log would throw on it
    writeFileSync(path, JSON.stringify({ version: 1, full: [["home\nclaude", { at: clock, from: 95, windows: [{ id: "weekly", usedPct: 98, until: 1e300 }] }]] }));
    m = open();
    expect(full("home", null)).toEqual([]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a window read full while another holds in doubt is kept beside it, each with its own use and end", () => {
  const MIN = 60_000, old = [92, 82] as const, later = NOW + 20 * 3_600_000;
  // the rotation keeps from 90 % on, the watch from 95: what each holds of claude when nothing reads of it any more
  const after = (steps: [number, number, number, number][], end: number) => {
    let clock = NOW;
    const m = accountMemory(() => clock);
    for (const [min, pct, h, from] of steps) { clock = NOW + min * MIN; m.full("home", [week("claude", pct, h)], from); }
    clock = NOW + end * MIN;
    return [90, 95].map((from) => m.full("home", null, from).map((l) => [l.until, l.why?.split(" %")[0], l.doubt ?? false]));
  };
  const first = NOW + 82 * 3_600_000, doubted = [first, "weekly was at 92", true], fresh = [later, "weekly was at 100", false];
  // not read right after the second one
  expect(after([[0, ...old, 90], [1, 100, 20, 95]], 2)).toEqual([[doubted, fresh], [fresh]]);
  // the first one ends first
  expect(after([[0, 92, 10 / 60, 90], [1, 100, 20, 95]], 11)).toEqual([[fresh], [fresh]]);
  // the second one is right
  expect(after([[0, ...old, 90], [1, 100, 20, 95], [51, 100, 20, 95]], 52)).toEqual([[fresh], [fresh]]);
  // the first one's time is back, full or with room
  expect(after([[0, ...old, 90], [1, 100, 20, 95], [3, 93, 82, 90]], 4)).toEqual([[[first, "weekly was at 93", false]], []]);
  expect(after([[0, ...old, 90], [1, 100, 20, 95], [3, 10, 82, 90]], 4)).toEqual([[], []]);
});

test("a late reading that is older than the last one frees nothing, also when the last ones were all the same; the file keeps its pace", () => {
  const dir = mkdtempSync(join(tmpdir(), "late-reading-")), path = join(dir, "memory.json"), MIN = 60_000, right = week("claude", 98, 82);
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path)), late = { ...week("claude", 5, 82), at: NOW + 4 * MIN };
  try {
    let m = open();
    m.full("home", [right], 95);
    const text = readFileSync(path, "utf8");
    clock = NOW + 8 * MIN;
    m.full("home", [right], 95);
    expect(readFileSync(path, "utf8")).toBe(text);
    clock = NOW + 9 * MIN;
    expect(m.full("home", [late], 95)).toHaveLength(1);
    expect(m.full("home", null, 95)).toHaveLength(1);
    // who reads the file knows that its time can be 10 minutes too early, also after a look that read nothing; one that is later than that counts
    clock = NOW + 11 * MIN;
    for (const [at, n] of [[4, 1], [10, 1], [10.1, 0]] as const) {
      m = open();
      expect([at, m.full("home", null, 95).length, m.full("home", [{ ...late, at: NOW + at * MIN }], 95).length]).toEqual([at, 1, n]);
      if (n === 1) expect(readFileSync(path, "utf8")).toBe(text);
    }
    // what a look reads itself is newer than all of the file
    writeFileSync(path, text);
    clock = NOW + MIN;
    expect(open().full("home", [week("claude", 5, 82)], 95)).toHaveLength(0);
  } finally { rmSync(dir, { recursive: true }); }
});

test("after a restart a reading of the app that may be late frees nothing, and a window that it shows full is kept too, until its own reset", () => {
  const dir = mkdtempSync(join(tmpdir(), "late-full-")), path = join(dir, "memory.json"), MIN = 60_000, h5 = NOW + 5 * 3_600_000, d7 = NOW + 82 * 3_600_000;
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path)), app = (min: number, windows: [string, number, number][]): PortUsage => ({ id: "claude", status: "available", error: "", at: NOW + min * MIN, windows: windows.map(([id, usedPct, h]) => ({ id, usedPct, resetsAt: at(h) })) });
  const held = (m: ReturnType<typeof open>) => m.full("home", null, 95).map((l) => [l.until, l.why?.split(" when")[0]]);
  // what the probe of the third minute says beside a week of 98 %, and what holds after it
  const cases: [string, PortUsage, unknown[]][] = [
    ["the week too", app(3, [["5h", 99, 5], ["7d", 98, 82]]), [[h5, "five_hour was at 99 %"], [d7, "7d was at 98 %"]]],
    ["room in the five hours", app(3, [["5h", 10, 5], ["7d", 98, 82]]), [[h5, "five_hour was at 97 %"], [d7, "7d was at 98 %"]]],
    ["the five hours with another reset", app(3, [["5h", 10, 4], ["7d", 98, 82]]), [[h5, "five_hour was at 97 %"], [d7, "7d was at 98 %"]]],
    ["a week that is over", app(3, [["5h", 10, 5], ["7d", 98, 1 / 60]]), [[h5, "five_hour was at 97 %"]]],
    ["read before what the file has", app(-1, [["5h", 10, 5], ["7d", 98, 82]]), [[h5, "five_hour was at 97 %"]]]];
  try {
    for (const [what, says, holds] of cases) for (const again of [false, true]) {
      rmSync(path, { force: true });
      clock = NOW;
      open().full("home", [week("claude", 97, 5, "five_hour")], 95);
      clock = NOW + MIN;
      let m = open();
      clock = NOW + 3 * MIN;
      m.full("home", [says], 95);
      if (again) m = open();
      expect([what, again, held(m)]).toEqual([what, again, holds as never]);
      // the probe is gone, and the five hours are over
      clock = h5 + 1;
      expect([what, again, held(m)]).toEqual([what, again, holds.slice(1) as never]);
    }
    // what may be late is still so after it: a probe with room of the ninth minute frees neither, one of the eleventh frees both
    rmSync(path, { force: true });
    clock = NOW;
    open().full("home", [week("claude", 97, 5, "five_hour")], 95);
    clock = NOW + 12 * MIN;
    const m = open();
    for (const [min, n] of [[3, 1], [9, 2], [11, 0]] as const) {
      m.full("home", [min === 3 ? cases[0]![1] : app(min, [["5h", 5, 5], ["7d", 5, 82]])], 95);
      expect([min, held(m).length]).toEqual([min, min === 3 ? 2 : n]);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("a late probe raises a kept window in its place, so the one that came after it does not free it; a request from before that probe ends nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "late-order-")), path = join(dir, "memory.json"), MIN = 60_000, first = NOW + 82 * 3_600_000;
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path)), held = (m: ReturnType<typeof open>) => m.full("home", null, 95).map((l) => [l.until, l.why?.split(" %")[0]]);
  try {
    let m = open();
    m.full("home", [week("claude", 98, 82)], 95);
    clock = NOW + MIN;
    m.full("home", [week("claude", 96, 160)], 95);
    m = open();
    clock = NOW + 3 * MIN;
    m.full("home", [{ ...week("claude", 99, 82, "7d"), at: clock }], 95);
    clock = NOW + 4 * MIN;
    m.full("home", [week("claude", 10, 160)], 95);
    expect(held(m)).toEqual([[first, "weekly was at 99"]]);
    rmSync(path);
    clock = NOW;
    open().full("home", [week("claude", 97, 5, "five_hour")], 95);
    m = open();
    clock = NOW + 3 * MIN;
    m.full("home", [{ ...week("claude", 98, 82, "7d"), at: clock }], 95);
    clock = NOW + 4 * MIN;
    m.full("home", [week("claude", 10, 82)], 95, true, NOW + 2 * MIN);
    expect(held(m)).toEqual([[NOW + 5 * 3_600_000, "five_hour was at 97"], [first, "7d was at 98"]]);
    // one that was asked for after it counts
    m.full("home", [week("claude", 10, 82)], 95);
    expect(held(m)).toEqual([[NOW + 5 * 3_600_000, "five_hour was at 97"]]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a late probe that shows a kept window full with its own reset time ends its doubt; a clock set back before that probe does not hold up a new reading", () => {
  const dir = mkdtempSync(join(tmpdir(), "late-doubt-")), path = join(dir, "memory.json"), MIN = 60_000, first = NOW + 82 * 3_600_000;
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path)), held = (m: ReturnType<typeof open>) => m.full("home", null, 95).map((l) => [l.until, l.why?.split(" %")[0]]);
  try {
    let m = open();
    m.full("home", [week("claude", 97, 82)], 95);
    clock = NOW + MIN;
    m.full("home", [week("claude", 5, 160)], 95);
    m = open();
    clock = NOW + 8 * MIN;
    m.full("home", [{ ...week("claude", 99, 82, "7d"), at: clock }], 95);
    clock = NOW + 51 * MIN;
    m.full("home", [week("claude", 10, 160)], 95);
    expect(held(m)).toEqual([[first, "weekly was at 99"]]);
    rmSync(path);
    clock = NOW;
    open().full("home", [week("claude", 97, 82)], 95);
    m = open();
    clock = NOW + 8 * MIN;
    m.full("home", [{ ...week("claude", 98, 82, "7d"), at: clock }], 95);
    clock = NOW + 3 * MIN;
    // asked for before the clock was set back, and before that probe: it is the older one
    m.full("home", [week("claude", 10, 82)], 95, true, NOW + 8 * MIN - 1000);
    expect(held(m)).toEqual([[first, "weekly was at 98"]]);
    m.full("home", [week("claude", 10, 82)], 95);
    expect(held(m)).toEqual([]);
  } finally { rmSync(dir, { recursive: true }); }
});

test("the last reading has its time also when it showed room: an older one that comes after it puts nothing out; a clock set back does not hold up a new one", () => {
  const dir = mkdtempSync(join(tmpdir(), "room-reading-")), path = join(dir, "memory.json"), MIN = 60_000;
  let clock = NOW;
  const m = accountMemory(() => clock, memoryFile(path)), full = (usage: PortUsage[] | null, read?: number) => m.full("home", usage, 95, true, read).length;
  try {
    clock = NOW + 10 * MIN;
    full([week("claude", 98, 82)], NOW + MIN);
    full([week("claude", 10, 82)], NOW + 9 * MIN);
    for (const old of [week("claude", 98, 82), week("claude", 98, 20)]) { full([old], NOW + 5 * MIN); expect(full(null)).toBe(0); }
    full([{ ...week("claude", 98, 82), at: NOW + 8 * MIN }]);
    expect([full(null), readFileSync(path, "utf8").includes("claude")]).toEqual([0, false]);
    clock = NOW - 60 * MIN;
    full([week("claude", 98, 82)]);
    expect(full(null)).toBe(1);
  } finally { rmSync(dir, { recursive: true }); }
});

test("a probe of the app that went half does not end a limit that a turn's error told; a whole one with room does", async () => {
  for (const [says, goes] of [[[{ id: "5h", usedPct: 10, resetsAt: at(4) }, { id: "7d", usedPct: null, resetsAt: at(82) }], false], [[{ id: "5h", usedPct: 10, resetsAt: at(4) }], false],
    [[{ id: "5h", usedPct: 10, resetsAt: at(4) }, { id: "7d", usedPct: 20, resetsAt: at(82) }], true]] as const) {
    const t = lookers(["claude", "claude-b"]);
    try {
      // the error names no time: a guess, which a reading may end sooner after a restart
      Object.assign(t.one, { provider: "claude", status: "idle", lastError: "You've hit your session limit", updatedAt: at(0) });
      t.box.usage = [week("claude-b", 40, 90)];
      await t.start().look();
      expect(t.sent).toEqual(["claude-b"]);
      delete t.one.lastError;
      Object.assign(t.one, { id: "bbbbbbb-1", provider: "claude-b", status: "running" });
      Object.assign(t.box, { hour: 1, usage: [week("claude-b", 97, 90)] });
      t.probe([...says]);
      await t.start().look();
      expect([says.length, says.at(-1)?.usedPct, t.sent]).toEqual([says.length, says.at(-1)?.usedPct, goes ? ["claude-b", "claude"] : ["claude-b"]]);
    } finally { t.end(); }
  }
});

test("a keeper that read an account before the other did, and comes to it after, does not end what the other read", async () => {
  const t = lookers(["claude", "claude-b"]);
  try {
    let clock = NOW;
    const memory = accountMemory(() => clock), low = week("claude", 10, 82), port = { agents: async () => [structuredClone(t.one)], usage: async () => [low, week("claude-b", 40, 90)],
      // asked after the usage: the other keeper reads 98 % meanwhile
      rotationProfiles: async () => { clock += 1000; memory.full("srv", [week("claude", 98, 82)], 95); clock += 1000; return { bases: KINDS, keys: new Map() }; }, switchProvider: async () => {} } as unknown as PaseoPort;
    await keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "claude-b"], switchAt: 95 } }, probeFile: join(t.file, "..", "account-probes.json"), ports: async () => ({ ports: [{ name: "box", id: "srv", port }], close: async () => {} }), now: () => clock, everyMs: 0, memory }).look();
    expect(memory.full("srv", null, 95).map((l) => l.why)).toEqual(["weekly was at 98 % when it was last read"]);
  } finally { t.end(); }
});

test("the kept windows by themselves: two keepers with a point of their own, an older reading, a window listed without a percentage, and the file's faults", () => {
  const dir = mkdtempSync(join(tmpdir(), "kept-windows-")), path = join(dir, "memory.json");
  let clock = NOW;
  const open = () => accountMemory(() => clock, memoryFile(path));
  try {
    let m = open();
    const full = (usage: PortUsage[] | null, switchAt = 95) => m.full("home", usage, switchAt).map((l) => [l.id, l.until, l.model ?? ""]);
    const until = NOW + 82 * 3_600_000, both = { ...week("claude", 92, 82), windows: [...week("claude", 92, 82).windows, { id: "five_hour", usedPct: 97, resetsAt: at(2) }] };
    // what this look shows itself is no kept one
    expect([full([both], 90), full([both], 95)]).toEqual([[], []]);
    expect([full(null, 90), full(null, 95)]).toEqual([[["claude", until, ""], ["claude", NOW + 2 * 3_600_000, ""]], [["claude", NOW + 2 * 3_600_000, ""]]]);
    expect(m.full("other", null, 90)).toEqual([]);
    // the app's reading of half an hour ago says less than the kept one
    clock += 60_000;
    // and does not put in doubt what it does not list
    expect(m.full("home", [{ ...week("claude", 5, 82), at: NOW - 1_800_000 }], 95).map((l) => [l.why, l.doubt ?? false])).toEqual([["five_hour was at 97 % when it was last read", false]]);
    // one window read again, the other listed with nothing said
    expect(full([{ ...both, windows: [{ id: "weekly", usedPct: null, resetsAt: at(82) }, { id: "five_hour", usedPct: 3, resetsAt: at(2) }] }], 90)).toEqual([["claude", until, ""]]);
    m = open();
    expect(full(null, 90)).toEqual([["claude", until, ""]]);
    // asked without a look: nothing is kept or dropped
    expect(m.full("home", [week("claude", 1, 82), week("claude-b", 100, 82)], 90, false)).toEqual([]);
    expect(full(null, 90)).toEqual([["claude", until, ""]]);
    clock = until;
    expect(full(null, 90)).toEqual([]);
    clock = NOW;
    const entry = { at: NOW, from: 95, windows: [{ id: "weekly", usedPct: 98, until }] };
    for (const [list, n] of [[[["home\nclaude", entry]], 1], [[["home\nclaude", { ...entry, at: NOW + 3_600_000 }]], 1], [[["home", entry]], 0], [[["home\nclaude", { ...entry, windows: [null, { id: "weekly" }] }]], 0], ["x", 0], [[null, 3, ["home\nclaude"]], 0]] as const) {
      writeFileSync(path, JSON.stringify({ version: 1, full: list }));
      m = open();
      expect([JSON.stringify(list), full(null).length]).toEqual([JSON.stringify(list), n]);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

/** The first request is still being prepared when its connection goes away. */
function lateRotation() {
  const dir = mkdtempSync(join(tmpdir(), "late-rotation-")), file = join(dir, "memory");
  const a = lead("late", "claude", "running");
  a.updatedAt = at(0);
  const w = { now: NOW, to: "claude-b", agents: [a], calls: [] as { agent: string; messageId: string; provider: string; text: string }[],
    pages: 0, long: false, queued: "", seen: "", unread: false, fail: true, refused: false, held: false, memory: accountMemory() };
  const daemon = portOn({
    getLastServerInfoMessage: () => ({ features: { providerSwitching: true, agentMessageQueue: true } }),
    listAgentQueue: async () => ({ items: w.queued ? [{ id: w.queued, providerSwitch: { provider: "claude-b" }, held: w.held, state: "queued" }] : [] }),
    withdrawAgentQueueItem: async () => { w.queued = ""; return { withdrawn: true }; },
    fetchAgentTimeline: async (_: string, opts: { cursor?: { seq: number } }) => {
      w.pages++;
      if (w.long) {
        const seq = (opts.cursor?.seq ?? 60) - 1;
        return { entries: [{ item: { type: "user_message" }, timestamp: at(seq - 49.5) }], epoch: "test",
          gap: false, reset: false, staleCursor: false, hasOlder: seq > 0, hasNewer: false, startCursor: { epoch: "test", seq } };
      }
      if (w.unread) throw new Error("offline");
      return { entries: w.seen ? [{ item: { type: "user_message", messageId: w.seen }, timestamp: at(0) }] : [], epoch: "test", gap: false, reset: false, staleCursor: false, hasOlder: false, hasNewer: false };
    },
    switchAgentProvider: async (agent: string, input: { messageId: string; provider: string; text: string }) => {
      w.calls.push({ agent, ...input });
      if (w.refused) throw new (await import("@getpaseo/client/internal/daemon-client-core")).AgentProviderSwitchError("no");
      if (w.fail) throw new Error("lost reply");
    },
  });
  const look = async () => {
    w.memory = accountMemory(() => w.now, memoryFile(file));
    const port = { ...daemon, agents: async () => structuredClone(w.agents), providerBases: async () => KINDS,
      providers: async () => rot.accounts, queued: async () => false, rotationProfiles: undefined, providerModes: undefined,
      usage: async () => [used("claude", [99, at(24)]), used("claude-b", [w.to === "claude-b" ? 1 : 80, at(3)]), used("claude-c", [w.to === "claude-c" ? 1 : 80, at(3)])] };
    await keepAccounts({ cfg: { ...base, rotation: rot }, ports: async () => ({ ports: [{ name: "home", id: "home", port }], close: async () => {} }),
      memory: w.memory, now: () => w.now, everyMs: 0 }).look();
  };
  return Object.assign(w, { file, daemon, a, look, close: () => rmSync(dir, { recursive: true, force: true }) });
}

test("late rotation replays the identical switch across restart so late admission delivers once", async () => {
  const w = lateRotation();
  try {
    await w.look();
    expect(w.calls).toHaveLength(1);
    w.a.model = "claude-sonnet-5-5";
    w.now += 61_000; w.fail = false;
    await w.look();
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]).toEqual(w.calls[0]);
    const admitted = new Map(w.calls.toReversed().map(x => [x.messageId, x]));
    expect(admitted.size).toBe(1);
    w.now += 16 * 60_000; await w.look();
    expect(w.calls).toHaveLength(2);
  } finally { w.close(); }
});

test("late rotation waits fifteen minutes from the last resend for a new target, independently per agent", async () => {
  const w = lateRotation();
  try {
    await w.look();
    w.now += 61_000; await w.look();
    w.fail = false; w.to = "claude-c"; w.now += 15 * 60_000 - 1;
    w.agents.push(lead("other", "claude", "running"));
    await w.look();
    expect(w.calls.map(x => x.agent)).toEqual(["late", "late", "other"]);
    w.now++; await w.look(); await w.look();
    expect(w.calls.map(x => x.provider)).toEqual(["claude-b", "claude-b", "claude-c", "claude-c"]);
    expect(w.calls.at(-1)!.messageId).not.toBe(w.calls[0]!.messageId);
  } finally { w.close(); }
});

for (const evidence of ["timeline", "queue", "unread", "refused", "arrived"]) test("late rotation with " + evidence, async () => {
  const w = lateRotation();
  try {
    w.refused = evidence === "refused"; await w.look();
    expect(w.calls).toHaveLength(1);
    w.refused = w.fail = false;
    if (evidence === "queue") w.queued = w.calls[0]!.messageId;
    if (evidence === "timeline") w.seen = w.calls[0]!.messageId;
    if (evidence === "arrived") w.a.provider = "claude-b";
    w.unread = evidence === "unread";
    w.now += 61_000; await w.look();
    expect(w.calls).toHaveLength(evidence === "refused" ? 2 : 1);
    if (evidence === "refused") expect(w.calls[1]!.messageId).not.toBe(w.calls[0]!.messageId);
    else {
      // An observed arrival still counts when the agent is later put back on the old profile.
      if (evidence === "arrived") w.a.provider = "claude";
      w.queued = w.seen = ""; w.now += 16 * 60_000; await w.look();
      expect(w.calls).toHaveLength(1);
    }
  } finally { w.close(); }
});

test("late rotation still waits after withdrawing a resend", async () => {
  const w = lateRotation();
  try {
    await w.look(); w.now += 61_000; w.fail = false; await w.look();
    w.queued = w.calls[1]!.messageId; w.held = true; w.a.status = "error"; w.to = "claude-c";
    w.now += 60_000; await w.look();
    expect(w.queued).toBe("");
    expect(w.calls).toHaveLength(2);
    w.now += 14 * 60_000; await w.look();
    expect(w.calls.map(x => x.provider)).toEqual(["claude-b", "claude-b", "claude-c"]);
  } finally { w.close(); }
});

test("late rotation can be replayed by the watch using only the original settings and handoff", async () => {
  const w = lateRotation();
  try {
    await w.look();
    w.fail = false; w.now += 61_000; w.a.status = "idle";
    const memory = accountMemory(() => w.now, memoryFile(w.file));
    const port = { ...w.daemon, agents: async () => [w.a] };
    await memory.move("Codex watch", "home", port, w.a, "claude-b", async (_, dispatch) => {
      await dispatch({ model: "another", mode: null, thinking: null, text: "a different handoff" });
    }, true);
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]).toEqual(w.calls[0]);
  } finally { w.close(); }
});

test("late rotation cannot replay a legacy ask whose settings were never saved", async () => {
  const w = lateRotation();
  try {
    await w.look();
    const old = JSON.parse(readFileSync(w.file, "utf8"));
    delete old.sent[0][1].pending;
    writeFileSync(w.file, JSON.stringify(old));
    w.fail = false; w.now += 61_000; await w.look();
    expect(w.calls).toHaveLength(1);
    w.now += 15 * 60_000; await w.look();
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]!.messageId).not.toBe(w.calls[0]!.messageId);
  } finally { w.close(); }
});

test("late rotation bounds a long chat by the first ask on the host clock", async () => {
  const w = lateRotation();
  try {
    w.long = true;
    w.a.updatedAt = at(10);
    await w.look();
    w.a.updatedAt = at(12); // A subsequent change must not move the original floor forward.
    w.now += 60_000; await w.look();
    expect(w.pages).toBe(2); // 9.5 h then 8.5 h, past the host timestamp minus the one-hour allowance.
    w.now += 60_000; await w.look();
    expect(w.pages).toBe(4);
    expect(w.calls).toHaveLength(3);
    w.now += 6 * 3_600_000; // The ask expires, but the saved dispatch can still be replayed.
    await w.look();
    expect(w.calls[3]).toEqual(w.calls[0]);
    expect(w.pages).toBe(6);
  } finally { w.close(); }
});

for (const missing of ["", "invalid"]) test("late rotation bounds a full scan across restarts with seen " + JSON.stringify(missing), async () => {
  const w = lateRotation();
  try {
    w.a.updatedAt = missing; w.long = true;
    await w.look();
    w.now += 60_000; await w.look();
    expect(w.pages).toBe(60);
    w.now += 600_000 - 1; await w.look();
    expect([w.pages, w.calls.length]).toEqual([60, 2]);
    w.now++; await w.look();
    expect([w.pages, w.calls.length]).toEqual([120, 3]);
  } finally { w.close(); }
});

for (const queued of [false, true]) test("late rotation bounds unread history at six hours from the last send, queued=" + queued, async () => {
  const w = lateRotation();
  try {
    w.a.updatedAt = at(0);
    await w.look();
    w.now += 60_000; await w.look();
    expect(w.calls).toHaveLength(2);
    const original = w.calls[0]!.messageId;
    w.unread = true; w.fail = false;
    w.now += 6 * 3_600_000 - 1; await w.look();
    expect(w.calls).toHaveLength(2);
    if (queued) w.queued = original;
    w.now++; await w.look();
    expect(w.calls).toHaveLength(queued ? 2 : 3);
    if (!queued) expect(w.calls[2]!.messageId).not.toBe(original);
  } finally { w.close(); }
});

test("a Codex doer answer after an early weekly reset frees the fallback before the five-hour guess", async () => {
  const failed = Date.parse("2026-12-28T22:40:00Z"), now = Date.parse("2026-12-28T23:40:00Z");
  const iso = (time: number) => new Date(time).toISOString(), until = Date.parse("2026-12-29T03:40:00Z");
  const answer = { ...lead("doer", "codex", "idle"), labels: { role: "doer" }, lastUserMessageAt: iso(now - 10000), updatedAt: iso(now) };
  const error = { ...lead("hit", "codex", "error"), labels: {}, lastUserMessageAt: iso(failed - 10000), updatedAt: iso(failed), lastError: "You've hit your usage limit" };
  let replied = false;
  const moved: string[] = [];
  const port = { agents: async () => [error, answer, { ...lead("lead", "claude", "running"), mode: "auto" }],
    usage: async () => [used("claude", [99, iso(now + 3600000)]), used("codex", [0, iso(now + 7 * 86400000)])],
    providerModes: async () => ({ codex: ["auto-review"] }),
    timeline: async (id: string) => ({ whole: true, entries: id === "hit" ? [{ type: "assistant_message", at: iso(failed), error: true, said: error.lastError }]
      : id === "doer" && replied ? [{ type: "user_message", at: iso(now - 10001), proof: "prompt" }, { type: "assistant_message", at: iso(now - 5000), proof: "reply" }] : [] }),
    switchProvider: async (id: string, to: { provider: string }) => { moved.push(id + " to " + to.provider); },
  } as unknown as PaseoPort;
  const memory = accountMemory(() => now, { read: () => ({ version: 1, outs: [["home", [["codex", { at: failed, until }]]]] }), write: () => {} });
  const k = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude"], switchAt: 95, fallback: ["codex"] } }, memory,
    ports: async () => ({ ports: [{ name: "home", id: "home", port }], close: async () => {} }), now: () => now, everyMs: 0 });
  try {
    await k.look();
    expect(moved).toEqual([]);
    replied = true;
    await k.look();
    expect(moved).toEqual(["lead to codex"]);
    expect(memory.limits("home", [], ["codex"])).toEqual([]);
  } finally { k.close(); }
});
