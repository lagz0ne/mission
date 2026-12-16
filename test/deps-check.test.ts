// mission doctor checks the dependencies first (server/deps-check.ts, docs/missions/test-standing-alone.md).
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { depLines, type DepsProbe, type DepsWhere, machineProbe, missingDeps, nodeNewEnough } from "../server/deps-check.ts";

const where = (w: Partial<DepsWhere> = {}): DepsWhere => ({
  configFile: "/c/config.json", projects: { shop: "/r/shop" }, own: false, paseoHome: "/p", server: "/s", node: "node", pin: "0.21.0", nodeMin: [22, 16], remote: false, ...w,
});
const probe = (p: Partial<DepsProbe> = {}): DepsProbe => ({
  onPath: () => true, exists: () => true, version: () => "0.21.0", nodeVersion: () => "v22.16.0\n", daemon: () => "running", ...p,
});
const keys = (w: DepsWhere, p: DepsProbe) => missingDeps(w, p).map((r) => r.key);

describe("missingDeps", () => {
  test("a good machine: nothing, so the doctor prints what it printed before", () => {
    expect(missingDeps(where(), probe())).toEqual([]);
    expect(missingDeps(where({ own: true }), probe())).toEqual([]);
  });
  test("the tools a stream's checks run through", () => {
    expect(keys(where(), probe({ onPath: (c) => c !== "timeout" && c !== "git" }))).toEqual(["git", "timeout"]);
    expect(missingDeps(where(), probe({ onPath: (c) => c !== "timeout" }))[0]?.use).toBe("install coreutils");
  });
  test("no config file: one line with the README step; its projects are not read", () => {
    const rows = missingDeps(where(), probe({ exists: (p) => p !== "/c/config.json" }));
    expect(rows).toEqual([{ key: "config", what: "no config file at /c/config.json", use: 'write it: README.md, "Set up a new machine", step 2' }]);
  });
  test("a project folder that is not there", () => {
    expect(keys(where({ projects: { shop: "/r/shop", docs: "/r/docs" } }), probe({ exists: (p) => p !== "/r/docs" }))).toEqual(["project docs"]);
  });
  test("the live daemon does not run: the home and how to start it", () => {
    const [r] = missingDeps(where(), probe({ daemon: () => "absent" }));
    expect(r?.what).toBe("no Paseo daemon runs in /p (no live /p/paseo.pid)");
    expect(r?.use).toContain("README.md, \"Mission's own daemon\"");
  });
  test("own: no server, an old server, no Node, an old Node; the daemon only when they are there", () => {
    const own = where({ own: true }), off = { daemon: () => "absent" as const };
    expect(missingDeps(own, probe({ version: () => null, ...off }))).toEqual([{ key: "server", what: "no Paseo server in /s", use: "npm install --prefix /s @getpaseo/server@0.21.0" }]);
    expect(missingDeps(own, probe({ version: () => "0.20.1", ...off }))[0]?.what).toBe("Paseo server 0.20.1 in /s; the command line is built with 0.21.0");
    expect(keys(own, probe({ nodeVersion: () => null, ...off }))).toEqual(["node"]);
    expect(missingDeps(own, probe({ nodeVersion: () => "v22.15.1\n", ...off }))[0]?.what).toBe('Node v22.15.1 at "node" is too old: Paseo needs >= 22.16');
    expect(missingDeps(own, probe({ daemon: () => "absent" }))).toEqual([{ key: "daemon", what: "Mission's daemon does not run (no live /p/paseo.pid)", use: "mission daemon start" }]);
  });
  test("own with Mission's daemon running: its server and Node are not asked; a daemon it cannot tell: no line", () => {
    const own = where({ own: true });
    expect(missingDeps(own, probe({ version: () => null, nodeVersion: () => null }))).toEqual([]);
    expect(missingDeps(where(), probe({ daemon: () => "unknown" }))).toEqual([]);
    expect(missingDeps(own, probe({ daemon: () => "unknown" }))).toEqual([]);
  });
  test("PASEO_HOST: the daemon is elsewhere, its home here is not read", () => {
    expect(missingDeps(where({ remote: true, own: true }), probe({ daemon: () => "absent", version: () => null }))).toEqual([]);
  });
  test("nodeNewEnough", () => {
    expect([nodeNewEnough("v22.16.0", [22, 16]), nodeNewEnough("v24.1.0", [22, 16]), nodeNewEnough("v22.15.9", [22, 16]), nodeNewEnough("x", [22, 16])]).toEqual([true, true, false, false]);
  });
  test("the lines have the form of the doctor's audit lines", () => {
    expect(depLines([{ key: "config", what: "no config file at /c", use: "write it" }])).toEqual([`MISSING  config                 no config file at /c\n                                -> write it`]);
  });
});

describe("machineProbe", () => {
  test("a command is on the PATH when a folder of it has it as an executable file", () => {
    const d = mkdtempSync(join(tmpdir(), "mission-probe-"));
    try {
      writeFileSync(join(d, "tool"), "#!/bin/sh\n"); chmodSync(join(d, "tool"), 0o755);
      writeFileSync(join(d, "plain"), ""); mkdirSync(join(d, "dir"));
      const p = machineProbe({ PATH: `/nowhere:${d}` });
      expect([p.onPath("tool"), p.onPath("plain"), p.onPath("dir"), p.onPath("none")]).toEqual([true, false, false, false]);
      writeFileSync(join(d, "package.json"), JSON.stringify({ version: "0.21.0" }));
      expect([p.version(join(d, "package.json")), p.version(join(d, "none.json")), p.nodeVersion(join(d, "none"))]).toEqual(["0.21.0", null, null]);
      // the daemon of a home, from its paseo.pid
      const pid = (o: object) => writeFileSync(join(d, "paseo.pid"), JSON.stringify(o)), gone = 2 ** 22 + 12345;
      expect(p.daemon(join(d, "none"))).toBe("absent");
      pid({ pid: process.pid, listen: "127.0.0.1:6767" }); expect(p.daemon(d)).toBe("running");
      pid({ pid: process.pid, listen: `unix://${join(d, "no.sock")}` }); expect(p.daemon(d)).toBe("absent");
      pid({ pid: gone, listen: `unix://${join(d, "dir")}` }); expect(p.daemon(d)).toBe("absent");
      pid({ pid: gone, listen: "127.0.0.1:6767" }); expect(p.daemon(d)).toBe("unknown");
      pid({ pid: 0 }); expect(p.daemon(d)).toBe("absent");
    } finally { rmSync(d, { recursive: true }); }
  });
});

describe("mission doctor, run from its source", () => {
  test("an empty home: the missing config, exit 2, before the daemon is read; then the daemon that does not run", () => {
    const d = mkdtempSync(join(tmpdir(), "mission-deps-")), main = join(import.meta.dir, "..", "cmds", "mission.ts");
    try {
      const go = () => spawnSync(process.execPath, [main, "doctor"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: d, MISSION_TELEMETRY: "off" } });
      const a = go();
      expect({ code: a.status, out: a.stdout, err: a.stderr }).toEqual({ code: 2, err: "", out: `MISSING  config                 no config file at ${join(d, ".config", "mission", "config.json")}\n                                -> write it: README.md, "Set up a new machine", step 2\n` });
      mkdirSync(join(d, ".config", "mission"), { recursive: true });
      mkdirSync(join(d, "shop"));
      writeFileSync(join(d, ".config", "mission", "config.json"), JSON.stringify({ projects: { shop: "~/shop" } }));
      const b = go();
      expect(b.status).toBe(2);
      expect(b.stdout).toContain(`MISSING  daemon                 no Paseo daemon runs in ${join(d, ".paseo")}`);
    } finally { rmSync(d, { recursive: true }); }
  }, 60000);
});
