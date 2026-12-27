import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";
import { PIN } from "../../cmds/daemon.ts";
import { accountMemory, memoryFile } from "../../server/account-memory.ts";
import { probeBook, probesOf } from "../../server/probe.ts";
import { moveOwner } from "../../server/host-start.ts";
import { portOn } from "../../server/daemon-port.ts";
import { loadConfig } from "../../server/core/config.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import type { Host } from "../../src/mission/types.ts";

const now = Date.UTC(2026, 2, 1, 12), at = new Date(now).toISOString(), stale = new Date(now - 3600_000).toISOString();
const argv = ["move", "journal/index", "--part", "lead", "--to", "sky", "--check"];
const marker = "PRIVATE_MARKER";
function facts() {
  const login = (provider: string, digit: string) => ({
    key: "sub:" + digit.repeat(12), harness: "claude", named: true, live: true, kind: "subscription",
    place: { server: "local", provider, enabled: true, signedIn: true, signedAt: at, signInLabel: marker },
    room: { left: 60, source: "usage", at, windows: [{ name: "Weekly", left: 60, resetsAt: "" }] },
  });
  const agent = { id: "one", workspaceId: "work", labels: { role: "lead", project: "journal", mission: "index", gen: "1" },
    status: "idle", pendingPermissions: [] as unknown[], provider: "ink", currentModeId: "auto", model: "sonnet", thinkingOptionId: "high",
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
    files: [] as string[], fail: "", left: false, other: "", mirror: false, archived: false, changed: false };
}
type Facts = ReturnType<typeof facts>;
async function run(f: Facts, args = [...argv, "--json"], actual?: { page: unknown; dir: string }) {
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
    "one.json": { workspaceId: "work", id: f.agent.id, labels: f.agent.labels, lastStatus: "idle", archivedAt: f.archived ? at : null, provider: f.changed ? "other" : f.agent.provider }, "account-book.json": f.book, ".account-probes.json": { [f.probePlace]: { shown: [f.probe] } },
    ".account-memory.json": f.memory };
  const backend = resource({ label: "test.move.host", factory: () => only<Host>({
    say: (line: string) => { out += line + "\n"; }, err: (text: string) => { err += text; },
    read: (path: string) => { const name = path.split("/").at(-1)!; read(name); return actual ? readFileSync(join(actual.dir, name), "utf8") : JSON.stringify(files[name]) ?? null; },
    list: (path: string) => path.endsWith("/agents") ? ["day"] : path.endsWith("/day") ? (f.mirror ? [] : ["one.json"]) : f.files, leftBehind: () => f.left, exists: (p: string) => p.endsWith(".jsonl"), stat: () => null,
    farLeadOf: () => f.far ? { agentId: f.owner, serverId: "away", name: marker } : null, parkedOf: () => f.parked ? [{}] : [], heldOf: () => f.held ? [{}] : [],
  }) });
  const direct = resource({ label: "test.move.port", config: {}, factory: () => ({ open: async () => { read("open"); return home; } }) })({});
  const cfg = { ...loadConfig({ HOME: "fake", MISSION_CONFIG: "fake/absent" }), projects: { journal: "project" }, cacheDir: "disabled", otherHome: f.other };
  const app = mission({ cfg, host: hostOf({ backend }), paseo: direct });
  const scope = await createScope({ clock: makeTestClock({ now }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const code = await scope.run(app.main, { input: { argv: args, cwd: ".", agentId: "", taskActor: "", namesFile: { text: null } } });
    expect(out + err).not.toMatch(/PRIVATE_MARKER|private\/place|sub:|@|SyntaxError/);
    return { code, out, err, reads };
  } finally { await scope.close(); expect(writes).toEqual([]); }
}

const recentModel = "This model ran on that account a short time ago.";
const unseen = "No recent session shows this model on that account yet.";

test("move checks the exact idle lead without writing and prints the v1 review", async () => {
  const f = facts(), reply = await run(f);
  expect(reply.code).toBe(0);
  expect(reply.err).toBe("");
  const result = JSON.parse(reply.out);
  expect(result).toEqual({ version: 1, mission: "journal/index", part: "lead", from: "ink", to: "sky",
    checks: [ { code: "agent", ok: true, message: expect.any(String) },
      { code: "model", ok: true, message: recentModel }, { code: "account", ok: true, message: expect.stringContaining("60%") } ],
    stays: [{ kind: "workspace", name: expect.any(String), why: expect.any(String) }], canMove: true, checkId: expect.any(String), since: at });
  expect(JSON.parse((await run(f)).out).checkId).toBe(result.checkId);
  f.agent.labels.gen = "2";
  expect(JSON.parse((await run(f)).out).checkId).not.toBe(result.checkId);
  const plain = await run(f, argv);
  expect(plain.out).toContain("60%");
  expect(plain.out).toContain(recentModel);
  expect(plain.out).toContain("stay");
});

test("an unclaimed turn has no nextTurnPending field", async () => {
  const f = facts();
  Reflect.deleteProperty(f.agent, "nextTurnPending");
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
});

const installed = process.env.MISSION_TEST_PASEO_SERVER ?? join(homedir(), ".local/share/mission-daemon", "server-" + PIN);
const server = join(installed, "node_modules/@getpaseo/server/dist/server/server");
const haveWriters = existsSync(join(server, "session.js")) && existsSync(join(import.meta.dir, "../../app/node_modules/@tinkered/core"));
test.skipIf(!haveWriters && process.env.MISSION_TEST_NEED_PASEO !== "1")(`move accepts Paseo ${PIN} live and stored lists with the app and controller files`, async () => {
  const dir = mkdtempSync(join(tmpdir(), "move-read-"));
  try {
    const env = { HOME: dir, MISSION_CONFIG: join(dir, "mission.json"), MISSION_LEDGER_DIR: dir, PASEO_HOME: dir,
      CLAUDE_CONFIG_DIR: join(dir, "empty"), PATH: process.env.PATH, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
    const result = spawnSync(process.execPath, ["--no-install", "--no-env-file", join(import.meta.dir, "../fixtures/move-read.ts"), dir, server, String(now)], { env, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    const { live, stored, queue } = JSON.parse(readFileSync(join(dir, "answers.json"), "utf8"));
    const ids = ["ink", "sky"];
    const probes = probeBook({}, () => [], all => writeFileSync(join(dir, ".account-probes.json"), JSON.stringify(all), { mode: 0o600 }));
    probes.put("home", probesOf("home", ids.map(id => ({ id, status: "available", error: "", windows: [{ id: "five_hour", usedPct: 10, resetsAt: "" }] })), ids, ids, now), true);
    accountMemory(() => now, memoryFile(join(dir, ".account-memory.json"))).limits("home", [], ids);
    for (const page of [live, stored]) {
      expect(page.pageInfo).toMatchObject({ totalCount: 2, hasMore: false, nextCursor: null });
      const lead = page.entries.find(({ agent }: { agent: { id: string } }) => agent.id === "one").agent;
      expect(lead).toMatchObject({ status: "idle", pendingPermissions: [], waitingOn: 0 });
      expect(lead).not.toHaveProperty("nextTurnPending");
      const f = facts();
      f.queue = queue;
      const reply = await run(f, [...argv, "--json"], { page, dir });
      expect(JSON.parse(reply.out)).toMatchObject({ canMove: true });
      expect(reply.reads.filter(x => x === "agents" || x === "queue")).toEqual(["agents", "queue", "agents"]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);

function linked() {
  const f = facts();
  f.far = true;
  const local = f.book.servers[0]!;
  local.server = f.probePlace = "away";
  f.probe.host = "display name";
  for (const row of local.list) row.place.server = "away";
  return f;
}
test("move checks the exact lead on its own linked machine, with that machine’s evidence", async () => {
  const r = await run(linked());
  expect(r.reads.filter(x => x === "route")).toHaveLength(1);
  expect(r.reads).not.toContain("one.json");
  expect(JSON.parse(r.out).canMove).toBe(true);
});
const remoteBlocks: Record<string, (f: Facts) => void> = {
  silent: f => f.fail = "route", changed: f => f.routed = "different", absent: f => f.owner = "missing",
  busy: f => f.agent.status = "running", lost: f => f.fail = "agents",
  switched: f => f.firstProvider = "other",
  conflict: f => f.homeAgents.push({ ...f.agent, id: "other" }),
  homeProbe: f => f.probePlace = "home", waiting: f => f.memory.asks.push(["away\none", [{ at: now }]]),
  refused: f => f.memory.refused.push(["away\nsky", { at: now }]),
  out: f => f.memory.outs.push(["away", [["sky", { at: now, until: now + 1000 }]]]),
};
for (const [name, change] of Object.entries(remoteBlocks)) test("move on a linked machine blocks " + name, async () => {
  const f = linked(); change(f);
  const r = await run(f);
  expect(r.reads).toContain("route");
  expect(JSON.parse(r.out).canMove).toBe(false);
});

test("move prints a plain reason for stale usage", async () => {
  const f = facts(); f.sky.room.at = stale;
  expect((await run(f, argv)).out).toBe("The last login or usage check is too old.\n");
});

test("two home daemons say why the check cannot pick one lead", async () => {
  const f = facts(); f.other = "beside";
  expect((await run(f, argv)).out.trim()).toBe("Two Paseos run on this machine, so one lead can not be confirmed.");
  expect(JSON.parse((await run(f)).out).checks).toEqual([
    { code: "host", ok: false, message: "Two Paseos run on this machine, so one lead can not be confirmed." },
  ]);
});

const noProof: Record<string, (f: Facts) => void> = {
  noSession: f => f.agents.pop(), otherModel: f => f.used.runtimeInfo.model = "other",
  failed: f => f.used.lastError = marker, unused: f => f.used.lastUsage.outputTokens = 0,
  prior: f => f.used.lastUserMessageAt = stale, snapshot: f => f.used.updatedAt = stale,
};
for (const [name, change] of Object.entries(noProof)) test("model use is advisory: " + name, async () => {
  const f = facts(); change(f);
  const result = JSON.parse((await run(f)).out);
  expect(result.canMove).toBe(true);
  expect(result.checks).toContainEqual({ code: "model", ok: true, message: unseen });
  expect((await run(f, argv)).out).toContain(unseen);
});

test("the same model counts across modes and efforts, even with no effort selected on the lead", async () => {
  const f = facts();
  Object.assign(f.agent, { thinkingOptionId: undefined });
  f.used.runtimeInfo.modeId = "other";
  f.used.runtimeInfo.thinkingOptionId = "low";
  const result = JSON.parse((await run(f)).out);
  expect(result.canMove).toBe(true);
  expect(result.checks).toContainEqual({ code: "model", ok: true, message: recentModel });
});

test("with no target session, a model limit still blocks just that model, and a refusal blocks the login", async () => {
  const f = facts(); f.agents.pop();
  f.memory.models.push({ host: "home", id: "sky", model: "sonnet", at: now, until: now + 1000 });
  const limited = JSON.parse((await run(f)).out);
  expect(limited.canMove).toBe(false);
  expect(limited.checks.at(-1).code).toBe("room");
  f.agent.model = "opus";
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
  f.memory.refused.push(["home\nsky", { at: now }]);
  expect(JSON.parse((await run(f)).out).canMove).toBe(false);
});

test("a session that hit the model limit blocks the target even without a successful run", async () => {
  const f = facts();
  f.used.lastError = "You've hit your Sonnet limit · resets 3pm (UTC)";
  const result = JSON.parse((await run(f)).out);
  expect(result.canMove).toBe(false);
  expect(result.checks.at(-1).code).toBe("room");
});

test("a disabled source can leave for a different enabled login", async () => {
  const f = facts();
  Object.assign(f.config.ink, { enabled: false });
  f.book.servers[0]!.list[0]!.place.enabled = false;
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
});

const intent = (place: string, id: string) =>
  ".move-" + createHash("sha256").update(place + "\n" + id).digest("hex").slice(0, 32) + ".json";

test("an incomplete first linked roster cannot be repaired by a later read", async () => {
  const f = linked(); f.firstTotal = 3;
  expect(JSON.parse((await run(f)).out).canMove).toBe(false);
});

test("a newer login refusal stands even when a later idle session has no confirmed answer", async () => {
  const f = facts();
  f.probe.at = now - 3000;
  f.used.lastError = "API Error: 401";
  f.used.updatedAt = new Date(now - 2000).toISOString();
  f.used.lastUserMessageAt = f.used.updatedAt;
  const idle = { ...f.used, id: "three", lastError: "", updatedAt: at, lastUserMessageAt: at, lastUsage: { outputTokens: 0 } };
  f.agents.push(idle);
  const result = JSON.parse((await run(f)).out);
  expect(result.canMove).toBe(false);
  expect(result.checks.at(-1).code).toBe("refused");
});

test("only confirmed destination profiles are named", async () => {
  const args = argv.map(x => x === "sky" ? "unknown-" + marker : x);
  for (const fail of ["open", "config", ""]) {
    const f = facts(); f.fail = fail;
    const r = JSON.parse((await run(f, [...args, "--json"])).out);
    expect(r.canMove).toBe(false);
    expect(r.to).toBe("");
    expect((await run(f, args)).out).not.toContain(marker);
  }
});

test("other agents, other machines and temporary intents leave this lead free", async () => {
  const f = facts();
  f.files.push(intent("home", "other"), intent("away", "one"), intent("home", "one") + ".tmp");
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
});

test("the six-hour hold names the move, expires on time and leaves open asks pending", async () => {
  const f = facts(), ask = { from: "before", to: "ink", at: now - 7 * 3600000, failed: false };
  f.memory.asks.push(["home\none", [ask]]);
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
  ask.at = now - 6 * 3600000;
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
  ask.at = now - 3600000;
  expect((await run(f, argv)).out).toContain("moved at 2026-03-01T11:00Z and stays there for 6 h");
  ask.failed = true;
  expect((await run(f, argv)).out.trim()).toBe("Another account switch may still be in progress.");
  ask.failed = false; ask.to = "sky";
  expect((await run(f, argv)).out.trim()).toBe("Another account switch may still be in progress.");
});

test("only the selected lead’s queue is read", async () => {
  const result = await run(facts(), argv);
  expect(result.reads.filter(x => x.startsWith("queue/"))).toEqual(["queue/one"]);
});

test("the good answer only holds for this moment", async () => {
  const result = await run(facts(), argv);
  expect(result.out).toContain("The lead can move to sky now, with 60% left. This holds only for this moment: the move itself looks again.");
});

test("Codex compares its own login folders", async () => {
  const f = facts();
  for (const row of f.book.servers[0]!.list) row.harness = "codex";
  const env = { CODEX_HOME: "other" };
  Object.assign(f.config.ink, { extends: "codex", env: { CODEX_HOME: "first" } });
  Object.assign(f.config.sky, { extends: "codex", env });
  expect(JSON.parse((await run(f)).out).canMove).toBe(true);
  env.CODEX_HOME = "first";
  expect(JSON.parse((await run(f)).out).canMove).toBe(false);
});

const blocked: Record<string, (f: Facts) => void> = {
  bornDoer: f => Object.assign(f.agent, { metadata: { mission: { role: "doer" } } }),
  bornReviewer: f => Object.assign(f.agent, { metadata: { mission: { role: "reviewer" } } }),
  pendingTurn: f => f.agent.nextTurnPending = true,
  invalidPending: f => Object.assign(f.agent, { nextTurnPending: null }),
  wrongPendingField: f => Object.assign(f.agent, { nextTurnPending: "true" }),
  wrongCount: f => Object.assign(f.agent.backgroundWork, { count: "1" }),
  wrongWait: f => Object.assign(f.agent, { waitingOn: "0" }),
  waiting: f => f.agent.waitingOn = 1,
  active: f => Object.assign(f.agent, { activeTurn: { turnId: "active" } }),
  total: f => Object.assign(f.pageInfo, { totalCount: 3 }),
  startsDuringQueue: f => f.onQueue = () => { f.agent.status = "running"; },
  generationDuringQueue: f => f.onQueue = () => { f.agent.labels.gen = "2"; },
  changesDuringQueue: f => f.onQueue = () => { f.agent.currentModeId = "other"; },
  busyDuringQueue: f => f.onQueue = () => { f.agent.waitingOn++; },
  newLeadDuringQueue: f => f.onQueue = () => { f.agents.push({ ...f.agent, id: "extra" }); },
  future: f => f.probe.at = now + 1,
  oldList: f => f.book.servers[0]!.at = stale,
  mirror: f => f.mirror = true, archived: f => f.archived = true, changed: f => f.changed = true,
  incomplete: f => f.pageInfo.hasMore = true, noPage: f => Object.assign(f, { pageInfo: undefined }),
  noWaitCount: f => Object.assign(f.agent, { waitingOn: undefined }),
  badEnabled: f => Object.assign(f.config.sky, { enabled: null }),
  unknownWork: f => Object.assign(f.agent, { pendingPermissions: undefined }),
  badReset: f => f.sky.room.windows[0]!.resetsAt = "unknown",
  badName: f => f.agent.provider = "sk-PRIVATE_MARKER",
  missing: f => f.agents = [], ambiguous: f => f.agents.push({ ...f.agent, id: "two" }),
  held: f => f.held = true, parked: f => f.parked = true, linked: f => f.far = true, retired: f => f.left = true,
  second: f => f.other = "beside", turn: f => f.agent.status = "running", ask: f => f.agent.pendingPermissions.push({}),
  background: f => f.agent.backgroundWork.count++, queue: f => f.queue.items.push({}), paused: f => f.queue.held = true,
  unsupported: f => f.support = false, unclear: f => Object.assign(f.queue, { items: null }),
  same: f => f.agent.provider = "sky", alias: f => f.sky.key = "sub:" + "1".repeat(12),
  shared: f => f.config.sky.env.CLAUDE_CONFIG_DIR = "ink", tool: f => f.config.sky.extends = "codex",
  disabled: f => f.config.sky.enabled = false, bookDisabled: f => f.sky.place.enabled = false,
  unknown: f => f.book.servers = [], wrong: f => f.book.home = "other", anonymous: f => f.sky.named = false,
  old: f => f.sky.room.at = stale, login: f => f.sky.place.signedIn = false, expired: f => f.sky.place.signedAt = stale,
  missingWindow: f => f.sky.room.windows = [], unknownWindow: f => Object.assign(f.sky.room.windows[0]!, { left: null }),
  full: f => f.sky.room.windows[0]!.left = 2, bad: f => f.probe.ok = false, stale: f => f.probe.at = 1,
  out: f => f.memory.outs.push(["home", [["sky", { at: now, until: now + 1000 }]]]),
  refused: f => f.memory.refused.push(["home\nsky", { at: now }]),
  limit: f => f.memory.models.push({ host: "home", id: "sky", model: "sonnet", at: now, until: now + 1000 }),
  switch: f => f.memory.asks.push(["home\none", [{ from: "ink", to: "sky", at: now }]]),
  interrupted: f => f.files.push(intent("home", "one")),
  launch: f => f.files.push(".index.home-launch"), malformed: f => f.memory.version = 2,
  raw: f => f.agent.provider = "/private/place",
};
for (const [name, change] of Object.entries(blocked)) test("move blocks " + name, async () => {
  const f = facts(); change(f);
  const reply = await run(f), result = JSON.parse(reply.out);
  expect(result.canMove).toBe(false);
  expect(result.checks.some((row: any) => row.ok === false && row.message.endsWith("."))).toBe(true);
});
for (const name of ["open", "agents", "one.json", "queue", "config", "account-book.json", ".account-memory.json", ".account-probes.json"]) {
  test("move leaves no trace when a read fails at " + name, async () => {
    const f = facts(); f.fail = name;
    const reply = await run(f);
    expect(reply.reads).toContain(name);
    expect(JSON.parse(reply.out).canMove).toBe(false);
  });
}
test("move refuses an action, unsupported parts and unsafe words before opening a daemon", async () => {
  const result = await run(facts(), argv.slice(0, -1));
  expect(result.code).not.toBe(0);
  expect(result.reads).toEqual([]);
  expect(result.err.trim()).toBe("Moving is not available yet, only the check.");
  for (const args of [argv.map(x => x === "lead" ? "machine" : x), argv.map(x => x === "lead" ? "doer-2" : x),
    argv.map(x => x === "sky" ? "/private/place" : x), [...argv, "--check"]]) {
    const r = await run(facts(), args);
    expect(r.code).not.toBe(0);
    expect(r.reads).not.toContain("open");
  }
});

test("move at the CLI leaves the fake home unchanged even with telemetry configured", () => {
  const home = mkdtempSync(join(tmpdir(), "move-"));
  try {
    const config = join(home, "settings");
    mkdirSync(join(home, "journal"));
    writeFileSync(config, JSON.stringify({ projects: { journal: join(home, "journal") }, telemetry: { logs: "invalid" } }));
    const env = { HOME: home, MISSION_CONFIG: config, MISSION_LEDGER_DIR: home, PASEO_HOME: join(home, "absent"),
      CLAUDE_CONFIG_DIR: join(home, "empty"), PATH: process.env.PATH, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
    for (const a of [argv.slice(0, -1), [...argv, "--json"]]) {
      const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "cmds/mission.ts", ...a], { encoding: "utf8", env });
      expect(r.stderr).not.toContain(home);
      if (a.includes("--json")) expect(JSON.parse(r.stdout).canMove).toBe(false);
      expect(readdirSync(home).sort()).toEqual(["journal", "settings"]);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});


test("a broken far caller record gives only the fixed CLI error", () => {
  const home = mkdtempSync(join(tmpdir(), "move-caller-"));
  try {
    writeFileSync(join(home, ".lead-tokens.json"), marker);
    const env = { HOME: home, MISSION_CONFIG: join(home, "settings"), MISSION_LEDGER_DIR: home,
      PASEO_HOME: join(home, "absent"), CLAUDE_CONFIG_DIR: join(home, "empty"), PATH: process.env.PATH,
      MISSION_FAR_MISSION: "journal/index", MISSION_FAR_HOST: "away", PASEO_AGENT_ID: "one", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
    const r = spawnSync(process.execPath, ["--no-install", "--no-env-file", "cmds/mission.ts", ...argv, "--json"], { encoding: "utf8", env });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr === "The move check could not finish.\n").toBe(true);
    expect(readdirSync(home)).toEqual([".lead-tokens.json"]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("a second active lead record prevents choosing a route", () => {
  const dir = mkdtempSync(join(tmpdir(), "move-owner-"));
  try {
    const mission = "journal/index", one = { mission, agentId: "one", serverId: "away" };
    const file = join(dir, ".lead-tokens.json");
    writeFileSync(file, JSON.stringify({ leads: { one } }));
    expect(moveOwner(dir).farLeadOf!(mission)?.agentId).toBe("one");
    writeFileSync(file, JSON.stringify({ leads: { one, two: { ...one, agentId: "two" } } }));
    expect(() => moveOwner(dir).farLeadOf!(mission)).toThrow("More than one lead");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
