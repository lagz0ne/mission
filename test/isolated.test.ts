import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlugin } from "../server/plugin.ts";
import { TOOLS } from "../server/tools.ts";

const root = mkdtempSync(join(tmpdir(), "clean lead "));
const hooks: Record<string, Function> = {};
let stop: () => void;
beforeAll(() => {
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({ projects: { alpha: root } }));
  stop = startPlugin({
    addHook(name, handler) { hooks[name] = handler; return () => {}; },
    handle: (() => () => {}) as any,
  }, { MISSION_ISOLATED_ROOT: root, MISSION_SOCKET: join(root, "sock"), MISSION_CONFIG: config, HOME: root });
});
afterAll(() => { stop(); rmSync(root, { recursive: true, force: true }); });

const personal = { HOME: "/personal", BASH_ENV: "personal", CODEX_HOME: "personal", PERSONAL: "personal" };
async function open(provider: string, reason: string, extra = {}) {
  const labels = { role: "lead", project: "alpha", mission: "probe" };
  return hooks["agent.open.before"]({ request: {
    agentId: "probe", provider, reason, labels, cwd: root, purpose: "interactive",
    env: personal, tools: [{ name: "personal" }], mcpServers: { personal: {} }, appendSystemPrompt: ["personal"], ...extra,
  } }, {});
}

for (const provider of ["claude", "codex", "copilot", "opencode", "pi", "omp", "custom/acp"]) {
  test(`${provider} open filters plugin context and the launched process environment`, async () => {
    const first = await open(provider, "create");
    expect(first.appendSystemPrompt).toHaveLength(1);
    expect(first.appendSystemPrompt[0]).toContain("Your mission rules");
    expect(first.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map(t => t.name));
    expect(first.mcpServers).toEqual({});
    expect(first.env.HOME.startsWith(root + "/")).toBe(true);
    expect(existsSync(first.env.HOME)).toBe(true);
    for (const reason of ["resume", "refresh", "import"]) {
      const again = await open(provider, reason);
      expect(again.env).toEqual(first.env);
      expect(again.wrap).toEqual(first.wrap);
    }
    const [cmd, ...args] = first.wrap;
    const run = spawnSync(cmd, [...args, "/usr/bin/env"], { env: { ...personal, ...first.env }, encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).not.toContain("personal");
    expect(run.stdout).toContain("HOME=" + first.env.HOME + "\n");
  });
}

test("provider change and different agents have separate state", async () => {
  const first = await open("codex", "create");
  expect((await open("claude", "resume")).env.HOME).not.toBe(first.env.HOME);
  expect((await open("codex", "resume", { agentId: "../../other" })).env.HOME).not.toBe(first.env.HOME);
});

test("regular chats retain their context", async () => {
  const chat = await open("custom", "create", { labels: {} });
  expect(chat.env).toEqual(personal);
  expect(chat.wrap).toBeUndefined();
});

test("an existing wrapper cannot silently bypass the clean launch", async () => {
  await expect(open("custom", "create", { wrap: ["another-wrapper"] })).rejects.toThrow("cannot replace");
});

test("linked leads keep their Mission shim without inheriting the caller's PATH", async () => {
  const linked = await open("custom", "create", {
    labels: { role: "lead", missionLink: "home" }, workspaceId: "ws", env: { PATH: "/personal" },
  });
  expect(linked.env.PATH).not.toContain("/personal");
  expect(existsSync(join(linked.env.PATH.split(":")[0], "mission"))).toBe(true);
  expect(linked.wrap).toContain("PATH=" + linked.env.PATH);
  expect(linked.appendSystemPrompt).toEqual([]);
  expect(linked.tools.length).toBeGreaterThan(0);
});
