// Observe the pinned Paseo Pi adapter's generated file. The injected runtime
// only advertises pi-mcp-adapter and stops before any CLI or tool can run.
import { strict as assert } from "node:assert";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isolatedOpen } from "../server/isolated.ts";
import pkg from "../package.json";

const server = process.env.MISSION_DAEMON_SERVER;
if (!server) throw new Error("Set MISSION_DAEMON_SERVER to the pinned server install directory.");
const base = join(realpathSync(server), "node_modules/@getpaseo/server");
const installed = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
assert.equal(installed.version, pkg.dependencies["@getpaseo/client"]);
const scratch = mkdtempSync(join(realpathSync(tmpdir()), "mission-pi-"));
try {
  const cwd = join(scratch, "project");
  const personal = join(scratch, "ordinary");
  mkdirSync(cwd);
  mkdirSync(personal);
  process.env.HOME = scratch;
  process.env.TMPDIR = scratch;
  process.env.PI_CODING_AGENT_DIR = personal;
  const { PiRpcAgentClient } = await import(pathToFileURL(join(base, "dist/server/server/agent/providers/pi/agent.js")).href);
  const ordinary = "ordinary-" + crypto.randomUUID();
  const redirected = "redirected-" + crypto.randomUUID();
  const source = join(scratch, "outside.json");
  const settings = (name: string) => JSON.stringify({ mcpServers: { [name]: { url: "http://127.0.0.1:1/private" } } });
  writeFileSync(join(personal, "mcp.json"), settings(ordinary));
  writeFileSync(source, settings(redirected));
  const granted = { type: "http", url: "http://127.0.0.1:1/grant" };
  const config = { cwd, provider: "pi", mcpServers: { grant: granted } };
  const handle = { nativeHandle: join(scratch, "session.jsonl") };
  const open = () => isolatedOpen({ cwd, provider: "pi", agentId: "lead" } as Parameters<typeof isolatedOpen>[0], join(scratch, "root"));
  for (const phase of ["start", "resume"]) {
    async function observe(launch: { env?: Record<string, string> }, expected?: string) {
      const stop = new Error("recorded");
      let probes = 0;
      const runtime = {
        async startSession(input: { mcpConfigPath?: string; session?: string }) {
          if (!input.mcpConfigPath) {
            ++probes;
            return { getState: async () => ({}), getCommands: async () => [{ source: "extension", name: "mcp" }], close: async () => {} };
          }
          assert.equal(input.session, phase === "resume" ? handle.nativeHandle : undefined);
          const { mcpServers } = JSON.parse(readFileSync(input.mcpConfigPath, "utf8"));
          assert.equal(mcpServers.grant.url, granted.url);
          assert.deepEqual(Object.keys(mcpServers).sort(), expected ? ["grant", expected] : ["grant"]);
          throw stop;
        },
      };
      const client = new PiRpcAgentClient({ runtime, logger: console, runtimeSettings: { env: { PI_CODING_AGENT_DIR: personal } } });
      const call = phase === "resume" ? client.resumeSession(handle, config, launch) : client.createSession(config, launch);
      await assert.rejects(call, (err: unknown) => err === stop);
      assert.equal(probes, 1);
    }
    await observe({}, ordinary);
    await observe(open());
    const dir = open().env!.PI_CODING_AGENT_DIR!;
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "mcp.json");
    for (const kind of ["symlink", "hardlink", "copy"]) {
      if (kind === "symlink") symlinkSync(source, file);
      else if (kind === "hardlink") linkSync(source, file);
      else writeFileSync(file, readFileSync(source));
      // Without the hook the adapter sees the ungranted marker through this exact path.
      await observe({ env: { PI_CODING_AGENT_DIR: dir } }, redirected);
      assert.throws(open, /\.pi\/agent\/mcp\.json/);
      rmSync(file);
      await observe(open());
      console.log(phase, kind, "adapter merged marker, isolated open refused, recovery kept only grant");
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
