// The strategy of the account rotation ("rotationStrategy" in the config, shared/rotation-strategy.ts): one word for the
// leads, their doers (test/doer-heal.test.ts) and the Project chat. With none, or a field it does not know, all is as before.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { accountMemory } from "../../server/account-memory.ts";
import { keepKnown as keepAccounts } from "../known-kinds.ts";
import { type RotationStrategy, rotationStrategyOf, STRATEGY } from "../../shared/rotation-strategy.ts";
import { pickAccount } from "../../src/mission/accounts.ts";
import { cfg } from "../../src/mission/deps.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../../src/mission/types.ts";

const NOW = Date.parse("2026-12-24T09:00:00Z");
const pick = operation({ label: "test.pick", depends: { pickAccount }, run: ({ pickAccount }, { input }: { input: { lead: string; usage: PortUsage[]; now: number; bases?: Record<string, string>; have?: string[]; keep?: true } }) => pickAccount.run({ input }) });
const probe = capsule({ label: "strategy-probe", config: { cfg }, exports: { pick } });
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/opus", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const BASES = { work: "claude", spare: "claude", gpt: "codex", "gpt-2": "codex" };
const use = (o: Record<string, number>): PortUsage[] => Object.entries(o).map(([id, usedPct]) => ({ id, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] }));
const rotation = { accounts: ["claude", "work", "gpt"], switchAt: 95, fallback: ["gpt-2", "spare"] };

/** bases null: they did not read */
async function picked(fallback: RotationStrategy["fallback"], lead: string, usage: PortUsage[], bases: Record<string, string> | null = BASES) {
  const p = probe({ cfg: { ...base, rotation, ...(fallback ? { rotationStrategy: { fallback } } : {}) } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.pick, { input: { lead, usage, now: NOW, ...(bases ? { bases } : {}) } });
  await live.close();
  return out;
}

test("the same kind first: its account with the most room, then its own in the fallback, then the list as configured", async () => {
  const rooms = use({ claude: 99, work: 60, gpt: 5, "gpt-2": 5, spare: 5 });
  expect(await picked("same-family-first", "claude/opus", rooms)).toEqual({ provider: "work/opus", why: "" });
  expect(await picked("same-family-first", "gpt/astra", rooms)).toEqual({ provider: "gpt/astra", why: "" });
  const full = use({ claude: 99, work: 99, gpt: 5, "gpt-2": 5, spare: 5 });
  expect(await picked("same-family-first", "claude/opus", full)).toEqual({ provider: "spare", why: "", fallback: true });
  const none = use({ claude: 99, work: 99, gpt: 5, "gpt-2": 5, spare: 99 });
  expect(await picked("same-family-first", "claude/opus", none)).toEqual(await picked(undefined, "claude/opus", none));
  expect((await picked("same-family-first", "claude/opus", none)).provider).toStartWith("gpt");
});

test("only the same kind: it waits when that kind is out, and when its kind is not known", async () => {
  const none = use({ claude: 99, work: 99, gpt: 5, "gpt-2": 5, spare: 99 });
  expect(await picked("same-family-only", "claude/opus", none)).toEqual({ provider: "claude/opus", why: "no Claude account has room, and the config allows no other kind: the lead waits" });
  expect((await picked("same-family-only", "kimi/x", none)).why).toContain("the kind of account kimi is not known");
  expect(await picked("same-family-only", "claude/opus", use({ claude: 99, work: 10 }))).toEqual({ provider: "work/opus", why: "" });
});

test("a model stays with its kind: an account of the other kind takes the lead on its own model", async () => {
  const usage = use({ claude: 99, work: 99, gpt: 5, "gpt-2": 99, spare: 99 });
  for (const strategy of [undefined, "configured", "same-family-first"] as const)
    expect([strategy, await picked(strategy, "claude/opus", usage)]).toEqual([strategy, { provider: "gpt", why: "", other: true }]);
  expect(await picked(undefined, "gpt/astra", use({ claude: 5, work: 60, gpt: 99 }))).toEqual({ provider: "claude", why: "", other: true });
  // a lead's words with no model: its mode and thinking are still its kind's
  expect(await picked(undefined, "gpt", use({ claude: 5, work: 60, gpt: 99 }))).toEqual({ provider: "claude", why: "", other: true });
  // every account out, the other kind back first: the same rule
  const out = await picked(undefined, "gpt/astra", use({ claude: 99, work: 99, gpt: 99, "gpt-2": 99, spare: 99 }));
  expect([out.provider, "other" in out]).toEqual(["claude", true]);
});

test("no strategy and configured pick alike; with bases that do not read, only an account plainly of its kind takes the lead's model", async () => {
  for (const usage of [use({ claude: 99, work: 5, gpt: 60 }), use({ claude: 99, work: 99, gpt: 99, "gpt-2": 5 }), use({ claude: 99, work: 99, gpt: 99, "gpt-2": 99, spare: 99 })]) {
    expect(await picked("configured", "claude/opus", usage)).toEqual(await picked(undefined, "claude/opus", usage));
    const blind = await picked(undefined, "claude/opus", usage, null);
    expect(await picked("configured", "claude/opus", usage, null)).toEqual(blind);
    // work is a Claude account the daemon cannot say: it takes no model. A fallback starts on its own
    expect([blind.provider, blind.fallback === true || blind.provider === "claude/opus"]).toEqual([blind.provider, true]);
  }
});

test("bases that do not read, with a strategy of the same kind: no lead starts on another account than one plainly of its kind", async () => {
  for (const fallback of ["same-family-first", "same-family-only"] as const) for (const lead of ["claude/opus", "work/opus"]) {
    const got = await picked(fallback, lead, use({ claude: 99, work: 99, gpt: 5, "gpt-2": 5, spare: 5 }), null);
    expect([fallback, lead, got]).toEqual([fallback, lead, { provider: lead, why: `what the accounts are built on does not read, so none of the same kind as ${lead.split("/")[0]} is known: the lead stays on it` }]);
  }
  expect(await picked("same-family-first", "claude/opus", use({ claude: 50, work: 5, gpt: 5 }), null)).toEqual({ provider: "claude/opus", why: "" });
});

test("the config word: known values are kept, another one is named and keeps what was before", () => {
  expect(rotationStrategyOf(undefined)).toEqual({});
  expect(rotationStrategyOf([])).toEqual({});
  expect(rotationStrategyOf({})).toEqual({});
  expect(rotationStrategyOf({ fallback: "same-family-first", recover: "stay" })).toEqual({ rotationStrategy: { fallback: "same-family-first", recover: "stay" } });
  expect(rotationStrategyOf({ fallback: "ask", running: "after-turn", recover: "return-after-turn" })).toEqual({ rotationStrategy: { running: "after-turn", unknown: ["fallback", "recover"] } });
  expect(STRATEGY.recover).toEqual(["stay"]);
});

/** A daemon with one lead, or the Project chat (the lead of <project>/reporter), on an account that is out. */
function daemon(strategy: unknown, mission: string) {
  const said: string[] = [], went: string[] = [], waits: Record<string, number | "unknown">[] = [];
  const a = { id: "lead", title: null, createdAt: "", updatedAt: "", status: "error", busy: false, lastError: "", workspaceId: "w", cwd: "/x", background: false, labels: { role: "lead", project: "p", mission }, metadata: {}, provider: "claude", model: "opus", mode: "auto" } as unknown as PortAgent;
  const usage = { claude: 99, work: 60, gpt: 5 };
  const port = { agents: async () => [structuredClone(a)], usage: async () => use(usage), providers: async () => ["claude", "work", "gpt"], providerBases: async () => BASES, providerModes: async () => ({ claude: ["auto"], work: ["auto"], gpt: ["auto", "auto-review"] }),
    switchProvider: async (_id: string, to: { provider: string }) => { went.push(to.provider); } } as unknown as PaseoPort;
  const keeper = keepAccounts({ cfg: { ...base, rotation: { accounts: ["claude", "work", "gpt"], switchAt: 95 }, ...rotationStrategyOf(strategy) }, memory: accountMemory(() => NOW), now: () => NOW, everyMs: 0,
    say: (l) => { said.push(l); }, waits: (w) => { waits.push(w); }, ports: async () => ({ ports: [{ name: "home", id: "home", port }], close: async () => {} }) });
  return { keeper, said, went, waits, usage, port, a };
}

test("a lead and the Project chat follow the strategy; with none they go where the most room is", async () => {
  for (const mission of ["m", "reporter"]) {
    for (const [strategy, to] of [[undefined, "gpt"], [{ fallback: "ask" }, "gpt"], [{ fallback: "same-family-first" }, "work"], [{ fallback: "same-family-only" }, "work"]] as const) {
      const d = daemon(strategy, mission);
      await d.keeper.look(); await d.keeper.look();
      expect([mission, strategy, d.went]).toEqual([mission, strategy, [to]]);
      expect(d.said.filter((l) => l.includes("rotationStrategy: fallback not known here"))).toHaveLength(strategy?.fallback === "ask" ? 1 : 0);
    }
  }
});

test("bases that do not read: a lead on a strategy of the same kind does not move, said once until they read; nor does one with no strategy", async () => {
  const lost = { "a read that fails": async () => { throw new Error("no answer"); }, "no such read": undefined };
  for (const [how, read] of Object.entries(lost)) for (const fallback of ["same-family-first", "same-family-only", "configured", undefined] as const) {
    const d = daemon(fallback && { fallback }, "m"), word = () => d.said.filter((l) => l.includes("what its accounts are built on does not read")).length;
    d.a.provider = "work";
    Object.assign(d.usage, { claude: 60, work: 99 });
    const good = d.port.providerBases, same = fallback?.startsWith("same") ?? false;
    d.port.providerBases = read;
    await d.keeper.look(); await d.keeper.look();
    expect([how, fallback, d.went, word()]).toEqual([how, fallback, [], same ? 1 : 0]);
    expect(d.said.filter((l) => l.includes("the kind of account work is not known: no move to gpt"))).toHaveLength(same ? 0 : 1);
    d.port.providerBases = good;
    await d.keeper.look();
    expect([how, fallback, d.went]).toEqual([how, fallback, [same ? "claude" : "gpt"]]);
    if (!same) continue;
    d.port.providerBases = read;
    await d.keeper.look();
    expect(word()).toBe(2);
  }
});

test("a lead that may only go to its own kind is shown as waiting while another kind has room", async () => {
  const d = daemon({ fallback: "same-family-only" }, "m");
  d.usage.work = 99;
  await d.keeper.look();
  expect(d.went).toEqual([]);
  expect(d.waits.at(-1)).toEqual({ "p/m": "unknown" });
});

async function asked(input: { lead: string; usage: PortUsage[]; bases?: Record<string, string>; have?: string[]; keep?: true }) {
  const p = probe({ cfg: { ...base, rotation } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.pick, { input: { ...input, now: NOW } });
  await live.close();
  return out;
}

test("no account that takes the lead's model and none of its own: the lead stays as it is, and the words say which were passed over", async () => {
  const out = await asked({ lead: "claude/opus", usage: use({ work: 5, gpt: 5 }), have: ["work", "gpt"] });
  // the gate refuses that start: the daemon does not list claude (test/tinker/start-gate.test.ts)
  expect(out).toEqual({ provider: "claude/opus", why: "not taken for claude/opus, as not known to be of its kind: work, gpt" });
  // the same host with kinds that read: the account of its kind takes it
  expect(await asked({ lead: "claude/opus", usage: use({ work: 5, gpt: 5 }), bases: BASES, have: ["work", "gpt"] })).toEqual({ provider: "work/opus", why: "" });
});

test("a named model changes to no other kind: a fallback of its own kind, else it waits", async () => {
  const usage = (spare: number) => use({ claude: 99, work: 99, gpt: 5, "gpt-2": 5, spare });
  expect(await asked({ lead: "claude/opus", usage: usage(5), bases: BASES, keep: true })).toEqual({ provider: "spare", why: "not taken for claude/opus, as not known to be of its kind: gpt, gpt-2", fallback: true });
  const waits = await asked({ lead: "claude/opus", usage: usage(99), bases: BASES, keep: true });
  expect(waits.provider.endsWith("/opus") && ["claude/opus", "work/opus"].includes(waits.provider)).toBe(true);
  expect(waits.why).toContain("not taken for claude/opus, as not known to be of its kind: gpt");
});

test("only the same kind, and the lead's login is not on the host: the lead stays as it is", async () => {
  const p = probe({ cfg: { ...base, rotation, rotationStrategy: { fallback: "same-family-only" } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.pick, { input: { lead: "claude/opus", usage: use({ gpt: 5 }), now: NOW, bases: BASES, have: ["gpt"] } });
  await live.close();
  expect(out).toEqual({ provider: "claude/opus", why: "no Claude account has room, and the config allows no other kind: the lead waits" });
});

test("a fallback whose kind does not read waits behind one that does", async () => {
  const p = probe({ cfg: { ...base, rotation: { accounts: ["claude"], switchAt: 95, fallback: ["lost", "codex"] } } });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  const out = await live.run(p.pick, { input: { lead: "claude/opus", usage: use({ claude: 99, lost: 5, codex: 5 }), now: NOW, bases: {} } });
  await live.close();
  expect([out.provider, out.fallback]).toEqual(["codex", true]);
});
