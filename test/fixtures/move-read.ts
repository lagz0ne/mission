// Run in a child. The app pins its own Tinker, just as in app/vite.config.ts.
// Only the stores, the usage answers and the two idle agents are fakes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, server, instant] = process.argv.slice(2);
if (!dir || dir !== process.env.HOME || !server || !instant) throw new Error("Expected a test home, server package and clock");
const now = Number(instant);
const { Session } = await import(join(server, "session.js"));
const { AgentDirectory, createFetchAgentsPager } = await import(join(server, "agent/directory.js"));
const { AgentManager } = await import(join(server, "agent/agent-manager.js"));
const { AgentBackgroundWorkStore } = await import(join(server, "agent/background-work/index.js"));
const { toStoredAgentRecord } = await import(join(server, "agent/agent-projections.js"));
const { createAgentMessageDelivery } = await import(join(server, "agent/agent-messages/delivery.js"));

const agents = ["ink", "sky"].map((provider, i) => ({
  id: i ? "two" : "one", provider, workspaceId: "work", cwd: dir, lifecycle: "idle", config: { model: "sonnet" },
  labels: i ? { role: "chat" } : { role: "lead", project: "journal", mission: "index", gen: "1" },
  createdAt: new Date(now), updatedAt: new Date(now), availableModes: [], pendingPermissions: new Map(), attention: { requiresAttention: false },
}));
const records = agents.map(a => toStoredAgentRecord(a));
writeFileSync(join(dir, "one.json"), JSON.stringify(records[0]));

// Use both paths of fetchAgents without constructing a daemon or opening a session.
const manager = Object.assign(Object.create(AgentManager.prototype), {
  listAgents: () => agents, backgroundWork: new AgentBackgroundWorkStore(), effectiveOptionsFor: () => ({}),
});
const storage = { get: (id: string) => records.find(r => r.id === id), listActive: () => records };
const session = Object.assign(Object.create(Session.prototype), { agentStorage: storage, agentManager: manager, agentsPager: createFetchAgentsPager() });
session.agentDirectory = new AgentDirectory({
  manager, storage, projectLive: (a: unknown) => session.buildAgentPayload(a),
  projectStored: (r: unknown) => session.buildStoredAgentPayload(r, new Set(["ink", "sky"])),
  isProviderVisible: () => true, isStoredProviderAvailable: () => true, resolveProjectPlacement: () => ({ projectKey: "journal" }),
});
const list = () => session.listFetchAgentsEntries({ type: "fetch_agents_request", filter: { includeBackground: true } }, true, { includeProjectless: true });
const live = await list();
manager.listAgents = () => [];
const stored = await list();
const queue = await createAgentMessageDelivery({ store: { listByRecipient: async () => [] } }).list("one");
writeFileSync(join(dir, "answers.json"), JSON.stringify({ live, stored, queue }));

// Let the real Accounts scan decide what goes into account-book.json.
const app = join(import.meta.dir, "../../app");
const core = join(app, "node_modules/@tinkered/core/dist");
Bun.plugin({ name: "app-core", setup(build) {
  build.onResolve({ filter: /^@tinkered\/core$/ }, () => ({ path: join(core, "index.mjs") }));
} });
const { createScope } = await import(join(core, "index.mjs"));
const { preset, makeTestClock } = await import(join(core, "testing.mjs"));
const { hostOf } = await import(join(app, "../src/mission/deps.ts"));
const { disk } = await import(join(app, "../server/disk.ts"));
const { accountBook } = await import(join(app, "src/paseo/account-live.server.ts"));
const { paseoServer, link } = await import(join(app, "src/paseo/bridge.server.ts"));
const { missionPage } = await import(join(app, "src/board/page.server.ts"));
const env = { HOME: dir, APP_ONE_PLACE: "1", APP_STATE_DIR: dir, MISSION_CONFIG: join(dir, "mission.json") };
const providers = Object.fromEntries(agents.map(({ provider }) => [provider, { extends: "claude", env: { CLAUDE_CONFIG_DIR: join(dir, provider) } }]));
const call = async (method: string, [arg]: { agentId?: string }[] = []) => {
  const self = { serverId: "local", label: "Home" };
  switch (method) {
    case "listHosts": return { self, hosts: [] };
    case "getLastServerInfoMessage": return self;
    case "getProvidersSnapshot": return { entries: agents.map(({ provider }) => ({ provider, models: [], status: "ready" })) };
    case "getDaemonConfig": return { config: { providers } };
    case "fetchAgents": return live;
    case "listUsageReports": return { reports: agents.filter(a => !arg?.agentId || arg.agentId === a.id).map(a => ({
      id: "claude:" + a.provider, sourceId: "claude", sourceLabel: "Claude", account: { label: "Sample" },
      fetchedAt: new Date(now).toISOString(), report: { status: "available", windows: [
        { id: "session", label: "Session", usedPct: 40, resetsAt: new Date(now + 3600_000).toISOString() },
      ] },
    })) };
    default: throw new Error(method);
  }
};
const scope = await createScope({ clock: makeTestClock({ now }), capsules: [
  paseoServer({ url: "ws://test/ws", env }),
  missionPage({ env, ledgers: join(dir, "ledgers"), host: hostOf({ backend: disk }) }),
], presets: [preset(link, async () => ({ call, watch: () => () => {}, watchSpaces: () => () => {} }))] }).ready;
try { await scope.run(accountBook, { input: {} }); } finally { await scope.close(); }
