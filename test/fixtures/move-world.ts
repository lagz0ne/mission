// A made-up daemon, host and account book for `mission move` (test/tinker/move-check.test.ts, move-tap.test.ts). Each call that
// is not named here is a write that no move command may do: it throws, and run() says so at its end.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { portOn } from "../../server/daemon-port.ts";
import { loadConfig } from "../../server/core/config.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

export const now = Date.UTC(2026, 2, 1, 12), at = new Date(now).toISOString(), stale = new Date(now - 3600_000).toISOString();
export const argv = ["move", "journal/index", "--part", "lead", "--to", "sky", "--check"];
export const marker = "PRIVATE_MARKER";
export function facts() {
  const login = (provider: string, digit: string) => ({
    key: "sub:" + digit.repeat(12), harness: "claude", named: true, live: true, kind: "subscription",
    place: { server: "local", provider, enabled: true, signedIn: true, signedAt: at, signInLabel: marker },
    room: { left: 60, source: "usage", at, windows: [{ name: "Weekly", left: 60, resetsAt: "" }] },
  });
  const agent = { id: "one", workspaceId: "work", labels: { role: "lead", project: "journal", mission: "index", gen: "1" },
    status: "idle", createdAt: new Date(now - 24 * 3600_000).toISOString(), pendingPermissions: [] as unknown[], provider: "ink", currentModeId: "auto", model: "sonnet", thinkingOptionId: "high",
    updatedAt: at, waitingOn: 0, backgroundWork: { count: 0 }, nextTurnPending: false, activeTurn: null };
  const sky = login("sky", "2");
  const used = { ...agent, id: "two", provider: "sky", labels: { ...agent.labels, role: "chat" },
    lastUserMessageAt: at, lastUsage: { outputTokens: 20 }, lastError: "",
    runtimeInfo: { model: "sonnet", thinkingOptionId: "high", modeId: "auto" } };
  return { agent, sky, used, agents: [agent, used], config: {
      ink: { extends: "claude", env: { CLAUDE_CONFIG_DIR: "ink" } }, sky: { extends: "claude", enabled: true, env: { CLAUDE_CONFIG_DIR: "sky" } } },
    book: { home: "local", servers: [{ server: "local", at, list: [login("ink", "1"), sky] }] },
    memory: { version: 1, asks: [] as unknown[], outs: [] as unknown[], refused: [] as unknown[], models: [] as unknown[] },
    probePlace: "home", probe: { id: "sky", host: "home", at: now, ok: true, by: "usage" },
    queue: { held: false, items: [] as unknown[] }, support: true, pageInfo: { nextCursor: null, hasMore: false }, parked: false, far: false, held: false,
    onQueue: () => {}, firstTotal: null as number | null, firstProvider: "", routed: "away", owner: "one", homeAgents: [] as (typeof agent)[],
    files: [] as string[], saves: {} as Record<string, string>, lock: "free" as "free" | "busy", late: 0, clock: now, doerNo: "", doerHosts: [] as string[], fail: "", left: false, other: "", mirror: false, archived: false, changed: false };
}
export type Facts = ReturnType<typeof facts>;
export async function run(f: Facts, args = [...argv, "--json"], actual?: { page: unknown; dir: string }, agentId = "", tty = true) {
  const writes: string[] = [], reads: string[] = [];
  let out = "", err = "";
  const read = (name: string) => {
    reads.push(name);
    if (f.fail === name) throw new Error(marker + " " + "/private/place");
  };
  // Allow only the named reads. Catching a refused write in the command cannot hide it from this test.
  function only<T>(values: object): T {
    return new Proxy(values, { get(o, key) {
      if (typeof key !== "string" || key === "then" || Reflect.has(o, key)) return Reflect.get(o, key);
      return () => { writes.push(key); throw new Error("unexpected " + key); };
    } }) as T;
  }
  const port = portOn(only({
    getLastServerInfoMessage: () => ({ serverId: f.far ? f.routed : "local", features: { providerSwitching: f.support, agentMessageQueue: true } }),
    fetchAgents: async () => {
      const first = !reads.includes("agents");
      read("agents");
      if (actual) return actual.page;
      return { entries: f.agents.map(a => ({ agent: first && a === f.agent && f.firstProvider ? { ...a, provider: f.firstProvider } : a })),
        pageInfo: first && f.firstTotal !== null ? { ...f.pageInfo, totalCount: f.firstTotal } : f.pageInfo };
    },
    listAgentQueue: async (id: string) => { read("queue"); reads.push("queue/" + id); f.onQueue(); return f.queue; },
    getDaemonConfig: async () => { read("config"); return { config: { providers: f.config } }; },
  }), true);
  const home = f.far ? {
    ...portOn(only({})),
    serverId: async () => "local",
    moveAgents: async () => f.homeAgents.map(a => ({ ...a, cwd: "", title: null, createdAt: at, metadata: {}, background: false })),
    host: async (id: string) => { read("route"); if (id !== "away") throw new Error(marker); return port; },
  } : port;
  const files: Record<string, unknown> = {
    "one.json": { workspaceId: "work", id: f.agent.id, labels: f.agent.labels, lastStatus: f.agent.status, archivedAt: f.archived ? at : null, provider: f.changed ? "other" : f.agent.provider }, "account-book.json": f.book, ".account-probes.json": { [f.probePlace]: { shown: [f.probe] } },
    ".account-memory.json": f.memory };
  for (const a of f.agents) if (a.labels.role === "doer") files[a.id + ".json"] = { workspaceId: a.workspaceId, id: a.id, labels: a.labels, lastStatus: a.status, archivedAt: null, provider: a.provider };
  const backend = resource({ label: "test.move.host", factory: () => only<Host>({
    say: (line: string) => { out += line + "\n"; }, err: (text: string) => { err += text; },
    read: (path: string) => { const name = path.split("/").at(-1)!; read(name); return actual ? readFileSync(join(actual.dir, name), "utf8") : f.saves[name] ?? JSON.stringify(files[name]) ?? null; },
    list: (path: string) => path.endsWith("/agents") ? ["day"] : path.endsWith("/day") ? (f.mirror ? [] : f.agents.filter(a => a.labels.role !== "chat").map(a => a.id + ".json")) : path.endsWith("/journal") ? f.files : [...f.files, ...Object.keys(f.saves)], leftBehind: () => f.left, exists: (p: string) => p.endsWith(".jsonl") || p.split("/").at(-1)! in f.saves, isDir: () => true,
    // the one write of a tap: a whole file, once
    once: (p: string, text: string) => { const n = p.split("/").at(-1)!; if (n in f.saves) return false; f.saves[n] = text; return true; },
    flock: async () => (f.lock === "busy" ? "busy" : async () => {}), doerHosts: () => f.doerHosts, doerStands: async () => f.doerNo, stat: () => null,
    farLeadOf: () => f.far ? { agentId: f.owner, serverId: "away", name: marker } : null, parkedOf: () => f.parked ? [{}] : [], heldOf: () => f.held ? [{}] : [],
  }) });
  const direct = resource({ label: "test.move.port", config: {}, factory: () => ({ open: async () => { read("open"); return home; } }) })({});
  const cfg = { ...loadConfig({ HOME: "fake", MISSION_CONFIG: "fake/absent" }), projects: { journal: "project" }, cacheDir: "disabled", otherHome: f.other };
  const app = mission({ cfg, host: hostOf({ backend }), paseo: direct });
  const scope = await createScope({ clock: makeTestClock({ now: f.clock }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const code = await scope.run(app.main, { input: { argv: args, cwd: ".", agentId, tty, taskActor: "", namesFile: { text: null } } });
    if (/PRIVATE_MARKER|private\/place|sub:|@|SyntaxError/.test(out + err)) throw new Error("a private word came out: " + out + err);
    return { code, out, err, reads };
  } finally { await scope.close(); if (writes.length) throw new Error("no move command may do this: " + writes.join(" ")); }
}
/** The mission's doers, in the order of the page. */
export function doers(f: Facts, n: number): Facts["agent"][] {
  const more = Array.from({ length: n }, (_, i) => ({ ...structuredClone(f.agent), id: "doer-" + "abcde"[i]!, createdAt: new Date(now - 3600_000 + i * 1000).toISOString(), labels: { ...f.agent.labels, role: "doer" } }));
  f.agents.push(...more);
  return more;
}
