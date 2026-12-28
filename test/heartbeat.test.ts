import { portOn } from "../server/daemon-port.ts";
// The heartbeat (server/heartbeat.ts): a rotation account with no usage read gets one background chat on its cheapest
// model; each beat reads its last turn (ok, not ok with its error, or no news while it runs) and sends one short prompt
// into the same chat; a day-old chat makes way for a new one.
import { expect, test } from "bun:test";

import { probeOf } from "../server/core/config.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BEAT_PROMPT, CHAT_MS, controllerId, keepHeartbeats } from "../server/heartbeat.ts";
import type { Probe } from "../server/probe.ts";
import type { Config, PaseoPort, PortAgent, PortUsage } from "../src/mission/types.ts";

const AT = Date.parse("2026-12-21T06:00:00Z");
const base: Config = { projects: {}, ledgerDir: "/l", lead: "claude/claude-opus-5-5", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
  checkTimeout: "1", checkTimeoutRun: "1", home: "/h", paseoHome: "/p", claudeHome: "/c", cacheDir: "/k", worktrees: {},
  rotation: { accounts: ["claude", "claude-t"], switchAt: 95, fallback: ["claude-t", "codex-t", "odd"] } };
const chat = (account: string, status: string, lastError = "", createdAt = "2026-12-21T05:00:00Z", more: Partial<PortAgent> = {}): PortAgent => ({ id: "hb-" + account, title: null, status,
  metadata: {}, workspaceId: "w", cwd: more.cwd ?? "/tmp", createdAt, background: true, provider: account, mode: null, thinking: null,
  labels: { role: "heartbeat", account, owner: "me" }, lastUserMessageAt: "2026-12-21T06:00:00Z", ...(lastError ? { lastError } : {}), ...more });

function world(chats: PortAgent[], usage: PortUsage[] = [{ id: "claude", status: "available", error: "", windows: [{ id: "five_hour", usedPct: 10, resetsAt: "" }] }]) {
  const did: string[] = [];
  const port = {
    usage: async () => usage,
    providers: async () => ["claude", "claude-t", "codex-t", "odd"],
    providerBases: async () => ({ "claude-t": "claude", "codex-t": "codex", odd: "gemini" }),
    agents: async () => chats,
    timeline: async (id: string) => ({ whole: true, entries: id.includes("cancel") ? [{ type: "user_message", at: "2026-12-21T06:00:00Z" }] : [{ type: "assistant_message", at: "2026-12-21T06:00:01Z" }] }),
    heartbeat: async (h: { account: string; model: string; thinking: string; dir: string; prompt: string }) => { did.push(`start ${h.account} ${h.model} ${h.thinking || "-"} ${h.dir} ${h.prompt === BEAT_PROMPT}`); return "new"; },
    send: async (id: string, text: string) => { did.push(`send ${id} ${text === BEAT_PROMPT}`); return {}; },
    queued: async (id: string) => id.includes("held"),
    archiveAgent: async (id: string) => { did.push(`archive ${id}`); if (id.includes("stuck")) throw new Error("archive refused"); return ""; },
  } as unknown as PaseoPort;
  return { port, did };
}
async function beat(cfg: Config, port: PaseoPort) {
  const got: [string, Probe[]][] = [];
  const said: string[] = [];
  const k = keepHeartbeats({ cfg, owner: "me", now: () => AT, everyMs: 0, say: (l) => said.push(l), probes: (h, l) => got.push([h, l]),
    ports: async () => ({ ports: [{ name: "smith", id: "srv-s", port }, { name: "far", error: "no route" }], close: async () => {} }) });
  await k.beat();
  await k.beat();
  k.close();
  return { got, said };
}
const withCodex: Config = { ...base, probe: { beatMs: 240_000, dir: "/srv/beat", cheap: { codex: { model: "gpt-mini", thinking: "low" } } } };

test("no chat yet: one starts on the cheapest model, in a background folder; no probe until its turn ends", async () => {
  const { port, did } = world([]);
  const { got, said } = await beat(withCodex, port);
  expect(did).toEqual(["start claude-t claude-haiku-5-5 - /srv/beat true", "start codex-t gpt-mini low /srv/beat true",
    "start claude-t claude-haiku-5-5 - /srv/beat true", "start codex-t gpt-mini low /srv/beat true"]);
  expect(got).toEqual([]);
  // a harness with no cheap model is said once; an account with a usage read gets no chat
  expect(said).toEqual(['accounts: odd on smith: no cheap model for gemini in "probe": no heartbeat']);
});

test("an account whose reading has no used percentage is asked too", async () => {
  const { port, did } = world([], [{ id: "claude", status: "available", error: "", windows: [{ id: "five_hour", usedPct: null, resetsAt: "" }] }, { id: "claude-t", status: "available", error: "", windows: [{ id: "five_hour", usedPct: 0, resetsAt: "" }] }]);
  await beat(base, port);
  expect(did.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["start claude", "start claude"]);
});

test("a turn that ran is ok, one that failed is not ok with its error; both beat again in the same chat", async () => {
  const { port, did } = world([chat("claude-t", "idle", "", undefined, { cwd: "/srv/beat" }), chat("codex-t", "error", "Invalid API key", undefined, { cwd: "/srv/beat", thinking: "low" })]);
  const { got } = await beat(withCodex, port);
  // each account's word goes on its own
  expect(got.slice(0, 2).flatMap(([h, l]) => l.map((p) => ({ h, ...p }))).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { h: "srv-s", id: "claude-t", host: "smith", by: "heartbeat", ok: true, why: "", at: AT },
    { h: "srv-s", id: "codex-t", host: "smith", by: "heartbeat", ok: false, why: "Invalid API key", at: AT },
  ]);
  expect(did.slice(0, 2).sort()).toEqual(["send hb-claude-t true", "send hb-codex-t true"]);
});

test("a turn still running is no news and gets no second prompt; a failed one with no words says so", async () => {
  const { port, did } = world([chat("claude-t", "running", "", undefined, { cwd: "/srv/beat" }), chat("codex-t", "error", "", undefined, { cwd: "/srv/beat" })]);
  const { got } = await beat(withCodex, port);
  expect(got[0]).toEqual(["srv-s", [{ id: "codex-t", host: "smith", by: "heartbeat", ok: false, why: "its turn failed", at: AT }]]);
  expect(did.filter((d) => d.includes("claude-t"))).toEqual([]);
});

test("a day-old chat is archived and a new one starts; its last word still counts", async () => {
  const old = new Date(AT - CHAT_MS).toISOString();
  const { port, did } = world([chat("claude-t", "idle", "", old)]);
  const { got } = await beat(base, port);
  expect(did.slice(0, 2)).toEqual(["archive hb-claude-t", "start claude-t claude-haiku-5-5 - /tmp true"]);
  expect(got[0]?.[1].map((p) => p.ok)).toEqual([true]);
});

test("an account whose login was refused beats too while its usage reads, as only a turn shows that it works again; a chat that was refused is not ok, also when it stands idle", async () => {
  const { port, did } = world([chat("claude", "idle", "Failed to authenticate. API Error: 401 OAuth access token is invalid.")]), got: Probe[] = [];
  const k = keepHeartbeats({ cfg: { ...base, rotation: { accounts: ["claude"], switchAt: 95 } }, owner: "me", now: () => AT, everyMs: 0, probes: (_h, l) => got.push(...l),
    refused: (host) => (host === "srv-s" ? ["claude", "gone"].map((id) => ({ id, at: AT })) : []), ports: async () => ({ ports: [{ name: "smith", id: "srv-s", port }], close: async () => {} }) });
  await k.beat();
  k.close();
  expect(did).toEqual(["send hb-claude true"]);
  expect(got.map((p) => [p.id, p.ok])).toEqual([["claude", false]]);
});

test("no rotation: no beat; a port with no heartbeat: no chat", async () => {
  const { port, did } = world([]);
  const { rotation: _gone, ...none } = base;
  expect((await beat(none, port)).got).toEqual([]);
  expect(did).toEqual([]);
  const bare = { usage: async () => [], agents: async () => [] } as unknown as PaseoPort;
  expect((await beat(base, bare)).said).toEqual([]);
});

test("an account the Codex watch may move work to is beaten too, on its own host, also with no rotation", async () => {
  const { port, did } = world([]);
  const k = keepHeartbeats({ cfg: { ...base, rotation: undefined }, owner: "me", now: () => AT, everyMs: 0, also: () => ({ smith: ["claude-t"] }),
    ports: async () => ({ ports: [{ name: "smith", id: "srv-s", port }], close: async () => {} }) });
  await k.beat();
  k.close();
  expect(did).toEqual(["start claude-t claude-haiku-5-5 - /tmp true"]);
  // neither a rotation nor a watch: no route is opened
  let opened = 0;
  const none = keepHeartbeats({ cfg: { ...base, rotation: undefined }, owner: "me", now: () => AT, everyMs: 0, also: () => ({}),
    ports: async () => { opened++; return { ports: [], close: async () => {} }; } });
  await none.beat();
  none.close();
  expect(opened).toBe(0);
});

test("a heartbeat that does not start, or a beat that is not sent, is said", async () => {
  const chats = [chat("claude-t", "idle")];
  const port = { usage: async () => [], providers: async () => null, providerBases: async () => ({ "claude-t": "claude" }), agents: async () => chats,
    queued: async () => false,
    heartbeat: async () => { throw new Error("no such model"); },
    send: async () => { throw new Error("agent busy"); } } as unknown as PaseoPort;
  const { said } = await beat({ ...base, rotation: { accounts: ["claude", "claude-t"], switchAt: 95 } }, port);
  expect(said).toEqual(["accounts: claude on smith: its heartbeat did not start: no such model", "accounts: claude-t on smith: no heartbeat sent: agent busy",
    "accounts: claude on smith: its heartbeat did not start: no such model", "accounts: claude-t on smith: no heartbeat sent: agent busy"]);
});

test('"probe" in the config: the pace is kept between 1 and 4 min; a cheap model needs a name', () => {
  expect(probeOf(undefined)).toEqual({});
  expect(probeOf({ beatMs: 900_000, cheap: { claude: { model: "claude-haiku-5-5", thinking: "low" }, codex: { thinking: "low" } } }))
    .toEqual({ probe: { beatMs: 240_000, dir: "/tmp", cheap: { claude: { model: "claude-haiku-5-5", thinking: "low" } } } });
  expect(probeOf({ beatMs: 1000, dir: "/w" })).toEqual({ probe: { beatMs: 60_000, dir: "/w", cheap: {} } });
});

test("an idle chat whose last turn hit the usage limit is not ok; a chat with work queued or held waits, with no second prompt", async () => {
  const { port, did } = world([chat("claude-t", "idle", "You've hit your session limit · resets 3pm (UTC)", undefined, { cwd: "/srv/beat" }), chat("codex-t", "idle", "", undefined, { busy: true, cwd: "/srv/beat" })]);
  const { got } = await beat(withCodex, port);
  expect(got[0]?.[1].map((p) => `${p.id} ${String(p.ok)}`)).toEqual(["claude-t false"]);
  expect(did.filter((d) => d.includes("codex-t"))).toEqual([]);
});

test("the same turn is told once: a beat whose prompt did not go makes no fresh probe", async () => {
  const chats = [chat("claude-t", "idle", "", undefined, { updatedAt: "2026-12-21T05:59:00Z" })];
  const { port } = world(chats);
  const { got } = await beat(base, port);
  expect(got.length).toBe(1);
});

test("a day-old chat that is not archived stays the account's chat: no second chat, it beats on", async () => {
  const old = new Date(AT - CHAT_MS).toISOString();
  const stuck = { ...chat("claude-t", "idle", "", old), id: "hb-stuck" };
  const { port, did } = world([stuck]);
  const { said } = await beat(base, port);
  expect(did.filter((d) => d.startsWith("start"))).toEqual([]);
  expect(did.slice(0, 2)).toEqual(["archive hb-stuck", "send hb-stuck true"]);
  expect(said).toContain("accounts: claude-t on smith: its old heartbeat was not archived: archive refused");
});

test("a chat whose queue holds messages waits, with no second prompt", async () => {
  const { port, did } = world([{ ...chat("claude-t", "idle"), id: "hb-held" }]);
  const { got } = await beat(base, port);
  expect(got).toEqual([]);
  expect(did).toEqual([]);
});

test("a probe carries the time of the turn it read, not the time of the beat", async () => {
  const { port } = world([chat("claude-t", "idle", "", undefined, { lastUserMessageAt: "2026-12-21T01:00:00Z" })]);
  const { got } = await beat(base, port);
  expect(got[0]?.[1][0]?.at).toBe(Date.parse("2026-12-21T01:00:00Z"));
});

test("a chat on another model or folder than the config says makes way for a new one", async () => {
  const { port, did } = world([chat("claude-t", "error", "model not found", undefined, { model: "claude-haiku-9" })]);
  const { got } = await beat(base, port);
  expect(did.slice(0, 2)).toEqual(["archive hb-claude-t", "start claude-t claude-haiku-5-5 - /tmp true"]);
  expect(got[0]?.[1][0]?.ok).toBe(false);
});

test("a chat moved to another account tells nothing of this one and makes way; a thinking the config names must match", async () => {
  const { port, did } = world([chat("claude-t", "idle", "", undefined, { provider: "claude" }), chat("codex-t", "idle", "", undefined, { cwd: "/srv/beat", thinking: null })]);
  const { got } = await beat(withCodex, port);
  expect(got[0]).toEqual(["srv-s", [{ id: "codex-t", host: "smith", by: "heartbeat", ok: true, why: "", at: AT }]]);
  expect(did.slice(0, 4)).toEqual(["archive hb-claude-t", "start claude-t claude-haiku-5-5 - /srv/beat true", "archive hb-codex-t", "start codex-t gpt-mini low /srv/beat true"]);
});

test("a chat that no longer matches and is not archived gets no prompt", async () => {
  const { port, did } = world([{ ...chat("claude-t", "idle", "", undefined, { model: "claude-opus-5-5" }), id: "hb-stuck" }]);
  await beat(base, port);
  expect(did).toEqual(["archive hb-stuck", "archive hb-stuck"]);
});

test("another controller's chat is not touched: this one keeps its own", async () => {
  const theirs = { ...chat("claude-t", "idle"), id: "hb-theirs", labels: { role: "heartbeat", account: "claude-t", owner: "them" } };
  const { port, did } = world([theirs]);
  await beat(base, port);
  expect(did).toEqual(["start claude-t claude-haiku-5-5 - /tmp true", "start claude-t claude-haiku-5-5 - /tmp true"]);
});

test("a title edit is no new turn: only a new prompt makes a fresh probe", async () => {
  const chats = [chat("claude-t", "idle", "", undefined, { lastUserMessageAt: "2026-12-21T05:55:00Z", updatedAt: "2026-12-21T05:56:00Z" })];
  const { port } = world(chats);
  const got: number[] = [];
  const k = keepHeartbeats({ cfg: base, owner: "me", now: () => AT, everyMs: 0, probes: (_h, l) => got.push(l.length),
    ports: async () => ({ ports: [{ name: "smith", id: "srv-s", port }], close: async () => {} }) });
  await k.beat();
  chats[0] = { ...chats[0]!, updatedAt: "2026-12-21T05:58:00Z", title: "renamed" };
  await k.beat();
  k.close();
  expect(got).toEqual([1]);
});

test("after a restart, a chat edited since its last turn still tells that turn's time", async () => {
  const { port } = world([chat("claude-t", "idle", "", undefined, { lastUserMessageAt: "2026-12-21T02:00:00Z", updatedAt: "2026-12-21T05:59:00Z" })]);
  const { got } = await beat(base, port);
  expect(got[0]?.[1][0]?.at).toBe(Date.parse("2026-12-21T02:00:00Z"));
});

test("a chat with no prompt on record tells nothing yet, and is not prompted twice", async () => {
  const { port, did } = world([chat("claude-t", "idle", "", undefined, { lastUserMessageAt: undefined, updatedAt: "2026-12-21T05:59:00Z" })]);
  const { got } = await beat(base, port);
  expect(got).toEqual([]);
  expect(did).toEqual(["send hb-claude-t true", "send hb-claude-t true"]);
});

test("the controller's id is made once and kept; a kept one that does not read is made again", () => {
  const dir = mkdtempSync(join(tmpdir(), "ctl-"));
  const one = controllerId(join(dir, ".controller-id"));
  expect(controllerId(join(dir, ".controller-id"))).toBe(one);
  writeFileSync(join(dir, ".bad"), "x\n");
  const fixed = controllerId(join(dir, ".bad"));
  expect(fixed).not.toBe("x");
  expect(controllerId(join(dir, ".bad"))).toBe(fixed);
});

test("with a timer, the first beat runs at the start", async () => {
  const { port, did } = world([]);
  const k = keepHeartbeats({ cfg: base, owner: "me", now: () => AT, everyMs: 60_000, ports: async () => ({ ports: [{ name: "smith", id: "srv-s", port }], close: async () => {} }) });
  for (let i = 0; i < 50 && did.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  k.close();
  expect(did).toEqual(["start claude-t claude-haiku-5-5 - /tmp true"]);
});

test("a queue that does not read is said once, and the chat gets no prompt", async () => {
  const chats = [chat("claude-t", "idle")];
  const port = { usage: async () => [], providers: async () => null, providerBases: async () => ({ "claude-t": "claude" }), agents: async () => chats,
    queued: async () => { throw new Error("no queue on this host"); }, heartbeat: async () => "x", send: async () => { throw new Error("should not send"); } } as unknown as PaseoPort;
  const { said, got } = await beat({ ...base, rotation: { accounts: ["claude-t"], switchAt: 95 } }, port);
  expect(said).toEqual(["accounts: claude-t on smith: the heartbeat's queue does not read: no queue on this host"]);
  expect(got).toEqual([]);
});

test("a port with no queue reader is taken as held: no prompt", async () => {
  const chats = [chat("claude-t", "idle")];
  const sent: string[] = [];
  const port = { usage: async () => [], providers: async () => null, providerBases: async () => ({ "claude-t": "claude" }), agents: async () => chats,
    heartbeat: async () => "x", send: async (id: string) => { sent.push(id); return {}; } } as unknown as PaseoPort;
  await beat({ ...base, rotation: { accounts: ["claude-t"], switchAt: 95 } }, port);
  expect(sent).toEqual([]);
});

test("hosts beat each on their own: one that throws does not stop the next", async () => {
  const { port, did } = world([]);
  const bad = { usage: async () => { throw new Error("daemon away"); }, agents: async () => [], heartbeat: async () => "x" } as unknown as PaseoPort;
  const said: string[] = [];
  const k = keepHeartbeats({ cfg: base, owner: "me", now: () => AT, everyMs: 0, say: (l) => said.push(l),
    ports: async () => ({ ports: [{ name: "far", id: "f", port: bad }, { name: "smith", id: "s", port }], close: async () => {} }) });
  await k.beat();
  k.close();
  expect(said).toContain("accounts: heartbeat on far: daemon away");
  expect(did).toEqual(["start claude-t claude-haiku-5-5 - /tmp true"]);
});

test("a host whose beat still runs is passed over by the next beat: no two beats on one host", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  let reads = 0;
  const slow = { usage: async () => { reads++; await gate; return []; }, agents: async () => [], heartbeat: async () => "x" } as unknown as PaseoPort;
  const said: string[] = [];
  const k = keepHeartbeats({ cfg: base, owner: "me", now: () => AT, everyMs: 0, say: (l) => said.push(l),
    ports: async () => ({ ports: [{ name: "far", id: "f", port: slow }], close: async () => {} }) });
  const one = k.beat();
  await new Promise((r) => setTimeout(r, 5));
  release();
  await one;
  expect(reads).toBe(1);
  k.close();
});

test("a turn with no answer after its prompt (cancelled, or closed first) proves nothing yet", async () => {
  const { port } = world([{ ...chat("claude-t", "idle"), id: "hb-cancel" }]);
  const { got } = await beat(base, port);
  expect(got).toEqual([]);
});

test("an account whose beat stalls holds no other: the next beat passes it over and beats the others; its word went out first", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const chats = [chat("claude-t", "idle", "", undefined, { lastUserMessageAt: "2026-12-21T05:00:00Z" }), chat("claude-u", "idle", "", undefined, { lastUserMessageAt: "2026-12-21T05:00:00Z" })];
  const sent: string[] = [];
  const got: string[] = [];
  const said: string[] = [];
  const port = { usage: async () => [], providers: async () => null, providerBases: async () => ({ "claude-t": "claude", "claude-u": "claude" }), agents: async () => chats, queued: async () => false,
    timeline: async () => ({ whole: true, entries: [{ type: "assistant_message", at: "2026-12-21T05:00:01Z" }] }), heartbeat: async () => "x",
    send: async (id: string) => { sent.push(id); if (id === "hb-claude-t") await gate; return {}; } } as unknown as PaseoPort;
  const k = keepHeartbeats({ cfg: { ...base, rotation: { accounts: ["claude-t", "claude-u"], switchAt: 95 } }, owner: "me", now: () => AT, everyMs: 0,
    say: (l) => said.push(l), probes: (_h, l) => got.push(...l.map((p) => p.id)),
    ports: async () => ({ ports: [{ name: "smith", id: "s", port }], close: async () => {} }) });
  const first = k.beat();
  await new Promise((r) => setTimeout(r, 5));
  // claude-t's word went out before its stalled send
  expect(got.sort()).toEqual(["claude-t", "claude-u"]);
  release();
  await first;
  k.close();
  expect(sent.sort()).toEqual(["hb-claude-t", "hb-claude-u"]);
});

test("a visible heartbeat answer counts on a gapped page", async () => {
  const { port } = world([chat("claude-t", "idle", "", undefined, { cwd: "/srv/beat" })]);
  port.timeline = portOn({ fetchAgentTimeline: async () => ({
    epoch: "e", gap: true, reset: false, staleCursor: false, hasOlder: false, hasNewer: false,
    entries: [{ timestamp: new Date(AT + 1).toISOString(), item: { type: "assistant_message", text: "ok" } }],
  }) }).timeline;
  expect((await beat(withCodex, port)).got[0]?.[1][0]?.ok).toBe(true);
});
