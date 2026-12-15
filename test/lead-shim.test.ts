// The mission command on other hosts (server/lead-shim.ts SHIM) against the lead MCP of home (server/lead-mcp.ts), with
// mission mcp's runner swapped: each lead command maps to its tool and back to the same words; out, err and the exit
// code come as the command gives them; writes need the lead (not a shell with no id, not a check); a read is not held by
// a write of the same lead (a check of close that reads the road); a revoked token removes its file; home not reached
// is "not run" (75 and the mark file), never a pass or a fail.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { type LeadMcp, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { SHIM } from "../server/lead-shim.ts";

const dir = mkdtempSync(join(tmpdir(), "lead-shim-")), wt = join(dir, "wt"), state = join(dir, "state"), bin = join(dir, "mission");
const leads = join(state, "mission", "leads");
const tokens = tokenStore(join(dir, "tokens.json"));
const ran: string[][] = [];
let hold: (() => void) | null = null;
const run: Run = async (argv) => {
  ran.push(argv);
  if (argv[0] === "close" && argv[2] === "held") await new Promise<void>((done) => { hold = done; });
  if (argv[0] === "close") return { code: 3, out: "closed out\n", err: "close err" };
  return { code: 0, out: `ran ${argv.join(" ")}\n`, err: "" };
};
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
let srv: LeadMcp, url = "";

const leadFile = (id: string, token: string, u = url): void => writeFileSync(join(leads, `${id}.json`), JSON.stringify({ url: u, token, mission: "proj/remote", cwd: wt }));

beforeAll(async () => {
  mkdirSync(join(wt, "sub"), { recursive: true });
  mkdirSync(leads, { recursive: true });
  writeFileSync(bin, SHIM);
  chmodSync(bin, 0o755);
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`;
  leadFile("agent-on-b", tokens.mint({ mission: "proj/remote", agentId: "agent-on-b", serverId: "srv_b", name: "hostb" }));
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

/** Runs the shim as a lead's shell on the host would: env over a clean one with bun on PATH. */
const shim = (argv: string[], env: Record<string, string> = { MISSION_LEAD_ID: "agent-on-b" }, cwd = wt): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const p = spawn(bin, argv, { cwd, env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, XDG_STATE_HOME: state, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err }));
});

test("each lead command goes to its tool and comes back as the same words", async () => {
  const cases: [string[], string[]][] = [
    [["road", "proj/remote"], ["road", "proj/remote"]],
    [["road", "proj/remote", "--all"], ["road", "proj/remote", "--all"]],
    [["leg", "proj/remote", "build", "now", "the build", "--after", "plan", "--waits", "a,b"], ["leg", "proj/remote", "build", "now", "the build", "--after", "plan", "--waits", "a,b"]],
    [["leg", "proj/remote", "build", "done"], ["leg", "proj/remote", "build", "done", ""]],
    [["leg", "proj/remote", "x", "next", "w", "--under", "", "--waits", ""], ["leg", "proj/remote", "x", "next", "w", "--under", "", "--waits", ""]],
    [["open", "--leg", "build", "proj/remote", "s1", "the work", "--check", "bun test a.test.ts", "--baseline-ok", "why"], ["open", "proj/remote", "s1", "the work", "--check", "bun test a.test.ts", "--leg", "build", "--baseline-ok", "why"]],
    [["log", "proj/remote", "s1", "started next: x"], ["log", "proj/remote", "s1", "started next: x"]],
    [["note", "proj/remote", "build", "found: it works"], ["note", "proj/remote", "build", "found: it works"]],
    [["claim", "proj/remote", "a.ts", "b/"], ["claim", "proj/remote", "a.ts", "b/"]],
    [["free", "proj/remote", "--all"], ["free", "proj/remote", "--all"]],
    [["free", "proj/remote", "a.ts"], ["free", "proj/remote", "a.ts"]],
    [["who"], ["who"]],
    [["who", "a.ts"], ["who", "a.ts"]],
    [["rules", "proj/remote"], ["rules", "proj/remote"]],
    [["send", "proj/other", "hello there", "--ask"], ["send", "proj/other", "hello there", "--ask"]],
  ];
  for (const [words, want] of cases) {
    ran.length = 0;
    const r = await shim(words);
    expect({ words, code: r.code, err: r.err }).toEqual({ words, code: 0, err: "" });
    expect(ran).toEqual([want]);
    expect(r.out).toBe(`ran ${want.join(" ")}\n`);
  }
});

test("with node and no bun on the host, the same", async () => {
  const node = Bun.which("node");
  if (node === null || dirname(node) === dirname(process.execPath)) { expect(node === null || dirname(node) === dirname(process.execPath)).toBe(true); return; }
  ran.length = 0;
  const r = await shim(["road", "proj/remote", "--all"], { MISSION_LEAD_ID: "agent-on-b", PATH: `${dirname(node)}:/usr/bin:/bin` });
  expect(r).toEqual({ code: 0, out: "ran road proj/remote --all\n", err: "" });
  expect(ran).toEqual([["road", "proj/remote", "--all"]]);
});

test("out, err and the exit code as the command gives them; a refusal of home is a fail", async () => {
  const c = await shim(["close", "proj/remote", "s1", "done at abc123"]);
  expect(c).toEqual({ code: 3, out: "closed out\n", err: "close err\n" });
  const other = await shim(["log", "proj/other", "s1", "t"]);
  expect(other.code).toBe(1);
  expect(other.err).toContain("writes only its own mission");
});

test("what runs at home only, and words it cannot map, run nothing", async () => {
  ran.length = 0;
  const start = await shim(["start", "proj/remote"]);
  expect(start.code).toBe(1);
  expect(start.err).toContain("start runs at home only");
  const two = await shim(["log", "proj/remote", "s1", "two", "words"]);
  expect(two.code).toBe(2);
  const flag = await shim(["road", "proj/remote", "--verify"]);
  expect(flag.code).toBe(2);
  expect(ran).toEqual([]);
});

test("a shell with no lead's id reads in the lead's worktree and writes nothing; a check reads only", async () => {
  const human = await shim(["road", "proj/remote"], {}, join(wt, "sub"));
  expect(human.code).toBe(0);
  ran.length = 0;
  const w = await shim(["log", "proj/remote", "s1", "x"], {}, join(wt, "sub"));
  expect(w.code).toBe(1);
  expect(w.err).toContain("only the lead does");
  const elsewhere = await shim(["road", "proj/remote"], {}, dir);
  expect(elsewhere.code).toBe(1);
  expect(elsewhere.err).toContain("no lead of this host works here");
  const inCheck = await shim(["log", "proj/remote", "s1", "x"], { MISSION_LEAD_ID: "agent-on-b", MISSION_IN_CHECK: "1" });
  expect(inCheck.code).toBe(1);
  expect(inCheck.err).toContain("a check only reads");
  expect(ran).toEqual([]);
});

test("a read is not held by a write of the same lead (a check of close that reads the road)", async () => {
  const closing = shim(["close", "proj/remote", "held", "done"]);
  for (let i = 0; i < 100 && hold === null; i++) await Bun.sleep(20);
  expect(hold).not.toBeNull();
  const read = await Promise.race([shim(["road", "proj/remote"]), Bun.sleep(10_000).then(() => null)]);
  hold?.();
  expect(read).toMatchObject({ code: 0, err: "" });
  expect((await closing).code).toBe(3);
});

test("a revoked token: the shim says so and removes the lead's file", async () => {
  leadFile("agent-old", tokens.mint({ mission: "proj/remote", agentId: "agent-old", serverId: "srv_b", name: "hostb" }));
  tokens.revoke((l) => l.agentId === "agent-old");
  const r = await shim(["road", "proj/remote"], { MISSION_LEAD_ID: "agent-old" });
  expect(r.code).toBe(1);
  expect(r.err).toContain("token is taken back");
  expect(existsSync(join(leads, "agent-old.json"))).toBe(false);
});

test("home not reached: 75 and the mark for the check, never a pass or a fail", async () => {
  const free = await new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => done(typeof a === "object" && a !== null ? a.port : 0)); }); });
  leadFile("agent-far", "tok-far", `http://127.0.0.1:${free}/mcp`);
  const mark = join(dir, "not-run");
  const r = await shim(["road", "proj/remote"], { MISSION_LEAD_ID: "agent-far", MISSION_NOT_RUN: mark });
  expect(r.code).toBe(75);
  expect(r.err).toContain("home not reached");
  expect(readFileSync(mark, "utf8")).toContain("home not reached");
}, 20_000);
