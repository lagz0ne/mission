// The socket between the running plugin and the bin: the commands that talk to Paseo give the same output through it,
// and the socket is safe to start, to stop and to find broken.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { readsOnly, serveSocket, socketPort } from "../server/socket.ts";
import { allCases } from "./all-cases.ts";
import { fakePort } from "./fake-paseo.ts";
import { checkCase } from "./golden-run.ts";
import { paseoCases } from "./paseo-cases.ts";
import { buildWorld, fixtures, NOW, ROOT, STATE, worldConfig } from "./world.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-sock-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("through the socket, the same output as the bash CLI", () => {
  const path = join(dir, "golden.sock");
  let now = NOW, stop = (): void => {};
  beforeAll(async () => { stop = await serveSocket(path, async () => fakePort(STATE, now)); });
  afterAll(() => stop());
  for (const c of paseoCases(fixtures())) {
    test(c.name, () => checkCase(c, async (st, at) => {
      now = at;
      let close = async (): Promise<void> => {};
      try {
        return await runCli(st.argv, {
          cfg: worldConfig(st.env), agentId: st.agent ?? "", taskActor: st.env?.TASK_ACTOR ?? "", now: () => at, check: runCheckProcess,
          paseo: async () => { const s = await socketPort(path); close = s.close; return s.port; },
        });
      } finally { await close(); }
    }), 60_000);
  }
});

describe("whole commands through the socket, as the bin sends them", () => {
  const path = join(dir, "run.sock");
  let now = NOW, stop = (): void => {}, ran = 0;
  beforeAll(async () => {
    stop = await serveSocket(path, async () => fakePort(STATE, now), () => {}, async (req, onOut, onErr) => {
      ran++;
      return (await runCli(req.argv, { cfg: req.cfg, agentId: req.agentId, taskActor: req.taskActor, now: () => now, paseo: async () => fakePort(STATE, now), onOut, onErr,
        check: async () => { throw new Error("no check here"); } })).code;
    });
  });
  afterAll(() => stop());
  for (const c of allCases(fixtures())) {
    test(c.name, () => checkCase(c, async (st, at) => {
      now = at;
      const cfg = worldConfig(st.env), agentId = st.agent ?? "", taskActor = st.env?.TASK_ACTOR ?? "";
      if (!readsOnly(st.argv)) return runCli(st.argv, { cfg, agentId, taskActor, now: () => at, check: runCheckProcess, paseo: async () => fakePort(STATE, at) });
      const s = await socketPort(path);
      let stdout = "", stderr = "";
      try { return { code: await s.run({ argv: st.argv, cfg, agentId, taskActor }, (t) => { stdout += t; }, (t) => { stderr += t; }), stdout, stderr }; } finally { await s.close(); }
    }), 60_000);
  }
  test("many commands went through the plugin; a command that writes or runs a check is refused there", async () => {
    expect(ran).toBeGreaterThan(60);
    for (const [argv, yes] of [[["road", "a/b"], true], [["status"], true], [["doctor"], true], [["doctor", "--fix"], false], [["ledger", "a/b"], true], [["ledger", "a/b", "--verify"], false],
      [["open", "a/b", "s", "t"], false], [["send", "a/b", "t"], false], [["leg", "a/b", "x", "now"], false], [[], false]] as [string[], boolean][]) expect({ argv, reads: readsOnly(argv) }).toEqual({ argv, reads: yes });
    const s = await socketPort(path), before = ran;
    await expect(s.run({ argv: ["open", "alpha/x", "s", "t"], cfg: worldConfig(), agentId: "", taskActor: "" }, () => {}, () => {})).rejects.toThrow("does not run in the plugin");
    expect(ran).toBe(before);
    await s.close();
  });
  test("the bin sends a command that only reads to the plugin, and prints what comes back", async () => {
    buildWorld();
    const before = ran, fx = fixtures(), key = "alpha/" + fx.missions.alpha[0];
    const env = { ...process.env, HOME: ROOT + "/home", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: path, PASEO_AGENT_ID: "" };
    writeFileSync(ROOT + "/config.json", JSON.stringify({ projects: worldConfig().projects, ledgerDir: worldConfig().ledgerDir }));
    // not spawnSync: the server of the socket is this process, and must be free to answer
    const bin = (e: Record<string, string | undefined>) => new Promise<{ status: number | null; stdout: string }>((ok) => {
      const p = spawn(join(import.meta.dir, "..", "bin", "mission"), ["rules", key], { env: e, stdio: ["ignore", "pipe", "inherit"] }); let stdout = "";
      p.stdout.on("data", (d) => { stdout += d; }); p.on("close", (status) => ok({ status, stdout }));
    });
    const viaPlugin = await bin(env), alone = await bin({ ...env, MISSION_SOCKET: "off" });
    expect(viaPlugin.status).toBe(0);
    expect(viaPlugin.stdout.length).toBeGreaterThan(200);
    expect(viaPlugin.stdout).toBe(alone.stdout);
    expect(ran).toBe(before + 1);
  }, 30_000);
});

describe("the socket", () => {
  const port = async () => fakePort(STATE, NOW);
  test("only the user can open it, and a stop takes the file away", async () => {
    const path = join(dir, "a.sock"), stop = await serveSocket(path, port);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    stop();
    expect(existsSync(path)).toBe(false);
  });
  test("a file left behind by a dead server is replaced", async () => {
    const path = join(dir, "b.sock");
    writeFileSync(path, "");
    const stop = await serveSocket(path, port), s = await socketPort(path);
    expect(Array.isArray(await s.port.schedules())).toBe(true);
    await s.close(); stop();
  });
  test("a second server leaves the first one alone", async () => {
    const path = join(dir, "c.sock"), said: string[] = [];
    const stop1 = await serveSocket(path, port), stop2 = await serveSocket(path, port, (t) => said.push(t));
    expect(said.join("")).toContain("has a server already");
    stop2();
    const s = await socketPort(path);
    expect(Array.isArray(await s.port.agents("ls"))).toBe(true);
    await s.close(); stop1();
  });
  test("no socket, a silent socket and another version: the client says no, so the bin makes its own connection", async () => {
    await expect(socketPort(join(dir, "none.sock"))).rejects.toThrow("no socket");
    const quiet = join(dir, "quiet.sock"), q = createServer(() => {});
    await new Promise<void>((ok) => q.listen(quiet, ok));
    await expect(socketPort(quiet, 50)).rejects.toThrow("did not answer");
    q.close();
    const other = join(dir, "other.sock"), o = createServer((sock) => { sock.on("data", () => sock.write('{"hello":99}\n')); });
    await new Promise<void>((ok) => o.listen(other, ok));
    await expect(socketPort(other)).rejects.toThrow("another version");
    o.close();
  });
  test("a failure of Paseo comes through with its words; a call that is not of the port is refused", async () => {
    const path = join(dir, "d.sock"), stop = await serveSocket(path, async () => ({ ...fakePort(STATE, NOW), archiveAgent: async () => { throw new Error("the agent is busy"); } }));
    const s = await socketPort(path);
    await expect(s.port.archiveAgent("x")).rejects.toThrow("the agent is busy");
    const answer = await new Promise<string>((ok) => { const raw = connect(path, () => raw.write('{"id":7,"m":"constructor","a":[]}\n')); raw.once("data", (d) => { raw.destroy(); ok(String(d)); }); });
    expect(JSON.parse(answer)).toEqual({ id: 7, e: "no such call: constructor" });
    await s.close(); stop();
  });
  test("the server goes away in the middle: the waiting call fails, it does not hang", async () => {
    const path = join(dir, "e.sock");
    const stop = await serveSocket(path, async () => ({ ...fakePort(STATE, NOW), schedules: () => new Promise(() => {}) }));
    const s = await socketPort(path), call = s.port.schedules();
    setTimeout(stop, 20);
    await expect(call).rejects.toThrow("closed the socket");
  });
});
