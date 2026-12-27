// The probe (server/probe.ts): each account's usage read says if it can be used; an account with no read waits on a
// heartbeat; the rotation keeper hands each host's probes on, and a read that failed hands none.
import { expect, test } from "bun:test";

import { hostRead, NO_READ, probeBook, probesOf, probesRead, shownProbes, withBeats, withRead } from "../server/probe.ts";
import { PROBE_OUT_MS } from "../server/rotation.ts";
import { keepKnown as keepAccounts } from "./known-kinds.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

const AT = Date.parse("2026-12-21T06:00:00Z");
const usage = (id: string, status = "available", error = ""): PortUsage => ({ id, status, error, windows: status === "available" ? [{ id: "five_hour", usedPct: 10, resetsAt: "" }] : [] });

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

test("an account with no read that no heartbeat asks says that nothing checks it, and takes no old heartbeat's word away", async () => {
  expect(probesOf("box", [], ["claude-t", "codex"], null, AT, (id) => id !== "codex").map((p) => [p.id, p.by, p.ok, p.why])).toEqual([
    ["claude-t", "heartbeat", null, NO_READ], ["codex", "heartbeat", null, "no usage read, and no cheap model for its kind: nothing checks it"]]);
  const old = { id: "codex", host: "box", by: "heartbeat" as const, ok: true, why: "", at: AT - 5 }, book = probeBook({ box: { read: null, beats: [old] } }, () => [], () => {});
  book.put("box", probesOf("box", [], ["codex"], null, AT, () => false), true);
  expect(book.shown("box")).toEqual([old]);
  const got: string[][] = [], bases: { of: Record<string, string> | null } = { of: { "claude-t": "claude", gpt: "codex", odd: "kimi" } };
  const cfg: Config = { ...base, rotation: { accounts: ["claude-t"], switchAt: 95, fallback: ["codex", "gpt", "odd"] }, probe: { beatMs: 1, dir: "/tmp", cheap: { kimi: { model: "k", thinking: "" } } } };
  const port = { ...portOf(async () => []), providerBases: async () => { if (!bases.of) throw new Error("no answer"); return bases.of; } } as PaseoPort;
  const k = keepAccounts({ cfg, now: () => AT, everyMs: 0, probes: (_h, list) => got.push(list.map((p) => p.id + (p.why === NO_READ ? " waits" : " unchecked"))), ports: async () => ({ ports: [{ name: "home", port }], close: async () => {} }) });
  await k.look();
  // what a profile is built on does not read: it is not said that nothing checks it
  bases.of = null;
  await k.look();
  k.close();
  expect(got).toEqual([["claude-t waits", "codex unchecked", "gpt unchecked", "odd waits"], ["claude-t waits", "codex waits", "gpt waits", "odd waits"]]);
});

test("an available reading with no used percentage of now is no reading: the account waits on its heartbeat, and keeps its last word", () => {
  const odd = (id: string, ...windows: PortUsage["windows"]): PortUsage => ({ ...usage(id), windows }), w = (usedPct: number | null, resetsAt = ""): PortUsage["windows"][number] => ({ id: "five_hour", usedPct, resetsAt });
  const read = [odd("claude"), odd("claude-n", w(null)), odd("claude-o", w(40, "2026-12-21T05:59:00Z")), usage("claude-t"), odd("elsewhere")], ids = ["claude", "claude-n", "claude-o", "claude-t"];
  const got = probesOf("home", read, ids, null, AT);
  expect(got.map((p) => [p.id, p.by, p.ok, p.why])).toEqual([["claude-t", "usage", true, ""], ["elsewhere", "usage", true, ""], ["claude", "heartbeat", null, NO_READ], ["claude-n", "heartbeat", null, NO_READ], ["claude-o", "heartbeat", null, NO_READ]]);
  const beat = { id: "claude", host: "home", by: "heartbeat" as const, ok: false, why: "expired", at: AT - 5 };
  const book = probeBook({}, () => [], () => {});
  book.put("home", probesOf("home", [], ids, null, AT - 10), true); book.put("home", [beat], false); book.put("home", got, true);
  expect([book.shown("home").find((p) => p.id === "claude"), book.outs("home")]).toEqual([beat, [{ id: "claude", at: AT - 5, why: "expired" }]]);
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

test("shown: the usage read's word on each account; a wait takes the heartbeat's word; a left-out account is not shown", () => {
  const read = { id: "claude", host: "h", by: "usage" as const, ok: false, why: "signed out", at: AT };
  const wait = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: null, why: NO_READ, at: AT };
  const beat = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: true, why: "", at: AT - 60 };
  const gone = { id: "old", host: "h", by: "heartbeat" as const, ok: true, why: "", at: AT };
  const claudeBeat = { id: "claude", host: "h", by: "heartbeat" as const, ok: true, why: "", at: AT + 5 };
  // a turn before the wait still counts: the wait only says no usage is read
  expect(shownProbes({ read: [read, wait], beats: [beat, gone, claudeBeat] })).toEqual([read, beat]);
  expect(shownProbes({ read: [read, wait], beats: [] })).toEqual([read, wait]);
  // before the host's first read: the heartbeats alone
  expect(shownProbes({ read: null, beats: [beat] })).toEqual([beat]);
});

test("heartbeats keep each account's newest turn; an older one (a restart) changes nothing", () => {
  const a = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: false, why: "expired", at: AT };
  const older = { ...a, ok: true, why: "", at: AT - 10 };
  const newer = { ...a, ok: true, why: "", at: AT + 10 };
  const b = { ...a, id: "claude-u" };
  expect(withBeats({ read: null, beats: [a] }, [older, b])).toEqual({ read: null, beats: [a, b] });
  expect(withBeats({ read: [], beats: [a] }, [newer]).beats).toEqual([newer]);
});

test("a host the file kept reads back; one that does not read starts empty", () => {
  const ok = { id: "a", host: "h", by: "usage" as const, ok: true, why: "", at: 1 };
  expect(hostRead({ read: [ok], beats: [ok, { bad: 1 }], shown: [] })).toEqual({ read: [ok], beats: [ok] });
  expect(hostRead({ beats: "x" })).toEqual({ read: null, beats: [] });
  // a host as P1 kept it: its one list was its read
  expect(hostRead([ok])).toEqual({ read: [ok], beats: [] });
});

test("a kept probe that does not read is left out", () => {
  const ok = { id: "a", host: "h", by: "usage" as const, ok: true, why: "", at: 1 };
  expect(probesRead([ok, { ...ok, by: "x" }, { ...ok, ok: "yes" }, null, { ...ok, at: "1" }, { ...ok, ok: null }])).toEqual([ok, { ...ok, ok: null }]);
  expect(probesRead({})).toEqual([]);
});


test("a usage read keeps only the heartbeats of accounts it says wait", () => {
  const wait = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: null, why: NO_READ, at: AT };
  const read = { id: "claude-u", host: "h", by: "usage" as const, ok: true, why: "", at: AT };
  const bt = { id: "claude-t", host: "h", by: "heartbeat" as const, ok: true, why: "", at: AT - 5 };
  const bu = { ...bt, id: "claude-u" };
  expect(withRead({ read: null, beats: [bt, bu] }, [read, wait])).toEqual({ read: [read, wait], beats: [bt] });
});

test("an account a heartbeat found out is out for rolling: its lead moves to one with room", async () => {
  const switched: string[] = [];
  const lead2 = { ...lead, status: "error", provider: "claude-t" };
  const k = keepAccounts({
    cfg: base, now: () => AT, everyMs: 0,
    outs: (host) => (host === "home" ? [{ id: "claude-t", at: AT - 60_000, why: "Token expired" }, { id: "not-in-rotation", at: AT, why: "x" }] : []),
    ports: async () => ({ ports: [{ name: "home", id: "home", port: portOf(async () => [usage("claude")], [lead2], switched) }], close: async () => {} }),
  });
  const moves = await k.look();
  k.close();
  expect(switched).toEqual(["aaaaaaa-1 claude"]);
  // the lead is told why: the heartbeat's words, not a usage limit
  expect(JSON.stringify(moves)).toContain("heartbeat failed: Token expired");
  expect(JSON.stringify(moves)).not.toContain("usage limit");
});

test("a heartbeat that failed longer ago than PROBE_OUT_MS no longer puts its account out", async () => {
  const switched: string[] = [];
  const lead2 = { ...lead, status: "error", provider: "claude-t" };
  const k = keepAccounts({
    cfg: base, now: () => AT, everyMs: 0,
    outs: () => [{ id: "claude-t", at: AT - PROBE_OUT_MS - 1, why: "Token expired" }],
    ports: async () => ({ ports: [{ name: "home", id: "home", port: portOf(async () => [usage("claude")], [lead2], switched) }], close: async () => {} }),
  });
  await k.look();
  k.close();
  expect(switched).toEqual([]);
});
