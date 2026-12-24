import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { keepAccounts } from "../server/rotation.ts";
import { doerCredentials } from "../server/remote-doer.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", boss = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const now = Date.parse("2026-12-24T08:00:00Z"), at = new Date(now - 60000).toISOString();
function world(host = "home") {
  const dir = mkdtempSync(join(tmpdir(), "heal-"));
  roots.push(dir);
  const cfg: Config = { projects: { p: dir }, ledgerDir: dir, lead: "claude", mode: "", thinking: "", reporterThinking: "", ctxMax: 1,
    checkTimeout: "1", checkTimeoutRun: "1", home: dir, paseoHome: dir, claudeHome: dir, cacheDir: dir, worktrees: {},
    rotation: { accounts: ["claude", "other"], switchAt: 95 } };
  mkdirSync(join(dir, "p"));
  mkdirSync(join(dir, "docs/handoff"), { recursive: true });
  const page = (s: string) => writeFileSync(join(dir, "docs/handoff/m.md"), s);
  page("Doer: " + id + " (12-24)");
  const row = { kind: "leg", leg: "task", state: "now", review: "building", owner: "paseo-aaaaaaa" + (host === "home" ? "" : "@srv"), worker: id };
  const ledger = (...extra: object[]) => writeFileSync(join(dir, "p/m.jsonl"), [row, ...extra].map(x => JSON.stringify(x)).join("\n") + "\n");
  ledger();
  const a: PortAgent = { id, title: null, createdAt: at, updatedAt: at, status: "running", busy: true, workspaceId: "w", cwd: dir, background: false,
    labels: { project: "p", mission: "m", role: "doer" }, metadata: { mission: { key: "p/m", role: "doer", workspace: "w", by: boss } },
    provider: "claude", model: "model", mode: "auto" };
  const lead = { ...a, id: boss, status: "idle", busy: false, labels: { ...a.labels, role: "lead" }, metadata: { mission: { key: "p/m", workspace: "w" } } };
  const home: PortAgent[] = [lead], far: PortAgent[] = [];
  (host === "home" ? home : far).push(a);
  const creds = doerCredentials(dir);
  if (host !== "home") creds.issue({ mission: "p/m", agentId: id, createdAt: at, serverId: host });
  const events: any[] = [];
  const f = { listed: true, full: true, fail: false, installed: ["claude","other"], modes: ["auto-review"], target: 10 };
  const port = (name: string, rows: PortAgent[]) => ({
    queued: async () => false, agents: async () => structuredClone(rows), workspaces: async () => [{ id: "w", dir }],
    providers: async () => f.installed, providerBases: async () => ({ other: "codex" }),
    providerModes: async () => ({ other: f.modes, claude: ["auto"] }),
    usage: async () => ["claude","other"].map((account, i) => ({ id: account, status: "available", error: "",
      windows: [{ id: "5h", usedPct: i ? f.target : f.full ? 97 : 10, resetsAt: "" }] })),
    switchProvider: async (to: string, opts: object, text: string) => { if (f.fail) throw Error("offline"); events.push({ name, to, opts, text }); },
    send: async (to: string, text: string, opts: object) => { if (f.fail) throw Error("offline"); events.push({ name, to, opts, text }); },
  }) as unknown as PaseoPort;
  const local = port("home", home), linked = port("srv", far);
  const keeper = () => keepAccounts({ cfg, now: () => now, everyMs: 0, ports: async () => ({
    listed: f.listed, ports: [{ id: "home", name: "home", port: local }, { id: "srv", name: "remote", port: linked }], close: async () => {},
  }) });
  return { a, lead, cfg, f, dir, home, far, local, linked, creds, row, page, ledger, keeper, events };
}

for (const host of ["home","srv"]) test("assigned doer moves only on its owner and once across retries and restart " + host, async () => {
  const { events, f, keeper } = world(host);
  const k = keeper();
  f.fail = true;
  await k.look();
  expect(events).toHaveLength(0);
  f.fail = false;
  await Promise.all([k.look(), k.look()]);
  await k.look();
  await keeper().look();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ name: host, to: id, opts: { provider: "other", mode: "auto-review", model: null } });
  expect(events[0].text).toContain("Mission doer");
  expect(events[0].text).toContain("p/m");
});

test("limit reset queues one doer resume only after reset and retries a rejected send", async () => {
  const { a, events, f, keeper } = world();
  Object.assign(a, { status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 + 30) });
  f.full = false; f.target = 100;
  const k = keeper();
  await k.look();
  expect(events).toHaveLength(0);
  a.lastError = "usage limit reached|" + (now / 1000 - 5);
  const next = keeper();
  f.fail = true; await next.look(); f.fail = false;
  await next.look(); await next.look();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ to: id, opts: { steer: false } });
  expect(events[0].text).toContain("Mission doer");
});

test("linked lead's doer requires exact current registration and host ledger", async () => {
  const { events, home, far, creds, ledger, keeper, dir, linked } = world("srv");
  creds.withdraw(id);
  far.push(home.pop()!);
  far[0]!.labels["paseo.parent-agent-id"] = boss;
  ledger({ kind: "step", stream: "-", text: "host: srv (main folder " + dir + " there; gen 1)" });
  const k = keeper();
  await k.look();
  expect(events).toHaveLength(0);
  tokenStore(leadTokensFile(dir)).mint({ agentId: boss, mission: "p/m", serverId: "srv", name: "srv" });
  await k.look();
  expect(events).toHaveLength(0);
  linked.workspaces = async () => [{ id: "w", dir, name: "m", createdAt: at, background: false,
    metadata: { "mission.onHost": "p/m", "mission.host": "srv" } }];
  await k.look();
  expect(events).toHaveLength(1);
  expect(events[0].name).toBe("srv");
});

test("deny missing, conflicting or changed evidence", async () => {
  const cases: ((w: ReturnType<typeof world>) => void)[] = [
    w => { w.cfg.rotation = undefined; }, w => { w.cfg.doerModes = ["auto"]; }, w => { w.f.modes = ["auto"]; },
    w => { w.f.installed = ["claude"]; }, w => { w.local.usage = async () => []; },
    w => { w.local.queued = async () => { w.cfg.rotation = undefined; return false; }; },
    w => { w.f.listed = false; }, w => { w.local.queued = async () => true; }, w => { w.a.labels.role = "lead"; },
    w => { w.ledger({ kind: "step", stream: "-", text: "decided: doer " + id + " stop: withdrawn" }); },
    w => { w.a.asks = [{ id: "1", name: "Edit", kind: "tool" }]; }, w => { w.a.metadata.mission = {}; },
    w => { w.a.labels.role = "helper"; }, w => { w.a.cwd = "/elsewhere"; }, w => { w.a.workspaceId = "stale"; },
    w => { w.page("Doer: another"); }, w => { w.home.pop(); }, w => { w.far.push(w.a); },
    w => { w.ledger({ ...w.row, worker: boss }); }, w => { w.ledger({ ...w.row, waits: "missing" }); },
    w => { w.ledger({ ...w.row, review: "ready" }); }, w => { w.ledger({ ...w.row, owner: "paseo-unknown" }); },
    w => { w.ledger({ kind: "step", stream: "-", text: "host: elsewhere" }); },
    w => { w.ledger({ kind: "step", stream: "-", text: "retired: parked" }); },
    ...["cut","done","ask","next"].map(state => (w: ReturnType<typeof world>) => w.ledger({ ...w.row, state })),
    ...["idle","closed","stopped","archived","ended","detached","error"].map(status => (w: ReturnType<typeof world>) => {
      Object.assign(w.a, { status, busy: false, lastError: status === "error" ? "cancelled" : status === "idle" ? "" : "usage limit" });
    }),
    w => { const read = w.local.usage!; let count = 0; w.local.usage = async () => { if (++count > 1) w.f.full = false; return read(); }; },
    w => { const read = w.local.agents; let count = 0; w.local.agents = async v => { if (++count > 1) w.ledger({ ...w.row, state: "cut" }); return read(v); }; },
  ];
  for (const change of cases) {
    const w = world(); change(w); await w.keeper().look(); expect(w.events, String(change)).toEqual([]);
  }
  const w = world("srv"); w.creds.withdraw(id); await w.keeper().look(); expect(w.events).toEqual([]);
});

test("a second doer retains its own tree and same-harness settings, without falling back to the lead workspace", async () => {
  const w = world(), first = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  w.home.push({ ...structuredClone(w.a), id: first, createdAt: new Date(now - 120000).toISOString(), status: "closed" });
  w.page("Doer: " + first + " (12-24); second: " + id + " (12-24) separate tests");
  w.a.cwd = w.dir + "/second";
  w.a.workspaceId = "second";
  w.a.metadata.mission = { key: "p/m", workspace: "second", role: "doer" };
  w.local.workspaces = async () => [{ id: "second", dir: w.a.cwd, name: "second", createdAt: at, background: false, metadata: {} }];
  w.local.providerBases = async () => ({ other: "claude" });
  w.f.modes = ["auto"];
  const k = w.keeper();
  await k.look();
  expect(w.events).toEqual([]);
  w.ledger({ kind: "step", stream: "-", text: "doer worktree: " + w.a.cwd + " on m-m-d2 for " + id });
  await k.look();
  expect(w.events).toHaveLength(1);
  expect(w.events[0]).toMatchObject({ to: id, opts: { provider: "other", model: "model", mode: "auto" } });
});

test("an exhausted idle doer moves on a confirmed limit, a late permission request or a withdrawn grant blocks it", async () => {
  for (const change of ["permission", "grant", "none"]) {
    const w = world("srv");
    Object.assign(w.a, { status: "idle", busy: false, lastError: "usage limit reached|" + (now / 1000 + 100) });
    w.f.full = false;
    w.linked.queued = async () => {
      if (change === "permission") w.a.asks = [{ id: "1", name: "Edit", kind: "tool" }];
      if (change === "grant") w.creds.withdraw(id);
      return false;
    };
    await w.keeper().look();
    expect(w.events.length).toBe(change === "none" ? 1 : 0);
  }
});

test("a running switch uses the daemon queue and the original agent id", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  const w = world(), calls: any[] = [];
  w.local.switchProvider = portOn({ switchAgentProvider: async (...args: any[]) => { calls.push(args); } }).switchProvider!;
  await w.keeper().look();
  expect(calls).toHaveLength(1);
  expect(calls[0][0]).toBe(id);
  expect(calls[0][1]).toMatchObject({ activeTurnBehavior: "queue", provider: "other", modeId: "auto-review" });
});

test("the common fallback preserves review, never promotes Codex default permissions", async () => {
  for (const mode of ["auto", "auto-review"]) {
    const w = world();
    w.a.mode = mode;
    w.cfg.rotation = { accounts: ["claude"], fallback: ["other"], switchAt: 95 };
    w.a.provider = "other";
    w.f.full = false; w.f.target = 100;
    await w.keeper().look();
    if (mode === "auto") expect(w.events).toEqual([]);
    else {
      expect(w.events).toHaveLength(1);
      expect(w.events[0].opts).toMatchObject({ mode: "auto", provider: "claude", model: null });
    }
  }
});
