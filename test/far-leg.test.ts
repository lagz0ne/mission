// far: claim and free take a leg on far hosts and through the MCP tools. The mission command on another host
// (server/lead-shim.ts SHIM) and the lead tools (shared/lead-tools.ts) pass --leg on to the command at home. The runner of
// mission mcp is swapped: the test sees the words home would run.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { type LeadMcp, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { installShimVia } from "../server/lead-shim.ts";
import type { TermRun } from "../server/term-run.ts";
import { HTTP_TOOLS, LINK_TOOLS, TOOLS } from "../shared/lead-tools.ts";

const dir = mkdtempSync(join(tmpdir(), "far-leg-")), wt = join(dir, "wt"), bin = join(dir, ".local", "share", "mission", "bin", "mission");
const bunDir = join(dir, "bun-bin");
mkdirSync(bunDir, { recursive: true });
symlinkSync(process.execPath, join(bunDir, "bun"));
const term: TermRun = async (script, args, input) => { const r = spawnSync("sh", ["-c", script, "sh", ...args], { input, encoding: "utf8", env: { HOME: dir, PATH: "/usr/bin:/bin" } }); return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() }; };
const tokens = tokenStore(join(dir, "tokens.json"));
const ran: string[][] = [];
const run: Run = async (argv) => { ran.push(argv); return { code: 0, out: `ran ${argv.join(" ")}\n`, err: "" }; };
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
let srv: LeadMcp, url = "", token = "";

beforeAll(async () => {
  mkdirSync(wt, { recursive: true });
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`;
  token = tokens.mint({ mission: "proj/remote", agentId: "agent-far", serverId: "srv_far", name: "far" });
  await installShimVia(term, { agentId: "agent-far", url, token, mission: "proj/remote", cwd: wt });
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

const shim = (argv: string[]): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const p = spawn(bin, argv, { cwd: wt, env: { PATH: `${bunDir}:/usr/bin:/bin`, HOME: dir, MISSION_LEAD_ID: "agent-far" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err }));
});
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  return ((await r.json()) as { result: { content: { text: string }[]; isError: boolean } }).result;
};

test("a far lead's claim and free with --leg reach home with the leg", async () => {
  const cases: [string[], string[]][] = [
    [["claim", "proj/remote", "a.ts", "b/", "--leg", "build"], ["claim", "proj/remote", "a.ts", "b/", "--leg", "build"]],
    [["claim", "--leg", "build", "proj/remote", "a.ts"], ["claim", "proj/remote", "a.ts", "--leg", "build"]],
    [["free", "proj/remote", "--leg", "build"], ["free", "proj/remote", "--leg", "build"]],
    [["free", "proj/remote", "a.ts", "--leg", "build"], ["free", "proj/remote", "a.ts", "--leg", "build"]],
    [["free", "proj/remote", "--all", "--leg", "build"], ["free", "proj/remote", "--all", "--leg", "build"]],
  ];
  for (const [words, want] of cases) {
    ran.length = 0;
    const r = await shim(words);
    expect({ words, code: r.code, err: r.err }).toEqual({ words, code: 0, err: "" });
    expect(ran).toEqual([want]);
  }
});

test("a far lead's claim and free without --leg stay as they were", async () => {
  const cases: [string[], string[]][] = [
    [["claim", "proj/remote", "a.ts"], ["claim", "proj/remote", "a.ts"]],
    [["free", "proj/remote", "a.ts"], ["free", "proj/remote", "a.ts"]],
    [["free", "proj/remote", "--all"], ["free", "proj/remote", "--all"]],
  ];
  for (const [words, want] of cases) {
    ran.length = 0;
    const r = await shim(words);
    expect({ words, code: r.code, err: r.err }).toEqual({ words, code: 0, err: "" });
    expect(ran).toEqual([want]);
  }
});

test("a far lead's free with nothing to free, or --leg with no leg, is a usage error and runs nothing", async () => {
  for (const words of [["free", "proj/remote"], ["claim", "proj/remote", "a.ts", "--leg"], ["claim", "proj/remote", "--leg", "build"]]) {
    ran.length = 0;
    const r = await shim(words);
    expect({ words, code: r.code }).toEqual({ words, code: 2 });
    expect(ran).toEqual([]);
  }
});

test("the claim and free tools list a leg, for every lead's tools", () => {
  for (const list of [TOOLS, HTTP_TOOLS, LINK_TOOLS]) {
    for (const name of ["claim", "free"]) {
      const t = list.find((x) => x.name === name);
      expect(t?.props.leg?.type).toBe("string");
    }
  }
});

test("the MCP claim and free tools pass the leg to the command at home", async () => {
  const cases: [string, Record<string, unknown>, string[]][] = [
    ["claim", { mission: "proj/remote", paths: ["a.ts", "b/"], leg: "build" }, ["claim", "proj/remote", "a.ts", "b/", "--leg", "build"]],
    ["free", { mission: "proj/remote", leg: "build" }, ["free", "proj/remote", "--leg", "build"]],
    ["free", { mission: "proj/remote", paths: ["a.ts"], leg: "build" }, ["free", "proj/remote", "a.ts", "--leg", "build"]],
    ["claim", { mission: "proj/remote", paths: ["a.ts"] }, ["claim", "proj/remote", "a.ts"]],
    ["free", { mission: "proj/remote", all: true }, ["free", "proj/remote", "--all"]],
  ];
  for (const [name, args, want] of cases) {
    ran.length = 0;
    const r = await call(name, args);
    expect({ name, args, isError: r.isError, text: r.content[0]?.text }).toEqual({ name, args, isError: false, text: `ran ${want.join(" ")}` });
    expect(ran).toEqual([want]);
  }
});

