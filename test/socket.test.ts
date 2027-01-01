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
import type { PaseoPort } from "../server/core/port.ts";
import { homeLaunch, RELEASE_MS } from "../shared/home-launch.ts";
import { MAX_RUNS, readsOnly, serveSocket, socketPort, VERSION } from "../server/socket.ts";
import { STAMP } from "../server/stamp.ts";
import { allCases } from "./all-cases.ts";
import { fakePort } from "./fake-paseo.ts";
import { questioned } from "./golden-delta.ts";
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
    }, { delta: questioned }), 60_000);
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
      if (!readsOnly(st.argv)) return runCli(st.argv, { cfg, cwd: st.cwd ?? ROOT, agentId, taskActor, now: () => at, check: runCheckProcess, paseo: async () => fakePort(STATE, at) });
      const s = await socketPort(path);
      let stdout = "", stderr = "";
      try { return { code: await s.run({ argv: st.argv, cfg, agentId, taskActor }, (t) => { stdout += t; }, (t) => { stderr += t; }), stdout, stderr }; } finally { await s.close(); }
    }, { delta: questioned }), 60_000);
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
  // The real bin, in the world. Its environment names no daemon of this machine: a command that needs Paseo and gets
  // none from the socket fails, it reaches nothing real. Not spawnSync: the server of the socket is this process.
  const binEnv = (socket: string): Record<string, string> => ({ PATH: process.env.PATH ?? "", HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: socket });
  const bin = (argv: string[], env: Record<string, string>, cwd = ROOT) => new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const p = spawn(join(import.meta.dir, "..", "bin", "mission"), argv, { env, cwd, stdio: ["ignore", "pipe", "pipe"] }); let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { stdout += d; }); p.stderr.on("data", (d) => { stderr += d; }); p.on("close", (status) => ok({ status, stdout, stderr }));
  });
  test("the bin sends a command that only reads to the plugin, and prints what comes back", async () => {
    buildWorld();
    const before = ran, key = "alpha/" + fixtures().missions.alpha[0];
    const viaPlugin = await bin(["rules", key], binEnv(path)), alone = await bin(["rules", key], binEnv("off"));
    expect(viaPlugin.stdout.length).toBeGreaterThan(200);
    expect(viaPlugin).toEqual(alone);
    expect(viaPlugin.status).toBe(0);
    expect(ran).toBe(before + 1);
    // a command that writes, and a ledger folder that is not a full path (the plugin would read it from its own folder): the bin runs these itself
    const mid = ran;
    expect((await bin(["log", key, "-", "a note"], binEnv(path))).status).toBe(0);
    const rel = await bin(["road", key], { ...binEnv(path), MISSION_LEDGER_DIR: "ledgers" });
    expect({ status: rel.status, road: rel.stdout.includes("· road ·") }).toEqual({ status: 0, road: true });
    expect(ran).toBe(mid);
  }, 30_000);
  test("a plugin that runs other core code, and a plugin that goes away in the middle: the bin runs the command itself and does not hang", async () => {
    buildWorld();
    const key = "alpha/" + fixtures().missions.alpha[0], alone = await bin(["rules", key], binEnv("off"));
    // other code: the plugin is never asked to run the command
    const other = join(dir, "other-code.sock"); let asked = 0;
    const stop = await serveSocket(other, async () => fakePort(STATE, NOW), () => {}, async () => { asked++; return 0; }, "some-older-code");
    expect(await bin(["rules", key], binEnv(other))).toEqual(alone);
    expect(asked).toBe(0);
    stop();
    // goes away: it says hello, then closes the socket when the command comes
    const dying = join(dir, "dying.sock"); let runs = 0;
    const d = createServer((sock) => { sock.setEncoding("utf8"); sock.on("error", () => {}); sock.on("data", (t: string) => { if (t.includes('"run"')) { runs++; sock.destroy(); } else sock.write(JSON.stringify({ hello: VERSION, core: STAMP }) + "\n"); }); });
    await new Promise<void>((ok) => d.listen(dying, ok));
    expect(await bin(["rules", key], binEnv(dying))).toEqual(alone);
    expect(runs).toBe(1);
    // a command that needs Paseo: after the socket died the bin asks the daemon itself, as when it works alone.
    // Here there is no daemon, so both say that; the point is that it ends, and ends the same way.
    const t = Date.now(), list = await bin(["list"], binEnv(dying));
    expect(runs).toBe(2);
    expect(Date.now() - t).toBeLessThan(15_000);
    expect(list.stderr).toContain("Error: ");
    expect(list).toEqual(await bin(["list"], binEnv("off")));
    d.close();
  }, 60_000);
  // an install puts the new command and the new plugin in place at two moments (socket protocol 9 to 10)
  test("a command and a plugin of two versions, each way: the command runs it itself, reads go on, a start does not hang", async () => {
    buildWorld();
    const key = "alpha/" + fixtures().missions.alpha[0];
    // a new command, an older plugin: one that answers its hello with its own number and would take calls
    const old = join(dir, "older.sock"), heard: string[] = [];
    const o = createServer((sock) => { sock.setEncoding("utf8"); sock.on("error", () => {}); sock.on("data", (t: string) => { heard.push(t.trim()); sock.write(JSON.stringify({ hello: VERSION - 1, core: "older" }) + "\n"); }); });
    await new Promise<void>((ok) => o.listen(old, ok));
    for (const argv of [["road", key], ["ledger", key], ["inbox", key], ["new", "alpha/skew", "a goal"]]) {
      // each on a world of its own: a start that fails may have written
      buildWorld();
      const t = Date.now(), got = await bin(argv, binEnv(old));
      expect(Date.now() - t, argv[0]).toBeLessThan(15_000);
      buildWorld();
      expect(got, argv[0]).toEqual(await bin(argv, binEnv("off")));
    }
    // nothing but the hello ever went to it
    expect(new Set(heard)).toEqual(new Set([JSON.stringify({ hello: VERSION })]));
    o.close();
    // an older command, a new plugin: the plugin answers with its own number, which ends the talk on the command's side
    // (socketPort: another number, no call), and it then runs by itself as above
    const path = join(dir, "newer.sock"); let asked = 0;
    const stop = await serveSocket(path, async () => { asked++; return fakePort(STATE, NOW); }, () => {}, async () => { asked++; return 0; });
    const said = await new Promise<string>((ok) => { const c = connect(path); c.setEncoding("utf8"); c.once("data", (d: string) => { c.destroy(); ok(d); }); c.once("connect", () => c.write(JSON.stringify({ hello: VERSION - 1 }) + "\n")); });
    expect([JSON.parse(said).hello, asked]).toEqual([VERSION, 0]);
    stop();
  }, 60_000);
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
    const odd = join(dir, "odd.sock"), d = createServer((sock) => { sock.on("data", () => sock.write("null\n")); });
    await new Promise<void>((ok) => d.listen(odd, ok));
    await expect(socketPort(odd)).rejects.toThrow("another version");
    d.close();
  });
  test("a plugin that runs other core code: its Paseo data is good, a whole command is not for it", async () => {
    const path = join(dir, "f.sock"), stop = await serveSocket(path, port, () => {}, async () => 0, "some-older-code");
    const s = await socketPort(path);
    expect(s.sameCode).toBe(false);
    expect(Array.isArray(await s.port.agents("ls"))).toBe(true);
    await s.close(); stop();
    const stop2 = await serveSocket(path, port, () => {}, async () => 0), s2 = await socketPort(path);
    expect(s2.sameCode).toBe(true);
    expect(STAMP).toMatch(/^[0-9a-f]{16}$/);
    await s2.close(); stop2();
  });
  test("a line that is no request ends that talk, not the server", async () => {
    const path = join(dir, "g.sock"), stop = await serveSocket(path, port, () => {}, async () => 0);
    for (const bad of ["null", "[]", "5", '"x"', "{", '{"id":1,"run":null}', '{"id":1,"run":{"argv":[1]}}', '{"id":1,"run":{"argv":"road"}}']) {
      const got = await new Promise<string>((ok) => { let all = ""; const raw = connect(path, () => raw.write(bad + "\n")); raw.on("data", (x) => { all += x; raw.destroy(); }); raw.on("close", () => ok(all)); });
      // either the talk is over with no word, or the request is refused
      if (got !== "") expect({ bad, e: JSON.parse(got).e }).toEqual({ bad, e: "this command does not run in the plugin" });
    }
    const s = await socketPort(path);
    expect(Array.isArray(await s.port.schedules())).toBe(true);
    await s.close(); stop();
  });
  test("the plugin runs only so many commands at one time; one more is refused", async () => {
    const path = join(dir, "h.sock"); let free = (): void => {};
    const hold = new Promise<void>((ok) => { free = ok; });
    const stop = await serveSocket(path, port, () => {}, async () => { await hold; return 0; });
    const s = await socketPort(path), req = { argv: ["status"], cfg: worldConfig(), agentId: "", taskActor: "" };
    const held = Array.from({ length: MAX_RUNS }, () => s.run(req, () => {}, () => {}));
    await expect(s.run(req, () => {}, () => {})).rejects.toThrow("runs enough commands");
    free();
    expect(await Promise.all(held)).toEqual(Array(MAX_RUNS).fill(0));
    expect(await s.run(req, () => {}, () => {})).toBe(0);
    await s.close(); stop();
  });
  test("a plugin that says nothing for too long: the command fails, it does not hang; each word gives it more time", async () => {
    const path = join(dir, "i.sock");
    const stop = await serveSocket(path, async () => ({ ...fakePort(STATE, NOW), schedules: () => new Promise(() => {}) }), () => {}, async (req, out) => {
      if (req.argv[0] === "status") return new Promise<number>(() => {});
      for (let i = 0; i < 4; i++) { await new Promise((ok) => setTimeout(ok, 40)); out("a word\n"); }
      return 3;
    });
    const s = await socketPort(path, { run: 80, call: 80 }), cfg = worldConfig();
    await expect(s.run({ argv: ["status"], cfg, agentId: "", taskActor: "" }, () => {}, () => {})).rejects.toThrow("did not answer");
    await expect(s.port.schedules()).rejects.toThrow("did not answer");
    let said = "";
    expect(await s.run({ argv: ["road", "a/b"], cfg, agentId: "", taskActor: "" }, (t) => { said += t; }, () => {})).toBe(3);
    expect(said).toBe("a word\n".repeat(4));
    await s.close(); stop();
  });
  test("review mode keeps the owner check and agent-specific provider resolution over the socket", async () => {
    const path = join(dir, "review.sock");
    const stop = await serveSocket(path, async () => ({ ...fakePort(STATE, NOW),
      localAgent: async id => id === "worker",
      agentProviderBases: async id => ({ review: id === "worker" ? "codex" : "claude" }) }));
    const client = await socketPort(path);
    try {
      expect(VERSION).toBeGreaterThan(5);
      expect(await client.port.localAgent?.("duplicate")).toBe(false);
      expect(await client.port.agentProviderBases?.("worker")).toEqual({ review: "codex" });
    } finally { await client.close(); stop(); }
  });
  test("whether the daemon starts an agent once comes over the socket: else a doer gets no birth tag, and one on Pi does not open", async () => {
    const { startsOnce: _none, ...bare } = fakePort(STATE, NOW) as PaseoPort, said: unknown[] = [];
    for (const [i, p] of [{ ...bare, startsOnce: async () => true }, { ...bare, startsOnce: async () => false }, bare].entries()) {
      const path = join(dir, `once${i}.sock`), stop = await serveSocket(path, async () => p), s = await socketPort(path);
      said.push(await s.port.startsOnce?.());
      await s.close(); stop();
    }
    expect(said).toEqual([true, false, undefined]);
    // two daemons: the one that has the workspace is asked, whichever is the home
    const { manyPort } = await import("../server/many-port.ts"), space = (id: string) => ({ ...bare, workspaces: async () => [{ id, name: id, dir: "/", createdAt: "2026-12-28T07:00:00Z", metadata: {}, background: false, archivedAt: null }] });
    const both = manyPort({ ...space("h"), startsOnce: async () => true } as PaseoPort, [{ serverId: "srv", name: "beside", port: { ...space("w"), startsOnce: async () => false } as PaseoPort }] as never).port;
    const path = join(dir, "two.sock"), stop = await serveSocket(path, async () => both as PaseoPort), s = await socketPort(path);
    try { expect([await s.port.startsOnce?.("w"), await s.port.startsOnce?.("h"), await s.port.startsOnce?.()]).toEqual([false, true, true]); } finally { await s.close(); stop(); }
    expect(VERSION).toBeGreaterThan(8);
    // one of them is two itself, such as this machine's beside a host: it is told the workspace too
    const inner = manyPort({ ...space("h"), startsOnce: async () => false } as PaseoPort, [{ serverId: "srv", name: "beside", port: { ...space("w"), startsOnce: async () => true } as PaseoPort }] as never).port;
    const outer = manyPort(inner, [{ serverId: "far", name: "far", port: { ...space("f"), startsOnce: async () => false } as PaseoPort }] as never).port;
    expect([await outer.startsOnce?.("w"), await outer.startsOnce?.("h"), await outer.startsOnce?.("f")]).toEqual([true, false, false]);
  });
  test("a plugin from before the creation read: the client leaves it, so the bin asks the daemon itself", async () => {
    // it says 6, takes each call it knows, and answers any other with no such call
    const path = join(dir, "six.sock"), old = createServer((sock) => { sock.on("data", (d) => sock.write(JSON.stringify(String(d).includes("hello") ? { hello: 6 } : { id: 1, e: "no such call: creation" }) + "\n")); });
    await new Promise<void>((ok) => old.listen(path, ok));
    await expect(socketPort(path)).rejects.toThrow("another version");
    old.close();
  });
  test("a plugin with no creation read keeps no record: a lost lead launch is released after 90 s; one whose read failed is not", async () => {
    for (const fails of [false, true]) {
      const { creation: _none, ...bare } = fakePort(STATE, NOW);
      const path = join(dir, "bare" + String(fails) + ".sock"), stop = await serveSocket(path, async () => (fails ? { ...bare, creation: async () => { throw new Error("the line is down"); } } : bare));
      const s = await socketPort(path), files = new Map<string, string>();
      const launch = homeLaunch({ read: (p) => files.get(p) ?? null, create: (p, t) => { files.set(p, t); }, replace: (p, t) => { files.set(p, t); }, remove: (p) => { files.delete(p); }, time: () => NOW }, "/l", { p: "p", s: "m" });
      try {
        launch.begin("ws", "1");
        expect((await launch.release(s.port, NOW + RELEASE_MS - 1)).no).toContain(fails ? "could not be asked what became of it (the line is down)" : "it is less than 90 s old");
        const r = await launch.release(s.port, NOW + RELEASE_MS);
        expect({ fails, freed: files.size === 0, note: /^decided: lead launch release: /.test(r.note) }).toEqual({ fails, freed: !fails, note: !fails });
      } finally { await s.close(); stop(); }
    }
  });
  test("after the socket is gone, each request fails at once", async () => {
    const path = join(dir, "j.sock"), stop = await serveSocket(path, port, () => {}, async () => 0);
    const s = await socketPort(path);
    stop();
    await new Promise((ok) => setTimeout(ok, 30));
    const t = Date.now();
    await expect(s.port.agents("ls")).rejects.toThrow("closed the socket");
    await expect(s.run({ argv: ["status"], cfg: worldConfig(), agentId: "", taskActor: "" }, () => {}, () => {})).rejects.toThrow("closed the socket");
    expect(Date.now() - t).toBeLessThan(500);
    expect(VERSION).toBeGreaterThan(4);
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
