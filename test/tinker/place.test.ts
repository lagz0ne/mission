// f-place (the human 12-22 06:4x: use the fleet, not always smith): a start with no pin goes to the least-loaded of home
// and the linked hosts with a clone of its project (src/mission/place.ts). A pin wins (--host, or the ledger's host
// note); a mission with a lead before stays; a host that is down is skipped; a tie or a small gain keeps home; the
// config's "place": "home" turns it off. The pick is noted, so the next start stays.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope, resource } from "@tinkered/core";
import { makeTestClock } from "@tinkered/core/testing";

import { runCli } from "../../server/core/cli.ts";
import { runCheckProcess } from "../../server/core/check.ts";
import { portOn } from "../../server/daemon-port.ts";
import { disk } from "../../server/disk.ts";
import { type Opener, paseoLink } from "../../cmds/link.ts";
import { loadConfig } from "../../server/core/config.ts";
import { type HostTerm, placementHosts, hostLeads, type TermOpen } from "../../server/host-start.ts";
import { leadStateFile } from "../../server/lead-mcp.ts";
import { manyPort } from "../../server/many-port.ts";
import { hostOf } from "../../src/mission/deps.ts";
import { mission } from "../../src/mission/index.ts";
import { placeHost } from "../../src/mission/place.ts";
import type { Host, HostLoad, ReadyAsk } from "../../src/mission/types.ts";
import type { ReadyRow } from "../../shared/ready.ts";
import { leadTokensFile, tokenStore } from "../../server/lead-tokens.ts";
import type { Creation } from "../../shared/home-launch.ts";
import { branchTerm } from "../branch-term.ts";
import { fakePort, loadState } from "../fake-paseo.ts";

const NOW = Date.parse("2026-12-22T10:00:00Z");

const home = (load: number, down = false): HostLoad => ({ name: "home", home: true, down, cpus: 8, load, agents: 0 });
const hostb = (load: number, down = false): HostLoad => ({ name: "hostb", home: false, down, cpus: 8, load, agents: 0 });

const madeNone: Creation = { phase: "failed", agentId: null, error: "Lead profile disabled", failedStage: "agent", outcomeUnknown: false };
/** home and host B as remote-start.test.ts has them, with the loads a test sets, and the config's place. */
type Fault = "lost" | "empty" | "bogus" | "wrong" | "revoke" | "park" | "archived" | "before";
async function world(place?: "home", lead?: string, fault?: Fault, words: Record<string, unknown> = {}) {
  let loads: HostLoad[] = [];
  let reads = 0, look: Host["ready"];
  const dir = mkdtempSync(join(tmpdir(), "remote-start-")), proj = join(dir, "proj"), led = join(dir, "led");
  const origin = join(dir, "origin.git"), bRepo = join(dir, "b", "proj");

  for (const d of [join(proj, "docs", "handoff"), join(dir, "home", ".paseo", "agents"), join(led, "gamma"), join(dir, "b")]) mkdirSync(d, { recursive: true });
  // the project here and B's clone of it, both of one origin whose main has the handoffs
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" });
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  rmSync(proj, { recursive: true, force: true });
  spawnSync("git", ["clone", "-q", origin, proj]);
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  for (const s of ["far", "near", "down", "off", "fresh", "pin"]) writeFileSync(join(proj, "docs", "handoff", `${s}.md`), `# Handoff: ${s}\n`);
  git(proj, "add", "."); git(proj, "commit", "-q", "-m", "one"); git(proj, "push", "-q", "origin", "HEAD:main"); git(proj, "fetch", "-q");
  spawnSync("git", ["clone", "-q", origin, bRepo]);
  const cfgFile = join(dir, "config.json");
  writeFileSync(cfgFile, JSON.stringify({ ...words, projects: { gamma: proj }, ledgerDir: led, hosts: { hostb: { serverId: "srv-b", port: 4567, projects: { gamma: bRepo } } } }));
  // the lead MCP runs here, with the broker on B on port 4567 there
  writeFileSync(leadStateFile(led), JSON.stringify({ pid: process.pid, port: 1, hosts: { hostb: { serverId: "srv-b", remotePort: 4567 } } }));
  const homeState = join(dir, "home.json"), bState = join(dir, "b.json");
  for (const f of [homeState, bState]) writeFileSync(f, JSON.stringify({ agents: [], workspaces: [], schedules: [], seq: 0, calls: [] }));
  let said = "";
  // a terminal on B: the mission command and the lead's token go there at start (term, in the lead's workspace), its
  // file goes at retire (hostTerm); a B that is offline opens none (server/lead-shim.ts *Via)
  const termCalls: { serverId: string; cwd: string; workspaceId: string; script: string; input: string }[] = [];
  let closed = 0;
  const open = async (serverId: string, cwd: string, workspaceId: string) => {
    if (loadState(bState).fail?.read) throw new Error("host srv-b does not answer");
    return { run: async (script: string, args: string[], input: string) => { const b = branchTerm(script, args, cwd); if (b) return b; termCalls.push({ serverId, cwd, workspaceId, script, input }); return { code: 0, out: "mission-shim-ok" }; }, close: async () => { closed++; } };
  };
  const term: TermOpen = open;
  const hostTerm: HostTerm = (serverId) => open(serverId, "", "");
  const archives: string[] = [];
  let revoked = 0;
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => {
    const base = hostLeads({ ...disk, out: (x) => { said += x; }, say: (l) => { said += l + "\n"; }, err: (x) => { said += x; } }, led, cfgFile, term, hostTerm);
    return { ...base, ...(look ? { ready: look } : {}), hostLoads: async (p: string) => { reads++; return p === "gamma" ? loads : []; }, allLoads: async () => { reads++; return loads; },
      hostLead: async opts => {
        if (fault === "before") throw Error("host unavailable before launch");
        const plan = await base.hostLead!(opts);
        const revoke = plan.revoke;
        plan.revoke = async () => {
          revoked++;
          if (fault === "revoke") throw Error("cannot revoke");
          await revoke();
        };
        return plan;
      },
      park: (key, far) => {
        if (fault === "park") throw Error("cannot park");
        base.park!(key, far);
      },
    };
  } });
  const remote = fakePort(bState, NOW), local = fakePort(homeState, NOW);
  let delay: "lost" | "reply" | undefined;
  type Refusal = "missing" | "config" | "disabled" | "dispatched" | "final" | "enabled";
  let refusal: Refusal | undefined, caller = "";
  // what the home daemon says of each creation, by its key
  const creations: Record<string, Creation> = {};
  let onAsk = (): void => {};
  const homePort = { ...local, creation: async (key: string) => { onAsk(); return creations[key] ?? null; }, run: async (req: Parameters<typeof local.run>[0]) => {
    if (refusal) return portOn({
      fetchWorkspaces: async () => ({ entries: refusal === "missing" ? [] : [{ id: req.workspace, workspaceDirectory: proj }] }),
      getDaemonConfig: async () => {
        if (refusal === "config") throw Error("config offline");
        return { config: { providers: { claude: { enabled: refusal !== "disabled" } } } };
      },
      getLastServerInfoMessage: () => ({ features: { creationLifecycle: true } }),
      createAgent: async (request: { idempotencyKey?: string }) => {
        if (refusal === "final") creations[request.idempotencyKey ?? ""] = madeNone;
        if (refusal === "dispatched" || refusal === "final") throw Error("Lead profile disabled. Choose an enabled account.");
        return { id: await local.run(req) };
      },
    }).run(req);
    const id = await local.run(req);
    if (delay) {
      const st = loadState(homeState);
      writeFileSync(homeState, JSON.stringify({ ...st, agents: [] }));
      writeFileSync(homeState + ".delayed", JSON.stringify(st));
      if (delay === "lost") throw Error("lost reply");
    }
    return id;
  } };
  const fake = resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => ({ port: manyPort(homePort, [{ name: "host hostb", port: {
    ...remote, providerBases: async () => ({ review: "codex" }),
    run: async req => {
      if (fault === "wrong") writeFileSync(bState, JSON.stringify({ ...loadState(bState), ignoreId: true }));
      const id = await remote.run(req);
      if (!fault || fault === "wrong") return id;
      if (fault === "lost") writeFileSync(bState, JSON.stringify({ ...loadState(bState), fail: { read: "offline" } }));
      if (fault === "empty") return "";
      if (fault === "bogus") return "unrelated-id";
      throw Error("lost reply");
    },
    archiveAgent: async id => {
      archives.push(id);
      if (fault && fault !== "archived") throw Error("still offline");
      return remote.archiveAgent(id);
    },
  }, strict: false, serverId: "srv-b" }]).port, close: async () => {} }) }) });
  const cfg = loadConfig({ HOME: join(dir, "home"), MISSION_CONFIG: cfgFile });
  const app = mission({ cfg: { ...cfg, cacheDir: join(dir, "cache"), configFile: cfgFile, ...(place ? { place } : {}), ...(lead ? { lead } : {}) }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: fake }) });
  // a scope for each command, as the command line has (paseoLink keeps its reads for one command)
  const scopeOf = () => createScope({ clock: makeTestClock({ now: NOW }), capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  const run = async (...argv: string[]): Promise<{ code: number; out: string }> => {
    said = "";
    let code = 0;
    const live = await scopeOf();
    try { code = await live.run(app.main, { input: { argv, agentId: caller, taskActor: "", cwd: dir } }); } catch (e) { said += String(e); code = -1; }
    await live.close();
    return { code, out: said };
  };


  const ledger = (slug: string): string => { try { return readFileSync(join(led, "gamma", slug + ".jsonl"), "utf8"); } catch { return ""; } };
  const runs = (state: string): number => loadState(state).calls.filter((c) => c.op === "run").length;
  // the leads at home end their turn, so a retire may go on
  const idle = (): void => { const s = loadState(homeState); for (const a of s.agents) a.status = "idle"; writeFileSync(homeState, JSON.stringify(s)); };
  const plugin = async (...argv: string[]) => runCli(argv, { cfg, cwd: dir, agentId: caller, check: runCheckProcess, paseo: async () => homePort });
  /** the launch that waits, as its file says */
  const launch = (slug = "pin"): string => JSON.parse(readFileSync(join(led, "gamma", `.${slug}.home-launch`), "utf8")).launch;
  return { launch, as: (id: string) => { caller = id; }, creations, onAsk: (f: () => void) => { onAsk = f; }, run, plugin, refuse: (reason: Refusal) => { refusal = reason; }, ledger, runs, led, dir, cfgFile, delay: (x?: "lost" | "reply") => { delay = x; }, archives, revoked: () => revoked, homeState, bState, git, proj, idle, setReady: (x: Host["ready"]) => { look = x; }, setLoads: (x: HostLoad[]) => { loads = x; }, reads: () => reads, end: () => rmSync(dir, { recursive: true, force: true }) };
}

for (const cmd of ["new", "start"]) {
  const args = cmd === "new" ? ["new", "gamma/fresh", "a goal"] : ["start", "gamma/far"];
  for (const fault of ["lost", "empty", "bogus", "wrong", "revoke", "park", "archived"] as const) {
    test(`single launch: ${cmd} never starts at home after remote run (${fault})`, async () => {
      const w = await world(undefined, undefined, fault);
      try {
        w.setLoads([home(40), hostb(0.1)]);
        const r = await w.run(...args);
        expect(w.runs(w.bState)).toBe(1);
        expect(w.runs(w.homeState)).toBe(0);
        expect(r.code, r.out).toBe(1);
        const remote = loadState(w.bState);
        expect(w.revoked()).toBe(1);
        expect(w.archives).toEqual([remote.agents[0]!.id]);
        expect(loadState(w.homeState).calls.some(c => c.op === "archive")).toBe(false);
        if (fault === "archived") {
          expect(remote.agents[0]!.archivedAt).toBeTruthy();
          const retry = await w.run(...args, "--host", "here");
          expect(retry.code, retry.out).toBe(0);
          expect(w.runs(w.homeState)).toBe(1);
          return;
        }
        if (fault === "park") expect(r.out).toContain("could not record");
        if (fault === "revoke") expect(r.out).toContain("could not revoke");
        // No agent read can rescue this retry. It must see the saved remote reservation.
        writeFileSync(w.bState, JSON.stringify({ ...remote, fail: { read: "offline" } }));
        w.setLoads([home(0)]);
        const retry = await w.run(...args, "--host", "here");
        expect(retry.code, retry.out).toBe(1);
        expect(retry.out).toContain("host hostb");
        expect(w.runs(w.homeState)).toBe(0);
        expect(w.runs(w.bState)).toBe(1);
      } finally { w.end(); }
    }, 30000);
  }

  test(`single launch: ${cmd} falls back only for an automatic prelaunch failure`, async () => {
    const w = await world(undefined, undefined, "before");
    try {
      w.setLoads([home(40), hostb(0.1)]);
      expect((await w.run(...args, "--host", "hostb")).code).toBe(1);
      expect(w.runs(w.homeState)).toBe(0);
      const auto = await w.run(...args);
      expect(auto.code, auto.out).toBe(0);
      expect(w.runs(w.homeState)).toBe(1);
      expect(w.runs(w.bState)).toBe(0);
      expect(w.archives).toEqual([]);
    } finally { w.end(); }
  }, 30000);
}

test("a Codex profile on the destination host works for pinned and automatic placement", async () => {
  expect(placementHosts({ lead: "review/gpt-5" }, ["start", "gamma/far"], [{ serverId: "srv-b", projects: { gamma: "/b" } }])).toEqual(["srv-b"]);
  const w = await world(undefined, "review/gpt-5");
  try {
    w.setLoads([home(40), hostb(0.4)]);
    for (const args of [["gamma/far"], ["gamma/pin", "--host", "hostb"]]) {
      const r = await w.run("start", ...args);
      expect(r.code, r.out).toBe(0);
    }
    expect(loadState(w.bState).calls.filter(c => c.op === "run").map(c => c.mode)).toEqual(["auto-review", "auto-review"]);
  } finally { w.end(); }
});

test("a new lead goes to the least-loaded host and the note keeps it there; home when it is the least loaded", async () => {
  const w = await world();
  try {
    w.setLoads([home(40), hostb(0.4)]);
    const far = await w.run("start", "gamma/far");
    expect(far.code).toBe(0);
    expect(far.out).toContain("host: picked hostb (load 0.1 a CPU; home 5.0)\n");
    expect(w.runs(w.bState)).toBe(1);
    expect(w.runs(w.homeState)).toBe(0);
    expect(w.ledger("far")).toContain('"text":"host: hostb (worktree ');

    // home is the least loaded: it stays, and says so; the note keeps the next start here
    w.setLoads([home(1), hostb(0.4)]);
    const near = await w.run("start", "gamma/near");
    expect(near.code).toBe(0);
    expect(near.out).toContain("host: home (the least loaded)\n");
    expect(w.runs(w.homeState)).toBe(1);
    expect(w.ledger("near")).toContain('"text":"host: here"');

    // a gain under a quarter of a CPU keeps home
    w.setLoads([home(2.5), hostb(0.6)]);
    const fresh = await w.run("new", "gamma/fresh", "a goal");
    expect(fresh.code).toBe(0);
    expect(fresh.out).toContain("host: home (the least loaded)\n");
    expect(w.runs(w.homeState)).toBe(2);
  } finally { w.end(); }
});

test("a pin wins: --host here, and the ledger's note; a host that is down is skipped", async () => {
  const w = await world();
  try {
    w.setLoads([home(40), hostb(0.1)]);
    const pin = await w.run("start", "gamma/pin", "--host", "here");
    expect(pin.code).toBe(0);
    expect(pin.out).toContain("host: here (pinned)\n");
    expect(pin.out).not.toContain("picked");
    expect(w.runs(w.bState)).toBe(0);

    // the app's New mission with Home sends new --host here: pinned, no host's load is read, the lead at home
    const before = w.reads();
    const pinNew = await w.run("new", "gamma/pinnew", "a goal", "--host", "here");
    expect(pinNew.code).toBe(0);
    expect(pinNew.out).not.toContain("host: ");
    expect(w.reads()).toBe(before);
    expect(w.runs(w.bState)).toBe(0);

    // B down: home, with no word of a pick, and no note
    w.setLoads([home(40), hostb(0, true)]);
    const down = await w.run("start", "gamma/down");
    expect(down.code).toBe(0);
    expect(down.out).not.toContain("host: ");
    expect(w.runs(w.bState)).toBe(0);
    expect(w.ledger("down")).not.toContain('"text":"host: ');
  } finally { w.end(); }
});

test("doctor: one row for each host that answers, its load a CPU and its agents (the human's yes, 12-23); a host that is down has none", async () => {
  const w = await world();
  try {
    w.setLoads([{ ...home(20), agents: 4 }, { ...hostb(2.4), agents: 5 }]);
    const both = await w.run("doctor");
    expect(both.out).toContain("host     home                   load 2.5 a CPU, 4 agents\n");
    expect(both.out).toContain("host     hostb                  load 0.3 a CPU, 5 agents\n");

    w.setLoads([home(20), hostb(0, true)]);
    const down = await w.run("doctor");
    expect(down.out).toContain("host     home                   load 2.5 a CPU, 0 agents\n");
    expect(down.out).not.toContain("hostb");
  } finally { w.end(); }
});

test("a host the pick chose that cannot start the lead (down since its read) leaves the lead at home; a lead the hosts cannot run is not placed", async () => {
  const w = await world();
  try {
    w.setLoads([home(40), hostb(0.1)]);
    const s = JSON.parse(readFileSync(w.bState, "utf8"));
    writeFileSync(w.bState, JSON.stringify({ ...s, fail: { read: true } }));
    const started = await w.run("start", "gamma/far");
    expect(started.code).toBe(0);
    expect(w.runs(w.homeState)).toBe(1);

    const made = await w.run("new", "gamma/fresh", "a goal");
    expect(made.code).toBe(0);
    expect(w.runs(w.homeState)).toBe(2);
  } finally { w.end(); }

  const other = await world(undefined, "gemini");
  try {
    other.setLoads([home(40), hostb(0.1)]);
    const off = await other.run("start", "gamma/off");
    expect(off.out).not.toContain("host: ");
    expect(other.runs(other.bState)).toBe(0);
  } finally { other.end(); }
});

test("the config's place home turns the pick off: no word of it, the lead at home", async () => {
  const w = await world("home");
  try {
    w.setLoads([home(40), hostb(0.1)]);
    const off = await w.run("start", "gamma/off");
    expect(off.code).toBe(0);
    expect(off.out).not.toContain("host: ");
    expect(w.runs(w.bState)).toBe(0);
    expect(w.runs(w.homeState)).toBe(1);
  } finally { w.end(); }
});

test("placeHost alone: a mission with a lead before stays home; no clone anywhere is refused", async () => {
  let said = "";
  let loads: HostLoad[] = [];
  const host = resource({ label: "test.host", depends: { disk }, factory: ({ disk }): Host => ({ ...disk, out: () => {}, say: () => {}, err: (x) => { said += x; }, hostLoads: async () => loads }) });
  const cfg = loadConfig({ HOME: tmpdir(), MISSION_CONFIG: "/nonexistent/config.json" });
  const app = mission({ cfg: { ...cfg, cacheDir: join(tmpdir(), "place-cache") }, host: hostOf({ backend: host }), paseo: paseoLink({ opener: resource({ label: "test.paseo", factory: (): Opener => ({ open: async () => { throw new Error("no daemon"); } }) }) }) });
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), app] }).ready;
  try {
    const m = { p: "gamma", s: "old", dir: "/nonexistent/gamma", hd: "/nonexistent/gamma" };
    loads = [home(40), hostb(0.1)];
    expect(await live.run(placeHost, { input: { m, pin: null, fresh: false } })).toEqual({ name: "", picked: false });
    expect(await live.run(placeHost, { input: { m, pin: "hostb", fresh: false } })).toEqual({ name: "hostb", picked: false });
    expect(said).toBe("host: hostb (pinned)\n");
    loads = [home(1)];
    await expect(live.run(placeHost, { input: { m, pin: null, fresh: true } })).rejects.toThrow("no host has a clone of gamma, home neither: clone it once");
  } finally { await live.close(); }
});

test("work at home stays home: a mission with a lead before, a handoff only on its own branch; new --main too", async () => {
  const w = await world();
  try {
    // B down: home, no note; a lead before now, so a later start is not placed though B is free
    w.setLoads([home(40), hostb(0, true)]);
    expect((await w.run("start", "gamma/down")).code).toBe(0);
    w.idle();
    expect((await w.run("retire", "gamma/down")).code).toBe(0);
    w.setLoads([home(40), hostb(0.1)]);
    const again = await w.run("start", "gamma/down");
    expect(again.code).toBe(0);
    expect(again.out).not.toContain("host: ");
    expect(w.runs(w.bState)).toBe(0);

    // a handoff here only, not on origin/main (where a worktree on B starts): home, as before
    writeFileSync(join(w.proj, "docs", "handoff", "local.md"), "# Handoff: local\n");
    const local = await w.run("start", "gamma/local");
    expect(local.code).toBe(0);
    expect(local.out).not.toContain("host: ");
    expect(w.runs(w.bState)).toBe(0);

    // new --main works in the clone here
    const main = await w.run("new", "gamma/inmain", "a goal", "--main");
    expect(main.code).toBe(0);
    expect(main.out).not.toContain("host: ");
    expect(w.runs(w.bState)).toBe(0);

    // a plain new goes to B
    const brand = await w.run("new", "gamma/brand", "a goal");
    expect(brand.code).toBe(0);
    expect(brand.out).toContain("host: picked hostb (load 0.0 a CPU; home 5.0)\n");
    expect(w.runs(w.bState)).toBe(1);
  } finally { w.end(); }
});

test("after home was picked, the note pins the next start there", async () => {
  const w = await world();
  try {
    w.setLoads([home(1), hostb(0.4)]);
    expect((await w.run("start", "gamma/near")).out).toContain("host: home (the least loaded)\n");
    w.idle();
    expect((await w.run("retire", "gamma/near")).code).toBe(0);
    w.setLoads([home(40), hostb(0.1)]);
    const again = await w.run("start", "gamma/near");
    expect(again.code).toBe(0);
    expect(again.out).toContain("host: here (pinned)\n");
    expect(w.runs(w.bState)).toBe(0);
  } finally { w.end(); }
});

const launchArgs = (cmd: string) => cmd === "new" ? ["new", "gamma/pin", "goal", "--main"] : ["start", "gamma/pin"];
for (const first of ["new", "start"]) {
  test(`home launch: delayed ${first} blocks both retries and explicit remote until the same registration appears`, async () => {
    const w = await world();
    try {
      w.delay(first === "new" ? "lost" : "reply");
      const initial = await w.run(...launchArgs(first), "--host", "here");
      expect(w.runs(w.homeState), initial.out).toBe(1);
      w.delay();
      const file = join(w.led, "gamma", ".pin.home-launch");
      const marker = readFileSync(file, "utf8");
      utimesSync(file, 1, 1);
      const accepted = loadState(w.homeState + ".delayed");
      const a = accepted.agents[0];
      if (!a) throw Error("missing fake lead");
      for (const cmd of ["start", "new"]) {
        const retry = await w.run(...launchArgs(cmd), "--host", "here");
        expect(retry.code, retry.out).toBe(1);
        expect(retry.out).toContain("mission status gamma/pin");
      }
      expect((await w.plugin(...launchArgs("new"))).code).toBe(1);
      expect((await w.plugin(...launchArgs("start"))).code).toBe(1);
      expect(readFileSync(file, "utf8")).toBe(marker);
      expect((await w.run("start", "gamma/pin", "--host", "hostb")).code).toBe(1);
      expect(w.runs(w.bState)).toBe(0);
      expect(w.runs(w.homeState)).toBe(1);
      // An old closed lead of the same generation and workspace is not this attempt.
      writeFileSync(w.homeState, JSON.stringify({ ...accepted, agents: [{ ...a, status: "closed", labels: { ...a.labels, launch: "older" } }] }));
      expect((await w.run("start", "gamma/pin")).code).toBe(1);
      writeFileSync(w.homeState, JSON.stringify(accepted));
      const seen = await w.run("start", "gamma/pin");
      expect(seen.code).toBe(1);
      expect(seen.out).toContain("has a lead:");
      expect(w.runs(w.homeState)).toBe(1);
      w.idle();
      expect((await w.run("retire", "gamma/pin")).code).toBe(0);
      const restart = await w.run("start", "gamma/pin");
      expect(restart.code, restart.out).toBe(0);
      expect(w.runs(w.homeState)).toBe(2);
    } finally { w.end(); }
  }, 30000);
}

test("home launch: SIGTERM inside plugin run leaves the app retry guarded", async () => {
  const w = await world();
  try {
    // Kill only the child using this world's fake daemon, after acceptance but before visibility.
    const child = spawnSync(process.execPath, ["-e", `
      import { runCli } from "./server/core/cli.ts";
      import { loadConfig } from "./server/core/config.ts";
      import { fakePort, loadState } from "./test/fake-paseo.ts";
      import { writeFileSync } from "node:fs";
      const state = process.env.FAKE_STATE, p = fakePort(state, ${NOW});
      const cfg = loadConfig({ HOME: process.env.FAKE_HOME, MISSION_CONFIG: process.env.FAKE_CFG });
      await runCli(["new","gamma/pin","goal","--main"], { cfg, cwd: process.cwd(), agentId:"", taskActor:"",
        paseo: async () => ({ ...p, run: async req => {
          await p.run(req);
          const st = loadState(state);
          writeFileSync(state + ".delayed", JSON.stringify(st));
          writeFileSync(state, JSON.stringify({ ...st, agents: [] }));
          process.kill(process.pid, "SIGTERM");
          await new Promise(() => {});
        } }) });
    `], { env: { ...process.env, FAKE_STATE: w.homeState, FAKE_HOME: join(w.dir, "home"), FAKE_CFG: w.cfgFile }, timeout: 10000, encoding: "utf8" });
    expect(child.signal, child.stderr).toBe("SIGTERM");
    const retry = await w.run("start", "gamma/pin");
    expect(retry.code, retry.out).toBe(1);
    expect(w.runs(w.homeState)).toBe(1);
    const st = loadState(w.homeState + ".delayed");
    for (const a of st.agents) a.status = "idle";
    writeFileSync(w.homeState, JSON.stringify(st));
    expect((await w.run("retire", "gamma/pin")).code).toBe(0);
    const restart = await w.run("start", "gamma/pin");
    expect(restart.code, restart.out).toBe(0);
  } finally { w.end(); }
}, 30000);

for (const core of ["run", "plugin"] as const) {
  test(`home launch: ${core} permits retry after proven preflight refusal, never by message alone`, async () => {
    const w = await world("home", "claude");
    try {
      for (const reason of ["missing", "config", "disabled"] as const) {
        w.refuse(reason);
        const result = await w[core](...launchArgs("new"));
        expect(result.code).toBe(1);
        expect("out" in result ? result.out : result.stderr).toContain({ missing: "Workspace not found", config: "config offline", disabled: "Lead profile disabled" }[reason]);
      }
      w.refuse("enabled");
      expect((await w[core](...launchArgs("start"))).code).toBe(0);
      expect(w.runs(w.homeState)).toBe(1);
      w.refuse("dispatched");
      expect((await w[core]("start", "gamma/near")).code).toBe(1);
      w.refuse("enabled");
      expect((await w[core]("start", "gamma/near")).code).toBe(1);
      expect(w.runs(w.homeState)).toBe(1);
    } finally { w.end(); }
  });
}

type World = Awaited<ReturnType<typeof world>>;
/** one command on a core: its code, and all it said */
const on = async (w: World, core: "run" | "plugin", ...argv: string[]): Promise<{ code: number; out: string }> => {
  const r = await w[core](...argv);
  return { code: r.code, out: "out" in r ? r.out : r.stdout + r.stderr };
};
const hostNoted = (w: World, slug: string): void => writeFileSync(join(w.led, "gamma", slug + ".jsonl"), JSON.stringify({ t: "2026-12-21T00:00:00Z", by: "human", stream: "-", kind: "step", text: "host: hostb (worktree /b/there there; gen 1)" }) + "\n");
/** a chat of the human here, in a workspace of its own */
const chatHere = (w: World): string => {
  const st = loadState(w.homeState), id = "c0ffee00-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  st.workspaces.push({ id: "wks_chat", name: "chat", dir: w.proj, createdAt: "2026-12-21T00:00:00Z", metadata: {}, background: false, archivedAt: null });
  st.agents.push({ id, title: "chat", status: "idle", labels: {}, metadata: {}, workspaceId: "wks_chat", cwd: w.proj, createdAt: "2026-12-21T00:00:00Z", background: false, archivedAt: null });
  writeFileSync(w.homeState, JSON.stringify(st));
  return id;
};
const waits = (w: World, slug = "pin"): string => join(w.led, "gamma", `.${slug}.home-launch`);

for (const core of ["run", "plugin"] as const) {
  for (const at of ["token", "held", "parked"] as const) test(`launch guard: ${core} starts, makes and adopts no lead here while one is on another host (${at})`, async () => {
    const w = await world("home", "claude");
    try {
      const T = tokenStore(leadTokensFile(w.led)), far = { mission: "gamma/pin", agentId: "fa4fa4fa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", serverId: "srv-b", name: "hostb" };
      if (at === "parked") T.park(far); else T.mint(far);
      if (at === "held") T.hold((l) => l.mission === "gamma/pin");
      const chat = chatHere(w);
      for (const argv of [["start", "gamma/pin"], launchArgs("new"), ["adopt", "gamma/pin"]]) {
        w.as(argv[0] === "adopt" ? chat : "");
        const r = await on(w, core, ...argv);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain("gamma/pin has a lead on host hostb");
        expect(r.out).toContain("fa4fa4f");
        expect(r.out).toContain("mission retire gamma/pin");
      }
      // the server core sees no agent of that host, so its retire would leave the lead live and call the mission retired
      if (core === "plugin") {
        w.as("");
        const r = await on(w, core, "retire", "gamma/pin");
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain("gamma/pin has a lead on host hostb");
        expect(w.ledger("pin")).toBe("");
      }
      expect(w.runs(w.homeState)).toBe(0);
      expect(loadState(w.homeState).agents[0]!.labels).toEqual({});
      // tokens that do not read are never "no lead there"
      w.as("");
      writeFileSync(leadTokensFile(w.led), "{ torn");
      const torn = await on(w, core, "start", "gamma/pin").catch((e: unknown) => ({ code: 1, out: String(e) }));
      expect(torn.code).not.toBe(0);
      expect(torn.out).toContain("lead tokens file");
      expect(w.runs(w.homeState)).toBe(0);
    } finally { w.end(); }
  }, 30000);

  for (const cmd of ["start", "new", "adopt"] as const) test(`host note: ${core} ${cmd} at home says so when the ledger names another host, so its lead can start a doer`, async () => {
    const w = await world("home", "claude");
    try {
      hostNoted(w, "pin");
      if (cmd === "adopt") w.as(chatHere(w));
      const argv = cmd === "adopt" ? ["adopt", "gamma/pin"] : cmd === "new" ? launchArgs("new") : ["start", "gamma/pin", ...(core === "run" ? ["--host", "here"] : [])];
      const r = await on(w, core, ...argv);
      expect(r.code, r.out).toBe(0);
      expect(w.ledger("pin").match(/"text":"host: here"/g)).toHaveLength(1);
      w.as("");
      const doer = await on(w, core, "doer", "start", "gamma/pin", "build it");
      expect(doer.code, doer.out).toBe(0);
    } finally { w.end(); }
  }, 30000);

  test(`host note: ${core} with a lead here and an old note, the refused doer start names a command that works`, async () => {
    const w = await world("home", "claude");
    try {
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(0);
      // no note without need: a mission that never left stays as it was
      expect(w.ledger("pin")).not.toContain("host: here");
      hostNoted(w, "pin");
      const no = await on(w, core, "doer", "start", "gamma/pin", "build it");
      expect(no.code).toBe(1);
      const advice = /mission (start gamma\/pin --host here)/.exec(no.out)?.[1];
      expect(advice, no.out).toBeTruthy();
      const again = await on(w, core, ...advice!.split(" "));
      expect(again.code).toBe(1);
      expect(again.out).toContain("has a lead");
      expect(again.out).toContain("it says now that its lead is here");
      expect(w.runs(w.homeState)).toBe(1);
      const doer = await on(w, core, "doer", "start", "gamma/pin", "build it");
      expect(doer.code, doer.out).toBe(0);
    } finally { w.end(); }
  }, 30000);

  test(`home launch: ${core} frees a launch the daemon says made no agent, at once`, async () => {
    const w = await world("home", "claude");
    try {
      for (const argv of [launchArgs("new"), ["start", "gamma/pin"]]) {
        w.refuse("final");
        const no = await on(w, core, ...argv);
        expect(no.code).toBe(1);
        expect(no.out).toContain("Lead profile disabled");
        expect(no.out).not.toContain("unconfirmed");
        expect(existsSync(waits(w))).toBe(false);
      }
      w.refuse("enabled");
      const r = await on(w, core, "start", "gamma/pin");
      expect(r.code, r.out).toBe(0);
      expect(w.runs(w.homeState)).toBe(1);
    } finally { w.end(); }
  }, 30000);

  const done: Record<string, Creation> = { "made none": madeNone, "its lead was archived": { ...madeNone, phase: "completed", failedStage: null, error: null, agentId: "dead" }, "its lead failed at its prompt and is gone": { ...madeNone, failedStage: "prompt", agentId: "dead" } };
  for (const [what, said] of Object.entries(done)) for (const cmd of ["start", "new", "retire"]) test(`home launch: ${core} ${cmd} goes on once the daemon knows: ${what}`, async () => {
    const w = await world("home", "claude");
    try {
      w.refuse("dispatched");
      const lost = await on(w, core, "start", "gamma/pin");
      expect(lost.out).toContain("unconfirmed");
      w.refuse("enabled");
      const argv = cmd === "retire" ? ["retire", "gamma/pin"] : launchArgs(cmd);
      // not known, still running, or its outcome not known: refused as before
      for (const x of [undefined, { ...said, phase: "running" }, { ...said, phase: "failed", outcomeUnknown: true }]) {
        if (x) w.creations[w.launch()] = x;
        const no = await on(w, core, ...argv);
        expect(no.code, no.out).toBe(1);
        expect(no.out).toContain("mission lead release gamma/pin --accept-late-risk");
      }
      expect(w.runs(w.homeState)).toBe(0);
      w.creations[w.launch()] = said;
      const r = await on(w, core, ...argv);
      expect(r.code, r.out).toBe(0);
      expect(existsSync(waits(w))).toBe(false);
      expect(w.runs(w.homeState)).toBe(cmd === "retire" ? 0 : 1);
    } finally { w.end(); }
  }, 30000);

  test(`home launch: ${core} sees the lead that came while the daemon was asked, and starts no second`, async () => {
    const w = await world("home", "claude");
    try {
      w.delay("lost");
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      w.delay();
      w.creations[w.launch()] = { ...madeNone, phase: "completed", failedStage: null, error: null };
      w.onAsk(() => writeFileSync(w.homeState, readFileSync(w.homeState + ".delayed", "utf8")));
      const r = await on(w, core, "start", "gamma/pin");
      expect(r.code).toBe(1);
      expect(r.out).toContain("gamma/pin has a lead");
      expect(w.runs(w.homeState)).toBe(1);
      expect(existsSync(waits(w))).toBe(false);
    } finally { w.end(); }
  }, 30000);

  for (const said of ["completed", "nothing"]) test(`home launch: ${core} counts a lead listed only in the background, when the daemon says ${said}`, async () => {
    const w = await world("home", "claude");
    try {
      w.delay("lost");
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      w.delay();
      if (said === "completed") w.creations[w.launch()] = { ...madeNone, phase: "completed", failedStage: null, error: null };
      const st = loadState(w.homeState + ".delayed"), lead = st.agents[0]!;
      lead.background = true;
      writeFileSync(w.homeState, JSON.stringify(st));
      utimesSync(waits(w), 1, 1);
      const risk = "--accept-late-risk";
      for (const argv of [["start", "gamma/pin"], launchArgs("new"), ["retire", "gamma/pin"], ["retire", "gamma/pin", risk], ["lead", "release", "gamma/pin", risk]]) {
        const r = await on(w, core, ...argv);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(`${lead.id.slice(0, 7)}, among Paseo's background agents`);
        expect(existsSync(waits(w))).toBe(true);
      }
      expect(w.runs(w.homeState)).toBe(1);
      // the way out it names: once that lead is archived, a launch the daemon is done with is free
      lead.archivedAt = "2026-12-22T11:00:00Z";
      writeFileSync(w.homeState, JSON.stringify(st));
      const r = await on(w, core, ...(said === "completed" ? ["start", "gamma/pin"] : ["lead", "release", "gamma/pin", risk]));
      expect(r.code, r.out).toBe(0);
    } finally { w.end(); }
  }, 30000);

  test(`lead release: ${core} refuses while the daemon cannot be asked, and says so`, async () => {
    const w = await world("home", "claude");
    try {
      w.refuse("dispatched");
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      utimesSync(waits(w), 1, 1);
      w.onAsk(() => { throw Error("the line is down"); });
      for (const argv of [["lead", "release", "gamma/pin"], ["retire", "gamma/pin"]]) {
        const no = await on(w, core, ...argv, "--accept-late-risk");
        expect(no.code, no.out).toBe(1);
        expect(no.out).toContain("its daemon could not be asked what became of it (the line is down)");
        expect(existsSync(waits(w))).toBe(true);
      }
      expect(w.ledger("pin")).not.toContain("decided:");
      w.onAsk(() => {});
      expect((await on(w, core, "lead", "release", "gamma/pin", "--accept-late-risk")).code).toBe(0);
    } finally { w.end(); }
  }, 30000);

  test(`lead release: ${core} gives up a launch that stays unknown on the human's word alone, with the risk named`, async () => {
    const w = await world("home", "claude");
    try {
      const release = ["lead", "release", "gamma/pin"], risk = "--accept-late-risk";
      const none = await on(w, core, ...release, risk);
      expect(none.code).toBe(1);
      expect(none.out).toContain("no launch of it is unknown");
      w.refuse("dispatched");
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      w.refuse("enabled");
      const id = w.launch(), refused = async (why: string, ...argv: string[]): Promise<void> => {
        const r = await on(w, core, ...argv);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(why);
        expect(w.launch()).toBe(id);
      };
      await refused("The original lead could still appear", ...release);
      await refused("usage: mission lead release", ...release, "--force");
      await refused("less than 90 s old", ...release, risk);
      await refused("less than 90 s old", "retire", "gamma/pin", risk);
      utimesSync(waits(w), 1, 1);
      w.as(chatHere(w));
      await refused("only the human may release the lead launch of gamma/pin", ...release, risk);
      w.as("");
      w.creations[id] = { ...madeNone, phase: "running" };
      await refused("still making the lead", ...release, risk);
      delete w.creations[id];
      // age alone never lets a retry through
      await refused("unconfirmed", "start", "gamma/pin");
      const r = await on(w, core, ...release, risk);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("The original lead could still appear");
      expect(w.ledger("pin")).toContain(`decided: lead launch release: launch ${id}, with the risk that its lead still appears: by the human`);
      expect(w.runs(w.homeState)).toBe(0);
      const again = await on(w, core, "start", "gamma/pin");
      expect(again.code, again.out).toBe(0);
      expect(w.runs(w.homeState)).toBe(1);
    } finally { w.end(); }
  }, 30000);

  test(`lead release: ${core} retire gives up an unknown launch with the same word, and a torn record too`, async () => {
    const w = await world("home", "claude");
    try {
      w.refuse("dispatched");
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      const no = await on(w, core, "retire", "gamma/pin");
      expect(no.code).toBe(1);
      expect(no.out).toContain("mission retire gamma/pin --accept-late-risk");
      utimesSync(waits(w), 1, 1);
      const r = await on(w, core, "retire", "gamma/pin", "--accept-late-risk");
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("retired gamma/pin");
      expect(w.ledger("pin")).toContain("decided: lead launch release");
      expect(existsSync(waits(w))).toBe(false);
      writeFileSync(waits(w), '{"key":"gam');
      expect((await on(w, core, "start", "gamma/pin")).code).toBe(1);
      utimesSync(waits(w), 1, 1);
      expect((await on(w, core, "lead", "release", "gamma/pin", "--accept-late-risk")).code).toBe(0);
      expect(existsSync(waits(w))).toBe(false);
    } finally { w.end(); }
  }, 30000);
}

test("a lead's launch goes with its key only to a daemon that keeps it, and an older one still starts the lead", async () => {
  for (const creationLifecycle of [true, false]) {
    let sent: { idempotencyKey?: string } = {};
    const p = portOn({
      fetchWorkspaces: async () => ({ entries: [{ id: "w1", workspaceDirectory: "/x" }] }), getDaemonConfig: async () => ({ config: {} }),
      getLastServerInfoMessage: () => ({ features: { creationLifecycle } }), createAgent: async (r: { idempotencyKey?: string }) => { sent = r; return { id: "a1" }; },
    });
    expect(await p.run({ workspace: "w1", provider: "claude", title: "t", labels: { role: "lead" }, prompt: "p", once: "key-1" })).toBe("a1");
    expect(sent.idempotencyKey).toBe(creationLifecycle ? "key-1" : undefined);
  }
});

test("a daemon that surely has no creation record says none, and one that fails to answer is a failure", async () => {
  let asked = 0;
  const client = (features: Record<string, boolean>) => portOn({ getLastServerInfoMessage: () => ({ features }), sendCorrelatedSessionRequest: async () => { asked++; throw Error("no answer in 15 s"); } });
  expect(await client({}).creation!("k")).toBeNull();
  expect(asked).toBe(0);
  await expect(client({ creationLifecycle: true }).creation!("k")).rejects.toThrow("no answer in 15 s");
  const bare = { agents: async () => [], workspaces: async () => [] } as unknown as Parameters<typeof manyPort>[0];
  expect(await manyPort(bare, []).port.creation!("k")).toBeNull();
});

/** host-ready: hostb with no way to push; asked: what was looked at. */
function pushless(asked: ReadyAsk[], state: "missing" | "unknown" = "missing"): NonNullable<Host["ready"]> {
  const row = (a: ReadyAsk, name: string, s: ReadyRow["state"], says: string): ReadyRow => ({ project: a.project, machine: a.host, kind: "git", name, state: s, says, at: a.at });
  return { hosts: () => ["hostb"], serverId: () => "srv-b", look: async (a) => { asked.push(a); return [row(a, "fetch", "ready", "Origin answers."), row(a, "push", a.host === "here" ? "ready" : state, "No right to push.")]; } };
}

test("start --host on a host that is not ready is refused with the reason, before the lead that runs is asked to go", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    expect((await w.run("start", "gamma/far", "--host", "here")).code).toBe(0);
    w.setReady(pushless(asked));
    const ledger = w.ledger("far");
    const no = await w.run("start", "gamma/far", "--host", "hostb");
    expect(no.code).toBe(1);
    expect(no.out).toContain("host hostb is not ready for gamma, so nothing was changed:\n  missing git push         No right to push.\n");
    expect(no.out).toContain("mission ready gamma --host hostb");
    expect(no.out).not.toContain("has a lead");
    expect(w.ledger("far")).toBe(ledger);
    expect(w.runs(w.bState)).toBe(0);
    // what it looks for: home has the project with a remote and no list, and the lead's account
    expect(asked).toEqual([{ project: "gamma", host: "hostb", dir: w.proj, wantsRemote: true, list: { text: null, doubt: "" }, accounts: ["claude"], refused: [], at: "2026-12-22T10:00:00.000Z" }]);
    // the machine is ready: now the lead that runs is what stands in the way
    w.setReady({ ...pushless(asked), look: async () => [] });
    expect((await w.run("start", "gamma/far", "--host", "hostb")).out).toContain("gamma/far has a lead");
    // with no --host, a lead that runs is said at once, with no look
    asked.length = 0; w.setReady(pushless(asked));
    expect((await w.run("start", "gamma/far")).out).toContain("gamma/far has a lead");
    expect(asked).toEqual([]);
  } finally { w.end(); }
}, 30000);

test("a start that the ledger's note sends to a host, and new --host, are held back the same; unknown is not ready", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    writeFileSync(join(w.led, "gamma", "far.jsonl"), JSON.stringify({ t: "2026-12-21T10:00:00Z", by: "t", stream: "-", kind: "step", text: "host: hostb (worktree /x there; gen 1)" }) + "\n");
    w.setReady(pushless(asked, "unknown"));
    const start = await w.run("start", "gamma/far"), fresh = await w.run("new", "gamma/fresh", "a goal", "--host", "hostb");
    for (const r of [start, fresh]) { expect(r.code, r.out).toBe(1); expect(r.out).toContain("host hostb is not ready for gamma"); expect(r.out).toContain("unknown git push"); }
    expect(w.ledger("fresh")).toBe("");
    expect(w.runs(w.bState) + w.runs(w.homeState)).toBe(0);
  } finally { w.end(); }
}, 30000);

test("the list at home: origin that does not answer, and a list that is empty, hold a start; what a look leaves behind is said", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  const git = (...a: string[]): void => { const r = spawnSync("git", ["-C", w.proj, "-c", "user.name=t", "-c", "user.email=t@invalid", ...a], { encoding: "utf8" }); if (r.status !== 0) throw Error(a.join(" ") + ": " + r.stderr); };
  try {
    const row = (a: ReadyAsk, kind: ReadyRow["kind"], name: string, state: ReadyRow["state"], says: string): ReadyRow => ({ project: a.project, machine: a.host, kind, name, state, says, at: a.at });
    w.setReady({ ...pushless(asked), look: async (a) => { asked.push(a); return a.list === "there" || a.list.doubt === "" ? [row(a, "paseo", "workspace", "ready", "The hidden workspace w2 stays.")] : [row(a, "git", "list", "unknown", a.list.doubt)]; } });
    const url = spawnSync("git", ["-C", w.proj, "remote", "get-url", "origin"], { encoding: "utf8" }).stdout.trim();
    git("remote", "set-url", "origin", url + "-gone");
    const no = await w.run("start", "gamma/far", "--host", "hostb");
    expect([no.code, w.runs(w.bState)]).toEqual([1, 0]);
    expect(no.out).toContain("unknown git list         Origin did not answer, so its list may be old.");
    git("remote", "set-url", "origin", url);
    writeFileSync(join(w.proj, "mission-needs.json"), "");
    git("add", "mission-needs.json"); git("commit", "-qm", "an empty list"); git("push", "-q", "origin", "HEAD:main");
    const go = await w.run("start", "gamma/far", "--host", "hostb");
    expect(asked.at(-1)?.list).toEqual({ text: "", doubt: "" });
    expect(go.out).toContain("host hostb: The hidden workspace w2 stays.\n");
  } finally { w.end(); }
}, 30000);

test("--anyway goes on, says what is missing, and is only the human's", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    w.setReady(pushless(asked));
    for (const argv of [["start", "gamma/far", "--host", "hostb", "--anyway"], ["new", "gamma/fresh", "a goal", "--host", "hostb", "--anyway"]]) {
      w.as("0123456789abcdef");
      const agent = await w.run(...argv);
      expect(agent.code, agent.out).toBe(1);
      expect(agent.out).toContain("only the human may use --anyway");
      w.as("");
      const human = await w.run(...argv);
      expect(human.code, human.out).toBe(0);
      expect(human.out).toContain("it goes on all the same (--anyway):\n  missing git push");
    }
    expect(w.runs(w.bState)).toBe(2);
    // also where no host is looked at
    w.as("0123456789abcdef");
    for (const argv of [["start", "gamma/near", "--anyway"], ["start", "gamma/near", "--host", "here", "--anyway"], ["new", "gamma/near", "a goal", "--anyway"], ["new", "gamma/near", "a goal", "--host", "here", "--anyway"]]) {
      const agent = await w.run(...argv);
      expect([argv.join(" "), agent.code, agent.out.includes("only the human may use --anyway")]).toEqual([argv.join(" "), 1, true]);
    }
    expect([w.runs(w.bState), w.runs(w.homeState), w.ledger("near")]).toEqual([2, 0, ""]);
  } finally { w.end(); }
}, 30000);

test("a machine with a fill that is not for this project: start, new and the pick are refused, also with --anyway", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    const look = pushless(asked); w.setReady({ ...look, look: async (a) => [...(await look.look(a)), { project: a.project, machine: a.host, kind: "fill", name: "sender", state: "missing", says: "Not for gamma.", at: a.at, firm: true }] });
    for (const argv of [["start", "gamma/far", "--host", "hostb"], ["new", "gamma/fresh", "a goal", "--host", "hostb"]]) for (const more of [[], ["--anyway"]]) {
      const r = await w.run(...argv, ...more);
      expect([argv[0], r.code, r.out.includes("so nothing was changed:\n  missing git push         No right to push.\n  missing fill sender      Not for gamma.\n"), r.out.includes("--anyway does not go past this")]).toEqual([argv[0], 1, true, true]);
    }
    expect([w.runs(w.bState), w.ledger("far"), w.ledger("fresh")]).toEqual([0, "", ""]);
    w.setLoads([home(40), hostb(0.1)]);
    const r = await w.run("start", "gamma/far", "--anyway");
    expect([r.code, w.runs(w.bState), w.runs(w.homeState)], r.out).toEqual([0, 0, 1]);
  } finally { w.end(); }
}, 30000);

test("the pick passes over a host that is not ready, and looks no further than it takes", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    w.setLoads([home(40), hostb(0.1)]);
    w.setReady(pushless(asked));
    const r = await w.run("start", "gamma/far");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("host: hostb is not ready for gamma, passed over (missing git push No right to push.): mission ready gamma --host hostb\n");
    expect(r.out).toContain("host: home (the least loaded)\n");
    expect(w.runs(w.bState)).toBe(0);
    expect(w.runs(w.homeState)).toBe(1);
    // a host that has no more room than home is not looked at
    asked.length = 0; w.setLoads([home(1), hostb(0.9)]);
    expect((await w.run("start", "gamma/near")).code).toBe(0);
    expect(asked).toEqual([]);
  } finally { w.end(); }
}, 30000);

test("the account that is looked at is the one a start takes: the project chat's own for reporter; mission ready names both, and only it asks for the hooks", async () => {
  const w = await world(undefined, undefined, undefined, { reporter: "codex/gpt-5.6-sol", rotation: { accounts: ["claude", "claude-b"], fallback: ["omp"] } }), asked: ReadyAsk[] = [];
  const seen = () => asked.splice(0).map((a) => [a.host, a.accounts, a.chat, a.hooks]), lead = ["claude", "claude-b", "omp"], chat = ["codex", ...lead];
  try {
    w.setReady(pushless(asked));
    for (const argv of [["start", "gamma/reporter"], ["new", "gamma/reporter", "a chat"]]) expect((await w.run(...argv, "--host", "hostb")).out).toContain("host hostb is not ready for gamma");
    expect(seen()).toEqual([["hostb", chat, undefined, undefined], ["hostb", chat, undefined, undefined]]);
    expect((await w.run("start", "gamma/far", "--host", "hostb")).code).toBe(1);
    expect(seen()).toEqual([["hostb", lead, undefined, undefined]]);
    await w.run("ready", "gamma", "--host", "hostb");
    expect(seen()).toEqual([["hostb", lead, chat, true]]);
  } finally { w.end(); }
}, 30000);

test("mission ready: every line of each machine, as text or JSON, and its exit code", async () => {
  const w = await world(), asked: ReadyAsk[] = [];
  try {
    w.setReady(pushless(asked));
    const all = await w.run("ready", "gamma");
    expect(all.code).toBe(1);
    expect(all.out).toBe("here: ready for gamma\n  ready   git fetch        Origin answers.\n  ready   git push         No right to push.\nhost hostb: not ready for gamma\n  ready   git fetch        Origin answers.\n  missing git push         No right to push.\n");
    expect((await w.run("ready", "gamma", "--host", "here")).code).toBe(0);
    const json = await w.run("ready", "gamma", "--host", "hostb", "--json");
    expect(json.out.trim().split("\n").map((l) => JSON.parse(l))[1]).toEqual({ project: "gamma", machine: "hostb", kind: "git", name: "push", state: "missing", says: "No right to push.", at: "2026-12-22T10:00:00.000Z" });
    w.setReady(pushless(asked, "unknown"));
    expect((await w.run("ready", "gamma", "--host", "all")).code).toBe(2);
    for (const bad of [["ready"], ["ready", "gamma", "--host"], ["ready", "gamma", "hostb"], ["ready", "nope"]]) expect((await w.run(...bad)).code).toBe(1);
    expect(w.runs(w.bState) + w.runs(w.homeState)).toBe(0);
  } finally { w.end(); }
}, 30000);
