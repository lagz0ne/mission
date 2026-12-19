import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlugin } from "../server/plugin.ts";

const root = mkdtempSync(join(realpathSync(tmpdir()), "alias-"));
const config = join(root, "config.json");
writeFileSync(config, JSON.stringify({ projects: { alpha: root } }));
const hooks: Record<string, Function> = {};
const stop = startPlugin({
  addHook(name, handler) { hooks[name] = handler; return () => {}; },
  handle: (() => {}) as any,
}, { MISSION_ISOLATED_ROOT: root, MISSION_SOCKET: join(root, "sock"), MISSION_CONFIG: config, HOME: root });
afterAll(() => { stop(); rmSync(root, { recursive: true, force: true }); });

function open(agentId: string, provider: string, get: () => Promise<unknown>, linked = false, purpose = "interactive", lead = true) {
  const labels = lead ? { role: "lead", project: "alpha", mission: "probe", ...(linked && { missionLink: "home" }) } : {};
  return hooks["agent.open.before"]({ request: {
    agentId, provider, reason: "create", purpose, cwd: root, workspaceId: "ws", labels,
    env: {}, tools: [], mcpServers: {}, appendSystemPrompt: [],
  } }, { paseo: { config: { get } } });
}

const settings = (lead: any) => join(lead.env.CLAUDE_CONFIG_DIR, "settings.json");
const declaration = (provider: string, base: string) => async () => ({ config: { providers: { [provider]: { extends: base } } } });

for (const linked of [false, true]) {
  for (const purpose of ["interactive", "history"]) {
    test("Claude aliases exclude parent rules on " + (linked ? "linked " : "local ") + purpose + " opens", async () => {
      const id = purpose + linked;
      const lead = await open(id, "cedar", declaration("cedar", "claude"), linked, purpose);
      expect(JSON.parse(readFileSync(settings(lead), "utf8")).claudeMdExcludes).toContain(join(realpathSync(tmpdir()), "CLAUDE.md"));
      const builtin = await open(id, "claude", async () => { throw new Error("unexpected read"); }, linked, purpose);
      expect(lead.env.HOME).not.toBe(builtin.env.HOME);
    });
  }
}

test("an alias follows the current base even when the name suggests Claude", async () => {
  const provider = "claude-shaped";
  for (const base of ["acp", "codex"]) {
    expect(existsSync(settings(await open("change", provider, declaration(provider, base))))).toBe(false);
  }
  expect(existsSync(settings(await open("change", provider, declaration(provider, "claude"))))).toBe(true);
});

test("a missing declaration keeps exclusions, but a failed lookup stops the launch and closes its command", async () => {
  const first = await open("missing", "cedar", async () => ({ config: { providers: {} } }), true);
  expect(existsSync(settings(first))).toBe(true);
  const dir = first.env.PATH.split(":")[0];
  expect(existsSync(join(dir, "socket"))).toBe(true);
  const fail = async () => { throw new Error("private configuration"); };
  await expect(open("missing", "cedar", fail, true)).rejects.toThrow("could not read the provider declaration");
  expect(existsSync(dir)).toBe(false);
});

test("ordinary chats and built-in providers bypass the config lookup", async () => {
  let reads = 0;
  const count = async () => { reads++; return { config: { providers: {} } }; };
  await open("ordinary", "spruce", count, false, "interactive", false);
  await open("builtin", "codex", count);
  await open("builtin", "claude", count);
  expect(reads).toBe(0);
});
