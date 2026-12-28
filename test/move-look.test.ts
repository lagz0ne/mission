// The whole check of a move from inside the controller (server/move-look.ts), with the disk and the tokens file as they are in a home: made-up
// files in a folder of its own, and a made-up daemon. And the keeper on it, from the saved request to the proof.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../server/core/config.ts";
import { portOn } from "../server/daemon-port.ts";
import { keepMoves } from "../server/move-keeper.ts";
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
  const timeline: object[] = [];
  const port = portOn({
    getLastServerInfoMessage: () => ({ serverId: "local", features: { providerSwitching: true, agentMessageQueue: true } }),
    fetchAgents: async () => ({ entries: f.agents.map((a) => ({ agent: structuredClone(a) })), pageInfo: f.pageInfo }), listAgentQueue: async () => queue, getDaemonConfig: async () => ({ config: { providers: f.config } }),
    listProviderModels: async () => ({ models: [{ id: "sonnet", thinkingOptions: [{ id: "high" }] }] }), listProviderModes: async () => ({ modes: [{ id: "auto" }] }),
    switchAgentProvider: async (id: string, to: Record<string, unknown>) => { switched.push({ id, to }); f.agent.provider = String(to.provider); timeline.push({ timestamp: new Date(now).toISOString(), item: { type: "provider_switch", toProvider: to.provider } }); record(); },
    fetchAgentTimeline: async () => ({ epoch: 1, entries: timeline, hasOlder: false }),
  }, true);
  const cfg = { ...loadConfig({ HOME: dir, MISSION_CONFIG: join(dir, "none") }), projects: { journal: dir }, ledgerDir: led, paseoHome: join(dir, "paseo"), cacheDir: join(dir, "cache"), configFile: join(dir, "none") } as Config;
  const look = (requestId = "") => reviewAgain({ cfg, home: port, book: join(dir, "book/account-book.json"), at: now }, { mission: "journal/index", part: "lead", to: "sky", requestId });
  return { dir, led, f, port, look, record, queue, switched, timeline };
}
const saved = async (w: ReturnType<typeof world>): Promise<Saved> => {
  const r = await w.look();
  if (!r.at) throw new Error("the check said no: " + JSON.stringify(r.checks));
  const { last: _, ...at } = r.at, id = requestIdOf(r.checkId), t = new Date(now).toISOString();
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
  const k = keepMoves({ ledgerDir: w.led, everyMs: 0, now: () => now, ports: async () => ({ ports: [{ name: "home", id: "home", port: w.port }], close: async () => {} }), review: (x) => w.look(x.requestId) });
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
