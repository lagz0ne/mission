import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPlugin } from "../server/plugin.ts";
import { isolatedOpen } from "../server/isolated.ts";
import type { Call } from "../server/mission-link.ts";
import { TOOLS } from "../server/tools.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

const root = mkdtempSync(join(realpathSync(tmpdir()), "clean lead "));
const hooks: Record<string, Function> = {};
const handlers: Record<string, Function> = {};
let stop: () => void;
beforeAll(() => {
  const config = join(root, "config.json");
  writeFileSync(config, JSON.stringify({ projects: { alpha: root } }));
  stop = startPlugin({
    addHook(name, handler) { hooks[name] = handler; return () => {}; },
    handle: ((contract: { name: string }, handler: Function) => { handlers[contract.name] = handler; }) as any,
  }, { MISSION_ISOLATED_ROOT: root, MISSION_SOCKET: join(root, "sock"), MISSION_CONFIG: config, HOME: root });
});
afterAll(() => { stop(); rmSync(root, { recursive: true, force: true }); });

const personal = { HOME: "/personal", BASH_ENV: "personal", CODEX_HOME: "personal", PI_CODING_AGENT_DIR: "personal", PERSONAL: "personal" };
async function open(provider: string, reason: string, extra = {}) {
  const labels = { role: "lead", project: "alpha", mission: "probe" };
  const get = async () => ({ config: { providers: { [provider]: { extends: "acp" } } } });
  return hooks["agent.open.before"]({ request: {
    agentId: "probe", provider, reason, labels, cwd: root, purpose: "interactive",
    // Paseo supplies empty tool and server lists to each plugin, then merges their outputs.
    env: personal, tools: [], mcpServers: {}, appendSystemPrompt: ["personal"], ...extra,
  } }, { paseo: { config: { get } } });
}

test("Codex starts with an existing private CODEX_HOME and keeps its state on reopen", async () => {
  const first = await open("codex", "create", { agentId: "fresh-codex" });
  const dir = first.env.CODEX_HOME;
  expect(statSync(first.env.HOME).mode & 0o077).toBe(0);
  expect(dir).toBe(join(first.env.HOME, ".codex"));
  expect(statSync(dir).isDirectory()).toBe(true);
  expect(statSync(dir).mode & 0o077).toBe(0);
  writeFileSync(join(dir, "saved"), "scratch");
  const resumed = await open("codex", "resume", { agentId: "fresh-codex" });
  expect(existsSync(join(resumed.env.CODEX_HOME, "saved"))).toBe(true);
});

for (const provider of ["claude", "codex", "copilot", "opencode", "pi", "omp", "custom/acp"]) {
  test(`${provider} open filters the incoming prompt and the launched process environment`, async () => {
    const first = await open(provider, "create");
    expect(first.appendSystemPrompt).toHaveLength(1);
    expect([first.env.MISSION_KEY, first.env.HUBQ_FROM]).toEqual(["alpha/probe", "alpha/probe"]);
    expect(first.appendSystemPrompt[0]).toContain("Your mission rules");
    expect(first.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map(t => t.name));
    expect(first.mcpServers).toEqual({});
    expect(first.env.HOME.startsWith(root + "/")).toBe(true);
    expect(existsSync(first.env.HOME)).toBe(true);
    const piDir = join(first.env.HOME, ".pi", "agent");
    expect(first.env.PI_CODING_AGENT_DIR).toBe(piDir);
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
    expect(run.stdout).toContain("PI_CODING_AGENT_DIR=" + piDir + "\n");
    expect(run.stdout).toContain("MISSION_KEY=alpha/probe\n");
    expect(run.stdout).toContain("HUBQ_FROM=alpha/probe\n");
  });
}

test("an extra env never replaces an isolated value", () => {
  const got = isolatedOpen({ agentId: "extra", provider: "codex", cwd: root, labels: {}, purpose: "interactive", env: {}, tools: [], mcpServers: {} } as any, root, undefined, false,
    { HOME: "/personal", PATH: "/personal", MISSION_KEY: "alpha/probe" });
  expect(got.env.HOME.startsWith(root + "/")).toBe(true);
  expect(got.env.PATH).not.toContain("/personal");
  expect(got.env.MISSION_KEY).toBe("alpha/probe");
  expect((got.wrap ?? []).filter((a: string) => a.startsWith("HOME="))).toEqual(["HOME=" + got.env.HOME]);
});

test("a linked lead's launched shell names its mission from its labels", async () => {
  const lead = await open("codex", "create", { agentId: "linked-key", workspaceId: "key-ws", labels: { role: "lead", missionLink: "home", project: "ops", mission: "probe" } });
  const [cmd, ...args] = lead.wrap;
  const run = spawnSync(cmd, [...args, "/usr/bin/env"], { env: personal, encoding: "utf8" });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("MISSION_KEY=ops/probe\n");
  expect(run.stdout).toContain("HUBQ_FROM=ops/probe\n");
  await hooks["agent.archive.after"]({ agent: { id: "linked-key" } }, {});
});

for (const linked of [false, true]) {
  test(`history resumes the ${linked ? "linked" : "local"} lead's provider home without interactive tools`, async () => {
    const extra = linked ? { labels: { role: "lead", missionLink: "home" }, workspaceId: "history-ws" } : {};
    const lead = await open("codex", "create", extra);
    const history = await open("codex", "resume", { ...extra, purpose: "history" });
    expect(history.env.HOME).toBe(lead.env.HOME);
    expect(history.wrap).toContain("HOME=" + lead.env.HOME);
    expect(history.tools).toEqual([]);
    expect(history.appendSystemPrompt).toEqual([]);
    expect(history.mcpServers).toEqual({});
    expect(history.env.PATH).not.toContain(lead.env.PATH.split(":")[0]);
  });
}

test("isolated local shell uses only its own ledger without a login PATH", async () => {
  const agents = join(root, ".paseo", "agents", "local");
  mkdirSync(agents, { recursive: true });
  // a lead as mission start makes it: its labels, and the tag that names its mission (roles-build.2)
  writeFileSync(join(agents, "shell.json"), JSON.stringify({ labels: { project: "alpha", mission: "probe", role: "lead" }, metadata: { mission: { key: "alpha/probe" } } }));
  const lead = await open("custom/acp", "create", { agentId: "shell" });
  const run = async (...args: string[]) => {
    const p = Bun.spawn([...lead.wrap, "/bin/sh", "-c", 'exec mission "$@"', "sh", ...args],
      { cwd: root, env: personal, stdout: "pipe", stderr: "pipe" });
    return { out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text(), code: await p.exited };
  };
  const road = await run("road", "alpha/probe", "--all");
  expect(road.err).toBe("");
  expect(road.code).toBe(0);
  expect(road.out).toContain("alpha/probe");
  expect((await run("road", "alpha/other")).code).toBe(1);
  expect((await run("rules", "alpha/probe")).out).toContain("Plan the work. Check the result. Report to the human.");
  expect((await run("log", "alpha/other", "-", "wrong mission")).code).toBe(1);
  expect((await run("log", "alpha/probe", "-", "shell note")).code).toBe(0);
  expect((await run("leg", "alpha/probe", "x", "now", "no")).err).toContain("outside this isolated shell");
  // The client rejects --verify. The listener must also refuse it on its own.
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = connect(join(lead.env.PATH.split(":")[0], "socket"));
    let data = "";
    socket.setEncoding("utf8").on("data", chunk => { data += chunk; });
    socket.on("end", () => resolve(data)).on("error", reject);
    socket.write(JSON.stringify({ cmd: "ledger", input: { mission: "alpha/probe", verify: true } }) + "\n");
  });
  expect(JSON.parse(reply).exit).toBe(1);
  const check = 'test "$MISSION_IN_CHECK" = 1 && test "$CODEX_HOME" = "$HOME/.codex" && test -f "$HOME/ready"';
  expect((await run("open", "alpha/probe", "shell-check", "check", "--check", check)).code).toBe(0);
  expect((await run("ledger", "alpha/probe")).out).toContain("shell-check");
  writeFileSync(join(lead.env.HOME, "ready"), "");
  const closed = await run("close", "alpha/probe", "shell-check", "done");
  expect(closed.code).toBe(0);
  expect(closed.out).toMatch(/check at close .*: ok/);
  const switched = await open("codex", "resume", { agentId: "shell" });
  expect((await run("road", "alpha/probe")).code).not.toBe(0);
  await hooks["agent.archive.after"]({ agent: { id: "shell" } });
  expect(existsSync(switched.env.PATH.split(":")[0])).toBe(false);
});

test("losing the lead role or a verified checkout revokes the old command", async () => {
  const agentId = "demoted";
  const lead = await open("codex", "create", { agentId });
  await open("codex", "resume", { agentId, labels: {} });
  expect(existsSync(lead.env.PATH.split(":")[0])).toBe(false);
  const again = await open("codex", "create", { agentId });
  await expect(open("codex", "resume", { agentId, cwd: "/unrelated" })).rejects.toThrow("verify");
  expect(existsSync(again.env.PATH.split(":")[0])).toBe(false);
});

test("isolated local tools run ledger checks in the lead's clean home", async () => {
  const dir = join(root, ".paseo", "agents", "local");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "probe.json"), JSON.stringify({ labels: { project: "alpha", mission: "probe", role: "lead" }, metadata: { mission: { key: "alpha/probe" } } }));
  const lead = await open("codex", "create");
  const tool = lead.tools.find((t: { name: string }) => t.name === "mission_open");
  const result = await tool.execute({
    mission: "alpha/probe", stream: "local-check", text: "check isolation",
    check: [
      'test "$HOME" = "$PWD/' + lead.env.HOME.slice(root.length + 1) + '"',
      'test "$CODEX_HOME" = "$HOME/.codex"',
      'test "$PASEO_AGENT_ID" = probe',
      'test -z "$PASEO_HOME"',
      'test "$MISSION_IN_CHECK" = 1',
      'mission road alpha/probe >/dev/null',
      '! mission log alpha/probe - "from check"',
      'touch check-result',
    ].join(" && ") + "; exit 1",
  }, { agent: { id: "probe", cwd: root } });
  expect(result.isError).toBe(false);
  expect(existsSync(join(root, "check-result"))).toBe(true);
});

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

test("isolated local MCP exposes only granted home HTTP servers and checks each request", async () => {
  const file = join(root, "config.json"), agentId = "local-grants";
  const seen: string[] = [];
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    seen.push([req.method, new URL(req.url).pathname, req.headers.has("authorization"), req.headers.has("cookie")].join(" "));
    return new Response("pong", { headers: { "mcp-session-id": "session", "set-cookie": "omit=1" } });
  } });
  const url = `http://127.0.0.1:${upstream.port}/fixed`;
  const allow = { host: "home", url, missions: ["alpha/*"] };
  const configure = (granted: typeof allow) => writeFileSync(file, JSON.stringify({ projects: { alpha: root }, mcp: {
    granted, paseo: allow, denied: { ...allow, missions: ["alpha/other"] }, remote: { ...allow, host: "elsewhere" },
    stdio: { host: "home", command: "unused", missions: ["alpha/*"] },
  } }));
  try {
    configure(allow);
    const session = await open("custom", "create", { agentId, mcpServers: { personal: { type: "stdio", command: "personal" } } });
    expect(Object.keys(session.mcpServers)).toEqual(["granted"]);
    const server = session.mcpServers.granted;
    expect(server.url).not.toBe(url);
    const ping = () => fetch(server.url, { method: "POST", headers: { ...server.headers, cookie: "private=1" }, body: "{}" });
    expect((await fetch(server.url)).status).toBe(403);
    const answer = await ping();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("mcp-session-id")).toBe("session");
    expect(answer.headers.has("set-cookie")).toBe(false);
    expect(await answer.text()).toBe("pong");
    expect((await fetch(server.url, { method: "DELETE", headers: server.headers })).status).toBe(200);
    configure({ ...allow, missions: ["alpha/other"] });
    expect((await ping()).status).toBe(403);
    configure({ ...allow, url: url + "-changed" });
    expect((await ping()).status).toBe(403);
    configure(allow);
    await open("custom", "resume", { agentId, labels: {} });
    await expect(ping()).rejects.toThrow();
    expect(seen).toEqual(["POST /fixed false false", "DELETE /fixed false false"]);
  } finally {
    await hooks["agent.archive.after"]({ agent: { id: agentId } });
    writeFileSync(file, JSON.stringify({ projects: { alpha: root } }));
    await upstream.stop(true);
  }
});

test("an isolated lead cannot fall through to personal settings on a mismatched checkout", async () => {
  const labels = { role: "lead", project: "other", mission: "probe" };
  for (const purpose of ["interactive", "history"]) {
    await expect(open("codex", "resume", { labels, purpose })).rejects.toThrow("verify the lead's project");
  }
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
  expect(linked.appendSystemPrompt).toEqual([linkedLeadSkill]);
  expect(linked.tools.length).toBeGreaterThan(0);
});

for (const linked of [false, true]) {
  test(`Pi MCP overrides block history and retire the command on a failed ${linked ? "linked" : "local"} reopen`, async () => {
    const lead = { agentId: "pi-" + linked, ...(linked ? { workspaceId: "pi-ws", labels: { role: "lead", missionLink: "home" } } : {}) };
    const first = await open("pi", "create", lead);
    const dir = first.env.PATH.split(":")[0];
    const agent = first.env.PI_CODING_AGENT_DIR;
    mkdirSync(agent, { recursive: true });
    const file = join(agent, "mcp.json");
    writeFileSync(file, "{}");
    await expect(open("pi", "resume", { ...lead, purpose: "history" })).rejects.toThrow(".pi/agent/mcp.json");
    expect(existsSync(join(dir, "socket"))).toBe(true);
    await expect(open("pi", "resume", lead)).rejects.toThrow(".pi/agent/mcp.json");
    expect(existsSync(dir)).toBe(false);
    rmSync(file);
    const again = await open("pi", "resume", lead);
    expect(again.env.PI_CODING_AGENT_DIR).toBe(agent);
    expect(existsSync(join(again.env.PATH.split(":")[0], "socket"))).toBe(true);
  });

  test(`linked Codex rules block history and retire the command on a failed ${linked ? "linked" : "local"} interactive reopen`, async () => {
    const lead = { agentId: "rules-" + linked, ...(linked ? { workspaceId: "rules-ws", labels: { role: "lead", missionLink: "home" } } : {}) };
    const first = await open("codex", "create", lead);
    const dir = first.env.PATH.split(":")[0];
    const rules = join(first.env.CODEX_HOME, "AGENTS.md");
    const other = join(root, "outside-" + linked);
    writeFileSync(other, "scratch");
    symlinkSync(other, rules);
    await expect(open("codex", "resume", { ...lead, purpose: "history" })).rejects.toThrow(".codex/AGENTS.md");
    expect(existsSync(join(dir, "socket"))).toBe(true);
    await expect(open("codex", "resume", lead)).rejects.toThrow(".codex/AGENTS.md");
    expect(existsSync(dir)).toBe(false);
    rmSync(rules);
    const again = await open("codex", "resume", lead);
    expect(again.env.HOME).toBe(first.env.HOME);
    expect(existsSync(join(again.env.PATH.split(":")[0], "socket"))).toBe(true);
  });

  test(`an unsafe home blocks history and interactive reopens of a ${linked ? "linked" : "local"} lead`, async () => {
    const lead = { agentId: "paths-" + linked, ...(linked ? { workspaceId: "paths-ws", labels: { role: "lead", missionLink: "home" } } : {}) };
    const first = await open("codex", "create", lead);
    const dir = first.env.PATH.split(":")[0];
    expect(existsSync(join(dir, "socket"))).toBe(true);
    chmodSync(first.env.HOME, 0o750);
    try {
      await expect(open("codex", "resume", { ...lead, purpose: "history" })).rejects.toThrow("private home");
      await expect(open("codex", "resume", lead)).rejects.toThrow("private home");
      expect(existsSync(dir)).toBe(false);
    } finally { chmodSync(first.env.HOME, 0o700); }
    const again = await open("codex", "resume", lead);
    expect(again.env.HOME).toBe(first.env.HOME);
    expect(existsSync(join(again.env.PATH.split(":")[0], "socket"))).toBe(true);
  });
}

test("a failed Claude reopen revokes the linked command until recovery", async () => {
  const linked = { agentId: "claude-reopen", workspaceId: "claude-ws", labels: { role: "lead", missionLink: "home" } };
  const first = await open("claude", "create", linked);
  const dir = first.env.PATH.split(":")[0];
  expect(existsSync(join(dir, "socket"))).toBe(true);
  const moved = join(root, "new-parent", "checkout");
  mkdirSync(moved, { recursive: true });
  await expect(open("claude", "resume", { ...linked, cwd: moved })).rejects.toThrow("do not match");
  expect(existsSync(dir)).toBe(false);
  const again = await open("claude", "resume", linked);
  expect(again.env.HOME).toBe(first.env.HOME);
  expect(existsSync(join(again.env.PATH.split(":")[0], "socket"))).toBe(true);
});

test("isolated linked leads get only Mission grants and run checks in their clean home", async () => {
  const agent = "linked-probe";
  const abort = new AbortController();
  await handlers["mission.link"]({ agent }, {
    signal: abort.signal,
    push: async ({ id, tool }: Call) => {
      const result = tool === "mcp.list"
        ? { text: JSON.stringify(["granted"]), isError: false }
        : await handlers["mission.check"]({ agent, id, seconds: "5" })
          .then(({ rc, out }: { rc: number; out: string }) => ({ text: out, isError: rc !== 0 }));
      await handlers["mission.reply"]({ agent, id, result });
    },
  });
  try {
    const lead = await open("custom", "resume", {
      agentId: agent, workspaceId: "linked-ws", labels: { role: "lead", missionLink: "home" },
      mcpServers: { personal: { type: "stdio", command: "personal" } },
    });
    expect(Object.keys(lead.mcpServers)).toEqual(["granted"]);
    expect(lead.appendSystemPrompt).toEqual([linkedLeadSkill]);
    const tool = lead.tools.find((item: { name: string }) => item.name === "mission_open");
    const result = await tool.execute({
      mission: "alpha/probe", stream: "scratch", check: 'printf "%s" "$HOME"',
    }, { agent: { id: agent } });
    expect(result).toEqual({ isError: false, text: lead.env.HOME });
  } finally {
    abort.abort();
    await hooks["agent.archive.after"]({ agent: { id: agent } }, {});
  }
});
