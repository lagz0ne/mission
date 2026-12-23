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
  return ((await r.json()) as { error?: { code: number } }).error;
};

test("remote shim and HTTP refuse retired file tools before execution", async () => {
  for (const name of ["claim", "free", "who"]) {
    const r = await shim([name, "proj/remote", "a.ts"]);
    expect(r.code).toBe(1);
    expect(r.err.split("On this host: ")[1]).not.toMatch(/\b(claim|free|who)\b/);
    expect((await call(name, { mission: "proj/remote", paths: ["a.ts"], leg: "build" }))?.code).toBe(-32602);
  }
  expect(ran).toEqual([]);
});
