import { missedDoers } from "../server/doer-heal.ts";
import { RecoveryRefused } from "../server/recovery-receipt.ts";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { type AccountMemory, accountMemory, memoryFile } from "../server/account-memory.ts";
import { LOOKS, moveFiles, type MoveStore } from "../server/interrupt.ts";
import { launchStore } from "../server/core/launch-store.ts";
import { type CodexWatchPort, keepCodexWatch } from "../server/codex-watch.ts";
import { keepAccounts } from "../server/rotation.ts";
import { doerCredentials } from "../server/remote-doer.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { Config, PaseoPort, PortAgent } from "../src/mission/types.ts";
import { requestFile, requestIdOf, requestText, type Saved } from "../shared/move-request.ts";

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
  const events: any[] = [], logs: string[] = [], clock = { now };
  const f = { listed: true, full: true, fail: false, installed: ["claude","other"], modes: ["auto-review"], target: 10 };
  const port = (name: string, rows: PortAgent[]) => ({
    queued: async () => false, agents: async () => structuredClone(rows), workspaces: async () => [{ id: "w", dir }],
    providers: async () => f.installed, providerBases: async () => ({ other: "codex" }),
    providerModes: async () => ({ other: f.modes, claude: ["auto"] }),
    usage: async () => ["claude","other"].map((account, i) => ({ id: account, status: "available", error: "",
      windows: [{ id: "5h", usedPct: i ? f.target : f.full ? 97 : 10, resetsAt: "" }] })),
    switchProvider: async (to: string, opts: object, text: string) => { if (f.fail) throw new RecoveryRefused("offline before dispatch"); events.push({ name, to, opts, text }); },
    send: async (to: string, text: string, opts: object) => { if (f.fail) throw new RecoveryRefused("offline before dispatch"); events.push({ name, to, opts, text }); },
  }) as unknown as PaseoPort;
  const local = port("home", home), linked = port("srv", far);
  // the linked host's shell is this machine's here
  const term = async () => ({ run: async (script: string, args: string[]) => { const p = Bun.spawnSync(["sh", "-c", script, "mission-term", ...args]); return { code: p.exitCode, out: p.stdout.toString() }; }, close: async () => {} });
  const keeper = (memory?: AccountMemory, moves: MoveStore = moveFiles(dir)) => keepAccounts({ cfg, moves, term, ...(memory ? { memory } : {}), say: line => logs.push(line), now: () => clock.now, everyMs: 0, ports: async () => ({
    listed: f.listed, ports: [{ id: "home", name: "home", port: local }, { id: "srv", name: "remote", port: linked }], close: async () => {},
  }) });
  return { a, lead, cfg, f, dir, home, far, local, linked, creds, row, page, ledger, keeper, events, logs, clock };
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

test("a doer does not go to an account that the other keeper read full after the second reading was asked for, and that stays known", async () => {
  const w = world(), clock = w.clock, memory = accountMemory(() => clock.now), reset = new Date(now + 82 * 3_600_000).toISOString(), first = w.local.usage!, modes = w.local.providerModes!;
  const week = (usedPct: number) => [{ id: "weekly", usedPct, resetsAt: reset }];
  let reads = 0;
  w.local.usage = async () => { reads++; return (await first()).map((u) => (u.id === "other" ? { ...u, windows: week(10) } : u)); };
  // it answers after the second reading, and the watch has read the account in between
  w.local.providerModes = async (ids) => {
    if (reads === 2) { clock.now += 1000; memory.full("home", [{ id: "other", status: "available", error: "", windows: week(98) }], 95); clock.now += 1000; }
    return modes(ids);
  };
  await w.keeper(memory).look();
  expect(reads).toBe(2);
  expect(memory.full("home", null, 95).map((l) => [l.id, l.why])).toEqual([["other", "weekly was at 98 % when it was last read"]]);
  expect(w.events).toEqual([]);
});

test("a doer that a person moves is left alone, another can move on that Paseo", async () => {
  const w = world(), requestId = requestIdOf("a".repeat(64)), time = new Date(now).toISOString();
  const save = (more: Partial<Saved>) => writeFileSync(join(w.dir, requestFile(requestId)), requestText({ version: 1, requestId, checkId: "a".repeat(64), mission: "p/m", part: "doer", from: "claude", to: "claude-b", place: "home", server: "s", agentId: id, born: at, gen: "", workspace: "w",
    logins: ["1", "2"], model: null, mode: null, thinking: null, last: "", state: "pending", code: "turn", revision: 1, at: time, since: time, looked: time, asked: "account-" + requestId, ...more }));
  save({}); await w.keeper().look(); expect(w.events).toHaveLength(0);
  expect(w.logs.filter((l) => l.includes("a person asked to move it"))).toHaveLength(1);
  save({ state: "moving", code: "switch", sent: time }); await w.keeper().look(); expect(w.events).toHaveLength(0);
  save({ agentId: "another", state: "moving", code: "switch", sent: time }); await w.keeper().look(); expect(w.events).toHaveLength(1);
});

test("a doer that a person moved stays there for 6 hours, unless a turn failed there since; it does not go back either", async () => {
  const w = world(), memory = accountMemory(() => w.clock.now); memory.person("home", w.a, "ink", "claude");
  // full, with no failed turn
  await w.keeper(memory).look(); expect(w.events).toEqual([]); expect(w.logs.filter((l) => l.includes("a person moved it to claude"))).toHaveLength(1);
  Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached", updatedAt: new Date(now + 1000).toISOString() }); w.clock.now += 5000;
  await w.keeper(memory).look(); expect(w.events).toHaveLength(1);
  const back = world(), m = accountMemory(() => back.clock.now); m.person("home", back.a, "other", "claude"); Object.assign(back.a, { status: "error", busy: false, lastError: "usage limit reached", updatedAt: new Date(now + 1000).toISOString() }); back.clock.now += 5000;
  await back.keeper(m).look(); expect(back.events).toEqual([]);
  const later = world(), l = accountMemory(() => later.clock.now); l.person("home", later.a, "ink", "claude"); later.clock.now += 6 * 3_600_000; await later.keeper(l).look(); expect(later.events).toHaveLength(1);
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

test("a doer on a linked host that Paseo closed after an idle hour is told to go on once when its limit ended", async () => {
  const w = onHost();
  Object.assign(w.a, { status: "closed", busy: false, lastError: "usage limit reached|" + (now / 1000 + 30) });
  w.f.full = false; w.f.target = 100;
  await w.keeper().look();
  expect(w.events).toEqual([]);
  w.a.lastError = "usage limit reached|" + (now / 1000 - 5);
  const k = w.keeper();
  await k.look(); await k.look();
  expect(w.events).toHaveLength(1);
  expect(w.events[0]).toMatchObject({ name: "srv", to: id, opts: { steer: false } });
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
  const stopped = (w: ReturnType<typeof world>) => Object.assign(w.a, { status: "idle", busy: false, lastError: "usage limit reached|" + (now / 1000 + 100) });
  const cases: ((w: ReturnType<typeof world>) => void)[] = [
    w => { w.cfg.rotation = undefined; }, w => { w.cfg.doerModes = ["auto"]; }, w => { w.f.modes = ["auto"]; },
    w => { w.f.installed = ["claude"]; }, w => { w.local.usage = async () => []; },
    w => { w.local.queued = async () => { w.cfg.rotation = undefined; return false; }; },
    w => { w.f.listed = false; }, w => { w.local.queued = async () => true; }, w => { w.a.labels.role = "lead"; },
    w => { w.ledger({ kind: "step", stream: "-", text: "decided: doer " + id + " stop: withdrawn" }); },
    w => { w.a.asks = [{ id: "1", name: "Edit", kind: "tool" }]; }, w => { w.a.metadata.mission = {}; },
    w => { w.a.labels.role = "helper"; }, w => { w.a.cwd = "/elsewhere"; }, w => { w.a.workspaceId = "stale"; },
    w => { w.page("Doer: another"); }, w => { w.home.splice(w.home.indexOf(w.lead as PortAgent), 1); }, w => { w.far.push(w.a); },
    ...[{ worker: boss }, { waits: "missing" }, { review: "ready" }, { owner: "paseo-unknown" }].map(x => (w: ReturnType<typeof world>) => { stopped(w); w.ledger({ ...w.row, ...x }); }),
    w => { w.ledger({ kind: "step", stream: "-", text: "host: elsewhere" }); },
    w => { w.ledger({ kind: "step", stream: "-", text: "retired: parked" }); },
    ...["cut","done","ask","next"].map(state => (w: ReturnType<typeof world>) => { stopped(w); w.ledger({ ...w.row, state }); }),
    ...["idle","closed","stopped","archived","ended","detached","error"].map(status => (w: ReturnType<typeof world>) => {
      Object.assign(w.a, { status, busy: false, lastError: status === "error" ? "cancelled" : status === "idle" ? "" : "usage limit" });
    }),
    w => { const read = w.local.usage!; let count = 0; w.local.usage = async () => { if (++count > 1) w.f.full = false; return read(); }; },
    w => { stopped(w); const read = w.local.agents; let count = 0; w.local.agents = async v => { if (++count > 1) w.ledger({ ...w.row, state: "cut" }); return read(v); }; },
  ];
  for (const change of cases) {
    const w = world(); change(w); await w.keeper().look(); expect(w.events, String(change)).toEqual([]);
  }
  const w = world("srv"); w.creds.withdraw(id); await w.keeper().look(); expect(w.events).toEqual([]);
});

/** The book of places as a start or an adopt leaves it (shared/crew.ts), one for each. */
function book(dir: string, ...places: { agentId: string; [k: string]: unknown }[]) {
  writeFileSync(join(dir, "p/.m.crew"), JSON.stringify({ version: 1, mission: "p/m", places: places.map((p) => ({ request: "r-" + p.agentId, state: "live", serverId: "srv", workspaceId: "w", dir: "", branch: "", reason: "", how: "start", by: boss, at, ...p })) }) + "\n");
}

/** A lead on the linked host with its token and the ledger's words of it, as a start there leaves them. The clone at home is old: its page
 *  has no Doer line, or an earlier doer's. */
function onHost(page = "# m\n\nRoad: one leg.\n") {
  const w = world("srv"), row = { ...w.row, owner: "paseo-aaaaaaa@srv" }, step = (text: string) => ({ kind: "step", stream: "-", text });
  w.creds.withdraw(id);
  w.far.push(w.home.pop()!);
  w.a.labels["paseo.parent-agent-id"] = boss;
  tokenStore(leadTokensFile(w.dir)).mint({ agentId: boss, mission: "p/m", serverId: "srv", name: "srv" });
  w.page(page);
  const spaces = [{ id: "w", dir: w.dir, name: "m", createdAt: at, background: false, metadata: { "mission.onHost": "p/m", "mission.host": "srv" } as Record<string, unknown> }];
  w.linked.workspaces = async () => structuredClone(spaces);
  const lines = [step("host: srv (worktree " + w.dir + " there; gen 1)"), step("decided: doer " + id + " start: model claude, effort high, mode auto: build it")];
  const ledger = (...extra: object[]) => w.ledger(...lines, ...extra);
  ledger();
  return { ...w, row, step, spaces, lines, ledger };
}
const noLeg = (w: { dir: string }, ...lines: object[]) => writeFileSync(join(w.dir, "p/m.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n") + "\n");

for (const page of ["# m\n\nRoad: one leg.\n", "Doer: 99999999-9999-4999-8999-999999999999 (12-14)"]) test("a doer of a lead on a host moves by what the ledger says of it: the page of the old clone at home (" + page.slice(0, 5).trim() + ") does not decide", async () => {
  const w = onHost(page);
  await w.keeper().look();
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
  expect(w.events[0]).toMatchObject({ name: "srv", to: id, opts: { provider: "other", mode: "auto-review" } });
});

test("a doer of a lead at home moves with no Doer line on the page, by its start or adopt, and not after its stop", async () => {
  const step = (text: string) => ({ kind: "step", stream: "-", text }), came = step("decided: doer " + id + " start: model claude: build it"), stop = step("decided: doer " + id + " stop: withdrawn"), adopt = step("decided: doer " + id + " adopt: model claude: it knows the code");
  for (const [lines, moves] of [[[], 0], [[came], 1], [[adopt], 1], [[came, stop], 0], [[came, stop, adopt], 1], [[adopt, stop], 0]] as const) {
    const w = world();
    w.page("# m\n");
    w.ledger(...lines);
    await w.keeper().look();
    expect([lines.map((l) => l.text), w.events.length]).toEqual([lines.map((l) => l.text), moves]);
  }
  // the birth tag says that it had a place once, not that it has it still
  const w = world();
  w.page("# m\n");
  Object.assign(w.a.metadata.mission as object, { place: true });
  await w.keeper().look();
  expect(w.events).toEqual([]);
});

/** A second doer in its own worktree on the host, beside a first one in the lead's: no leg names it, as with one that came after the legs. */
function second() {
  const w = onHost(), first = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", tree = w.dir + "/tree-d2";
  w.far.push({ ...structuredClone(w.a), id: first, createdAt: new Date(now - 120000).toISOString(), status: "idle", busy: false });
  Object.assign(w.a, { workspaceId: "w2", cwd: tree, metadata: { mission: { key: "p/m", role: "doer", workspace: "w2", by: boss, place: true } } });
  w.spaces.push({ id: "w2", dir: tree, name: "d2: p/m", createdAt: at, background: false, metadata: { doerTree: { key: "p/m", branch: "m-m-d2" } } });
  const lines = [w.lines[0]!, w.step("decided: doer " + first + " start: model claude: build it"), w.step("doer worktree: " + tree + " on m-m-d2 for " + id), w.step("decided: doer " + id + " start: model claude; second: the page: build the page")];
  noLeg(w, ...lines);
  return { ...w, first, tree, lines };
}
test("a second doer in its own worktree on the host moves, bound to its own workspace, though no leg names it", async () => {
  const w = second();
  await w.keeper().look();
  await w.keeper().look();
  expect(w.events.map((e) => [e.name, e.to, e.opts.provider])).toEqual([["srv", id, "other"]]);
  expect(w.events[0].text).toContain("by your lead's last order");
});

test("a second doer on the host stays when its worktree, its workspace or its lead is not proven its own", async () => {
  const cases: [string, (w: ReturnType<typeof second>) => void][] = [
    ["is not the one it was given", (w) => noLeg(w, ...w.lines.filter((l) => !("text" in l) || !String(l.text).startsWith("doer worktree: ")))],
    ["is not the one it was given", (w) => noLeg(w, ...w.lines, w.step("doer worktree gone: " + w.tree))],
    ["is not the one it was given", (w) => noLeg(w, ...w.lines, w.step("doer worktree: " + w.tree + " on m-m-d2 for " + w.first))],
    ["is not marked as this mission's", (w) => { w.spaces[1]!.metadata = {}; }],
    ["its workspace is of p/other", (w) => { w.spaces[1]!.metadata = { doerTree: { key: "p/other", branch: "m-m-d2" } }; }],
    ["is not marked as this mission's", (w) => { w.spaces[1]!.metadata = { "mission.onHost": "p/m", "mission.host": "srv" }; }],
    ["is not the lead that is there now", (w) => { w.a.labels["paseo.parent-agent-id"] = w.first; }],
    ["is not the lead that is there now", (w) => { delete w.a.labels["paseo.parent-agent-id"]; }],
    ["the ledger names no start of doer ddddddd", (w) => noLeg(w, ...w.lines.filter((l) => !("text" in l) || !String(l.text).includes(w.first)))],
  ];
  for (const [why, change] of cases) {
    const w = second(); change(w);
    const k = w.keeper();
    await k.look(); await k.look();
    expect([why, w.events]).toEqual([why, []]);
    expect([why, w.logs.filter((l) => l.includes("doer aaaaaaa on remote stays on claude: ") && l.includes(why)).length]).toEqual([why, 1]);
  }
});

test("a doer that is at home still, while its lead is on a host, stays", async () => {
  const w = onHost();
  w.far.splice(w.far.findIndex((a) => a.id === id), 1);
  w.home.push(w.a);
  w.spaces[0]!.metadata = {};
  const k = w.keeper();
  await k.look(); await k.look();
  expect(w.events).toEqual([]);
  expect(w.logs.filter((l) => l.includes("doer aaaaaaa on home stays on claude: it is on another host than its lead"))).toHaveLength(1);
});

test("the book of places is the proof of who a mission's doers are, before the ledger and the page", async () => {
  type W = ReturnType<typeof second>;
  const mine = (w: W, x: object = {}) => ({ agentId: id, workspaceId: "w2", dir: w.tree, branch: "m-m-d2", ...x }), one = (w: W) => ({ agentId: w.first });
  const cases: [string, (w: W) => void][] = [
    // its start lost its reply, a stop by its id gave the place back, and then it came (test/tinker/crew-far.test.ts)
    ["it has no place in the book of p/m's doers", (w) => book(w.dir, one(w))],
    ["doer ddddddd has no place in the book of p/m's doers", (w) => book(w.dir, mine(w))],
    ["its start is not finished", (w) => book(w.dir, one(w), mine(w, { state: "starting" }))],
    ["its place is in another workspace", (w) => book(w.dir, one(w), mine(w, { workspaceId: "w9" }))],
    ["its place is on another host", (w) => book(w.dir, one(w), mine(w, { serverId: "" }))],
    ["its folder is not the one it was given", (w) => book(w.dir, one(w), mine(w, { dir: w.dir + "/tree-d3" }))],
    ["the book of p/m's doers does not read", (w) => writeFileSync(join(w.dir, "p/.m.crew"), "{")],
  ];
  for (const [why, change] of cases) for (const resume of [false, true]) {
    const w = second(); change(w);
    if (resume) { w.f.full = false; w.f.target = 100; Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 - 5) }); noLeg(w, ...w.lines, w.row); }
    const k = w.keeper();
    await k.look(); await k.look();
    const warn = resume && why !== "its start is not finished";
    expect([why, resume, w.events.map(e => e.to)]).toEqual([why, resume, warn ? [boss] : []]);
    if (warn) expect(w.events[0].text).toContain("Account recovery cannot resume it because " + why);
    expect(w.logs.filter(l => l.includes(why))).toHaveLength(1);
  }
  // a stop that was cut before it gave the place back
  const s = second(); book(s.dir, one(s), mine(s)); noLeg(s, ...s.lines, s.step("decided: doer " + id + " stop: withdrawn"));
  await s.keeper().look();
  expect(s.events).toEqual([]);
  // with it neither the ledger's words nor the workspace's tag are needed
  const w = second(); book(w.dir, one(w), mine(w)); noLeg(w, w.lines[0]!); w.spaces[1]!.metadata = {};
  await w.keeper().look();
  expect(w.events.map((e) => [e.name, e.to])).toEqual([["srv", id]]);
  // at home the same
  for (const places of [[], [{ agentId: id, serverId: "" }]]) {
    const v = world(); book(v.dir, ...places);
    await v.keeper().look();
    expect([places.length, v.events.length]).toEqual([places.length, places.length]);
  }
});

test("a doer that was adopted with a workspace of its own moves by its place, with no worktree line; without the book it stays", async () => {
  for (const has of [true, false]) {
    const w = second();
    w.spaces[1]!.metadata = {};
    noLeg(w, w.lines[0]!, w.lines[1]!, w.step("decided: doer " + id + " adopt: model claude; second: the page: it knows the code"));
    if (has) book(w.dir, { agentId: w.first }, { agentId: id, workspaceId: "w2", how: "adopt" });
    await w.keeper().look();
    expect([has, w.events.length]).toEqual([has, has ? 1 : 0]);
  }
  // not in its lead's folder, nor in one that the ledger gave another doer
  for (const where of ["lead", "other"]) {
    const w = second(), first = w.far.find((a) => a.id === w.first)!, moved = where === "lead";
    if (moved) {
      w.a.cwd = w.dir; w.spaces[1]!.dir = w.dir;
      Object.assign(first, { workspaceId: "w3", cwd: w.dir + "/tree-d3", metadata: { mission: { key: "p/m", role: "doer", workspace: "w3", by: boss } } });
    }
    noLeg(w, w.lines[0]!, w.lines[1]!, ...(moved ? [] : [w.step("doer worktree: " + w.tree + " on m-m-d2 for " + w.first)]));
    book(w.dir, { agentId: w.first, ...(moved ? { workspaceId: "w3", dir: w.dir + "/tree-d3" } : {}) }, { agentId: id, workspaceId: "w2", how: "adopt" });
    await w.keeper().look();
    expect([where, w.events]).toEqual([where, []]);
    expect(w.logs.filter((l) => l.includes("doer aaaaaaa") && l.includes("its folder is not the one it was given"))).toHaveLength(1);
  }
});

test("two doers with one folder stay, also with two workspaces; so does one whose workspace is of another mission too", async () => {
  for (const [why, change] of [
    ["two doers of p/m have one folder", (w) => { w.far.find((a) => a.id === w.first)!.cwd = w.tree + "/"; }],
    ["its workspace is of p/other", (w) => { w.spaces[1]!.metadata.mission = { project: "p", slug: "other" }; }],
    ["its workspace is of p/other", (w) => { Object.assign(w.spaces[1]!.metadata, { "mission.onHost": "p/other", "mission.host": "srv" }); }],
    ["its workspace is of p/other", (w) => { w.spaces[1]!.metadata.doerTree = { key: "p/other", branch: "m-m-d2" }; }],
  ] as [string, (w: ReturnType<typeof second>) => void][]) for (const places of [true, false]) {
    const w = second(); change(w);
    if (places) book(w.dir, { agentId: w.first }, { agentId: id, workspaceId: "w2", dir: w.tree, branch: "m-m-d2" });
    const k = w.keeper(); await k.look(); await k.look();
    expect([why, places, w.events]).toEqual([why, places, []]);
    expect([why, places, w.logs.filter((l) => l.includes("doer aaaaaaa on remote stays on claude: " + why)).length]).toEqual([why, places, 1]);
  }
  // at home a workspace is looked at too
  const w = world();
  w.local.workspaces = async () => [{ id: "w", dir: w.dir, name: "m", createdAt: at, background: false, metadata: { mission: { project: "p", slug: "other" } } }];
  await w.keeper().look();
  expect(w.events).toEqual([]);
});

const git = (dir: string, ...args: string[]) => { const p = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args]); if (p.exitCode !== 0) throw new Error(p.stderr.toString()); };
for (const host of ["home", "srv"]) test("two doers in one checkout stay: a second spelling of it, a folder in it, the reviewer's; a worktree of its own inside it is another " + host, async () => {
  const one = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  for (const [what, near, moves] of [["alias", "doer", 0], ["inside", "doer", 0], ["inside", "reviewer", 0], ["worktree", "doer", 1], ["apart", "doer", 1]] as const) {
    const w = host === "home" ? world() : onHost(), rows = host === "home" ? w.home : w.far, far = host === "home" ? "" : "srv", tree = join(w.dir, "tree"), step = (text: string) => ({ kind: "step", stream: "-", text });
    mkdirSync(join(tree, "sub"), { recursive: true });
    git(tree, "init", "-q"); git(tree, "commit", "-q", "--allow-empty", "-m", "one"); git(tree, "worktree", "add", "-q", "--detach", join(tree, "own"));
    symlinkSync(tree, join(w.dir, "alias")); mkdirSync(join(w.dir, "apart"));
    const cwd = what === "inside" ? join(tree, "sub") : what === "worktree" ? join(tree, "own") : join(w.dir, what);
    rows.push({ ...structuredClone(w.a), id: one, createdAt: new Date(now - 120000).toISOString(), status: "idle", busy: false, workspaceId: "w1", cwd: tree, labels: { ...w.a.labels, role: near }, metadata: { mission: { key: "p/m", role: near, workspace: "w1", by: boss, place: true } } });
    Object.assign(w.a, { workspaceId: "w2", cwd, metadata: { mission: { key: "p/m", role: "doer", workspace: "w2", by: boss, place: true } } });
    (host === "home" ? w.local : w.linked).workspaces = async () => [{ id: "w2", dir: cwd, name: "d2", createdAt: at, background: false, metadata: {} }];
    noLeg(w, ...(host === "home" ? [] : [step("host: srv (worktree " + w.dir + " there; gen 1)")]), step("decided: doer " + id + " adopt: model claude; second: tests: it knows the code"));
    book(w.dir, ...(near === "doer" ? [{ agentId: one, serverId: far, workspaceId: "w1", dir: tree }] : []), { agentId: id, serverId: far, workspaceId: "w2", how: "adopt" });
    const k = w.keeper();
    await k.look(); await k.look();
    expect([what, near, w.events.length]).toEqual([what, near, moves]);
    expect([what, near, w.logs.filter((l) => l.includes("doer aaaaaaa") && l.includes("it works in one checkout with " + (near === "doer" ? "doer " : "the reviewer ") + "ddddddd")).length]).toEqual([what, near, moves ? 0 : 1]);
  }
});

test("a host whose folders do not read holds the second doer, and is not asked at each look", async () => {
  const w = second(), k = keepAccounts({ cfg: w.cfg, say: (l) => w.logs.push(l), now: () => w.clock.now, everyMs: 0, term: async () => { asked++; throw new Error("no end in 30 s (last: mission-term-" + asked + "a)"); },
    ports: async () => ({ ports: [{ id: "home", name: "home", port: w.local }, { id: "srv", name: "remote", port: w.linked }], close: async () => {} }) });
  let asked = 0;
  for (let i = 0; i < 12; i++) { await k.look(); w.clock.now += 60_000; }
  expect(w.events).toEqual([]);
  expect(asked).toBe(2);
  expect(w.logs.filter((l) => l.includes("doer aaaaaaa") && l.includes("whether it shares its checkout with another does not read"))).toHaveLength(1);
});

test("a place alone does not say that a doer is of the time after its mission was parked: it needs a start, an adopt or a leg since", async () => {
  const step = (text: string) => ({ kind: "step", stream: "-", text }), came = step("decided: doer " + id + " start: model claude: build it"), parked = step("retired: 0 open streams parked; claims freed: none");
  for (const [what, lines, moves] of [["nothing", [], 0], ["a start", [came], 1], ["an adopt", [step("decided: doer " + id + " adopt: model claude: it knows the code")], 1], ["a leg", ["row"], 1]] as const) {
    const w = world();
    book(w.dir, { agentId: id, serverId: "" });
    noLeg(w, w.row, came, parked, ...lines.map((l) => (l === "row" ? w.row : l)));
    const k = w.keeper(); await k.look(); await k.look();
    expect([what, w.events.length]).toEqual([what, moves]);
    expect(w.logs.filter((l) => l.includes("it is from before its mission was parked, and no start, adopt or leg since names it"))).toHaveLength(moves ? 0 : 1);
  }
});

test("what a leg waits on, and whether that is done, holds over the doer's stop", async () => {
  const step = (text: string) => ({ kind: "step", stream: "-", text }), stop = step("decided: doer " + id + " stop: withdrawn"), adopt = step("decided: doer " + id + " adopt: model claude: it knows the code");
  const done = { kind: "leg", leg: "first", state: "done" };
  for (const [what, lines, moves] of [
    ["waits before the stop", (row: object) => [{ ...row, waits: "first" }, stop, adopt, row], 0],
    ["waits before the stop, done after it", (row: object) => [{ ...row, waits: "first" }, stop, adopt, row, done], 1],
    ["done before the stop", (row: object) => [done, stop, adopt, { ...row, waits: "first" }], 1],
    ["given before the stop", (row: object) => [row, stop, adopt], 0],
  ] as const) {
    const w = world();
    Object.assign(w.a, { status: "idle", busy: false, lastError: "usage limit reached|" + (now / 1000 + 3600) });
    noLeg(w, ...lines(w.row));
    await w.keeper().look();
    expect([what, w.events.length]).toEqual([what, moves]);
  }
});

test("a doer on a host under a lead at home moves only while the page names it, as its own writes need", async () => {
  for (const page of ["Doer: " + id + " (12-24)", "# m\n", "Doer: 99999999-9999-4999-8999-999999999999 (12-14)"]) for (const has of [false, true]) {
    const w = world("srv"), moves = page.includes(id) ? 1 : 0;
    w.page(page); w.ledger({ kind: "step", stream: "-", text: "decided: doer " + id + " start: model claude: build it" });
    if (has) book(w.dir);
    const k = w.keeper(); await k.look(); await k.look();
    expect([page, has, w.events.length]).toEqual([page, has, moves]);
    expect(w.logs.filter((l) => l.includes("its lead is at home, and the page's Doer line is not the list of its doers"))).toHaveLength(moves ? 0 : 1);
  }
});

test("the ledger's host line may name the lead's host by its name or by its id", async () => {
  for (const [said, moves] of [["box", 1], ["srv", 1], ["other", 0]] as const) {
    const w = onHost(), tokens = tokenStore(leadTokensFile(w.dir));
    tokens.revoke((x) => x.mission === "p/m"); tokens.mint({ agentId: boss, mission: "p/m", serverId: "srv", name: "box" });
    noLeg(w, w.step("host: " + said + " (worktree " + w.dir + " there; gen 1)"), w.lines[1]!);
    await w.keeper().look();
    expect([said, w.events.length]).toEqual([said, moves]);
  }
});

test("a lead whose labels name no mission is not asked for by a path of them", async () => {
  const w = world(), odd = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", asked: string[] = [];
  w.home.push({ ...structuredClone(w.lead), id: odd, labels: { project: "..", mission: "../etc/x", role: "lead" } } as PortAgent);
  const k = keepAccounts({ cfg: w.cfg, say: (l) => w.logs.push(l), now: () => w.clock.now, everyMs: 0, ours: (a) => { asked.push(a.id); return true; }, ports: async () => ({ ports: [{ id: "home", name: "home", port: w.local }], close: async () => {} }) });
  await k.look(); await k.look();
  expect(asked).toContain(boss);
  expect(asked).not.toContain(odd);
  expect(w.logs.filter((l) => l.includes("lead eeeeeee"))).toHaveLength(1);
});

test("a fifth doer of a lead on a host moves in its own worktree", async () => {
  const w = second(), more = ["1", "2", "3"].map((n) => n.repeat(8) + "-dddd-4ddd-8ddd-dddddddddddd"), trees = more.map((_, i) => w.dir + "/tree-e" + i);
  more.forEach((other, i) => w.far.push({ ...structuredClone(w.a), id: other, createdAt: new Date(now - (100 - i) * 1000).toISOString(), status: "idle", busy: false, workspaceId: "e" + i, cwd: trees[i]!,
    metadata: { mission: { key: "p/m", role: "doer", workspace: "e" + i, by: boss, place: true } } }));
  book(w.dir, { agentId: w.first }, ...more.map((agentId, i) => ({ agentId, workspaceId: "e" + i, dir: trees[i]!, branch: "m-m-e" + i })), { agentId: id, workspaceId: "w2", dir: w.tree, branch: "m-m-d2" });
  await w.keeper().look();
  expect(w.events.map((e) => [e.name, e.to])).toEqual([["srv", id]]);
});

test("a turn that stopped needs a leg that was given since the doer's last stop", async () => {
  const step = (text: string) => ({ kind: "step", stream: "-", text }), stop = step("decided: doer " + id + " stop: withdrawn"), adopt = step("decided: doer " + id + " adopt: model claude: it knows the code");
  for (const again of [false, true]) {
    const w = world();
    Object.assign(w.a, { status: "idle", busy: false, lastError: "usage limit reached|" + (now / 1000 + 3600) });
    noLeg(w, w.row, stop, adopt, ...(again ? [w.row] : []));
    await w.keeper().look();
    expect([again, w.events.length]).toEqual([again, again ? 1 : 0]);
  }
});

test("a fault in one agent is its own: the other doers and leads are looked at, and it is said once", async () => {
  const odd = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", nul = String.fromCharCode(0);
  for (const role of ["doer", "lead"]) {
    const w = world();
    w.home.unshift({ ...structuredClone(w.a), id: odd, labels: { project: "p", mission: "m" + nul, role }, metadata: role === "lead" ? {} : { mission: { key: "p/m" + nul, role: "doer", workspace: "w", by: boss } } });
    // as the controller asks it: a path made of labels (server/lead-mcp.ts)
    const k = keepAccounts({ cfg: w.cfg, say: (l) => w.logs.push(l), now: () => w.clock.now, everyMs: 0, ours: (a) => { statSync(join(w.dir, a.labels.project!, a.labels.mission + ".jsonl"), { throwIfNoEntry: false }); return true; },
      ports: async () => ({ ports: [{ id: "home", name: "home", port: w.local }], close: async () => {} }) });
    await k.look(); await k.look();
    expect([role, w.events.map((e) => e.to)]).toEqual([role, [id]]);
    expect([role, w.logs.filter((l) => l.includes(role + " eeeeeee")).length]).toEqual([role, 1]);
  }
  // a mission whose files do not read
  const w = world(), k = keepAccounts({ cfg: w.cfg, say: (l) => w.logs.push(l), now: () => w.clock.now, everyMs: 0, ours: (a) => { if (a.id === odd) throw new Error("EACCES"); return true; }, ports: async () => ({ ports: [{ id: "home", name: "home", port: w.local }], close: async () => {} }) });
  w.home.unshift({ ...structuredClone(w.a), id: odd, labels: { project: "p", mission: "n", role: "doer" }, metadata: { mission: { key: "p/n", role: "doer", workspace: "w", by: boss } } });
  await k.look(); await k.look();
  expect(w.events.map((e) => e.to)).toEqual([id]);
  expect(w.logs.filter((l) => l.includes("doer eeeeeee"))).toHaveLength(1);
});

test("what was said is kept short: a fault with a changing text is one reason, and it is forgotten with its host or its role", async () => {
  const w = world(), read = w.local.agents;
  let n = 0;
  // the first read of a look is the keeper's own, the next one the recovery's
  w.local.agents = async (v) => { if (++n % 2 === 0) throw new Error("no answer in " + n + " ms, call 3f" + n + "a9c0d1"); return read(v); };
  const k = w.keeper();
  for (let i = 0; i < 30; i++) await k.look();
  expect(w.logs.filter((l) => l.includes("doer aaaaaaa"))).toHaveLength(1);
  // more reasons than are kept: the oldest goes, so it is new again
  const e = world(), first = e.local.agents, many = e.keeper(), letters = "abcdefghijklmnopqrstuvwxy".split("");
  let m = 0, word = "";
  e.local.agents = async (x) => { if (++m % 2 === 0) throw new Error("no answer: z" + word); return first(x); };
  for (word of [...letters, "y", "a"]) await many.look();
  expect(e.logs.filter((l) => l.includes("doer aaaaaaa"))).toHaveLength(26);
  // an open question and a refused login, in turn
  const v = world(), q = v.keeper();
  v.f.full = false; v.f.target = 100;
  Object.assign(v.a, { status: "error", busy: false, lastError: "Failed to authenticate. API Error: 401 OAuth access token is invalid.", lastUserMessageAt: at });
  for (let i = 0; i < 6; i++) { v.a.asks = i % 2 ? [{ id: "1", name: "Edit", kind: "tool" }] : []; await q.look(); }
  expect(v.logs.filter((l) => l.includes("doer aaaaaaa"))).toHaveLength(2);
  // a host that is gone, and an agent that is no doer for a while: nothing is kept, so it is said again. One that does not answer now is not gone
  for (const how of ["host", "role", "host does not answer"]) {
    const u = world("srv");
    let here = true;
    const srv = () => (here || how === "role" ? [{ id: "srv", name: "remote", port: u.linked }] : how === "host" ? [] : [{ name: "remote", error: "no answer" }]);
    u.linked.queued = async () => true;
    const j = keepAccounts({ cfg: u.cfg, say: (l) => u.logs.push(l), now: () => now, everyMs: 0, ports: async () => ({ ports: [{ id: "home", name: "home", port: u.local }, ...srv()], close: async () => {} }) });
    await j.look();
    here = false; if (how === "role") u.a.labels.role = "helper";
    await j.look();
    here = true; u.a.labels.role = "doer";
    await j.look();
    expect([how, u.logs.filter((l) => l.includes("doer aaaaaaa")).length]).toEqual([how, how === "host does not answer" ? 1 : 2]);
  }
});

test("what was said is not forgotten while the account does not read; a host that has the name of another is another", async () => {
  const w = world(), read = w.local.usage!, k = w.keeper();
  w.local.queued = async () => true;
  for (const none of [false, true, false]) for (const asks of [false, true]) { w.local.usage = none ? async () => [] : read; w.a.asks = asks ? [{ id: "1", name: "Edit", kind: "tool" }] : []; await k.look(); }
  expect(w.logs.filter((l) => l.includes("doer aaaaaaa"))).toHaveLength(2);
  const u = world("srv");
  let id2 = "srv";
  u.linked.queued = async () => true;
  const j = keepAccounts({ cfg: u.cfg, say: (l) => u.logs.push(l), now: () => now, everyMs: 0, ports: async () => ({ ports: [{ id: "home", name: "home", port: u.local }, id2 === "srv" ? { id: "srv", name: "remote", port: u.linked } : { id: id2, name: "remote", port: { ...u.linked, agents: async () => [] } }], close: async () => {} }) });
  for (id2 of ["srv", "srv", "new", "srv"]) await j.look();
  expect(u.logs.filter((l) => l.includes("doer aaaaaaa"))).toHaveLength(2);
});

test("a doer whose turn runs moves though no leg names it; one that stopped on the limit needs its leg", async () => {
  const came = { kind: "step", stream: "-", text: "decided: doer " + id + " start: model claude: build it" };
  const stopped = { status: "idle", busy: false, lastError: "usage limit reached|" + (now / 1000 + 3600) };
  for (const change of [{}, { worker: boss }, { state: "done" }, { review: "ready" }, { waits: "missing" }]) for (const runs of [true, false]) {
    const w = world();
    noLeg(w, came, ...(Object.keys(change).length ? [{ ...w.row, ...change }] : []));
    if (!runs) Object.assign(w.a, stopped);
    const k = w.keeper();
    await k.look(); await k.look();
    expect([change, runs, w.events.length > 0]).toEqual([change, runs, runs]);
    if (!runs) expect(w.logs.filter((l) => l.includes("doer aaaaaaa on home stays on claude: "))).toHaveLength(1);
  }
  // the mission was parked after it came: only a leg given since says that it works
  const w = world(), parked = { kind: "step", stream: "-", text: "retired: 0 open streams parked; claims freed: none" };
  noLeg(w, came, parked);
  await w.keeper().look();
  expect(w.events).toEqual([]);
  noLeg(w, came, parked, w.row);
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
});

test("every reason why a doer on an account that is out stays is said once, in words", async () => {
  type W = ReturnType<typeof world>;
  const limit = "usage limit reached|" + (now / 1000 + 3600);
  const cases: [string, (w: W) => void][] = [
    ["is not one that is allowed", (w) => { w.cfg.doerModes = ["auto"]; }],
    ["does not list the mode auto-review", (w) => { w.f.modes = ["auto"]; }],
    ["no other account", (w) => { w.f.target = 99; }],
    ["no other account", (w) => { w.f.installed = ["claude"]; }],
    ["a message or a switch waits in its queue", (w) => { w.local.queued = async () => true; }],
    ["its queue does not read", (w) => { w.local.queued = undefined; }],
    ["the ledger says it was stopped", (w) => w.ledger({ kind: "step", stream: "-", text: "decided: doer " + id + " stop: withdrawn" })],
    ["it waits on an answer", (w) => { w.a.asks = [{ id: "1", name: "Edit", kind: "tool" }]; }],
    ["birth tag", (w) => { w.a.metadata.mission = {}; }],
    ["birth tag", (w) => { w.a.workspaceId = "stale"; }],
    ["the page names no doer", (w) => w.page("# m\n")],
    ["the ledger names no start of it and the page's Doer line", (w) => w.page("Doer: another")],
    ["has no live lead", (w) => { w.home.pop(); w.home.splice(0, 1); w.home.push(w.a); }],
    ["listed more than once", (w) => { w.far.push(w.a); }],
    ["is not the one it was given", (w) => { w.a.cwd = "/elsewhere"; }],
    ["the ledger puts its lead on a host", (w) => w.ledger({ kind: "step", stream: "-", text: "host: elsewhere" })],
    ["no leg that is worked on now names it", (w) => { Object.assign(w.a, { status: "idle", busy: false, lastError: limit }); w.ledger({ ...w.row, state: "done" }); }],
    ["waits on another", (w) => { Object.assign(w.a, { status: "idle", busy: false, lastError: limit }); w.ledger({ ...w.row, waits: "missing" }); }],
    ["is owned by", (w) => { Object.assign(w.a, { status: "idle", busy: false, lastError: limit }); w.ledger({ ...w.row, owner: "paseo-unknown" }); }],
    ["it is at rest", (w) => { Object.assign(w.a, { status: "idle", busy: false }); }],
    ["was cancelled", (w) => { Object.assign(w.a, { status: "error", busy: false, lastError: "cancelled" }); }],
    ["the hosts are not all known", (w) => { w.f.listed = false; }],
    ["workspace", (w) => { w.local.workspaces = async () => []; }],
    ["is not an account of the rotation", (w) => { w.cfg.rotation = { accounts: ["other"], switchAt: 95 }; }],
  ];
  for (const [why, change] of cases) {
    const w = world(); change(w);
    const k = w.keeper();
    await k.look(); await k.look(); await k.look();
    expect([why, w.events]).toEqual([why, []]);
    const said = w.logs.filter((l) => l.startsWith("accounts: doer aaaaaaa on home "));
    expect([why, said.length, said[0] ?? w.logs]).toEqual([why, 1, expect.stringContaining(why)]);
  }
});

test("a host that does not answer holds the doers, and is named; two reasons in turn are each said once; an account with room again is a new time", async () => {
  const w = world();
  let down = true;
  const k = keepAccounts({ cfg: w.cfg, say: (l) => w.logs.push(l), now: () => now, everyMs: 0, ports: async () => ({ ports: [{ id: "home", name: "home", port: w.local }, down ? { name: "far away", error: "no answer" } : { id: "srv", name: "remote", port: w.linked }], close: async () => {} }) });
  const said = () => w.logs.filter((l) => l.includes("doer aaaaaaa"));
  for (let i = 0; i < 6; i++) { down = i % 2 === 0; w.local.queued = async () => true; await k.look(); }
  expect(said()).toHaveLength(2);
  expect(said()[0]).toContain("far away does not answer");
  w.f.full = false; await k.look();
  w.f.full = true; await k.look(); await k.look();
  expect(said()).toHaveLength(3);
  expect(w.events).toEqual([]);
});

test("a move that was asked for and waits for its turn's end is said once, and one that is not confirmed too", async () => {
  const w = world(), k = w.keeper();
  await k.look(); await k.look(); await k.look();
  expect(w.events).toHaveLength(1);
  expect(w.logs.filter((l) => l.includes("its move to other was asked for at 2026-12-24T08:00Z"))).toHaveLength(1);
  const v = world(), j = v.keeper();
  v.local.switchProvider = async () => { throw new Error("timeout"); };
  await j.look(); await j.look(); await j.look();
  expect(v.logs.filter((l) => l.includes("unconfirmed"))).toHaveLength(1);
});

/** A daemon that takes a doer's switch and cannot do it: the switch stays held in the queue, as Paseo 0.22.3 leaves it. */
function broken(host = "home") {
  const w = world(host), port = (host === "home" ? w.local : w.linked) as any, queue: any[] = [], asked: string[] = [], out: string[] = [];
  port.switchProvider = async (_to: string, opts: any, _text: string, event: string) => { asked.push(event); queue.push({ id: event, to: opts.provider }); };
  port.queued = async () => queue.length > 0;
  port.failedSwitch = async () => (queue[0] && w.a.status !== "running" ? queue[0] : null);
  port.withdrawQueued = async (_id: string, item: string) => { out.push(item); const i = queue.findIndex((x) => x.id === item); if (i >= 0) queue.splice(i, 1); return i >= 0; };
  const rest = (lastError?: string) => Object.assign(w.a, { status: "idle", busy: false, lastError });
  const run = (turn: string) => Object.assign(w.a, { status: "running", busy: true, lastError: undefined, activeTurnId: turn });
  run("t1");
  // the memory is a file, as the controller's is: each keeper is a restart
  const keeper = () => w.keeper(accountMemory(() => w.clock.now, memoryFile(join(w.dir, "memory.json"))));
  return { ...w, port, queue, asked, out, rest, run, keeper };
}

for (const host of ["home", "srv"]) test("a doer's switch that failed inside Paseo is taken out of the queue, said once, and asked again after ten minutes " + host, async () => {
  const w = broken(host), k = w.keeper();
  await k.look(); await k.look();
  expect([w.asked.length, w.out]).toEqual([1, []]); // it waits for the turn's end
  w.rest();
  await k.look(); await k.look();
  expect(w.out).toEqual([w.asked[0]!]);
  expect(w.logs.filter((l) => l.includes("is on claude still: Paseo could not open it on other: other is not tried again before 2026-12-24T08:10Z"))).toHaveLength(1);
  w.clock.now += 60_000; w.run("t2");
  await k.look(); await w.keeper().look();
  expect(w.asked).toHaveLength(1);
  // it is asked, it waits for the turn's end, it failed
  expect(w.logs.filter((l) => l.includes("other"))).toHaveLength(3);
  w.clock.now += 10 * 60_000;
  await w.keeper().look(); await w.keeper().look();
  expect(w.asked).toHaveLength(2);
  expect(w.a.provider).toBe("claude");
});

test("a doer that stopped on the limit, whose switch failed at once, is asked again in the same episode", async () => {
  const w = broken(), k = w.keeper();
  w.rest("usage limit reached|" + (now / 1000 + 6 * 3600));
  await k.look(); await k.look();
  expect([w.asked.length, w.out.length]).toEqual([1, 1]);
  w.clock.now += 11 * 60_000;
  await k.look();
  expect(w.asked).toHaveLength(2);
  // Paseo takes an id once: each try has its own
  expect(w.asked[1]).not.toBe(w.asked[0]!);
});

test("only the doer's own failed switch is taken out, by its id, while it rests on its old account", async () => {
  const cases: [string, (w: ReturnType<typeof broken>) => void][] = [
    ["a person's switch", (w) => { w.queue[0].id = "by-a-person"; }],
    ["on the new account already", (w) => { w.a.provider = "other"; }],
    ["another workspace", (w) => { w.a.workspaceId = "w9"; (w.a.metadata.mission as any).workspace = "w9"; }],
    ["a turn that runs again at the second read", (w) => { const read = w.port.agents; let n = 0; w.port.agents = async (v: any) => { if (++n > 1) w.run("t2"); return read(v); }; }],
    ["a daemon with no such call", (w) => { delete w.port.withdrawQueued; }],
  ];
  for (const [why, change] of cases) {
    const w = broken(), k = w.keeper();
    await k.look();
    w.rest(); change(w);
    await k.look();
    expect([why, w.out, w.queue.length]).toEqual([why, [], 1]);
  }
  // a withdraw that fails is said, and tried at the next look
  const w = broken(), k = w.keeper(), take = w.port.withdrawQueued;
  await k.look(); w.rest();
  w.port.withdrawQueued = async () => { throw new Error("no answer"); };
  await k.look(); await k.look();
  expect(w.logs.filter((l) => l.includes("nothing is sent to it, as its next message would try that move again: no answer"))).toHaveLength(1);
  w.port.withdrawQueued = take;
  await k.look();
  expect(w.queue).toEqual([]);
});

test("where a doer's switch failed is left out for ten minutes: another account with room takes it at once", async () => {
  const w = broken(), k = w.keeper();
  w.cfg.rotation = { accounts: ["claude", "other", "third"], switchAt: 95 };
  w.f.installed = ["claude", "other", "third"];
  w.local.providerBases = async () => ({ other: "codex", third: "codex" });
  w.local.providerModes = async () => ({ other: ["auto-review"], third: ["auto-review"], claude: ["auto"] });
  w.local.usage = async () => Object.entries({ claude: 97, other: 5, third: 50 }).map(([account, usedPct]) => ({ id: account, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] }));
  const went: string[] = [], swap = w.port.switchProvider;
  w.port.switchProvider = async (...x: any[]) => { went.push(x[1].provider); return swap(...x); };
  await k.look(); w.rest();
  await k.look();
  w.clock.now += 60_000; w.run("t2");
  await k.look();
  expect(went).toEqual(["other", "third"]);
});

test("a move that was asked for is not called recovered", async () => {
  const w = broken();
  await w.keeper().look();
  expect(w.logs).toEqual(["accounts: doer aaaaaaa on home is asked to move from claude to other"]);
});

/** The lead of the world on its account that is out, on a daemon that takes its switch and cannot do it. */
function brokenLead() {
  const w = world(), port = w.local as any, queue: any[] = [], asked: (string | undefined)[] = [], out: string[] = [], sent: string[] = [];
  w.home.pop();
  port.movesOnce = async () => true;
  port.switchProvider = async (_to: string, opts: any, _text: string, event?: string) => { asked.push(event); queue.push({ id: event ?? "of-the-daemon", to: opts.provider }); };
  port.switching = async () => queue.length > 0;
  port.queued = port.switching;
  port.failedSwitch = async () => (queue[0] && w.lead.status !== "running" ? queue[0] : null);
  port.withdrawQueued = async (_id: string, item: string) => { out.push(item); const i = queue.findIndex((x) => x.id === item); if (i >= 0) queue.splice(i, 1); return i >= 0; };
  port.send = async (_to: string, text: string) => { sent.push(text); return {}; };
  const run = () => Object.assign(w.lead, { status: "running", busy: true, lastError: undefined }), rest = (lastError?: string) => Object.assign(w.lead, { status: "idle", busy: false, lastError });
  run();
  const memory = () => accountMemory(() => w.clock.now, memoryFile(join(w.dir, "memory.json")));
  return { ...w, port, queue, asked, out, sent, run, rest, memory };
}

test("a lead's switch that failed inside Paseo is taken out of its queue, said once, and asked again after ten minutes, over a restart too", async () => {
  const w = brokenLead();
  await w.keeper(w.memory()).look();
  expect(w.asked).toHaveLength(1);
  w.rest();
  await w.keeper(w.memory()).look(); await w.keeper(w.memory()).look();
  expect(w.out).toEqual([w.asked[0]!]);
  expect(w.logs.filter((l) => l.includes("lead bbbbbbb (p/m) on home is on claude still: Paseo could not open it on other"))).toHaveLength(1);
  w.clock.now += 60_000; w.run();
  await w.keeper(w.memory()).look();
  expect(w.asked).toHaveLength(1);
  w.clock.now += 10 * 60_000;
  await w.keeper(w.memory()).look();
  expect(w.asked).toHaveLength(2);
  expect(w.asked[1]).not.toBe(w.asked[0]!);
});

test("a lead's failed switch that does not come out holds the lead: it is said once and nothing is sent; another's switch is not touched", async () => {
  for (const [how, take] of [["no answer", async () => { throw new Error("no answer"); }], ["Paseo says that it is not there", async () => false]] as const) {
    const w = brokenLead(), k = w.keeper(w.memory());
    await k.look();
    // its account has room again: it would be told to go on
    w.rest("usage limit reached|" + (now / 1000 - 5)); w.f.full = false; w.f.target = 100; w.clock.now += 11 * 60_000;
    w.port.withdrawQueued = take;
    await k.look(); await k.look(); await k.look();
    expect([how, w.asked.length, w.sent, w.queue.length]).toEqual([how, 1, [], 1]);
    expect(w.logs.filter((l) => l.includes("lead bbbbbbb on home has a move in its queue that failed and could not be taken out") && l.endsWith(how))).toHaveLength(1);
  }
  // a queue that does not read is not said to hold one that failed
  const dark = brokenLead(), look = dark.keeper(dark.memory());
  await look.look(); dark.rest();
  dark.port.failedSwitch = async () => { throw new Error("Failed to list the agent queue: no answer"); };
  await look.look(); await look.look();
  expect(dark.logs.filter((l) => l.includes("lead bbbbbbb on home is held: its queue does not read, and a move that failed may stand there"))).toHaveLength(1);
  expect([dark.asked.length, dark.sent]).toEqual([1, []]);
  // one that a person asked for, or that is of before the ids: said once, left there, and nothing is sent
  for (const old of [false, true]) {
    const w = brokenLead();
    await w.keeper(w.memory()).look(); w.rest("usage limit reached|" + (now / 1000 - 5)); w.f.full = false; w.f.target = 100; w.clock.now += 11 * 60_000;
    if (old) { const file = join(w.dir, "memory.json"), kept = JSON.parse(readFileSync(file, "utf8")); delete kept.sent; writeFileSync(file, JSON.stringify(kept)); }
    else w.queue[0].id = "by-a-person";
    const k = w.keeper(w.memory());
    await k.look(); await k.look();
    expect([old, w.out, w.queue.length, w.sent]).toEqual([old, [], 1, []]);
    expect(w.logs.filter((l) => l.includes("lead bbbbbbb") && l.includes("it is to other and has no message id that is known here"))).toHaveLength(1);
  }
  // a daemon that takes no id gets the switch as before
  const old = brokenLead(); old.port.movesOnce = async () => false;
  await old.keeper(old.memory()).look();
  expect(old.asked).toEqual([undefined]);
});

test("an account that does not open is tried again after ten minutes, an hour, and then six hours, with one line for each try, over a restart too; once it opens that is over", async () => {
  for (const role of ["lead", "doer"]) {
    const w = role === "lead" ? brokenLead() : broken(), a = role === "lead" ? w.lead : w.a, look = () => (role === "lead" ? w.keeper((w as any).memory()) : (w as any).keeper()).look();
    const tries: number[] = [], lines: number[] = [];
    let turn = 0;
    for (let i = 0; i < 24 * 12; i++) {
      const before = w.asked.length, said = w.logs.length;
      Object.assign(a, { status: "running", busy: true, activeTurnId: "t" + turn });
      await look();
      if (w.asked.length > before) {
        tries.push((w.clock.now - now) / 60_000); turn++;
        // its turn runs on for a look
        await look();
        Object.assign(a, { status: "idle", busy: false });
        await look();
        lines.push(w.logs.slice(said).filter((l) => l.includes("other")).length);
      }
      w.clock.now += 5 * 60_000;
    }
    expect([role, tries]).toEqual([role, [0, 10, 70, 430, 790, 1150]]);
    // the first one is said when it is asked and, of a doer, while it waits for the turn's end, as before; and when it failed
    expect([role, lines]).toEqual([role, [role === "lead" ? 2 : 3, 1, 1, 1, 1, 1]]);
    expect(w.logs.findLast((l) => l.includes("other"))).toContain("Paseo could not open it on other (6 times in a row): other is not tried again before");
    a.provider = "other"; w.f.full = false;
    await look(); await look();
    expect(w.logs.filter((l) => l.includes("is on other now: Paseo opened it there after 6 failed tries"))).toHaveLength(1);
  }
});

test("a lead's switch that waited for longer than a move is remembered, and failed then, is taken out too", async () => {
  const w = brokenLead();
  await w.keeper(w.memory()).look();
  w.clock.now += 9 * 3_600_000; w.rest();
  await w.keeper(w.memory()).look();
  expect(w.out).toHaveLength(1);
  expect(w.out).toEqual([w.asked[0]!]);
});

test("a switch that Paseo says is not there when it is taken out: nothing goes out in that look, and the next one plans again", async () => {
  for (const role of ["lead", "doer"]) {
    const w = role === "lead" ? brokenLead() : broken(), k = role === "lead" ? w.keeper((w as any).memory()) : (w as any).keeper();
    w.cfg.rotation = { accounts: ["claude", "other", "third"], switchAt: 95 }; w.f.installed = ["claude", "other", "third"];
    w.local.providerBases = async () => ({ other: "codex", third: "codex" }); w.local.providerModes = async () => ({ other: ["auto-review"], third: ["auto-review"], claude: ["auto"] });
    w.local.usage = async () => Object.entries({ claude: 97, other: 5, third: 50 }).map(([account, usedPct]) => ({ id: account, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] }));
    await k.look(); w.rest("usage limit reached|" + (now / 1000 + 6 * 3600));
    w.port.withdrawQueued = async () => { w.queue.length = 0; return false; };
    await k.look();
    expect([role, w.asked.length]).toEqual([role, 1]);
    expect(w.logs.filter((l) => l.includes("Paseo says that it is not there"))).toHaveLength(1);
    await k.look();
    expect([role, w.asked.length, w.queue.map((x: any) => x.to)]).toEqual([role, 2, ["third"]]);
  }
});

test("what waited behind a failed switch goes on when it is out, or is said to wait; the agent is not planned in that look", async () => {
  for (const role of ["lead", "doer"]) for (const [went, words] of [[true, "; 2 messages that waited behind it went to it"], [false, "; 2 messages that waited behind it stay held until the next one comes"], [null, "; whether messages wait in its queue does not read"]] as const) {
    const w = role === "lead" ? brokenLead() : broken(), k = role === "lead" ? w.keeper((w as any).memory()) : (w as any).keeper(), let_: string[] = [];
    await k.look(); w.rest();
    w.port.letGo = async (x: string) => { let_.push(x); expect(w.queue).toEqual([]); if (went === null) throw new Error("no answer"); return { n: 2, went }; };
    await k.look();
    expect([role, went, let_.length, w.asked.length]).toEqual([role, went, 1, 1]);
    expect(w.logs.filter((l) => l.endsWith(words))).toHaveLength(1);
  }
});

for (const role of ["doer", "lead"]) test("a " + role + " that was stopped for its move, whose switch failed, is told to go on where it is, and is not moved there again at once", async () => {
  const w = role === "doer" ? broken() : brokenLead(), a = role === "doer" ? w.a : w.lead, k = w.keeper(role === "lead" ? (w as any).memory() : undefined), sent: string[] = [];
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.port.movesOnce = async () => true;
  a.activeTurnId = "t1";
  w.port.switching = async () => w.queue.length > 0;
  w.port.failedSwitch = async () => (w.queue[0] && a.status !== "running" ? w.queue[0] : null);
  w.port.cancelAgent = async () => { Object.assign(a, { status: "idle", busy: false, activeTurnId: undefined }); };
  w.port.send = async (_to: string, text: string) => { sent.push(text); Object.assign(a, { status: "running", busy: true, activeTurnId: "t2" }); return {}; };
  await k.look();
  expect(w.asked).toHaveLength(1);
  w.clock.now += 60_000;
  await k.look();
  expect([w.out, w.queue]).toEqual([[w.asked[0]], []]);
  expect(sent.length).toBe(1);
  expect(sent[0]).toContain("the move did not go: you are still on claude");
  expect(w.logs.filter((l) => l.includes(" goes on on claude: Paseo could not open it on other: other is not tried again before 2026-12-24T08:11Z"))).toHaveLength(1);
  w.clock.now += 60_000;
  await k.look();
  expect(w.asked).toHaveLength(1);
});

/** A controller that stops right after the switch is out of the queue: its call never comes back. */
const stopsAfterIt = (w: { port: any; out: string[] }) => { const take = w.port.withdrawQueued; w.port.withdrawQueued = async (...x: unknown[]) => { await take(...x); w.port.withdrawQueued = take; return new Promise(() => {}); }; };
const seenOut = async (w: { out: string[] }) => { while (w.out.length === 0) await Bun.sleep(1); };

test("what waited behind a failed switch goes on at a later look when the controller stopped in between, or its queue did not read: asked until it says how many there are", async () => {
  for (const role of ["lead", "doer"]) for (const how of ["stopped", "unread"]) {
    const w = role === "lead" ? brokenLead() : broken(), look = () => (role === "lead" ? w.keeper((w as any).memory()) : (w as any).keeper()).look(), let_: string[] = [];
    await look(); w.rest();
    let dark = how === "unread";
    w.port.letGo = async (x: string) => { let_.push(x); if (dark) throw new Error("no answer"); return { n: 2, went: true }; };
    if (how === "stopped") { stopsAfterIt(w); void look(); await seenOut(w); }
    else { await look(); await look(); }
    expect([role, how, let_.length]).toEqual([role, how, how === "stopped" ? 0 : 2]);
    dark = false; let_.length = 0;
    await look(); await look();
    expect([role, how, let_.length, w.out.length, w.asked.length]).toEqual([role, how, 1, 1, 1]);
    expect(w.logs.filter((l) => l.includes(" is on claude still: 2 messages that waited behind its failed switch went to it"))).toHaveLength(1);
  }
});

test("a controller that stops while it writes that a doer's switch was taken out leaves no dispatch that may have gone out", async () => {
  const w = broken(), real = launchStore.replace;
  await w.keeper().look(); w.rest();
  const spy = spyOn(launchStore, "replace").mockImplementationOnce((path, text, by = path + ".tmp") => { writeFileSync(by, text); throw new Error("stopped"); });
  try { await w.keeper().look(); } finally { spy.mockRestore(); }
  expect(launchStore.replace).toBe(real);
  expect(w.out).toEqual([]);
  await w.keeper().look();
  expect(w.logs.filter((l) => l.includes("unconfirmed"))).toEqual([]);
  expect(w.out).toEqual([w.asked[0]!]);
  // the look that stopped may count as a try of its own: the next one comes after an hour at the latest
  w.clock.now += 61 * 60_000; w.run("t2");
  await w.keeper().look();
  expect(w.asked).toHaveLength(2);
});

test("each account and each try of a doer's move has a message id of its own, also in one turn: Paseo takes an id once", async () => {
  const w = broken(), went: string[] = [], swap = w.port.switchProvider;
  w.cfg.rotation = { accounts: ["claude", "other", "third"], switchAt: 95 }; w.f.installed = ["claude", "other", "third"];
  w.local.providerBases = async () => ({ other: "codex", third: "codex" }); w.local.providerModes = async () => ({ other: ["auto-review"], third: ["auto-review"], claude: ["auto"] });
  w.local.usage = async () => Object.entries({ claude: 97, other: 5, third: 50 }).map(([account, usedPct]) => ({ id: account, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] }));
  w.port.switchProvider = async (...x: any[]) => { went.push(x[1].provider); return swap(...x); };
  // the same last message all the time: no turn takes one
  const stop = () => { w.rest("usage limit reached|" + (now / 1000 + 6 * 3600)); };
  stop(); w.ledger({ kind: "leg", leg: "task", state: "now", review: "building", owner: "paseo-aaaaaaa", worker: id });
  for (let i = 0; i < 3; i++) { await w.keeper().look(); await w.keeper().look(); w.clock.now += 11 * 60_000; }
  expect(went).toEqual(["other", "third", "other", "third"]);
  expect(new Set(w.asked).size).toBe(w.asked.length);
});

test("a doer's old switch is left in the queue when the doer is no longer on the account it was to leave", async () => {
  const w = broken();
  await w.keeper().look();
  w.rest(); w.a.provider = "third";
  await w.keeper().look();
  expect([w.out, w.queue.length]).toEqual([[], 1]);
  w.a.provider = "claude";
  await w.keeper().look();
  expect(w.out).toEqual([w.asked[0]!]);
});

for (const role of ["doer", "lead"]) test("a " + role + " whose turn was stopped and whose switch failed is not moved there at once by a controller that stopped right after it took the switch out, nor by one that stopped before", async () => {
  for (const when of ["before", "after"]) {
    const w = role === "doer" ? broken() : brokenLead(), a = role === "doer" ? w.a : w.lead, look = () => w.keeper(role === "lead" ? (w as any).memory() : undefined).look(), sent: string[] = [];
    w.cfg.rotationStrategy = { running: "interrupt" };
    Object.assign(w.port, { movesOnce: async () => true, switching: async () => w.queue.length > 0, failedSwitch: async () => (w.queue[0] && a.status !== "running" ? w.queue[0] : null),
      cancelAgent: async () => { Object.assign(a, { status: "idle", busy: false, activeTurnId: undefined }); },
      send: async (_to: string, text: string) => { sent.push(text); Object.assign(a, { status: "running", busy: true, activeTurnId: "t2" }); return {}; } });
    a.activeTurnId = "t1";
    await look();
    expect(w.asked).toHaveLength(1);
    w.clock.now += 60_000;
    const take = w.port.withdrawQueued;
    let called = false;
    w.port.withdrawQueued = async (...x: unknown[]) => { if (when === "after") await take(...x); called = true; w.port.withdrawQueued = take; return new Promise(() => {}); };
    void look(); while (!called) await Bun.sleep(1);
    w.clock.now += 60_000;
    await look();
    expect([role, when, w.asked.length, w.queue.length, sent.length]).toEqual([role, when, 1, 0, 1]);
    expect(sent[0]).toContain("the move did not go: you are still on claude");
    expect(w.logs.filter((l) => l.includes(" goes on on claude: Paseo could not open it on other"))).toHaveLength(1);
  }
});

test("a lead that waits for a word to go on, while its queue does not read, is said once, and gets the word when it reads", async () => {
  const w = brokenLead(), k = w.keeper(w.memory());
  w.rest("usage limit reached|" + (now / 1000 - 5)); w.f.full = false; w.f.target = 100;
  let n = 0;
  w.port.switching = async () => { throw new Error("Failed to list the agent queue: no answer " + ++n); };
  await k.look(); await k.look(); await k.look();
  expect(w.sent).toEqual([]);
  expect(w.logs.filter((l) => l.includes("told to go on"))).toEqual(["accounts: lead bbbbbbb on home is not told to go on: its queue does not read: Failed to list the agent queue: no answer 1"]);
  w.port.switching = async () => false;
  await k.look();
  expect(w.sent).toHaveLength(1);
});

test("a doer that lost its place after its turn was stopped is not moved and not told to go on", async () => {
  const w = world(), sent: string[] = [];
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.local.movesOnce = async () => true;
  w.a.activeTurnId = "t1";
  book(w.dir, { agentId: id, serverId: "" });
  w.local.send = async (_to, text) => { sent.push(text); return {}; };
  let lose = true;
  w.local.cancelAgent = async () => { Object.assign(w.a, { status: "idle", busy: false, activeTurnId: undefined }); if (lose) { lose = false; throw new Error("no answer"); } };
  const k = w.keeper();
  await k.look();
  book(w.dir);
  for (let i = 0; i < 3; i++) { w.clock.now += 60_000; await k.look(); }
  expect([w.events, sent]).toEqual([[], []]);
  expect(w.logs.filter((l) => l.includes("it has no place in the book of p/m's doers"))).toHaveLength(1);
  // with its place the same move goes on
  book(w.dir, { agentId: id, serverId: "" });
  w.clock.now += 60_000; await k.look();
  expect(w.events.map((e) => e.opts.provider)).toEqual(["other"]);
});

test("the daemon port gives a switch that failed: held, not one that waits or runs; and takes one item out", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  const sw = { id: "e1", held: true, state: "queued", providerSwitch: { provider: "other" } };
  for (const [items, want] of [[[sw, { id: "m", held: true, state: "queued" }], { id: "e1", to: "other" }], [[{ ...sw, held: false }], null], [[{ ...sw, state: "dispatching" }], null], [[{ id: "m", held: true, state: "queued" }], null], [[], null]] as const) {
    expect(await portOn({ listAgentQueue: async () => ({ held: true, items }) }).failedSwitch!(id)).toEqual(want);
  }
  // a daemon with no queue has none that failed; one that does not answer may have one
  const on = (features: Record<string, boolean>) => portOn({ getLastServerInfoMessage: () => ({ features }), listAgentQueue: async () => { throw new Error("no answer"); } }).failedSwitch!(id);
  expect(await on({})).toBe(null);
  await expect(on({ agentMessageQueue: true })).rejects.toThrow("no answer");
  const calls: unknown[] = [];
  const p = portOn({ withdrawAgentQueueItem: async (...x: unknown[]) => { calls.push(x); return { withdrawn: calls.length === 1 }; } });
  expect([await p.withdrawQueued!(id, "e1"), await p.withdrawQueued!(id, "e1")]).toEqual([true, false]);
  expect(calls[0]).toEqual([id, "e1"]);
  // what waits behind it goes with the last of them, up to the next switch, with no turn cut
  const m = (n: string, held = true) => ({ id: n, held, state: "queued" }), went: unknown[] = [];
  for (const [items, want] of [[[], { n: 0, went: false }], [[m("a", false)], { n: 0, went: false }], [[m("a"), m("b")], { n: 2, went: true }], [[m("a"), sw, m("b")], { n: 1, went: true }]] as const) {
    expect(await portOn({ listAgentQueue: async () => ({ held: true, items }), promoteAgentQueueItem: async (...x: unknown[]) => { went.push(x); return { promoted: true }; } }).letGo!(id)).toEqual(want);
  }
  expect(went).toEqual([[id, "b", "steer"], [id, "a", "steer"]]);
  // a daemon that cannot set them off
  expect(await portOn({ listAgentQueue: async () => ({ held: true, items: [m("a")] }) }).letGo!(id)).toEqual({ n: 1, went: false });
});

test("a fifth doer recovers when the page names all five, and not when it leaves one out", async () => {
  const w = world(), before = ["11111111", "22222222", "33333333", "44444444"].map((x) => x + "-dddd-4ddd-8ddd-dddddddddddd");
  before.forEach((other, i) => w.home.push({ ...structuredClone(w.a), id: other, createdAt: new Date(now - (600 - i) * 1000).toISOString(), status: "closed",
    workspaceId: "w" + i, cwd: w.dir + "/tree-" + i, metadata: { mission: { key: "p/m", role: "doer", workspace: "w" + i, by: boss } } }));
  const parts = ["Doer: " + before[0], "second: " + before[1] + " app", "third: " + before[2] + " docs", "fourth: " + before[3] + " bench", "fifth: " + id + " tests"];
  w.page(parts.slice(0, 4).join("; "));
  await w.keeper().look();
  expect(w.events).toEqual([]);
  w.page(parts.join("; "));
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
});

test("a doer recovers beside one that was adopted after it, though that one was made before it", async () => {
  const w = world(), other = "11111111-dddd-4ddd-8ddd-dddddddddddd";
  w.home.push({ ...structuredClone(w.a), id: other, createdAt: new Date(now - 900_000).toISOString(), status: "closed", workspaceId: "w1", cwd: w.dir + "/tree-1", metadata: { mission: { key: "p/m", role: "doer", workspace: "w1", by: boss, since: new Date(now + 1000).toISOString() } } });
  w.page("Doer: " + other + "; second: " + id + " tests");
  await w.keeper().look();
  expect(w.events).toEqual([]);
  w.page("Doer: " + id + "; second: " + other + " tests");
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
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

test("a doer's move goes by the time of the error, not by a title set after it: also at the look right before the switch", async () => {
  // it stopped at 06:30 and was over at 07:00; its title was set at 07:59, and it is 08:00
  const { a, events, home, keeper, local } = world(), iso = (min: number) => new Date(now + min * 60000).toISOString();
  home.push({ ...a, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", provider: "other", status: "error", busy: false, labels: { role: "reporter" }, metadata: {},
    lastError: "You've hit your weekly limit · resets 7am (UTC)", lastUserMessageAt: iso(-95), updatedAt: iso(-1) });
  let reads = 0;
  local.timeline = async (who) => { reads++; return { whole: true, entries: who[0] === "c" ? [{ type: "user_message", at: iso(-95) }, { type: "assistant_message", at: iso(-90), error: true, said: "You've hit your weekly limit · resets 7am (UTC)" }] : [] }; };
  await keeper().look();
  expect(events.map((e) => e.opts.provider)).toEqual(["other"]);
  expect(reads).toBe(1);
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

for (const host of ["home", "srv"]) test("unknown acceptance survives restart, empty queue and turn changes until provider evidence " + host, async () => {
  const w = world(host), port = host === "home" ? w.local : w.linked;
  let attempts = 0;
  port.switchProvider = async () => { attempts++; throw new Error("timeout"); };
  await w.keeper().look();
  await w.keeper().look();
  w.a.lastUserMessageAt = new Date(now + 3000).toISOString();
  await w.keeper().look();
  expect(attempts).toBe(1);
  expect(w.logs.join(" ")).toContain("unconfirmed");
  w.a.provider = "other"; w.a.mode = "auto-review";
  await w.keeper().look();
  expect(w.logs.join(" ")).toContain("confirmed");
  // A later turn, back on the original account, is a distinct exhaustion event.
  w.a.provider = "claude"; w.a.mode = "auto"; w.a.lastUserMessageAt = new Date(now + 10000).toISOString(); w.clock.now += 600e3;
  await w.keeper().look();
  expect(attempts).toBe(2);
});

test("a crash between daemon acceptance and receipt commit leaves restart-safe intent", async () => {
  const w = world();
  let dispatched = 0, intent = "", file = "";
  w.local.switchProvider = async (_id, _opts, _text, messageId) => {
    dispatched++;
    file = join(w.dir, "p", readdirSync(join(w.dir, "p")).find(n => n.endsWith(".tmp"))!);
    intent = readFileSync(file, "utf8");
    expect(JSON.parse(intent).event).toBe(messageId);
  };
  await w.keeper().look();
  expect(dispatched).toBe(1);
  expect(JSON.parse(intent)).toMatchObject({ version: 1, target: "other", mode: "auto-review" });
  // Reconstruct exactly the filesystem snapshot taken inside the RPC.
  rmSync(file.slice(0, -4));
  writeFileSync(file, intent);
  w.a.updatedAt = new Date(now + 60000).toISOString();
  await w.keeper().look();
  expect(dispatched).toBe(1);
  expect(w.logs.some(s => s.includes("unconfirmed"))).toBe(true);
  w.a.provider = "other"; w.a.mode = "auto-review";
  await w.keeper().look();
  expect(readFileSync(file.slice(0, -4), "utf8")).toEqual(intent);
});

test("only the client's explicit refusal and a verified preflight failure permit another switch", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  const { AgentProviderSwitchError } = await import("@getpaseo/client/internal/daemon-client-core");
  for (const outcome of ["preflight","refused","timeout","generic"]) {
    const w = world(), ids: string[] = [];
    let enabled = outcome !== "preflight";
    w.local.switchProvider = portOn({
      getLastServerInfoMessage: () => ({ features: { providerSwitching: enabled, agentMessageQueue: true } }),
      switchAgentProvider: async (_id: string, { messageId }: { messageId: string }) => {
        ids.push(messageId);
        if (ids.length === 1) {
          if (outcome === "refused") throw new AgentProviderSwitchError("refusal");
          if (outcome === "timeout") throw Error("timeout");
          if (outcome === "generic") throw Object.assign(Error("switchAgentProvider rejected"), { name: "AgentProviderSwitchError" });
        }
      },
    }).switchProvider!;
    await w.keeper().look();
    enabled = true;
    await w.keeper().look();
    await w.keeper().look();
    expect(ids.length, outcome).toBe(outcome === "refused" ? 2 : 1);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^[0-9a-f]{64}$/);
  }
});

test("a receipt is tied to the turn, independent of changing token counts or update times", async () => {
  const w = world();
  w.a.activeTurnId = "original";
  await w.keeper().look();
  w.a.lastUserMessageAt = new Date(now).toISOString();
  w.a.updatedAt = new Date(now).toISOString();
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
  w.a.activeTurnId = "later"; w.clock.now += 600e3;
  await w.keeper().look();
  expect(w.events).toHaveLength(2);
});

test("a provisional legacy receipt stays visible and prevents replay", async () => {
  const w = world();
  const { createHash } = await import("node:crypto");
  const file = join(w.dir, "p", "m.heal-" + createHash("sha256").update(JSON.stringify(id)).digest("hex") + ".tmp");
  writeFileSync(file, "a".repeat(64));
  await w.keeper().look();
  expect(w.events).toEqual([]);
  expect(w.logs.some(s => s.includes("unconfirmed"))).toBe(true);
});

for (const host of ["home", "srv"]) test("a switch is confirmed only by a fresh read on its owning daemon, not the caller's snapshot " + host, async () => {
  const w = world(host), port = host === "home" ? w.local : w.linked, rows = host === "home" ? w.home : w.far;
  let attempts = 0;
  port.switchProvider = async () => { attempts++; throw new Error("timeout"); };
  await w.keeper().look();
  expect(attempts).toBe(1);
  // The listing the keeper starts from claims the target, but the daemon itself still holds the original provider.
  let reads = 0;
  port.agents = async () => {
    const r = structuredClone(rows);
    if (reads++ === 0) { const d = r.find(x => x.id === id)!; d.provider = "other"; d.mode = "auto-review"; }
    return r;
  };
  await w.keeper().look();
  expect(readdirSync(join(w.dir, "p")).some(n => n.endsWith(".tmp"))).toBe(true);
  expect(w.logs.some(s => s.includes("switch confirmed"))).toBe(false);
  expect(w.logs.at(-1)).toContain("unconfirmed");
  expect(attempts).toBe(1);
  // Once the owning daemon reports the target, it confirms.
  port.agents = async () => structuredClone(rows);
  w.a.provider = "other"; w.a.mode = "auto-review";
  await w.keeper().look();
  expect(w.logs.some(s => s.includes("switch confirmed"))).toBe(true);
  expect(attempts).toBe(1);
});

for (const host of ["home", "srv"]) test("a resume with a lost reply is confirmed by its message id on the daemon, never repeated " + host, async () => {
  const w = world(host), port = host === "home" ? w.local : w.linked;
  w.f.full = false; w.f.target = 100;
  Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 - 5) });
  const seen = new Set<string>(), ids: string[] = [];
  port.send = async (_to: string, _text: string, how: any) => { ids.push(how.messageId); throw new Error("timeout"); };
  (port as any).messageSeen = async (_id: string, m: string) => seen.has(m);
  await w.keeper().look();
  expect(ids).toHaveLength(1);
  // Not in the queue or timeline: hold, say so, never resend.
  await w.keeper().look();
  await w.keeper().look();
  expect(ids).toHaveLength(1);
  expect(w.logs.at(-1)).toMatch(/resume unconfirmed.*holding/);
  // The daemon shows the message later: confirmed once, the receipt is final.
  seen.add(ids[0]!);
  await w.keeper().look();
  expect(w.logs.some(s => s.includes("resume confirmed"))).toBe(true);
  expect(readdirSync(join(w.dir, "p")).some(n => n.endsWith(".tmp"))).toBe(false);
  await w.keeper().look();
  expect(ids).toHaveLength(1);
});

test("the daemon port finds a resume by message id in the queue or the timeline, nothing else", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  const items: any[] = [], entries: any[] = [];
  const p = portOn({ listAgentQueue: async () => ({ held: false, items }), fetchAgentTimeline: async () => ({ entries }) });
  expect(await p.messageSeen!(id, "m1")).toBe(false);
  items.push({ id: "m1" });
  expect(await p.messageSeen!(id, "m1")).toBe(true);
  items.length = 0;
  entries.push({ item: { type: "assistant_message", messageId: "m1" } }, { item: { type: "user_message", messageId: "m2" } });
  expect(await p.messageSeen!(id, "m1")).toBe(false);
  entries.push({ item: { type: "user_message", messageId: "m1" } });
  expect(await p.messageSeen!(id, "m1")).toBe(true);
  // one that went with a sender is a call in the timeline
  entries.push({ item: { type: "tool_call", callId: "other:m3" } });
  expect(await p.messageSeen!(id, "m3")).toBe(false);
  entries.push({ item: { type: "tool_call", callId: "paseo-agent-message:m3" } });
  expect(await p.messageSeen!(id, "m3")).toBe(true);
});

for (const reset of ["epoch", "derived"]) test("a confirmed resume is not sent again for the same out episode when only updatedAt moves (" + reset + ")", async () => {
  const w = world(), ids: string[] = [], seen = new Set<string>();
  w.f.full = false; w.f.target = 100;
  const error = reset === "epoch" ? "usage limit reached|" + (now / 1000 - 5) : "usage limit reached";
  Object.assign(w.a, { status: "error", busy: false, lastError: error, updatedAt: new Date(now - 6 * 3600e3).toISOString() },
    reset === "epoch" ? { lastUserMessageAt: new Date(now - 7 * 3600e3).toISOString() } : {});
  w.local.send = async (_to: string, _text: string, how: any) => { ids.push(how.messageId); seen.add(how.messageId); throw new Error("timeout"); };
  (w.local as any).messageSeen = async (_id: string, m: string) => seen.has(m);
  await w.keeper().look();
  expect(ids).toHaveLength(1);
  await w.keeper().look();
  expect(w.logs.some(s => s.includes("resume confirmed"))).toBe(true);
  // Same error, queue empty, only the update time moves (a status refresh, not a new episode).
  w.a.updatedAt = new Date(now - 5 * 3600e3).toISOString();
  await w.keeper().look();
  w.a.updatedAt = new Date(now - 4 * 3600e3).toISOString();
  await w.keeper().look();
  expect(ids).toHaveLength(1);
  // A turn that took a message and ran out again is a new episode: one more resume once there is room.
  w.a.lastUserMessageAt = new Date(now - 5.6 * 3600e3).toISOString();
  w.a.updatedAt = new Date(now - 5.5 * 3600e3).toISOString();
  w.clock.now += 10 * 60e3;
  await w.keeper().look();
  await w.keeper().look();
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});

test("the timeline is paged back to the intent time, so an older delivered resume is still found", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  const since = new Date(now - 3 * 3600e3).toISOString();
  // 600 entries, 200 a page, newest last; the resume is the oldest entry of the oldest page.
  const all = Array.from({ length: 600 }, (_, i) => ({ seq: i + 1, timestamp: new Date(now - 2 * 3600e3 + i * 1000).toISOString(),
    item: i === 0 ? { type: "user_message", messageId: "m1" } : { type: "assistant_message", text: "x" } }));
  const calls: any[] = [];
  const page = (end: number) => {
    const entries = all.slice(Math.max(0, end - 200), end);
    return { epoch: "e", entries, hasOlder: end - 200 > 0, startCursor: entries.length ? { epoch: "e", seq: entries[0]!.seq } : null };
  };
  const p = portOn({ listAgentQueue: async () => ({ held: false, items: [] }), fetchAgentTimeline: async (_id: string, o: any) => {
    calls.push(o);
    return page(o.direction === "tail" ? all.length : o.cursor.seq - 1);
  } });
  expect(await p.messageSeen!(id, "m1", since)).toBe(true);
  expect(calls.length).toBe(3);
  expect(await p.messageSeen!(id, "absent", since)).toBe(false);
  // Paging stops once a page is older than the intent (less an hour for clock skew).
  calls.length = 0;
  expect(await p.messageSeen!(id, "absent", new Date(now - 2 * 3600e3 + 590 * 1000 + 3600e3).toISOString())).toBe(false);
  expect(calls.length).toBe(1);
});

test("queue and timeline are read independently; either proves delivery, a single failure is no proof", async () => {
  const { portOn } = await import("../server/daemon-port.ts");
  let queue: any = Error("queue down"), timeline: any = [{ timestamp: at, item: { type: "user_message", messageId: "m1" } }];
  const p = portOn({
    listAgentQueue: async () => { if (queue instanceof Error) throw queue; return { held: false, items: queue }; },
    fetchAgentTimeline: async () => { if (timeline instanceof Error) throw timeline; return { epoch: "e", entries: timeline, hasOlder: false, startCursor: null }; },
  });
  expect(await p.messageSeen!(id, "m1")).toBe(true);
  expect(await p.messageSeen!(id, "m2")).toBe(false);
  queue = [{ id: "m2" }]; timeline = Error("timeline down");
  expect(await p.messageSeen!(id, "m2")).toBe(true);
  expect(await p.messageSeen!(id, "m1")).toBe(false);
  queue = Error("queue down");
  await expect(p.messageSeen!(id, "m1")).rejects.toThrow();
});

for (const host of ["home", "srv"]) test("a resumed doer that fails again at once is resumed once in ten minutes, over a restart too " + host, async () => {
  const w = world(host), port = host === "home" ? w.local : w.linked, sent: number[] = [];
  w.f.full = false; w.f.target = 100;
  Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 - 5), lastUserMessageAt: new Date(now - 3600e3).toISOString() });
  // the daemon delivers it, so the last user message moves; the turn ends at once on the same error
  port.send = async () => {
    sent.push((w.clock.now - now) / 60e3);
    w.a.lastUserMessageAt = w.a.updatedAt = new Date(w.clock.now).toISOString();
    return {};
  };
  let k = w.keeper();
  for (let minute = 0; minute < 25; minute++) {
    if (minute === 4) k = w.keeper(); // the controller starts again
    w.clock.now = now + minute * 60e3;
    await k.look();
  }
  expect(sent).toEqual([0, 10, 20]);
});

test("a resume soon after a switch waits as well, and a switch soon after a resume does not", async () => {
  const w = world(), resumed: string[] = [];
  w.local.send = async (_to, _text, how) => { resumed.push(how.messageId ?? ""); return {}; };
  const out = () => Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached|" + (w.clock.now / 1000 - 5), lastUserMessageAt: new Date(w.clock.now).toISOString(), updatedAt: new Date(w.clock.now).toISOString() });
  await w.keeper().look();
  expect(w.events).toHaveLength(1); // the switch
  w.f.full = false; w.f.target = 100;
  w.clock.now += 60e3; out();
  await w.keeper().look();
  expect(resumed).toHaveLength(0);
  w.clock.now += 10 * 60e3;
  await w.keeper().look();
  expect(resumed).toHaveLength(1);
  // its account is out for real now: the move does not wait
  Object.assign(w.a, { status: "running", busy: true, lastError: undefined });
  w.f.full = true; w.f.target = 10; w.clock.now += 60e3;
  w.a.lastUserMessageAt = new Date(w.clock.now).toISOString();
  await w.keeper().look();
  expect(w.events).toHaveLength(2);
});

test("a doer follows the shared strategy: its own harness first, or only, or as before", async () => {
  for (const [fallback, to] of [[undefined, "other"], ["same-family-first", "claude-2"], ["same-family-only", "claude-2"]] as const) {
    const w = world();
    w.cfg.rotation = { accounts: ["claude", "other", "claude-2"], switchAt: 95 };
    if (fallback) w.cfg.rotationStrategy = { fallback };
    w.f.installed = ["claude", "other", "claude-2"];
    w.local.providerBases = async () => ({ other: "codex", "claude-2": "claude" });
    w.local.providerModes = async () => ({ other: ["auto-review"], claude: ["auto"], "claude-2": ["auto"] });
    w.local.usage = async () => Object.entries({ claude: 97, other: 5, "claude-2": 50 }).map(([account, usedPct]) => ({ id: account, status: "available", error: "", windows: [{ id: "5h", usedPct, resetsAt: "" }] }));
    await w.keeper().look();
    expect([fallback, w.events.map((e) => e.opts.provider)]).toEqual([fallback, [to]]);
  }
});

for (const how of ["fails", "never ends"]) test("a doer on a strategy of the same kind stays while the bases do not read (the read " + how + "), and moves when they do", async () => {
  const w = world(), read = w.local.providerBases;
  w.cfg.rotationStrategy = { fallback: "same-family-first" };
  w.local.providerBases = how === "fails" ? async () => { throw Error("no answer"); } : () => new Promise(() => {});
  const k = w.keeper();
  await k.look();
  if (how === "fails") await k.look();
  expect(w.events).toEqual([]);
  expect(w.logs.filter((l) => l.includes("what its accounts are built on does not read"))).toHaveLength(1);
  w.local.providerBases = read;
  await k.look();
  expect(w.events).toHaveLength(1);
}, 20_000);

for (const lost of ["nothing", "the stop's answer", "the switch", "the switch's answer"]) test("a doer in its turn is stopped, moved and told once under one intent, with " + lost + " lost", async () => {
  const w = world(), calls: string[] = [], events = new Set<string>(), swap = w.local.switchProvider!;
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.local.movesOnce = async () => true;
  w.a.activeTurnId = "t1";
  let lose = lost;
  const gone = (what: string) => { if (lose === what) { lose = ""; throw Error("no answer"); } };
  w.local.cancelAgent = async () => { calls.push("stop"); Object.assign(w.a, { status: "idle", busy: false, activeTurnId: undefined }); gone("the stop's answer"); };
  w.local.switchProvider = async (to, opts, text, event) => {
    gone("the switch");
    if (!events.has(event!)) { events.add(event!); await swap(to, opts, text, event); Object.assign(w.a, { provider: opts.provider, mode: opts.mode, status: "running", busy: true, activeTurnId: "t2" }); }
    gone("the switch's answer");
  };
  await w.keeper().look();
  for (let i = 0; i < 3; i++) { w.clock.now += 60_000; await w.keeper().look(); }
  expect(calls).toEqual(["stop"]);
  expect(w.events).toHaveLength(1);
  expect(w.events[0].opts).toMatchObject({ provider: "other", mode: "auto-review" });
  expect(w.events[0].text).toContain("Mission stopped your turn");
  expect(w.events[0].text).toContain("still assigned to your id");
  // both intents are over: the doer can be recovered again
  expect([...readdirSync(w.dir), ...readdirSync(join(w.dir, "p"))].filter((f) => f.startsWith(".move-") || f.endsWith(".tmp"))).toEqual([]);
});

for (const what of ["its queue", "the move's file"]) test("a doer whose stop fails before anything was sent (" + what + ") is planned again", async () => {
  const w = world(), calls: string[] = [], swap = w.local.switchProvider!, queued = w.local.queued!;
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.local.movesOnce = async () => true;
  w.a.activeTurnId = "t1";
  const intent = () => readdirSync(join(w.dir, "p")).some((f) => f.endsWith(".tmp"));
  let fails = true;
  const once = () => { if (fails && intent()) { fails = false; throw Error("no answer"); } };
  // after its own intent is on disk, so in the stop itself
  w.local.queued = async (id) => { if (what === "its queue") once(); return queued(id); };
  w.local.cancelAgent = async () => { calls.push("stop"); Object.assign(w.a, { status: "idle", busy: false, activeTurnId: undefined }); };
  w.local.switchProvider = async (to, opts, text, event) => { await swap(to, opts, text, event); Object.assign(w.a, { provider: opts.provider, mode: opts.mode, status: "running", busy: true, activeTurnId: "t2" }); };
  const real = moveFiles(w.dir), k = w.keeper(undefined, { ...real, put: (x) => { if (what === "the move's file") once(); real.put(x); } });
  await k.look();
  expect([fails, calls, intent()]).toEqual([false, [], false]);
  w.clock.now += 60_000;
  await k.look();
  expect(calls).toEqual(["stop"]);
  expect(w.events).toHaveLength(1);
});

for (const what of ["its queue", "the move's file"]) test("a doer whose stop fails at every look (" + what + ") is said once, and moves after its turn at a bounded look", async () => {
  const w = world(), queued = w.local.queued!;
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.local.movesOnce = async () => true;
  w.a.activeTurnId = "t1";
  const intent = () => readdirSync(join(w.dir, "p")).some((f) => f.endsWith(".tmp"));
  w.local.queued = async (id) => { if (what === "its queue" && intent()) throw Error("no answer"); return queued(id); };
  w.local.cancelAgent = async () => { throw Error("not to be stopped"); };
  const real = moveFiles(w.dir), k = w.keeper(undefined, { ...real, put: (x) => { if (what === "the move's file") throw Error("no answer"); real.put(x); } });
  for (let i = 1; i < LOOKS; i++) { await k.look(); w.clock.now += 60_000; }
  expect([w.events.length, intent()]).toEqual([0, false]);
  expect(w.logs).toEqual(["accounts: doer aaaaaaa on home waits for verified recovery: nothing was sent: no answer"]);
  for (let i = 0; i < 4; i++) { await k.look(); w.clock.now += 60_000; }
  expect(w.events).toHaveLength(1);
  expect(w.events[0].opts).toMatchObject({ provider: "other", mode: "auto-review" });
  expect(w.events[0].text).not.toContain("stopped your turn");
});

for (const host of ["home", "srv"]) test("a doer whose login was refused moves to an account that works, and is told so once " + host, async () => {
  const w = world(host);
  w.f.full = false;
  Object.assign(w.a, { status: "error", busy: false, lastError: "Claude Code cannot use your Claude subscription, oauth_org_not_allowed", lastUserMessageAt: at });
  await w.keeper().look();
  await w.keeper().look();
  expect(w.events).toHaveLength(1);
  expect(w.events[0]).toMatchObject({ name: host, to: id, opts: { provider: "other", mode: "auto-review" } });
  expect(w.logs.filter((l) => l.includes("its login is refused: out until a turn works there again")).length).toBeGreaterThan(0);
  expect(w.logs.some((l) => l.includes("usage limit"))).toBe(false);
});

test("a doer that waits on a refused login is said once, and told to go on once when a turn is answered there, over a restart", async () => {
  const w = world();
  w.f.full = false; w.f.target = 100;
  Object.assign(w.a, { status: "error", busy: false, lastError: "Failed to authenticate. API Error: 401 OAuth access token is invalid.", lastUserMessageAt: at });
  const looks = async (n: number) => { for (let i = 0; i < n; i++) { await w.keeper(accountMemory(() => w.clock.now, memoryFile(join(w.dir, "memory.json")))).look(); w.clock.now += 11 * 60_000; } };
  const k = w.keeper();
  await k.look(); await k.look();
  expect(w.logs.filter((l) => l.includes("stays on claude"))).toHaveLength(1);
  await looks(3);
  expect(w.events).toHaveLength(0);
  // the lead, on the same account, is answered after it
  const later = (s: number) => new Date(Date.parse(at) + s * 1000).toISOString();
  Object.assign(w.lead, { lastUserMessageAt: later(60), updatedAt: later(90) });
  w.local.timeline = async (who) => ({ whole: true, entries: who === boss ? [{ type: "assistant_message", at: later(80) }] : [] });
  await looks(5);
  expect(w.events).toHaveLength(1);
  expect(w.events[0]).toMatchObject({ to: id, opts: { steer: false } });
  expect(w.events[0].text).toContain("Mission doer");
});

test("a doer whose move is refused after its stop is told to go on, and its next move waits for the turn", async () => {
  const w = world(), calls: string[] = [], swap = w.local.switchProvider!;
  w.cfg.rotationStrategy = { running: "interrupt" };
  w.local.movesOnce = async () => true;
  w.a.activeTurnId = "t1";
  let refuse = true;
  w.local.cancelAgent = async () => { calls.push("stop"); Object.assign(w.a, { status: "idle", busy: false, activeTurnId: undefined }); };
  w.local.switchProvider = async (...x) => { if (refuse) throw new RecoveryRefused("no"); await swap(...x); };
  w.local.send = async (_to, text) => { calls.push(text.slice(0, 45)); Object.assign(w.a, { status: "running", busy: true, activeTurnId: "t2" }); return {}; };
  const k = w.keeper();
  await k.look(); await k.look();
  expect(calls).toEqual(["stop", "Mission stopped your turn to move you from ac"]);
  refuse = false;
  await k.look();
  expect(calls).toHaveLength(2);
  expect(w.events).toHaveLength(1);
});

for (const host of ["home", "srv"]) test("two accounts that fail at once move a doer once in ten minutes, over a restart too, and it is said once " + host, async () => {
  const w = world(host), port = host === "home" ? w.local : w.linked, went: string[] = [];
  const swap = port.switchProvider!;
  port.usage = async () => ["claude", "other"].map((account) => ({ id: account, status: "available", error: "", windows: [{ id: "5h", usedPct: 10, resetsAt: "" }] }));
  // a switch lands at once, and its first turn fails on the limit, with no reset time
  const fail = () => Object.assign(w.a, { status: "error", busy: false, lastError: "You've hit your usage limit", updatedAt: new Date(w.clock.now).toISOString(), lastUserMessageAt: new Date(w.clock.now).toISOString() });
  port.switchProvider = async (to, opts, text, event) => { await swap(to, opts, text, event); went.push(opts.provider); Object.assign(w.a, { provider: opts.provider, mode: opts.mode }); };
  fail();
  let keeper = w.keeper(accountMemory(() => w.clock.now));
  for (let i = 0; i < 9; i++) {
    await keeper.look();
    w.clock.now += 60_000;
    fail();
    if (i % 3 === 1) keeper = w.keeper(accountMemory(() => w.clock.now));
  }
  expect(went).toEqual(["other"]);
  expect(w.logs.filter((l) => /doer aaaaaaa on .* stays on other: it moved to other at 2026-12-24T08:00Z: no second move before 2026-12-24T08:10Z/.test(l)).length).toBeGreaterThan(0);
  const last = w.logs.length;
  await keeper.look();
  expect(w.logs.length).toBe(last);
  w.clock.now += 60_000;
  fail();
  await keeper.look();
  expect(went).toEqual(["other", "claude"]);
});

test("a stopped Codex doer is moved once, by its recovery: the Codex watch leaves it, whoever looks first", async () => {
  for (const order of ["recovery first", "watch first", "together"]) {
    const w = world(), memory = accountMemory(() => w.clock.now), watched: string[] = [];
    // the doer stands on a Codex account that ran out; claude has room
    Object.assign(w.a, { provider: "other", mode: "auto-review", status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 + 3600) });
    w.f.full = false; w.f.target = 100;
    const helper = { ...structuredClone(w.a), id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", labels: {}, metadata: {} };
    w.home.push(helper);
    let state: any = { reset: new Date(now + 86_400_000).toISOString(), changed: true, pending: { [id]: now - 86_400_000 } };
    const swap = w.local.switchProvider!;
    const watch = keepCodexWatch({
      word: () => ({ account: "a", plan: "", switchAt: 95, model: "opus", thinking: null, modes: {}, to: { home: ["claude"] }, from: ["codex"], dry: false }),
      reports: async () => [{ source: "codex", account: "a", plan: "", status: "available", fetchedAt: new Date(w.clock.now).toISOString(), windows: [{ id: "weekly", usedPct: 99, resetsAt: state.reset }] }],
      ports: async () => ({ ports: [{ name: "home", id: "home", port: { ...w.local, switchProvider: async (...x: Parameters<typeof swap>) => { watched.push(x[0]); return swap(...x); } } as CodexWatchPort }], close: async () => {} }),
      config: { read: () => "{}", write: () => {}, keep: () => {} }, state: { read: () => state, write: s => { state = s; } }, now: () => w.clock.now, everyMs: 0, memory,
    });
    const keeper = w.keeper(memory);
    for (let i = 0; i < 3; i++) {
      if (order === "together") await Promise.all([keeper.look(), watch.look()]);
      else for (const one of order === "watch first" ? [watch, keeper] : [keeper, watch]) await one.look();
      w.clock.now += 60_000;
    }
    // the watch works (it takes the stopped helper), and the doer has one switch: its recovery's
    expect([order, watched]).toEqual([order, [helper.id]]);
    expect([order, w.events.filter(e => e.to === id).map(e => e.opts.provider)]).toEqual([order, ["claude"]]);
    expect(w.events.find(e => e.to === id)!.text).toContain("Mission doer");
  }
});

test("a doer's account that was read full and is read no more is out for it still: it moves; a newer reading with room lets it stay", async () => {
  for (const [second, goes] of [[null, true], [10, false]] as const) {
    const { a, local, events, keeper } = world(), reset = new Date(now + 3_600_000).toISOString();
    let claude: number | null = 97;
    local.usage = async () => [...(claude === null ? [] : [{ id: "claude", status: "available", error: "", windows: [{ id: "weekly", usedPct: claude, resetsAt: reset }] }]),
      { id: "other", status: "available", error: "", windows: [{ id: "5h", usedPct: 10, resetsAt: "" }] }];
    const k = keeper();
    // at rest it is not moved
    Object.assign(a, { status: "idle", busy: false });
    await k.look();
    expect(events).toHaveLength(0);
    claude = second;
    Object.assign(a, { status: "running", busy: true });
    await k.look();
    expect([second, events.map((e) => e.opts.provider)]).toEqual([second, goes ? ["other"] : []]);
  }
});

test("a page doer stopped on the limit is named once in the log and separately after its lead's go-on, never resumed", async () => {
  for (const missing of ["labels", "birth", "both"]) {
    const w = world();
    w.f.full = false; w.f.target = 100;
    if (missing !== "birth") w.a.labels = {};
    if (missing === "labels") w.page("");
    if (missing !== "labels") w.a.metadata = {};
    for (const a of [w.a, w.lead]) Object.assign(a, { status: "error", busy: false, lastError: "usage limit reached|" + (now / 1000 - 5) });
    const k = w.keeper();
    await k.look();
    expect(w.events.map(e => e.to)).toEqual([boss]);
    expect(w.events[0].text).not.toContain("aaaaaaa");
    Object.assign(w.lead, { status: "idle", lastError: undefined });
    await k.look(); await k.look();
    expect(w.events.map(e => e.to)).toEqual([boss, boss]);
    expect(w.events[1].text).toContain("aaaaaaa");
    expect(w.logs.filter(l => l.includes("aaaaaaa"))).toHaveLength(1);
  }
});

for (const status of ["idle", "running"]) test("a page doer warns its healthy " + status + " lead once per failure even after restart", async () => {
  const w = world();
  w.f.full = false;
  Object.assign(w.lead, { status, busy: status === "running", provider: "other" });
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  if (status === "idle") w.page("");
  else w.a.metadata = {};
  const file = memoryFile(join(w.dir, "memory.json"));
  const look = () => w.keeper(accountMemory(() => w.clock.now, file)).look();
  await look(); await look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
  expect(w.events[0].opts.steer).toBe(false);
  expect(w.events[0].text).toContain("aaaaaaa");
  w.clock.now += 720000;
  Object.assign(w.a, { title: "another title", updatedAt: new Date(w.clock.now).toISOString() });
  w.a.labels.changed = "yes";
  await look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
  w.a.lastUserMessageAt = new Date(w.clock.now).toISOString();
  await look(); await look();
  expect(w.events.map(e => e.to)).toEqual([boss, boss]);
  w.a.lastError = "usage limit reached again, private error";
  await look();
  expect(w.events.map(e => e.to)).toEqual([boss, boss, boss]);
  expect(readFileSync(join(w.dir, "memory.json"), "utf8")).not.toContain("private error");
  expect(w.logs.filter(l => l.includes("Account recovery cannot resume"))).toHaveLength(3);
});

test("a page doer warning stays delivered when the lead recovers again after restart", async () => {
  const w = world();
  w.f.full = false; w.f.target = 100;
  const fail = () => ({ status: "error", busy: false, updatedAt: new Date(w.clock.now - 1000).toISOString(), lastError: "usage limit reached|" + (w.clock.now / 1000 - 5) });
  Object.assign(w.a, fail(), { labels: {}, metadata: {} });
  Object.assign(w.lead, fail());
  const file = memoryFile(join(w.dir, "memory.json"));
  const start = () => w.keeper(accountMemory(() => w.clock.now, file));
  const k = start();
  await k.look();
  w.clock.now += 60000;
  Object.assign(w.lead, { status: "idle", lastError: undefined, updatedAt: new Date(w.clock.now).toISOString() });
  await k.look();
  w.clock.now += 660000;
  Object.assign(w.lead, fail());
  await start().look();
  expect(w.events.map(e => e.to)).toEqual([boss, boss, boss]);
  expect(w.events.filter(e => e.text.includes("Account recovery cannot resume"))).toHaveLength(1);
  expect(w.logs.filter(l => l.includes("Account recovery cannot resume"))).toHaveLength(1);
});

test("a page doer warning waits out a queued switch and retries a refused send without logging twice", async () => {
  const w = world();
  w.f.full = false;
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  const file = memoryFile(join(w.dir, "memory.json"));
  const look = () => w.keeper(accountMemory(() => w.clock.now, file)).look();
  w.local.switching = async () => true;
  await look();
  expect(w.events).toHaveLength(0);
  w.local.switching = async () => false;
  w.f.fail = true;
  await look();
  expect(w.events).toHaveLength(0);
  w.f.fail = false;
  await look(); await look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
  expect(w.logs.filter(l => l.includes("Account recovery cannot resume"))).toHaveLength(1);
});

test("a page doer warning waits while a person moves its lead", async () => {
  const w = world();
  w.f.full = false;
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  let held = true;
  const k = w.keeper(accountMemory(() => w.clock.now, undefined, undefined, { agent: (_, agent) => held && agent === boss, requests: () => [] }));
  await k.look();
  expect(w.events).toHaveLength(0);
  held = false;
  await k.look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
});

test("a page doer warning waits for a replayed switch and never rides on it", async () => {
  const w = world();
  Object.assign(w.lead, { status: "running", busy: true });
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  const file = memoryFile(join(w.dir, "memory.json"));
  const look = () => w.keeper(accountMemory(() => w.clock.now, file)).look();
  w.local.movesOnce = async () => true;
  w.local.messageStands = async () => "none";
  const send = w.local.switchProvider;
  if (!send) throw new Error("test port has no switch");
  let lost = true;
  w.local.switchProvider = async (...args) => {
    if (lost) throw new Error("lost reply");
    return send(...args);
  };
  await look();
  lost = false;
  w.clock.now += 61000;
  await look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
  expect(w.events[0].text).not.toContain("Account recovery cannot resume");
  Object.assign(w.lead, { status: "idle", busy: false, provider: "other" });
  await look(); await look();
  expect(w.events.map(e => e.to)).toEqual([boss, boss]);
  expect(w.events[1].text).toContain("Account recovery cannot resume");
  expect(w.logs.filter(l => l.includes("Account recovery cannot resume"))).toHaveLength(1);
});

test("a page doer retry keeps its id when another failure arrives, and only a complete roster drops warnings", async () => {
  const w = world(), path = join(w.dir, "memory.json");
  w.f.full = false;
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  const look = () => w.keeper(accountMemory(() => w.clock.now, memoryFile(path))).look();
  const ids: string[] = [];
  w.local.send = async (to, _, opts) => {
    expect(to).toBe(boss);
    ids.push(opts.messageId ?? "");
    if (ids.length === 1) throw new Error("reply lost");
    return {};
  };
  await look();
  const other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  w.home.push({ ...w.a, id: other });
  await look();
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
  const kept = () => JSON.parse(readFileSync(path, "utf8")).warnings ?? [];
  expect(kept()).toHaveLength(2);
  const roster = w.local.agents;
  w.local.agents = async () => { throw Error("Incomplete roster"); };
  await look();
  expect(kept()).toHaveLength(2);
  w.local.agents = roster;
  w.home.pop();
  await look();
  expect(kept()).toHaveLength(1);
  w.a.status = "archived";
  await look();
  expect(kept()).toHaveLength(0);
});

for (const reason of ["mode", "place", "workspace", "asks", "busy", "room"]) test("a stopped doer reports only recovery refusals: " + reason, async () => {
  const w = world();
  w.f.full = false;
  w.lead.provider = "other";
  Object.assign(w.a, { status: "error", busy: reason === "busy", lastError: "You've hit your usage limit" });
  if (reason === "mode") delete w.a.mode;
  if (reason === "place") writeFileSync(join(w.dir, "p/.m.crew"), JSON.stringify({ version: 1, mission: "p/m", places: [] }));
  if (reason === "workspace") w.local.workspaces = async () => [];
  if (reason === "asks") Object.assign(w.a, { asks: [{ id: "pending" }] });
  if (reason === "room") w.f.target = 100;
  const k = w.keeper();
  await k.look(); await k.look();
  expect(w.events.map(e => e.to)).toEqual(["mode", "place", "workspace"].includes(reason) ? [boss] : []);
});

for (const kind of ["direct", "adopted", "new lead"]) test("a stopped doer warns the live lead: " + kind, async () => {
  const w = world(), other = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  w.f.full = false;
  w.lead.provider = "other";
  w.page("");
  if (kind === "adopted") {
    w.home.push({ ...structuredClone(w.a), id: other, workspaceId: "first", status: "idle", busy: false });
    w.a.labels["paseo.parent-agent-id"] = other;
    w.ledger({ kind: "step", stream: "-", text: "decided: doer " + id + " adopt: take this task" });
  } else if (kind === "new lead") {
    w.home.push({ ...structuredClone(w.lead), id: other });
    w.lead.labels.role = "retired";
    w.lead.status = "closed";
    // The doer's birth still names the parked lead, with no parent label.
  } else w.a.labels["paseo.parent-agent-id"] = boss;
  Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached" });
  delete w.a.mode;
  const k = w.keeper();
  await k.look(); await k.look();
  expect(w.events.map(e => e.to)).toEqual([kind === "new lead" ? other : boss]);
  expect(w.events[0].text).toContain("Account recovery cannot resume");
});

test("a stopped doer warns the live lead only while the failure is current", async () => {
  const w = world();
  w.f.full = false;
  Object.assign(w.a, { status: "error", busy: false, labels: {}, lastError: "usage limit reached" });
  const k = w.keeper();
  w.local.switching = async () => true;
  await k.look();
  expect(w.logs.filter(l => l.includes("Account recovery cannot resume"))).toHaveLength(1);
  expect(w.events).toHaveLength(0);
  Object.assign(w.a, { status: "idle", lastError: undefined });
  w.local.switching = async () => false;
  await k.look(); await k.look();
  expect(w.events).toHaveLength(0);
});

test("a stopped doer outside rotation warns the lead once and never resumes by itself", async () => {
  const w = world();
  w.f.full = false;
  w.lead.provider = "other";
  Object.assign(w.a, { provider: "pi", status: "error", busy: false, lastError: "usage limit reached" });
  const file = memoryFile(join(w.dir, "memory.json"));
  const look = () => w.keeper(accountMemory(() => w.clock.now, file)).look();
  await look(); await look(); await look();
  expect(w.events.map(e => e.to)).toEqual([boss]);
  expect(w.events[0].text).toContain("pi is outside the rotation");
  expect(w.events[0].text).toContain("will not resume automatically");
  expect(w.logs.filter(l => l.includes("pi is outside the rotation"))).toHaveLength(1);
});

test("a delivered warning needs no further page or worktree lookup", async () => {
  const w = world(), memory = accountMemory(() => now);
  Object.assign(w.a, { status: "error", busy: false, lastError: "usage limit reached", labels: {}, metadata: {} });
  let reads = 0;
  const cfg = { ...w.cfg, get projects() { reads++; return w.cfg.projects; } };
  const warn = missedDoers(cfg, "home", "home", w.local, memory, [w.lead], [], () => {});
  expect(await warn(w.a, "missing labels")).toBe(true);
  expect(reads).toBeGreaterThan(0);
  reads = 0;
  expect(await warn(w.a, "missing labels")).toBe(true);
  expect(reads).toBe(0);
  w.a.lastError = "usage limit reached again";
  expect(await warn(w.a, "missing labels")).toBe(true);
  expect(reads).toBeGreaterThan(0);
  expect(w.events.map(e => e.to)).toEqual([boss, boss]);
});
