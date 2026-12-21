// The probe (server/probe.ts): each account's usage read says if it can be used; an account with no read waits on a
// heartbeat; the rotation keeper hands each host's probes on, and a read that failed hands none.
import { expect, test } from "bun:test";

import { mergeProbes, NO_READ, probesOf, probesRead } from "../server/probe.ts";
import { keepAccounts } from "../server/rotation.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

const AT = Date.parse("2026-12-21T06:00:00Z");
const usage = (id: string, status = "available", error = ""): PortUsage => ({ id, status, error, windows: [] });

test("a usage read proves an account; another status is not ok, with the daemon's words", () => {
  expect(probesOf("home", [usage("claude"), usage("claude-b", "unavailable", "token expired"), usage("codex", "error")], [], null, AT)).toEqual([
    { id: "claude", host: "home", by: "usage", ok: true, why: "", at: AT },
    { id: "claude-b", host: "home", by: "usage", ok: false, why: "token expired", at: AT },
    { id: "codex", host: "home", by: "usage", ok: false, why: "error", at: AT },
  ]);
});

test("a rotation account with no read waits on a heartbeat, once, and only on a host that has it", () => {
  expect(probesOf("vibea", [usage("claude")], ["claude", "claude-t", "claude-t", "claude-x"], ["claude", "claude-t"], AT)).toEqual([
    { id: "claude", host: "vibea", by: "usage", ok: true, why: "", at: AT },
    { id: "claude-t", host: "vibea", by: "heartbeat", ok: null, why: NO_READ, at: AT },
  ]);
});

test("a usage read that failed says nothing", () => {
  expect(probesOf("home", null, ["claude"], null, AT)).toEqual([]);
});

const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {},
  rotation: { accounts: ["claude", "claude-t"], switchAt: 95 } };
const portOf = (read: () => Promise<PortUsage[]>, agents: PortAgent[] = [], switched: string[] = []): PaseoPort =>
  ({ usage: read, agents: async () => agents, switchProvider: async (id: string, to: { provider: string }) => { switched.push(`${id} ${to.provider}`); } }) as unknown as PaseoPort;
const lead: PortAgent = { id: "aaaaaaa-1", title: null, status: "error", metadata: {}, workspaceId: "w", cwd: "/w", createdAt: "2026-12-16T00:00:00Z",
  background: false, provider: "claude", model: "claude-opus-5-5", mode: "bypassPermissions", thinking: "high", labels: { role: "lead", project: "p", mission: "m" } };

test("the keeper hands each host's probes on by its id; a host whose read failed hands none", async () => {
  const got: [string, string[]][] = [];
  const said: string[] = [];
  const k = keepAccounts({
    cfg: base, now: () => AT, everyMs: 0, say: (l) => said.push(l),
    probes: (host, list) => got.push([host, list.map((p) => `${p.id} ${p.by} ${String(p.ok)}`)]),
    ports: async () => ({ ports: [
      { name: "home", id: "home", port: portOf(async () => [usage("claude", "unavailable", "signed out")]) },
      { name: "vibea", id: "srv-v", port: portOf(async () => { throw new Error("daemon away"); }) },
    ], close: async () => {} }),
  });
  await k.look();
  k.close();
  expect(got).toEqual([["home", ["claude usage false", "claude-t heartbeat null"]]]);
  expect(said).toEqual(["accounts: vibea: daemon away"]);
});

test("probes that are not kept are said, and the rotation goes on", async () => {
  const said: string[] = [];
  const switched: string[] = [];
  const k = keepAccounts({
    cfg: base, now: () => AT, everyMs: 0, say: (l) => said.push(l),
    probes: () => { throw new Error("disk full"); },
    ports: async () => ({ ports: [{ name: "home", id: "home", port: portOf(async () => [usage("claude", "unavailable", "signed out")], [lead], switched) }], close: async () => {} }),
  });
  await k.look();
  k.close();
  expect(said[0]).toBe("accounts: home: its probes were not kept: disk full");
  expect(switched).toEqual(["aaaaaaa-1 claude-t"]);
});

test("a usage read names the host's accounts: one it leaves out goes; its wait keeps the heartbeat's word; a heartbeat adds only its own", () => {
  const hb = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: false, why: "expired", at: AT - 1 };
  const gone = { id: "old", host: "h", by: "usage" as const, ok: true, why: "", at: AT - 1 };
  const wait = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: null, why: NO_READ, at: AT };
  const read = { id: "claude", host: "h", by: "usage" as const, ok: true, why: "", at: AT };
  expect(mergeProbes([hb, gone], [read, wait], true)).toEqual([read, hb]);
  expect(mergeProbes([wait], [read, wait], true)).toEqual([read, wait]);
  // a wait keeps its first time across reads, so the heartbeat's turn after it still counts
  expect(mergeProbes([wait], [read, { ...wait, at: AT + 600 }], true)).toEqual([read, wait]);
  const turn = { ...hb, ok: true, why: "", at: AT + 300 };
  expect(mergeProbes(mergeProbes([wait], [read, { ...wait, at: AT + 600 }], true), [turn], false)).toEqual([read, turn]);
  const back = { ...hb, ok: true, why: "", at: AT };
  expect(mergeProbes([read, hb], [back], false)).toEqual([read, back]);
  // an account the last usage read left out is not brought back by a late heartbeat; before any read it counts
  expect(mergeProbes([read], [back], false)).toEqual([read]);
  expect(mergeProbes([], [back], false)).toEqual([back]);
  // a turn older than the read that found no usage (its wait) is old news
  expect(mergeProbes([{ ...wait, at: AT + 10 }], [back], false)).toEqual([{ ...wait, at: AT + 10 }]);
});

test("a kept probe that does not read is left out", () => {
  const ok = { id: "a", host: "h", by: "usage" as const, ok: true, why: "", at: 1 };
  expect(probesRead([ok, { ...ok, by: "x" }, { ...ok, ok: "yes" }, null, { ...ok, at: "1" }, { ...ok, ok: null }])).toEqual([ok, { ...ok, ok: null }]);
  expect(probesRead({})).toEqual([]);
});

test("a heartbeat never writes over a usage read's word", () => {
  const read = { id: "claude-t", host: "h", by: "usage" as const, ok: false, why: "signed out", at: AT };
  const late = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: true, why: "", at: AT - 5 };
  expect(mergeProbes([read], [late], false)).toEqual([read]);
  // a heartbeat newer than the usage read it meets does count
  const newer = { ...late, at: AT + 5 };
  expect(mergeProbes([read], [newer], false)).toEqual([newer]);
  // an older heartbeat (a restart that reads an old turn) does not replace a newer kept one
  const kept = { ...late, ok: false, why: "expired", at: AT };
  expect(mergeProbes([kept], [late], false)).toEqual([kept]);
});
