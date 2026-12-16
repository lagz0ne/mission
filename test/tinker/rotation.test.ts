// The account a new lead runs on (src/mission/accounts.ts): the one with the most room; out ones are skipped until their
// window resets; no rotation in the config: the lead as before.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { pickAccount, planMoves } from "../../src/mission/accounts.ts";
import { cfg } from "../../src/mission/deps.ts";
import { keepAccounts } from "../../server/rotation.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../../src/mission/types.ts";

const pick = operation({
  label: "test.pick",
  depends: { pickAccount },
  run: ({ pickAccount }, { input }: { input: { lead: string; usage: PortUsage[] | null; now: number } }) => pickAccount.run({ input }),
});
const moves = operation({
  label: "test.moves",
  depends: { planMoves },
  run: ({ planMoves }, { input }: { input: { leads: PortAgent[]; usage: PortUsage[] | null; now: number } }) => planMoves.run({ input }),
});
const probe = capsule({ label: "probe", config: { cfg }, exports: { pick, moves } });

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
