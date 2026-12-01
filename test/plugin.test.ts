// The plugin as Paseo starts it, with a made-up Paseo around it: the hook that gives the tools, and the socket with
// the plugin's own way to run a command for the bin.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCheckProcess } from "../server/core/check.ts";
import { runCli } from "../server/core/cli.ts";
import { startPlugin } from "../server/plugin.ts";
import { socketPort } from "../server/socket.ts";
import { TOOLS } from "../server/tools.ts";
import { buildWorld, fixtures, ROOT, worldConfig } from "./world.ts";

const dir = mkdtempSync(join(tmpdir(), "mission-plugin-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the plugin", () => {
  const sock = join(dir, "p.sock"), hooks: Record<string, (payload: any, ctx: any) => Promise<any>> = {};
  let stop = (): void => {};
  beforeAll(async () => {
    buildWorld();
    // no daemon of this machine is named here: a command that needs Paseo fails, it reaches nothing real
    const env = { HOME: ROOT + "/home", PASEO_HOME: ROOT + "/home/.paseo", MISSION_CONFIG: ROOT + "/config.json", MISSION_SOCKET: sock };
    stop = startPlugin({ addHook: ((name: string, fn: any) => { hooks[name] = fn; return () => { delete hooks[name]; }; }) as any }, env);
    for (let i = 0; i < 100 && !existsSync(sock); i++) await new Promise((ok) => setTimeout(ok, 20));
  });
  test("an agent in a folder of a project gets the tools; another agent, and an open for the history, pass unchanged", async () => {
    const request = { agentId: "x", workspaceId: null, provider: "claude", cwd: join(ROOT, "proj", "alpha"), reason: "create", purpose: "interactive", title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {} };
    const got = await hooks["agent.open.before"]({ request }, {});
    expect(got.tools.map((t: any) => t.name)).toEqual(TOOLS.map((t) => t.name));
    expect(await hooks["agent.open.before"]({ request: { ...request, cwd: tmpdir() } }, {})).toBeUndefined();
    expect(await hooks["agent.open.before"]({ request: { ...request, purpose: "history" } }, {})).toBeUndefined();
  });
  test("the bin's command runs in the plugin with the same output as the core alone; a check does not run there", async () => {
    const cfg = worldConfig(), key = "alpha/" + fixtures().missions.alpha[0], s = await socketPort(sock);
    expect(s.sameCode).toBe(true);
    for (const argv of [["road", key], ["ledger", key], ["rules", key], ["road", "nope/x"]]) {
      const want = await runCli(argv, { cfg, check: runCheckProcess, paseo: async () => { throw new Error("no Paseo here"); } });
      let stdout = "", stderr = "";
      const code = await s.run({ argv, cfg, agentId: "", taskActor: "" }, (t) => { stdout += t; }, (t) => { stderr += t; });
      expect({ argv, stdout, stderr, code }).toEqual({ argv, stdout: want.stdout, stderr: want.stderr, code: want.code });
    }
    await expect(s.run({ argv: ["ledger", key, "--verify"], cfg, agentId: "", taskActor: "" }, () => {}, () => {})).rejects.toThrow("does not run in the plugin");
    await s.close();
  });
  test("when the plugin stops, its socket and its hook are gone", () => {
    stop();
    expect(existsSync(sock)).toBe(false);
    expect(Object.keys(hooks)).toEqual([]);
  });
});
