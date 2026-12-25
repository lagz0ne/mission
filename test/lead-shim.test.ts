// The mission command on other hosts (server/lead-shim.ts SHIM) against the lead MCP of home (server/lead-mcp.ts), with
// mission mcp's runner swapped: each lead command maps to its tool and back to the same words; out, err and the exit
// code come as the command gives them; writes need the lead (not a shell with no id, not a check); a read is not held by
// a write of the same lead (a check of close that reads the road); a revoked token removes its file; home not reached
// is "not run" (75 and the mark file), never a pass or a fail.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { type LeadMcp, serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { installShimVia, removeLeadFilesVia } from "../server/lead-shim.ts";
import type { TermRun } from "../server/term-run.ts";

const dir = mkdtempSync(join(tmpdir(), "lead-shim-")), wt = join(dir, "wt"), bin = join(dir, ".local", "share", "mission", "bin", "mission");
const leads = join(dir, ".local", "state", "mission", "leads");
/** bun as `bun` on the shim's PATH: the launcher runs `bun`, and on some machines this bun's file has another name (bun.exe) */
const bunDir = join(dir, "bun-bin");
mkdirSync(bunDir, { recursive: true });
symlinkSync(process.execPath, join(bunDir, "bun"));
/** a terminal on the host, here: sh runs the script with its words and stdin, with this test's HOME */
const term: TermRun = async (script, args, input) => { const r = spawnSync("sh", ["-c", script, "sh", ...args], { input, encoding: "utf8", env: { HOME: dir, PATH: "/usr/bin:/bin" } }); return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() }; };
const tokens = tokenStore(join(dir, "tokens.json"));
const ran: string[][] = [];
let hold: (() => void) | null = null;
const run: Run = async (argv) => {
  ran.push(argv);
  if (argv[0] === "close" && argv[2] === "held") await new Promise<void>((done) => { hold = done; });
  if (argv[0] === "close" && argv[2] === "slow") await Bun.sleep(1500);
  if (argv[0] === "close") return { code: 3, out: "closed out\n", err: "close err" };
  return { code: 0, out: `ran ${argv.join(" ")}\n`, err: "" };
};
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
let srv: LeadMcp, url = "";

const leadFile = (id: string, token: string, u = url): void => writeFileSync(join(leads, `${id}.json`), JSON.stringify({ url: u, token, mission: "proj/remote", cwd: wt }));

beforeAll(async () => {
  mkdirSync(join(wt, "sub"), { recursive: true });
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`;
  // as start --host does it: the command and the lead's token on a terminal's stdin
  await installShimVia(term, { agentId: "agent-on-b", url, token: tokens.mint({ mission: "proj/remote", agentId: "agent-on-b", serverId: "srv_b", name: "hostb" }), mission: "proj/remote", cwd: wt });
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

/** Runs the shim as a lead's shell on the host would: env over a clean one with bun on PATH. */
const shim = (argv: string[], env: Record<string, string> = { MISSION_LEAD_ID: "agent-on-b" }, cwd = wt): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const p = spawn(bin, argv, { cwd, env: { PATH: `${bunDir}:/usr/bin:/bin`, HOME: dir, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err }));
});

test("the install by a terminal: the command 0755, the token file 0600 in a 0700 folder; the removal takes the file", async () => {
  expect(statSync(bin).mode & 0o777).toBe(0o755);
  expect(statSync(join(leads, "agent-on-b.json")).mode & 0o777).toBe(0o600);
  expect(statSync(leads).mode & 0o777).toBe(0o700);
  leadFile("agent-gone", "tok");
  expect(await removeLeadFilesVia(term, ["agent-gone", "not an id; rm -rf /"])).toBe(true);
  expect(existsSync(join(leads, "agent-gone.json"))).toBe(false);
});

test("each lead command goes to its tool and comes back as the same words", async () => {
  const cardFile = join(dir, "card.md");
  writeFileSync(cardFile, "# Which color?\n");
  const cases: [string[], string[]][] = [
    [["road", "proj/remote"], ["road", "proj/remote"]],
    [["road", "proj/remote", "--all"], ["road", "proj/remote", "--all"]],
    [["ledger", "proj/remote"], ["ledger", "proj/remote"]],
    [["ledger", "proj/remote", "--all"], ["ledger", "proj/remote", "--all"]],
    [["leg", "proj/remote", "build", "now", "the build", "--after", "plan", "--waits", "a,b"], ["leg", "proj/remote", "build", "now", "the build", "--after", "plan", "--waits", "a,b"]],
    [["leg", "proj/remote", "build", "done"], ["leg", "proj/remote", "build", "done", ""]],
    [["leg", "proj/remote", "x", "next", "w", "--under", "", "--waits", ""], ["leg", "proj/remote", "x", "next", "w", "--under", "", "--waits", ""]],
    [["open", "--leg", "build", "proj/remote", "s1", "the work", "--check", "bun test a.test.ts", "--baseline-ok", "why"], ["open", "proj/remote", "s1", "the work", "--check", "bun test a.test.ts", "--leg", "build", "--baseline-ok", "why"]],
    [["log", "proj/remote", "s1", "started next: x"], ["log", "proj/remote", "s1", "started next: x"]],
    [["note", "proj/remote", "build", "found: it works"], ["note", "proj/remote", "build", "found: it works"]],
    [["pin", "proj/remote"], ["pin", "proj/remote"]],
    [["pin", "proj/remote", "color", "Which color?", "--leg", "color"], ["pin", "proj/remote", "color", "Which color?", "--leg", "color"]],
    // the card's file is of that host: home gets its text
    [["pin", "proj/remote", "color", "Which color?", "--card", cardFile], ["pin", "proj/remote", "color", "Which color?", "--card-text", "# Which color?\n"]],
    // the name and the line by their place, as home takes them; --leg "" clears the leg
    [["pin", "proj/remote", "flags", "--fresh is gone", "--leg", ""], ["pin", "proj/remote", "flags", "--fresh is gone", "--leg", ""]],
    [["unpin", "proj/remote", "color"], ["unpin", "proj/remote", "color"]],
    [["rules", "proj/remote"], ["rules", "proj/remote"]],
    [["send", "proj/other", "hello there", "--ask"], ["send", "proj/other", "hello there", "--ask"]],
    // mission-mediator: the flags of a send (codex 12-17: a far lead's shell had no word for them)
    [["send", "proj/other", "a note", "--fyi"], ["send", "proj/other", "a note", "--fyi"]],
    [["send", "--now", "proj/other", "stop now"], ["send", "proj/other", "stop now", "--now"]],
    [["send", "proj/other", "which?", "--ask", "--now"], ["send", "proj/other", "which?", "--ask", "--now"]],
    [["log", "proj/remote", "s1", "--", "--x is a text"], ["log", "proj/remote", "s1", "--x is a text"]],
  ];
  for (const [words, want] of cases) {
    ran.length = 0;
    const r = await shim(words);
    expect({ words, code: r.code, err: r.err }).toEqual({ words, code: 0, err: "" });
    expect(ran).toEqual([want]);
    expect(r.out).toBe(`ran ${want.join(" ")}\n`);
  }
});

test("a card that is too big, or no file, stops here: home is not asked", async () => {
  ran.length = 0;
  const big = join(dir, "big.md");
  writeFileSync(big, "x".repeat(32769));
  const say = async (...more: string[]) => { const r = await shim(["pin", "proj/remote", "color", "Which color?", ...more]); return [r.code, r.err]; };
  expect(await say("--card", big)).toEqual([1, "mission: the card is 32769 bytes: at most 32768 (32 KB)\n"]);
  expect(await say("--card", "/dev/zero")).toEqual([1, "mission: the card cannot be read: /dev/zero\n"]);
  expect(await say("--card", dir)).toEqual([1, `mission: the card cannot be read: ${dir}\n`]);
  expect((await say("--color", "red"))[1]).toContain("pin has no --color on this host");
  expect((await say("--card"))[1]).toContain("--card needs a value");
  expect((await say("more"))[1]).toContain("usage: mission pin");
  expect(ran).toEqual([]);
});

test("the list of the pins is a read: in a check, from a shell with no id, and beside a write", async () => {
  ran.length = 0;
  const list = ["pin", "proj/remote"], pin = [...list, "color", "Which color?"];
  expect((await shim(list, { MISSION_LEAD_ID: "agent-on-b", MISSION_IN_CHECK: "1" })).code).toBe(0);
  expect((await shim(list, {}, wt)).code).toBe(0);
  expect((await shim(pin, { MISSION_LEAD_ID: "agent-on-b", MISSION_IN_CHECK: "1" })).err).toContain("a check only reads");
  expect((await shim(pin, {}, wt)).err).toContain("only the lead does");
  expect(ran).toEqual([list, list]);
  const closing = shim(["close", "proj/remote", "held", "done"]);
  for (let i = 0; i < 100 && hold === null; i++) await Bun.sleep(20);
  const read = await Promise.race([shim(list), Bun.sleep(10_000).then(() => null)]);
  hold?.();
  hold = null;
  expect(read).toMatchObject({ code: 0, err: "" });
  await closing;
});

test("send with --fyi and --now at once: home refuses it, nothing runs", async () => {
  ran.length = 0;
  const r = await shim(["send", "proj/other", "both", "--fyi", "--now"]);
  expect(r.code).not.toBe(0);
  expect(r.err + r.out).toContain("give fyi or now, not both");
  expect(ran).toEqual([]);
});

test("with node and no bun on the host, the same", async () => {
  const node = Bun.which("node");
  if (node === null || dirname(node) === dirname(process.execPath)) { expect(node === null || dirname(node) === dirname(process.execPath)).toBe(true); return; }
  ran.length = 0;
  // a package.json of type module above the command does not make node read it as a module
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  const r = await shim(["road", "proj/remote", "--all"], { MISSION_LEAD_ID: "agent-on-b", PATH: `${dirname(node)}:/usr/bin:/bin` });
  rmSync(join(dir, "package.json"));
  expect(r).toEqual({ code: 0, out: "ran road proj/remote --all\n", err: "" });
  expect(ran).toEqual([["road", "proj/remote", "--all"]]);
});

test("a write that waits longer than node's fetch gives headers (a term: the human, up to 9 min) still answers", async () => {
  const node = Bun.which("node");
  if (node === null || dirname(node) === dirname(process.execPath)) { expect(node === null || dirname(node) === dirname(process.execPath)).toBe(true); return; }
  // node's fetch gives up when no headers come in 300 s (UND_ERR_HEADERS_TIMEOUT); here in 300 ms, so the test is quick
  const cut = join(dir, "headers-cut.cjs");
  writeFileSync(cut, 'const f = globalThis.fetch; globalThis.fetch = (u, o) => Promise.race([f(u, o), new Promise((_, no) => setTimeout(() => no(new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } })), 300))]);\n');
  const r = await shim(["close", "proj/remote", "slow", "done"], { MISSION_LEAD_ID: "agent-on-b", PATH: `${dirname(node)}:/usr/bin:/bin`, NODE_OPTIONS: `--require ${cut}` });
  expect(r).toEqual({ code: 3, out: "closed out\n", err: "close err\n" });
});

test("a write whose answer is cut after home's headers: it may have run (75, read the road), not home not reached", async () => {
  const cutter = await new Promise<{ port: number; close: () => void }>((done) => { const s = createServer((c) => { c.on("data", () => { c.write("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n{\"jsonrpc\""); setTimeout(() => c.destroy(), 50); }); }); s.listen(0, "127.0.0.1", () => { const a = s.address(); done({ port: typeof a === "object" && a !== null ? a.port : 0, close: () => s.close() }); }); });
  leadFile("agent-cut", "tok-cut", `http://127.0.0.1:${cutter.port}/mcp`);
  const r = await shim(["log", "proj/remote", "s1", "x"], { MISSION_LEAD_ID: "agent-cut" });
  cutter.close();
  // the next tests pick the newest lead file of this worktree for a shell with no id
  rmSync(join(leads, "agent-cut.json"));
  expect(r.code).toBe(75);
  expect(r.err).toContain("may have run");
});

test("term and terms: a far lead asks the human through home, for its own mission", async () => {
  const before = ran.length;
  expect((await shim(["term", "--name", "For you", "--", "sudo", "true"])).code).toBe(0);
  expect((await shim(["terms", "--read", "term-1"])).code).toBe(0);
  expect((await shim(["terms", "--keys", "term-1", "yes", "--enter"])).code).toBe(0);
  expect((await shim(["terms"])).code).toBe(0);
  // a text that starts with -- is typed as it is
  expect((await shim(["terms", "--keys", "term-1", "--enter"])).code).toBe(0);
  expect(ran.slice(before)).toEqual([
    ["term", "--name", "For you", "--wait", "9", "--", "sudo", "true"],
    ["terms", "--read", "term-1"],
    ["terms", "--keys", "term-1", "yes", "--enter"],
    ["terms"],
    ["terms", "--keys", "term-1", "--enter"],
  ]);
  // no command, or a shell with no lead's id: not sent
  expect((await shim(["term", "--name", "x"])).code).toBe(2);
  expect((await shim(["terms", "--read"])).code).toBe(2);
  expect((await shim(["term", "--", "true"], {})).code).toBe(1);
  expect(ran.length).toBe(before + 5);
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
  expect((await shim(["ledger", "proj/remote", "--verify"])).code).toBe(2);
  expect((await shim(["ledger", "proj/other"])).code).toBe(1);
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
  // a .env in the worktree does not make a shell the lead (bun loads none here)
  writeFileSync(join(wt, ".env"), "MISSION_LEAD_ID=agent-on-b\nPASEO_AGENT_ID=agent-on-b\n");
  const dotenv = await shim(["log", "proj/remote", "s1", "x"], {}, wt);
  rmSync(join(wt, ".env"));
  expect(dotenv.code).toBe(1);
  expect(dotenv.err).toContain("only the lead does");
  // a file left by a retire while the host was down, beside the lead's: the newest is the lead here
  leadFile("agent-stale", "tok-stale");
  utimesSync(join(leads, "agent-stale.json"), new Date("2026-01-01"), new Date("2026-01-01"));
  const newest = await shim(["road", "proj/remote"], {}, wt);
  rmSync(join(leads, "agent-stale.json"));
  expect(newest.code).toBe(0);
  ran.length = 0;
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

test("home that hangs, or another program on its port: 75 and the mark; the token file stays", async () => {
  const hung = await new Promise<{ port: number; close: () => void }>((done) => { const s = createServer(() => { /* never answers */ }); s.listen(0, "127.0.0.1", () => { const a = s.address(); done({ port: typeof a === "object" && a !== null ? a.port : 0, close: () => s.close() }); }); });
  leadFile("agent-hung", "tok-hung", `http://127.0.0.1:${hung.port}/mcp`);
  const mark = join(dir, "not-run-hung");
  const t0 = Date.now();
  const r = await shim(["road", "proj/remote"], { MISSION_LEAD_ID: "agent-hung", MISSION_NOT_RUN: mark, MISSION_SHIM_READ_MS: "500" });
  hung.close();
  expect(r.code).toBe(75);
  expect(Date.now() - t0).toBeLessThan(8000);
  expect(readFileSync(mark, "utf8")).toContain("home not reached");
  const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response('{"error":"unauthorized"}', { status: 401 }) });
  leadFile("agent-other", "tok-other", `http://127.0.0.1:${other.port}/mcp`);
  const o = await shim(["road", "proj/remote"], { MISSION_LEAD_ID: "agent-other" });
  await other.stop(true);
  expect(o.code).toBe(75);
  expect(o.err).toContain("not as home does");
  expect(existsSync(join(leads, "agent-other.json"))).toBe(true);
}, 20_000);

test("home not reached: 75 and the mark for the check, never a pass or a fail", async () => {
  const free = await new Promise<number>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const a = s.address(); s.close(() => done(typeof a === "object" && a !== null ? a.port : 0)); }); });
  leadFile("agent-far", "tok-far", `http://127.0.0.1:${free}/mcp`);
  const mark = join(dir, "not-run");
  const r = await shim(["road", "proj/remote"], { MISSION_LEAD_ID: "agent-far", MISSION_NOT_RUN: mark });
  expect(r.code).toBe(75);
  expect(r.err).toContain("home not reached");
  expect(readFileSync(mark, "utf8")).toContain("home not reached");
}, 20_000);
