// Idle compaction (server/compact.ts, src/mission/compact.ts): an idle Claude agent with a big context gets "/compact"
// once in each idle gap, 45..56 minutes after its last model call, from Mission's daemon and each linked host.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { capsule, createScope, operation } from "@tinkered/core";

import { compactOf } from "../server/core/config.ts";
import { type CompactPort, keepCompacts } from "../server/compact.ts";
import { planCompacts } from "../src/mission/compact.ts";
import { cfg } from "../src/mission/deps.ts";
import type { Config, PortAgent } from "../src/mission/types.ts";

const plan = operation({
  label: "test.compact.plan",
  depends: { planCompacts },
  run: ({ planCompacts }, { input }: { input: { agents: PortAgent[]; bases: Record<string, string>; now: number; handled: Record<string, string> } }) => planCompacts.run({ input }),
});
const probe = capsule({ label: "probe", config: { cfg }, exports: { plan } });

const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {} };
const on: Config = { ...base, compact: { fromMin: 45, toMin: 56, minTokens: 100_000 } };
const NOW = Date.parse("2026-12-21T09:00:00Z");
const ago = (min: number): string => new Date(NOW - min * 60_000).toISOString();

const agent = (id: string, o: Partial<PortAgent> = {}): PortAgent => ({ id, title: null, status: "idle", labels: {}, metadata: {}, workspaceId: "w", cwd: "/w",
  createdAt: ago(600), background: false, provider: "claude/claude-opus-5-5", updatedAt: ago(50), contextTokens: 200_000, busy: false, ...o });

async function planned(c: Config, agents: PortAgent[], bases: Record<string, string> = {}, handled: Record<string, string> = {}, now = NOW): Promise<string[]> {
  const p = probe({ cfg: c });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), p] }).ready;
  try { return live.run(p.plan, { input: { agents, bases, now, handled } }).map((d) => d.id); } finally { await live.close(); }
}

test("no compact in the config: nothing is due", async () => {
  expect(await planned(base, [agent("a1")])).toEqual([]);
});

test("the due window: from fromMin (inside) to toMin (outside) after the last model call", async () => {
  const agents = [agent("early", { updatedAt: ago(44.9) }), agent("from", { updatedAt: ago(45) }), agent("mid", { updatedAt: ago(50) }),
    agent("last", { updatedAt: ago(55.9) }), agent("to", { updatedAt: ago(56) }), agent("late", { updatedAt: ago(120) }), agent("nodate", { updatedAt: undefined })];
  expect(await planned(on, agents)).toEqual(["from", "mid", "last"]);
});

test("the context must be minTokens or more; no usage said: not due", async () => {
  expect(await planned(on, [agent("small", { contextTokens: 99_999 }), agent("edge", { contextTokens: 100_000 }), agent("none", { contextTokens: undefined })])).toEqual(["edge"]);
});

test("only an idle agent with nothing running, queued or waiting on a permission", async () => {
  expect(await planned(on, [agent("run", { status: "running" }), agent("err", { status: "error" }), agent("busy", { busy: true }), agent("idle")])).toEqual(["idle"]);
});

test("Claude only: claude, a model after it, or a profile whose config extends claude; codex is skipped", async () => {
  const agents = [agent("plain", { provider: "claude" }), agent("profile", { provider: "claude-longterm/claude-opus-5-5" }), agent("codex", { provider: "codex/gpt-5.5" }),
    agent("other", { provider: "my-codex" }), agent("none", { provider: undefined })];
  expect(await planned(on, agents, { "claude-longterm": "claude", "my-codex": "codex" })).toEqual(["plain", "profile"]);
  // with no bases from the daemon, a profile does not count
  expect(await planned(on, agents)).toEqual(["plain"]);
});

test("a hub queue worker is skipped", async () => {
  expect(await planned(on, [agent("w", { labels: { role: "hub-queue-worker" } }), agent("lead", { labels: { role: "lead" } })])).toEqual(["lead"]);
});

test("once in each idle gap: the call handled is not due again; a new call is", async () => {
  expect(await planned(on, [agent("a1")], {}, { a1: ago(50) })).toEqual([]);
  expect(await planned(on, [agent("a1", { updatedAt: ago(46) })], {}, { a1: ago(50) })).toEqual(["a1"]);
});

test("the config word: an object turns it on with defaults; a bad window falls back; anything else is off", () => {
  expect(compactOf({})).toEqual({ compact: { fromMin: 45, toMin: 56, minTokens: 100_000 } });
  expect(compactOf({ fromMin: 40, toMin: 50, minTokens: 200_000 })).toEqual({ compact: { fromMin: 40, toMin: 50, minTokens: 200_000 } });
  expect(compactOf({ fromMin: 60, toMin: 50, minTokens: "x" })).toEqual({ compact: { fromMin: 45, toMin: 56, minTokens: 100_000 } });
  expect(compactOf(undefined)).toEqual({});
  expect(compactOf(true)).toEqual({});
  expect(compactOf([])).toEqual({});
});

/** A fake daemon: its agents, its providers' bases, and the sends it got. */
const fakePort = (agents: () => PortAgent[], bases: Record<string, string> = {}, fail = ""): CompactPort & { sent: string[] } => {
  const sent: string[] = [];
  return {
    sent,
    agents: async () => agents(),
    providerBases: async () => bases,
    send: async (id, text, how) => {
      if (fail) throw new Error(fail);
      sent.push(`${id} ${text} steer=${how.steer} from=${how.from}`);
      return {};
    },
  };
};

test("the keeper sends a raw, queued /compact once per gap, on each host, and says so", async () => {
  let clock = NOW;
  let home = [agent("aaaaaaa-1"), agent("bbbbbbb-2", { provider: "codex" })];
  const homePort = fakePort(() => home);
  const far = fakePort(() => [agent("ccccccc-3", { provider: "claude-longterm", updatedAt: ago(47), contextTokens: 150_400 })], { "claude-longterm": "claude" });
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
    "compact: sent to agent aaaaaaa on home (context 200k tokens, idle 50 min)",
    "compact: box: its route did not open: no",
    "compact: sent to agent ccccccc on far (context 150k tokens, idle 47 min)",
  ]);
  // a minute later, the same gap: nothing again
  clock += 60_000;
  expect(await k.look()).toEqual([]);
  expect(homePort.sent.length).toBe(1);
  // the agent worked again and went idle: a new gap, a new /compact
  home = [agent("aaaaaaa-1", { updatedAt: new Date(clock - 46 * 60_000).toISOString() })];
  expect((await k.look()).map((s) => s.id)).toEqual(["aaaaaaa-1"]);
  expect(closes).toBe(3);
  k.close();
});

test("the keeper with no compact does nothing; a send that fails is said and tried at the next look", async () => {
  let opened = 0;
  const none = keepCompacts({ cfg: base, ports: async () => { opened++; throw new Error("no"); }, everyMs: 0 });
  expect(await none.look()).toEqual([]);
  expect(opened).toBe(0);
  const said: string[] = [];
  const port = fakePort(() => [agent("aaaaaaa-1")], {}, "Failed to send message: gone");
  const k = keepCompacts({ cfg: on, ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }), say: (l) => said.push(l), now: () => NOW, everyMs: 0 });
  await k.look(); await k.look();
  expect(said).toEqual([
    "compact: not sent to agent aaaaaaa on home (context 200k tokens, idle 50 min): Failed to send message: gone",
    "compact: not sent to agent aaaaaaa on home (context 200k tokens, idle 50 min): Failed to send message: gone",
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
