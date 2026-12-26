import { describe, expect, test } from "bun:test";

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { controller, controllerEnv, controllerLog, realDeps, systemdArgs, type ControllerDeps } from "../server/controller.ts";
import { type LeadState, startLeadMcp } from "../server/lead-mcp.ts";

const up: LeadState = { pid: 4242, port: 5151, hosts: { b: { serverId: "srv_b", remotePort: 47100 }, a: { serverId: "srv_a", remotePort: 47100 } } };
function fake(o: { state?: (n: number) => LeadState | null; run?: { code: number | null; out: string }; unit?: string } = {}) {
  const calls: { run: [string, string[]][]; detach: [string, string[], string, Record<string, string>][]; kill: [number, string][] } = { run: [], detach: [], kill: [] };
  let n = 0;
  const d: ControllerDeps = {
    run: async (c, a) => { calls.run.push([c, a]); return o.run ?? { code: 0, out: "" }; },
    detach: (c, a, l, e) => { calls.detach.push([c, a, l, e]); },
    state: () => (o.state ?? (() => null))(n++),
    kill: (p, s) => { calls.kill.push([p, s]); },
    unitOf: () => o.unit ?? null,
    sleep: async () => {},
  };
  return { d, calls };
}
const io = () => { const out: string[] = [], err: string[] = []; return { out, err, o: (s: string) => out.push(s), e: (s: string) => err.push(s) }; };
const where = { ledgerDir: "/l", self: ["/bin/mission"], unit: "mission-daemon", env: { PATH: "/bin", HOME: "/h", MISSION_CONFIG: "/c.json", MISSION_FAR_MISSION: "p/x", MISSION_LEAD_TOKEN: "t", MISSION_NOW: "1", PASEO_HOME: "/live", OTHER: "x" } };

describe("controller", () => {
  test("status: not running is 3, running names the pid, port and hosts", async () => {
    const a = io();
    expect(await controller("status", where, a.o, a.e, fake().d)).toBe(3);
    expect(a.out.join("")).toBe("controller: not running\n");
    const b = io();
    expect(await controller("status", where, b.o, b.e, fake({ state: () => up }).d)).toBe(0);
    expect(b.out.join("")).toBe("controller: running · pid 4242 · 127.0.0.1:5151 · hosts a, b\n");
    const c = io();
    await controller("status", where, c.o, c.e, fake({ state: () => ({ ...up, hosts: {}, paseo: [{ label: "vibea", serverId: "s", online: true }] }) }).d);
    expect(c.out.join("")).toBe("controller: running · pid 4242 · 127.0.0.1:5151 · no host linked (Paseo lists 1: vibea)\n");
  });

  test("start in the unit's slice: a transient service, the lead's marks left out, then it waits for the state", async () => {
    const f = fake({ state: (n) => (n >= 3 ? up : null) }), a = io();
    expect(await controller("start", where, a.o, a.e, f.d)).toBe(0);
    expect(a.out.join("")).toContain("controller: started · pid 4242");
    const [cmd, args] = f.calls.run[0]!;
    expect(cmd).toBe("systemd-run");
    expect(args).toContain("--slice=mission-daemon.slice");
    expect(args).toContain("--property=Restart=on-failure");
    expect(args).toContain("--property=RestartPreventExitStatus=3");
    expect(args.slice(-3)).toEqual(["--", "/bin/mission", "lead-mcp"]);
    expect(args).toContain("--setenv=MISSION_CONFIG=/c.json");
    expect(args.join(" ")).not.toContain("MISSION_FAR_MISSION");
    expect(args.join(" ")).not.toContain("MISSION_LEAD_TOKEN");
    expect(args.join(" ")).not.toContain("OTHER");
    expect(args.join(" ")).not.toContain("PASEO_HOME");
  });

  test("start with no unit: a process of its own, its output in the log beside the ledgers", async () => {
    const f = fake({ state: (n) => (n >= 1 ? up : null) }), a = io();
    expect(await controller("start", { ...where, unit: "", self: ["/bin/bun", "/m/cmds/mission.ts"] }, a.o, a.e, f.d)).toBe(0);
    expect(f.calls.run).toHaveLength(0);
    expect(f.calls.detach[0]!.slice(0, 3)).toEqual(["/bin/bun", ["/m/cmds/mission.ts", "lead-mcp"], controllerLog("/l")]);
  });

  test("start while one runs: already running, nothing started", async () => {
    const f = fake({ state: () => up }), a = io();
    expect(await controller("start", where, a.o, a.e, f.d)).toBe(0);
    expect(a.out.join("")).toContain("already running");
    expect(f.calls.run).toHaveLength(0);
  });

  test("start fails: systemd-run refused, never up, or no self", async () => {
    const a = io();
    expect(await controller("start", where, a.o, a.e, fake({ run: { code: 1, out: "Failed to connect to bus" } }).d)).toBe(1);
    expect(a.err.join("")).toContain("Failed to connect to bus");
    const b = io();
    expect(await controller("start", where, b.o, b.e, fake().d)).toBe(1);
    expect(b.err.join("")).toContain("did not come up");
    const c = io();
    expect(await controller("start", { ...where, self: [] }, c.o, c.e, fake().d)).toBe(1);
    expect(c.err.join("")).toContain("self");
  });

  test("stop: SIGTERM to its pid, then waits until its state is gone", async () => {
    const f = fake({ state: (n) => (n < 3 ? up : null) }), a = io();
    expect(await controller("stop", where, a.o, a.e, f.d)).toBe(0);
    expect(f.calls.kill).toEqual([[4242, "SIGTERM"]]);
    expect(a.out.join("")).toBe("controller: stopped · pid 4242\n");
    const b = io();
    expect(await controller("stop", where, b.o, b.e, fake({ state: () => up }).d)).toBe(1);
    expect(b.err.join("")).toContain("did not stop");
    const c = io();
    expect(await controller("stop", where, c.o, c.e, fake().d)).toBe(0);
    expect(c.out.join("")).toBe("controller: not running\n");
  });

  test("stop in its unit goes through systemctl; --force kills one that stays", async () => {
    const f = fake({ state: (n) => (n < 2 ? up : null), unit: "mission-daemon-controller-17-9.service" }), a = io();
    expect(await controller("stop", where, a.o, a.e, f.d)).toBe(0);
    expect(f.calls.run).toEqual([["systemctl", ["--user", "stop", "mission-daemon-controller-17-9.service"]]]);
    expect(f.calls.kill).toHaveLength(0);
    const g = fake({ state: (n) => (n < 70 ? up : null) }), b = io();
    expect(await controller("stop", where, b.o, b.e, g.d, true)).toBe(0);
    expect(g.calls.kill).toEqual([[4242, "SIGTERM"], [4242, "SIGKILL"]]);
    expect(b.out.join("")).toBe("controller: stopped · pid 4242 (killed)\n");
  });

  test("the environment: no line ends, no lead marks", () => {
    expect(controllerEnv({ APP_STATE_DIR: "/app", APP_SECRET: "fake" })).toEqual({ APP_STATE_DIR: "/app" });
    expect(controllerEnv({ PATH: "/bin", XDG_DATA_HOME: "/d", MISSION_SHIP: "1", MISSION_X: "a\nb", PASEO_AGENT_ID: "x" })).toEqual({ PATH: "/bin", XDG_DATA_HOME: "/d" });
    expect(systemdArgs("u", ["/m"], {}, 7, 9)).toContain("--unit=u-controller-7-9");
  });

  test("a new home with no ledger folder: the controller starts, and makes the folder for its log and its lock", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mission-new-home-"));
    try {
      const f = fake({ state: (n) => (n >= 1 ? up : null) }), a = io(), one = join(dir, "one", "led"), two = join(dir, "two", "led");
      expect(await controller("start", { ...where, ledgerDir: one, self: ["true"], unit: "" }, a.o, a.e, { ...f.d, detach: realDeps.detach })).toBe(0);
      expect(existsSync(controllerLog(one))).toBe(true);
      // past the lock, only the program itself serves it; without the folder it said "a lead MCP is starting"
      await expect(startLeadMcp({ ledgerDir: two, configFile: join(dir, "none.json") })).rejects.toThrow("serve the lead MCP from the mission program");
      expect(existsSync(two)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
