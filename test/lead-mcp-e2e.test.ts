// The lead MCP end to end (server/lead-mcp.ts behind mission lead-mcp): the real command line in a world of its own. A
// lead on another host, known here only by its token, opens and logs a stream of its own mission, puts a note and a leg on
// its road, and is refused another mission's ledger. No daemon: the tools used here need none.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { leadTokensFile, tokenStore } from "../server/lead-mcp.ts";
import { controllerVersion } from "../server/lead-state.ts";

const d = mkdtempSync(join(tmpdir(), "lead-mcp-e2e-")), proj = join(d, "proj"), ledgers = join(d, "ledgers");
const main = join(import.meta.dir, "..", "cmds", "mission.ts");
const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: d, MISSION_CONFIG: join(d, "config.json"), MISSION_NOW: "1797235200" };
let p: ChildProcess, url = "", token = "";

beforeAll(async () => {
  mkdirSync(join(proj, "docs", "handoff"), { recursive: true });
  mkdirSync(join(d, "ph", "agents", "x"), { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", proj]);
  writeFileSync(join(proj, "docs", "handoff", "one.md"), "# one\n");
  writeFileSync(join(proj, "docs", "handoff", "two.md"), "# two\n");
  writeFileSync(join(d, "config.json"), JSON.stringify({ projects: { demo: proj }, ledgerDir: ledgers, paseoHome: join(d, "ph") }));
  // a lead of this machine on demo/two, so the remote lead's writes there have an owner
  writeFileSync(join(d, "ph", "agents", "x", "lead2.json"), JSON.stringify({ id: "lead2", labels: { project: "demo", mission: "two", role: "lead" } }));
  token = tokenStore(leadTokensFile(ledgers)).mint({ mission: "demo/one", agentId: "remote-b1", serverId: "srv_b", name: "hostb" }, { taken: ["lead2"] });
  p = spawn(process.execPath, [main, "lead-mcp"], { env, cwd: proj, stdio: ["ignore", "pipe", "inherit"] });
  url = await new Promise<string>((done, fail) => {
    let got = "";
    p.stdout?.on("data", (b: Buffer) => { got += b.toString(); const m = /listening on (127\.0\.0\.1:\d+)/.exec(got); if (m) done(`http://${m[1]}/mcp`); });
    p.on("exit", (c) => fail(new Error(`lead-mcp ended: ${c}`)));
  });
}, 30_000);
afterAll(() => { p.kill("SIGTERM"); rmSync(d, { recursive: true, force: true }); });

let n = 0;
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }) });
  const j = await r.json() as { result: { content: { text: string }[]; isError: boolean } };
  return { text: j.result.content[0]?.text ?? "", isError: j.result.isError };
};

test("a remote lead writes its own mission through the lead MCP, as the token names it", async () => {
  const o = await call("open", { mission: "demo/one", stream: "s1", text: "first slice" });
  expect(o).toEqual({ text: "ledger demo/one: open s1", isError: false });
  expect((await call("log", { mission: "demo/one", stream: "s1", text: "started next: more" })).isError).toBe(false);
  expect((await call("leg", { mission: "demo/one", leg: "build", state: "now", what: "the build" })).isError).toBe(false);
  expect((await call("note", { mission: "demo/one", leg: "build", text: "found: it works from B" })).isError).toBe(false);
  const road = await call("road", { mission: "demo/one" });
  expect(road.text).toContain("the build");
  const ledger = await call("ledger", { mission: "demo/one" });
  expect(ledger.isError).toBe(false);
  expect(ledger.text).toContain("started next: more");
  const lines = readFileSync(join(ledgers, "demo", "one.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines.filter((l) => l.stream === "s1").map((l) => l.by)).toEqual(["paseo-remote-@hostb", "paseo-remote-@hostb"]);
}, 60_000);

test("the running controller says that it starts first doers (v1), and mission doer capabilities reads it", () => {
  expect(controllerVersion(ledgers)).toBe(1);
  const r = spawnSync(process.execPath, [main, "doer", "capabilities", "--json"], { env, cwd: proj, encoding: "utf8" });
  expect(JSON.parse(r.stdout)).toEqual({ commandVersion: 1, controllerVersion: 1 });
}, 60_000);

test("an old claim in its own mission remains visible; another mission's ledger is refused at the door and by the command", async () => {
  mkdirSync(join(ledgers, "demo"), { recursive: true });
  appendFileSync(join(ledgers, "demo", "one.jsonl"), JSON.stringify({ t: "2026-12-01T00:00:00Z", by: "paseo-remote-@hostb", kind: "claim", files: ["a.ts"] }) + "\n");
  const other = await call("log", { mission: "demo/two", stream: "s", text: "x" });
  expect(other.isError).toBe(true);
  expect(other.text).toContain("writes only its own mission, demo/one");
  // its claim reads as a live lead's, from its token: no agent file of it is here
  const who = spawnSync(process.execPath, [main, "who", "a.ts"], { env, cwd: proj, encoding: "utf8" });
  expect(who.stdout).toContain("demo/one");
  expect(who.stdout).toContain("remote-@hostb");
  expect(who.stdout).toContain("live");
  const whoLead = spawnSync(process.execPath, [main, "who", "@paseo-remote-@hostb"], { env, cwd: proj, encoding: "utf8" });
  expect(whoLead.stdout).toContain("live (the lead of demo/one, on another host)");
  const gone = spawnSync(process.execPath, [main, "who", "@paseo-remote-@hostx"], { env, cwd: proj, encoding: "utf8" });
  expect(gone.stdout).toContain("are free");
}, 60_000);

test("a remote lead's check never runs on this machine: it goes to the lead's host (none here, so it fails)", async () => {
  const mark = join(d, "ran-here");
  const o = await call("open", { mission: "demo/one", stream: "s9", text: "a slice with a check", check: `touch ${mark}` });
  expect(o).toEqual({ text: "ledger demo/one: open s9 (check: proxy, host hostb offline, not run)", isError: false });
  const c = await call("close", { mission: "demo/one", stream: "s9", text: "done" });
  expect(c.text).toContain("host hostb offline, not run");
  expect(existsSync(mark)).toBe(false);
  // nothing is not a pass, nor a fail: no result line
  const lines = readFileSync(join(ledgers, "demo", "one.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(lines.filter((l) => l.stream === "s9" && l.kind === "result")).toEqual([]);
  // a check of that mission run from this machine (the human verifying) goes to the lead's host too
  const mark2 = join(d, "ran-here-2");
  expect((await call("open", { mission: "demo/one", stream: "s10", text: "another", check: `touch ${mark2}` })).isError).toBe(false);
  const v = spawnSync(process.execPath, [main, "ledger", "demo/one", "--verify"], { env, cwd: proj, encoding: "utf8" });
  expect(v.stdout).toContain("s10: host hostb offline, not run [proxy]");
  expect(existsSync(mark2)).toBe(false);
}, 60_000);

test("the two words of a remote lead name no mission without its token", () => {
  for (const words of [{ MISSION_FAR_MISSION: "demo/one", MISSION_FAR_HOST: "srv_x", PASEO_AGENT_ID: "remote-b1" }, { MISSION_FAR_MISSION: "demo/one", MISSION_FAR_HOST: "srv_b", PASEO_AGENT_ID: "someone-else" }]) {
    const r = spawnSync(process.execPath, [main, "log", "demo/one", "s1", "forged"], { env: { ...env, ...words }, cwd: proj, encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("Your mission is none");
  }
});

test("rules use the assigned checkout only for the authenticated lead's own mission", async () => {
  const mission = "demo/one", file = join(ledgers, "demo", "one.jsonl");
  const remote = { MISSION_FAR_MISSION: mission, MISSION_FAR_HOST: "srv_b", PASEO_AGENT_ID: "remote-b1" };
  const cli = (words = {}, key = mission) => {
    const result = spawnSync(process.execPath, [main, "rules", key], { env: { ...env, ...words }, cwd: proj, encoding: "utf8" });
    expect(result.status).toBe(0);
    return result.stdout.trimEnd();
  };
  const note = (...steps: string[]) => writeFileSync(file, steps.map(text =>
    JSON.stringify({ kind: "step", by: "human", stream: "-", text, t: new Date().toISOString() })).join("\n") + "\n");
  const check = async (expected: string) => {
    const text = cli(remote);
    expect(text).toContain(expected);
    expect(text).not.toContain(old);
    expect(await call("rules", { mission })).toEqual({ isError: false, text });
  };
  const old = join(d, "previous"), there = join(d, "remote clone (B)", "m-one");
  const previous = `worktree: ${old} on m-one`;
  const before = existsSync(file) ? readFileSync(file) : null;
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(old);
  try {
    // Older registrations have only the last host note. The remote path need not exist here.
    note(`host: hostb (worktree ${there} there; gen 1)`);
    await check(`Work and test only in the worktrees of this mission: ${there} on m-one, and each further doer in its own. Files there need no claim.`);
    note(previous, `host: srv_b (worktree ${there} there; gen 2)`);
    await check(`Work and test only in the worktrees of this mission: ${there} on m-one, and each further doer in its own. Files there need no claim.`);
    const local = cli();
    expect(local).toContain(`Work and test only in the worktrees of this mission: ${old} on m-one, and each further doer in its own. Files there need no claim.`);
    expect(cli({ ...remote, PASEO_AGENT_ID: "unregistered" })).toBe(local);
    expect(cli(remote, "demo/two")).toBe(cli({}, "demo/two"));
    note(previous, `host: hostb (main folder ${there} there; gen 3)`);
    await check(`Work and test only in ${there}.\n`);
    note(previous, `host: hostb (worktree ${there} there; gen 4)`, "host: here");
    expect(cli(remote)).toBe(local);
    note(previous, "host: elsewhere (worktree /other there; gen 5)");
    expect(cli(remote)).toBe(local);
    // A new lead can ask for its rules before hostStart appends the new host note.
    tokenStore(leadTokensFile(ledgers)).setCheckout(token, { dir: there, branch: "m-one" });
    await check(`Work and test only in the worktrees of this mission: ${there} on m-one, and each further doer in its own. Files there need no claim.`);
    expect(cli()).toBe(local);
  } finally {
    if (before) writeFileSync(file, before);
    else rmSync(file, { force: true });
  }
}, 60_000);
