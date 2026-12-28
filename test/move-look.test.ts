// The whole check of a move from inside the controller (server/move-look.ts), with the disk and the tokens file as they are in a home: made-up
// files in a folder of its own, and a made-up daemon. And the keeper on it, from the saved request to the proof.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { accountMemory } from "../server/account-memory.ts";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";
import { portOn } from "../server/daemon-port.ts";
import { type Gate, keepMoves } from "../server/move-keeper.ts";
import { bookFile, reviewAgain } from "../server/move-look.ts";
import { requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";
import type { Config } from "../src/mission/types.ts";
import { facts, now } from "./fixtures/move-world.ts";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function world() {
  const dir = mkdtempSync(join(tmpdir(), "move-look-")), f = facts(), led = join(dir, "ledger"); dirs.push(dir);
  const put = (p: string, x: unknown) => { const to = join(dir, p); mkdirSync(join(to, ".."), { recursive: true }); writeFileSync(to, typeof x === "string" ? x : JSON.stringify(x)); };
  put("ledger/journal/index.jsonl", "{}\n"); put("book/account-book.json", f.book); put("ledger/.account-probes.json", { home: { shown: [f.probe] } }); put("ledger/.account-memory.json", f.memory);
  const record = () => put("paseo/agents/day/one.json", { id: f.agent.id, workspaceId: "work", labels: f.agent.labels, lastStatus: f.agent.status, archivedAt: null, provider: f.agent.provider }); record();
  const queue: { held: boolean; items: { id: string; providerSwitch: object; held: boolean; state: string }[] } = { held: false, items: [] }, switched: { id: string; to: Record<string, unknown> }[] = [];
  const timeline: object[] = [], day = { now };
  // what Paseo reads for an agent on sky: the login that this profile has at that moment, and its room
  const usage = { id: "claude:account-2", sourceId: "claude", fetchedAt: new Date(now).toISOString() as string | undefined, successfulAt: undefined as string | undefined, refreshDeferred: undefined as object | undefined, report: { status: "available", windows: [{ id: "weekly", usedPct: 40 as number | null, resetsAt: null as string | null }] } as object };
  const asks = { list: [] as unknown[], answer: async (): Promise<unknown> => ({ reports: [structuredClone(usage)] }) };
  f.sky.key = "sub:" + createHash("sha256").update(usage.id).digest("hex").slice(0, 12); put("book/account-book.json", f.book);
  const port = portOn({
    listUsageReports: async (q: unknown) => { asks.list.push(q); return asks.answer(); }, fetchAgent: async (id: string) => ({ agent: structuredClone(f.agents.find((a) => a.id === id)) }),
    getLastServerInfoMessage: () => ({ serverId: "local", features: { providerSwitching: true, agentMessageQueue: true } }),
    fetchAgents: async () => ({ entries: f.agents.map((a) => ({ agent: structuredClone(a) })), pageInfo: f.pageInfo }), listAgentQueue: async () => queue, getDaemonConfig: async () => ({ config: { providers: f.config } }),
    listProviderModels: async () => ({ models: [{ id: "sonnet", thinkingOptions: [{ id: "high" }] }] }), listProviderModes: async () => ({ modes: [{ id: "auto" }] }),
    switchAgentProvider: async (id: string, to: Record<string, unknown>) => { switched.push({ id, to }); f.agent.provider = String(to.provider); timeline.push({ timestamp: new Date(now).toISOString(), item: { type: "user_message", text: to.text, messageId: "provider-1", clientMessageId: to.messageId } }, { timestamp: new Date(now).toISOString(), item: { type: "provider_switch", toProvider: to.provider } }); record(); },
    fetchAgentTimeline: async () => ({ epoch: "e", gap: false, reset: false, staleCursor: false, hasNewer: false, entries: timeline, hasOlder: false }),
  }, true);
  const cfg = { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "none") }), projects: { journal: dir }, ledgerDir: led, paseoHome: join(dir, "paseo"), cacheDir: join(dir, "cache"), configFile: join(dir, "none"), rotation: { accounts: ["ink", "sky"], switchAt: 95 } } as Config;
  const look = (requestId = "", gate?: Gate) => reviewAgain({ cfg, home: port, ...gate, book: join(dir, "book/account-book.json"), at: day.now }, { mission: "journal/index", part: "lead", to: "sky", requestId });
  /** the time goes on: the controller tries the login again and Paseo reads the usage again, but nobody opens the accounts page */
  const later = (min: number) => { day.now += min * 60_000; f.probe.at = day.now; put("ledger/.account-probes.json", { home: { shown: [f.probe] } }); usage.fetchedAt = new Date(day.now).toISOString(); };
  const memory = (more: object) => put("ledger/.account-memory.json", { ...f.memory, ...more });
  return { dir, led, cfg, f, port, look, memory, record, queue, switched, timeline, day, usage, asks, later, book: () => put("book/account-book.json", f.book) };
}
/** The keeper on a saved request: one look, and what the request says then. */
const keeper = (w: ReturnType<typeof world>, s: Saved, after = () => {}) => {
  const k = keepMoves({ ledgerDir: w.led, everyMs: 0, now: () => w.day.now, ports: async () => ({ ports: [{ name: "home", id: "home", port: w.port }], close: async () => {} }),
    review: async (x, gate) => { const r = await w.look(x.requestId, gate); if (gate) after(); return r; } });
  return async (): Promise<string> => { await k.look(); const g = JSON.parse(readFileSync(join(w.led, requestFile(s.requestId)), "utf8")); return g.state + " " + g.code; };
};
const saved = async (w: ReturnType<typeof world>): Promise<Saved> => {
  const r = await w.look();
  if (!r.at) throw new Error("the check said no: " + JSON.stringify(r.checks));
  const at = r.at, id = requestIdOf(r.checkId), t = new Date(now).toISOString();
  const s: Saved = { version: 1, requestId: id, checkId: r.checkId, ...at, state: "pending", code: "queued", revision: 1, at: t, since: t, looked: t, asked: "account-" + id };
  writeFileSync(join(w.led, requestFile(id)), requestText(s));
  return s;
};

test("the request does not stand in its own way, and its check id is the same; for anybody else it is open", async () => {
  const w = world(), s = await saved(w);
  expect(await w.look(s.requestId)).toMatchObject({ canMove: true, canWait: false, checkId: s.checkId, requestId: null });
  expect(await w.look()).toMatchObject({ canMove: false, requestId: s.requestId });
  // a refresh of the app's list and of the probe changes nothing of what the person agreed to; another model does
  w.f.sky.room.left = 55; expect((await w.look(s.requestId)).checkId).toBe(s.checkId);
  w.f.agent.status = "running"; w.record(); expect(await w.look(s.requestId)).toMatchObject({ canMove: false, canWait: true, checkId: s.checkId });
  w.f.agent.status = "idle"; w.f.agent.model = "haiku"; w.record(); const r = await w.look(s.requestId); expect(r.canMove).toBe(true); expect(r.checkId).not.toBe(s.checkId);
});

test("from the saved request to the proof, one switch with the message id of the request", async () => {
  const w = world(), s = await saved(w), says = () => { const g = JSON.parse(readFileSync(join(w.led, requestFile(s.requestId)), "utf8")); return g.state + " " + g.code; };
  const k = keepMoves({ ledgerDir: w.led, everyMs: 0, now: () => now, ports: async () => ({ ports: [{ name: "home", id: "home", port: w.port }], close: async () => {} }), review: (x, gate) => w.look(x.requestId, gate) });
  w.f.agent.status = "running"; w.record(); await k.look(); expect(says()).toBe("pending turn"); expect(w.switched).toEqual([]);
  w.f.agent.status = "idle"; w.record(); await k.look(); expect(says()).toBe("moving switch");
  expect(w.switched).toEqual([{ id: "one", to: expect.objectContaining({ provider: "sky", model: "sonnet", modeId: "auto", thinkingOptionId: "high", activeTurnBehavior: "queue", messageId: s.asked }) }]);
  await k.look(); expect(says()).toBe("moving tools");
  const at = new Date(now + 1).toISOString(); w.timeline.push({ timestamp: at, item: { type: "tool_call", name: "mcp__mission__road", mcp: { server: "mission", tool: "road" }, status: "completed" } }, { timestamp: at, item: { type: "assistant_message", text: "on it" } });
  await k.look(); expect(says()).toBe("moved done"); expect(w.switched.length).toBe(1);
});

test("the app's list of accounts is read where the mission command reads it", () => {
  const dir = mkdtempSync(join(tmpdir(), "move-book-")), file = join(dir, "config.json"); dirs.push(dir);
  expect(bookFile({ HOME: "/h" }, file)).toBe("/h/.local/share/mission/account-book.json"); expect(bookFile({ HOME: "/h", XDG_DATA_HOME: "/d" }, file)).toBe("/d/mission/account-book.json");
  writeFileSync(file, JSON.stringify({ appStateDir: "~/state" })); expect(bookFile({ HOME: "/h", XDG_DATA_HOME: "/d" }, file)).toBe("/h/state/account-book.json"); expect(bookFile({ HOME: "/h", APP_STATE_DIR: "/a" }, file)).toBe("/a/account-book.json");
});

// The accounts page writes its list only while it is open, and an open request waits an hour. So the controller reads the room itself; the list says
// only which login each account is, and that is held against the two that the person agreed to.
test("after a long turn, with nobody on the accounts page, the move still goes: the controller reads the room itself", async () => {
  const w = world(), s = await saved(w), look = keeper(w, s);
  w.f.agent.status = "running"; w.record(); w.later(11); expect(await look()).toBe("pending turn");
  // the tap and --check stay on the list's own room, not older than 10 minutes
  expect((await w.look()).checks.at(-1)?.code).toBe("other"); rmSync(join(w.led, requestFile(s.requestId))); w.f.agent.status = "idle"; w.record(); w.asks.list.length = 0;
  expect((await w.look()).checks.at(-1)?.code).toBe("accounts"); expect(w.asks.list).toEqual([]);
  writeFileSync(join(w.led, requestFile(s.requestId)), requestText(s));
  expect(await look()).toBe("moving switch"); expect(w.asks.list).toEqual([{ agentId: "two" }, { agentId: "two" }]); expect(w.switched.length).toBe(1);
});

test("a list older than 70 minutes, or none, does not say who an account is", async () => {
  // it was 9 minutes old at the tap
  for (const [min, says] of [[60, "moving switch"], [62, "refused accounts"]] as const) {
    const w = world(); w.f.book.servers[0]!.at = new Date(now - 9 * 60_000).toISOString(); w.book();
    const s = await saved(w), late = { ...s, at: new Date(now + 5 * 60_000).toISOString() }; writeFileSync(join(w.led, requestFile(s.requestId)), requestText(late));
    w.later(min); expect([min, await keeper(w, s)()]).toEqual([min, says]); expect(w.switched.length).toBe(says === "moving switch" ? 1 : 0);
  }
  const w = world(), s = await saved(w); w.f.book.servers = []; w.book(); w.later(11); expect(await keeper(w, s)()).toBe("refused accounts"); expect(w.switched).toEqual([]);
});

test("another login than the person agreed to is refused: by the list, on either side, and by what Paseo reads now", async () => {
  for (const change of [
    (w: ReturnType<typeof world>) => { w.f.sky.key = "sub:" + "3".repeat(12); w.book(); },
    (w: ReturnType<typeof world>) => { w.f.book.servers[0]!.list[0]!.key = "sub:" + "3".repeat(12); w.book(); },
    // the list still shows the old one
    (w: ReturnType<typeof world>) => { w.usage.id = "claude:account-3"; },
    (w: ReturnType<typeof world>) => { w.usage.id = "claude:account-3"; w.usage.report = { status: "error", error: "no" }; },
  ]) {
    const w = world(), s = await saved(w); w.later(11); change(w);
    expect(await keeper(w, s)()).toBe("refused login"); expect(w.switched).toEqual([]);
  }
});

test("an account that is full when the turn ends is refused, although the list shows room", async () => {
  const w = world(), s = await saved(w), look = keeper(w, s);
  w.f.agent.status = "running"; w.record(); w.later(11); expect(await look()).toBe("pending turn");
  w.usage.report = { status: "available", windows: [{ id: "five_hour", usedPct: 3, resetsAt: null }, { id: "weekly", usedPct: 100, resetsAt: null }] };
  w.f.agent.status = "idle"; w.record(); expect(await look()).toBe("refused room"); expect(w.switched).toEqual([]);
});

test("with no reading it never goes and is not refused: it looks again, until the hour is over", async () => {
  const window = { id: "weekly", usedPct: 40, resetsAt: null };
  for (const [name, change] of Object.entries<(w: ReturnType<typeof world>) => void>({
    "Paseo says no": (w) => { w.asks.answer = async () => { throw new Error("no"); }; },
    "no report": (w) => { w.asks.answer = async () => ({ reports: [] }); },
    "the reading failed": (w) => { w.usage.report = { status: "error", error: "no" }; },
    "the login does not work": (w) => { w.usage.report = { status: "unavailable", problem: { kind: "expired" } }; },
    "no windows": (w) => { w.usage.report = { status: "available", windows: [] }; },
    "a week that does not say how full it is": (w) => { w.usage.report = { status: "available", windows: [{ ...window, id: "five_hour", usedPct: 3 }, { ...window, usedPct: null }] }; },
    "no time": (w) => { w.usage.fetchedAt = undefined; },
    "an old reading that Paseo still shows": (w) => { w.usage.successfulAt = new Date(now).toISOString(); },
    "one that was observed an hour ago, and fetched now": (w) => { w.usage.report = { status: "available", observedAt: new Date(now - 49 * 60_000).toISOString(), windows: [window] }; },
    "a refresh that was put off, with no time of the reading": (w) => { w.usage.refreshDeferred = { until: "" }; },
    "a window that began again since": (w) => { w.usage.report = { status: "available", windows: [{ ...window, resetsAt: new Date(now + 60_000).toISOString() }] }; },
    "a login that Paseo cannot name": (w) => { w.usage.id = "claude:" + "a".repeat(64); },
    "no agent on the new account": (w) => { w.f.agents.splice(1); },
  })) {
    const w = world(), s = await saved(w), look = keeper(w, s), was = structuredClone(w.usage), ask = w.asks.answer, all = [...w.f.agents];
    w.later(11); change(w); expect([name, await look()]).toEqual([name, "pending host"]);
    // it answers again: the move goes
    Object.assign(w.usage, was); w.asks.answer = ask; w.f.agents.splice(0, 9, ...all); w.later(1); expect([name, await look()]).toEqual([name, "moving switch"]);
  }
  const w = world(), s = await saved(w), look = keeper(w, s); w.asks.answer = async () => { throw new Error("no"); };
  w.later(59); expect(await look()).toBe("pending host"); w.later(1); expect(await look()).toBe("refused waited"); expect(w.switched).toEqual([]);
});

test("its own request that is not found is no reason to go by the app's list: nothing goes", async () => {
  const w = world(), s = await saved(w); rmSync(join(w.led, requestFile(s.requestId)));
  expect(await w.look(s.requestId)).toMatchObject({ canMove: false, canWait: false, checks: expect.arrayContaining([expect.objectContaining({ code: "read", ok: false })]) }); expect(w.asks.list).toEqual([]);
});

test("a window that the controller read full a moment ago counts, although Paseo still shows an older reading with room", async () => {
  const w = world(), s = await saved(w), look = keeper(w, s), resetsAt = new Date(now + 86_400_000).toISOString(); w.later(11);
  w.usage.report = { status: "available", observedAt: new Date(w.day.now - 5 * 60_000).toISOString(), windows: [{ id: "weekly", usedPct: 40, resetsAt }] };
  w.memory({ full: [["home\nsky", { at: w.day.now, from: 95, windows: [{ id: "weekly", usedPct: 100, until: Date.parse(resetsAt) }] }]] });
  expect((await w.look(s.requestId)).checks.at(-1)?.code).toBe("room");
  delete w.cfg.rotation;
  expect(await look()).toBe("refused room"); expect(w.switched).toEqual([]);
});

test("a chat whose model is not known is not moved: the new account would take its own", async () => {
  const w = world(); w.f.agent.model = null as never; w.record(); expect((await w.look()).checks.at(-1)).toEqual({ code: "no_model", ok: false, message: "The model of this chat is not known." });
});

test("a reading that never comes does not hold the look up: 5 seconds, then it looks again", async () => {
  const w = world(), s = await saved(w); w.asks.answer = () => new Promise(() => {}); w.later(11);
  const t = Date.now(); expect(await keeper(w, s)()).toBe("pending host"); expect(Date.now() - t).toBeLessThan(8_000); expect(w.switched).toEqual([]);
}, 15_000);

test("a saved move of another chat that does not read: this one waits, and goes when the file is right", async () => {
  const w = world(), s = await saved(w), look = keeper(w, s), other = join(w.led, requestFile("move-" + "1".repeat(16)));
  writeFileSync(other, "{"); expect(await look()).toBe("pending host"); expect(w.switched).toEqual([]);
  rmSync(other); expect(await look()).toBe("moving switch"); expect(w.switched.length).toBe(1);
});

test("the final gate waits on changed profiles, birth roles, unreadable moves and expired readings", async () => {
  for (const change of ["profile", "birth", "file", "age"]) {
    const w = world(), s = await saved(w), modes = w.port.providerModes!;
    w.usage.fetchedAt = new Date(now - 599_000).toISOString();
    w.port.providerModes = async (...args) => {
      if (change === "profile") w.f.config.sky.env.CLAUDE_CONFIG_DIR = "ink";
      if (change === "birth") Object.assign(w.f.agent, { metadata: { mission: { role: "doer", key: "journal/index", workspace: "work" } } });
      if (change === "file") writeFileSync(join(w.led, requestFile("move-1111111111111111")), "{");
      if (change === "age") w.day.now += 2000;
      return modes(...args);
    };
    expect([change, await keeper(w, s)()]).toEqual([change, "pending host"]);
    expect(w.switched).toEqual([]);
  }
});

test("ownership and room are read again after model discovery", async () => {
  type W = ReturnType<typeof world>;
  const changes: Record<string, (w: W) => void> = {
    "second lead": w => { w.f.agents.push({ ...w.f.agent, id: "other" }); },
    "home lead now linked": w => { Object.assign(w.f.agent.labels, { missionLink: "home" }); w.record(); },
    "no live record": w => rmSync(join(w.dir, "paseo/agents/day/one.json")),
    "launch in progress": w => writeFileSync(join(w.led, "journal/.index.home-launch"), "{}"),
    "full": w => w.memory({ full: [["home\nsky", { at: now, from: 95, windows: [{ id: "weekly", usedPct: 100, until: now + 86_400_000 }] }]] }),
    "out": w => w.memory({ outs: [["home", [["sky", { at: now, until: now + 60_000 }]]]] }),
    "model out": w => w.memory({ models: [{ host: "home", id: "sky", model: "sonnet", at: now, until: now + 60_000 }] }),
    "refused": w => w.memory({ refused: [["home\nsky", { at: now }]] }),
    "another automatic ask": w => w.memory({ asks: [["home\none", [{ by: "rotation", at: now }]]] }),
    "probe gone": w => rmSync(join(w.led, ".account-probes.json")),
    "login changed": w => { w.f.sky.key = "sub:aaaaaaaaaaaa"; w.book(); },
    "latest reading full": w => { w.usage.report = { status: "available", windows: [{ id: "weekly", usedPct: 100, resetsAt: null }] }; },
  };
  for (const [why, change] of Object.entries(changes)) {
    const w = world(), s = await saved(w), models = w.port.moveModels!;
    w.usage.report = { status: "available", observedAt: new Date(now - 5 * 60_000).toISOString(), windows: [{ id: "weekly", usedPct: 40, resetsAt: new Date(now + 86_400_000).toISOString() }] };
    w.port.moveModels = async (...args) => { change(w); return models(...args); };
    expect([why, await keeper(w, s)(), w.switched.length]).toEqual([why, "pending host", 0]);
  }
});

async function doerWorld() {
  const w = world(), { agent } = w.f;
  Object.assign(agent, { metadata: { mission: { key: "journal/index", role: "lead", workspace: "work" } }, cwd: w.dir });
  const hand = (id: string, workspace: string, cwd: string, age: number) => ({ ...structuredClone(agent), id, createdAt: new Date(now - age).toISOString(),
    labels: { ...agent.labels, role: "doer" }, metadata: { mission: { key: "journal/index", role: "doer", workspace, by: agent.id } }, workspaceId: workspace, cwd });
  const first = hand("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "other", w.dir + "/sub", 2000), second = hand("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "work", w.dir, 1000);
  w.f.agents.push(first, second);
  writeFileSync(join(w.dir, "paseo/agents/day", second.id + ".json"), JSON.stringify({ ...second, lastStatus: "idle" }));
  writeFileSync(join(w.led, "journal/index.jsonl"), [first, second].map(a => JSON.stringify({ kind: "step", stream: "-", text: "decided: doer " + a.id + " start: test" })).join("\n") + "\n");
  w.look = (requestId = "", gate?: Gate) => reviewAgain({ cfg: w.cfg, home: w.port, ...gate, book: join(w.dir, "book/account-book.json"), at: w.day.now }, { mission: "journal/index", part: "doer-2", to: "sky", requestId });
  const s = await saved(w), models = w.port.moveModels!;
  expect(s.agentId).toBe(second.id);
  return { w, agent, s, models };
}

test("a doer's own recovery receipt must read and its switch must have settled", async () => {
  const { w, s } = await doerWorld(), look = keeper(w, s);
  const marker = join(w.led, "journal/index.heal-" + createHash("sha256").update(JSON.stringify(s.agentId)).digest("hex"));
  const receipt = { version: 1, event: "event", from: "ink", target: "sky", at: new Date(now).toISOString() };
  for (const text of ["{", JSON.stringify(receipt)]) {
    writeFileSync(marker, text);
    await look(); expect(w.switched).toEqual([]);
  }
  writeFileSync(marker + ".tmp", JSON.stringify(receipt));
  w.later(3); await look(); expect(w.switched).toEqual([]);
  rmSync(marker + ".tmp");
  await look(); expect(w.switched).toHaveLength(1);
});

for (const [field, value] of [["event", {}], ["event", " "], ["taken", "no"], ["taken", null], ["taken", 1]] as const)
  test("a doer waits on an unreadable recovery receipt " + field + " " + JSON.stringify(value), async () => {
    const { w, s } = await doerWorld();
    const marker = join(w.led, "journal/index.heal-" + createHash("sha256").update(JSON.stringify(s.agentId)).digest("hex"));
    const receipt = { version: 1, event: "event", from: "ink", target: "sky", at: new Date(now - 180_000).toISOString(), [field]: value };
    writeFileSync(marker, JSON.stringify(receipt));
    expect([await keeper(w, s)(), w.switched.length]).toEqual(["pending host", 0]);
    writeFileSync(marker, JSON.stringify({ ...receipt, event: "event", at: new Date(now).toISOString(), taken: new Date(now).toISOString() }));
    expect(await keeper(w, s)()).toBe("moving switch");
  });

test("doer-2 loses its live lead during model discovery", async () => {
  const { w, agent, s, models } = await doerWorld();
  w.port.moveModels = async (...args) => { w.f.agents.splice(w.f.agents.indexOf(agent), 1); return models(...args); };
  expect([await keeper(w, s)(), w.switched.length]).toEqual(["pending host", 0]);
});


test("a changed memory or saved request after the last remote read stops the write", async () => {
  for (const change of ["memory", "request"]) {
    const w = world(), s = await saved(w);
    const look = keeper(w, s, () => {
      if (change === "memory") w.memory({ refused: [["home\nsky", { at: now }]] });
      else writeFileSync(join(w.led, requestFile(s.requestId)), requestText({ ...s, state: "refused", code: "ended" }));
    });
    expect([await look(), w.switched.length]).toEqual([change === "memory" ? "pending host" : "refused ended", 0]);
  }
});

test("rollback preserves a full window against older room with rotation off", async () => {
  const w = world(), s = await saved(w), resetsAt = new Date(now + 86_400_000).toISOString();
  w.usage.report = { status: "available", observedAt: new Date(now - 5 * 60_000).toISOString(), windows: [{ id: "weekly", usedPct: 40, resetsAt }] };
  w.memory({ full: [["home\nsky", { at: now + 180_000, from: 95, windows: [{ id: "weekly", usedPct: 100, until: Date.parse(resetsAt) }] }]] });
  delete w.cfg.rotation;
  expect((await w.look(s.requestId)).checks.at(-1)?.code).toBe("room");
  expect(await keeper(w, s)()).toBe("refused room");
  expect(w.switched).toEqual([]);
});

test("this agent's keeper switch blocks dispatch through withdrawal failure, arrival and a short roster", async () => {
  const w = world(), s = await saved(w), look = keeper(w, s), a = (await w.port.agents("all")).find(x => x.id === s.agentId)!;
  const m = accountMemory(() => w.day.now);
  expect(await m.move("rotation", "home", w.port, a, "sky", async id => {
    w.queue.items.push({ id, held: true, state: "queued", providerSwitch: { provider: "sky" } });
  })).toBe("");
  expect(await look()).toBe("pending messages");
  await expect(m.failed("home", { ...w.port, withdrawQueued: async () => false }, a)).rejects.toThrow("not there");
  w.later(3);
  expect(await look()).toBe("pending messages");
  const list = w.port.moveAgents!;
  let once = true;
  w.port.moveAgents = async () => { if (once) { once = false; return []; } return list(); };
  await look();
  expect(w.switched).toEqual([]);
  w.f.agent.provider = "sky"; w.record();
  expect((await w.look(s.requestId)).canMove).toBe(false);
  await look(); expect(w.switched).toEqual([]);
});
for (const change of ["closed lead", "gone lead", "new first doer"] as const) {
  test("the gate uses the final roster after the queue read: " + change, async () => {
    const { w, s, agent } = await doerWorld();
    let reads = 0;
    const clear = w.port.moveQueueClear!;
    w.port.moveQueueClear = async id => {
      if (++reads === 2) {
        if (change === "closed lead") agent.status = "closed";
        if (change === "gone lead") w.f.agents.splice(w.f.agents.indexOf(agent), 1);
        if (change === "new first doer") {
          const hand = w.f.agents.find(a => a.id === s.agentId)!;
          w.f.agents.push({ ...hand, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", createdAt: new Date(now - 3000).toISOString() });
        }
      }
      return clear(id);
    };
    expect([await keeper(w, s)(), reads, w.switched.length]).toEqual(["pending host", 2, 0]);
  });
}
