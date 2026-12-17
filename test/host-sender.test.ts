// A sender (leg b-host-send): a plain process on another host, not a lead, sends to a lead through home. Its token
// (server/lead-tokens.ts kind "sender") only sends, to the missions it names; the send goes with no agent id and says
// who sent it; mission sender puts the token on the host (here: a fake terminal into a temp HOME), and the mission command
// there takes it for send when no lead token is for the caller. The runner of mission mcp is swapped: the test sees the
// words and the environment each send would run with.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";

import { mcpTool, type Run } from "../cmds/mcp.ts";
import { senderArgs, senderCmd } from "../server/host-sender.ts";
import { hostsWithLeads } from "../server/host-start.ts";
import { asSender, type LeadMcp, leadStateFile, serveLeadMcp } from "../server/lead-mcp.ts";
import { installSenderVia, installShimVia } from "../server/lead-shim.ts";
import { leadTokensFile, tokenStore } from "../server/lead-tokens.ts";
import type { TermRun } from "../server/term-run.ts";

const dir = mkdtempSync(join(tmpdir(), "host-sender-")), home = join(dir, "home"), ledgers = join(dir, "ledgers"), wt = join(dir, "wt");
const bin = join(home, ".local", "share", "mission", "bin", "mission"), senders = join(home, ".local", "state", "mission", "senders");
const conf = join(dir, "config.json");
const tokens = tokenStore(leadTokensFile(ledgers));
const ran: { argv: string[]; env: Record<string, string | undefined> }[] = [];
const run: Run = async (argv, _signal, env) => { ran.push({ argv, env: env ?? {} }); return { code: 0, out: `ran ${argv[0]}\n`, err: "" }; };
const scope = createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
/** a terminal on the host, here: sh runs the script with its words and stdin, with this test's HOME; the scripts it got */
const termSaw: string[] = [];
const termRun: TermRun = async (script, args, input) => { termSaw.push([script, ...args].join(" ")); const r = spawnSync("sh", ["-c", script, "sh", ...args], { input, encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } }); return { code: r.status, out: `${r.stdout}${r.stderr}`.trim() }; };
const opened: string[] = [];
const term = async (serverId: string) => { opened.push(serverId); return { run: termRun, close: async () => {} }; };
let srv: LeadMcp, url = "", tick = "";

beforeAll(async () => {
  mkdirSync(wt, { recursive: true });
  // bun on PATH by that name (the launcher looks for node or bun; an install may name its file bun.exe)
  mkdirSync(join(dir, "pbin"));
  symlinkSync(process.execPath, join(dir, "pbin", "bun"));
  mkdirSync(ledgers, { recursive: true });
  srv = await serveLeadMcp({ tokens, scope: await scope });
  url = `http://127.0.0.1:${srv.port}/mcp`;
  tick = tokens.mint({ kind: "sender", to: ["proj/a", "proj/b"], mission: "", agentId: "sender-tick", serverId: "srv_hub", name: "hub" });
  // the controller's state, as mission lead-mcp writes it: the broker on hub ends at this test's server (an old ssh word
  // in the config is left out)
  writeFileSync(conf, JSON.stringify({ hosts: { hub: { serverId: "srv_hub", ssh: "hub.example", port: 47100 } } }));
  writeFileSync(leadStateFile(ledgers), JSON.stringify({ pid: process.pid, port: srv.port, hosts: { hub: { serverId: "srv_hub", remotePort: srv.port } }, paseo: [{ label: "hub", serverId: "srv_hub", online: true }] }));
});
afterAll(async () => { await srv.close(); await (await scope).close(); rmSync(dir, { recursive: true, force: true }); });

const post = (token: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const call = async (token: string, name: string, args: Record<string, unknown>) =>
  (await (await post(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).json()) as { result: { content: { text: string }[]; isError: boolean } };

describe("the token of a sender", () => {
  test("mint and find: kind sender, its missions, no mission of its own; a lead's read does not find it", () => {
    const l = tokens.find(tick);
    expect(l).toMatchObject({ kind: "sender", to: ["proj/a", "proj/b"], mission: "", agentId: "sender-tick", serverId: "srv_hub", name: "hub" });
    expect(tokens.has((x) => x.mission === "proj/a")).toBeNull();
    // the many port opens no route for a sender: it has no lead there
    expect(hostsWithLeads(ledgers)).not.toContain("srv_hub");
  });
  test("a bad name or no missions: refused", () => {
    expect(() => tokens.mint({ kind: "sender", to: ["proj/a"], mission: "", agentId: "sender-Bad Name", serverId: "s" })).toThrow(/sender-<name>/);
    expect(() => tokens.mint({ kind: "sender", to: [], mission: "", agentId: "sender-x", serverId: "s" })).toThrow(/missions/);
    expect(() => tokens.mint({ kind: "sender", to: ["../etc"], mission: "", agentId: "sender-x", serverId: "s" })).toThrow(/missions/);
  });
  test("a token file from before senders still reads: its entries are leads", () => {
    const f = join(dir, "old-tokens.json");
    // sha256 of "old-token"
    const h = new Bun.CryptoHasher("sha256").update("old-token").digest("hex");
    writeFileSync(f, JSON.stringify({ version: 1, leads: { [h]: { mission: "proj/x", agentId: "agent-1", serverId: "srv_b", name: "b", at: "2026-12-01T00:00:00.000Z" } } }));
    const l = tokenStore(f).find("old-token");
    expect(l).toEqual({ mission: "proj/x", agentId: "agent-1", serverId: "srv_b", name: "b", at: "2026-12-01T00:00:00.000Z" });
    expect(l?.kind).toBeUndefined();
  });
});

describe("what a sender may call", () => {
  test("tools/list shows only send", async () => {
    const j = (await (await post(tick, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
    expect(j.result.tools.map((t) => t.name)).toEqual(["send"]);
  });
  test("send to a mission of its token: runs, with the prefix and no agent id", async () => {
    ran.length = 0;
    const r = await call(tick, "send", { mission: "proj/b", text: "the build is red" });
    expect(r.result.isError).toBe(false);
    expect(ran).toHaveLength(1);
    expect(ran[0]?.argv).toEqual(["send", "proj/b", "From tick on host hub: the build is red"]);
    expect(ran[0]?.env.PASEO_AGENT_ID).toBe("");
    expect(ran[0]?.env.MISSION_FAR_MISSION).toBe("");
    expect(ran[0]?.env.MISSION_FAR_SENDER).toBe("tick");
  });
  test("send to another mission: refused, and nothing runs", async () => {
    ran.length = 0;
    const r = await call(tick, "send", { mission: "proj/c", text: "hi" });
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]?.text).toContain("sends only to proj/a, proj/b, not proj/c");
    expect(ran).toHaveLength(0);
  });
  test("another tool, a read too: refused", async () => {
    ran.length = 0;
    for (const [name, args] of [["road", { mission: "proj/a" }], ["log", { mission: "proj/a", stream: "-", text: "x" }], ["who", {}]] as const) {
      const r = await call(tick, name, args);
      expect(r.result.isError).toBe(true);
      expect(r.result.content[0]?.text).toContain(`only sends (send), not ${name}`);
    }
    expect(ran).toHaveLength(0);
  });
  test("an MCP server of the config: 403", async () => {
    expect((await fetch(url.replace("/mcp", "/s/x"), { method: "POST", headers: { authorization: `Bearer ${tick}` }, body: "{}" })).status).toBe(403);
  });
  test("asSender keeps the other arguments and names the host by serverId when the token has no name", () => {
    const r = asSender({ mission: "", agentId: "sender-t", serverId: "srv_abcdefgh123", at: "", kind: "sender", to: ["p/s"] }, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send", arguments: { mission: "p/s", text: "x", ask: true } } });
    expect(r.m.params?.arguments).toEqual({ mission: "p/s", text: "From t on host srv_abcd: x", ask: true });
    expect(r.env).toEqual({ PASEO_AGENT_ID: "", MISSION_FAR_MISSION: "", MISSION_FAR_HOST: "", MISSION_FAR_SENDER: "t" });
  });
});

/** Runs the mission command on the "host" as a plain process would: env over a clean one with bun on PATH. */
const shim = (argv: string[], env: Record<string, string> = {}, cwd = wt): Promise<{ code: number | null; out: string; err: string }> => new Promise((done) => {
  const p = spawn(bin, argv, { cwd, env: { PATH: `${join(dir, "pbin")}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  p.stdout.on("data", (b: Buffer) => { out += b.toString(); });
  p.stderr.on("data", (b: Buffer) => { err += b.toString(); });
  p.on("close", (code) => done({ code, out, err }));
});

describe("mission sender at home, and the command on the host", () => {
  test("the words", () => {
    expect(senderArgs(["hub", "tick", "--to", "proj/a,proj/b"])).toEqual({ host: "hub", name: "tick", to: ["proj/a", "proj/b"], revoke: false });
    expect(senderArgs(["hub", "tick", "--revoke"])).toEqual({ host: "hub", name: "tick", to: [], revoke: true });
    expect(typeof senderArgs(["hub", "tick"])).toBe("string");
    expect(typeof senderArgs(["hub", "tick", "--to", "a/b", "--revoke"])).toBe("string");
    expect(typeof senderArgs(["hub", "Tick", "--to", "a/b"])).toBe("string");
  });
  test("install by a terminal there: the token file 0600 in a 0700 folder, the token never in a script or the output", async () => {
    const out: string[] = [];
    const code = await senderCmd(["hub", "cron", "--to", "proj/a"], { ledgerDir: ledgers, configFile: conf, say: (s) => out.push(s), err: (s) => out.push(s), term });
    expect(code).toBe(0);
    expect(out.join("")).toContain("send proj/a");
    const f = join(senders, "cron.json");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(senders).mode & 0o777).toBe(0o700);
    const token = (JSON.parse(await Bun.file(f).text()) as { token: string }).token;
    expect(tokens.find(token)).toMatchObject({ kind: "sender", agentId: "sender-cron", to: ["proj/a"] });
    expect(opened).toEqual(["srv_hub"]);
    expect(termSaw.some((c) => c.includes(token))).toBe(false);
    expect(out.join("").includes(token)).toBe(false);
  });
  test("a host with no clone in the config: home keeps no link there, and the error says so", async () => {
    const st = leadStateFile(ledgers), oldSt = await Bun.file(st).text(), oldConf = await Bun.file(conf).text();
    writeFileSync(conf, JSON.stringify({ hosts: { hub: { serverId: "srv_hub" }, bare: { serverId: "srv_bare" } } }));
    const s = JSON.parse(oldSt) as { paseo: unknown[] };
    writeFileSync(st, JSON.stringify({ ...s, paseo: [...s.paseo, { label: "bare", serverId: "srv_bare", online: true }] }));
    try {
      const out: string[] = [], n = opened.length;
      const code = await senderCmd(["bare", "cron", "--to", "proj/a"], { ledgerDir: ledgers, configFile: conf, say: (x) => out.push(x), err: (x) => out.push(x), term });
      expect(code).toBe(1);
      expect(out.join("")).toContain("names no clone there (hosts.bare.projects)");
      expect(opened.length).toBe(n);
    } finally { writeFileSync(st, oldSt); writeFileSync(conf, oldConf); }
  });
  test("the only sender here: send goes home with its token; another command is refused in one line", async () => {
    ran.length = 0;
    const r = await shim(["send", "proj/a", "nightly done"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(ran.map((x) => x.argv)).toEqual([["send", "proj/a", "From cron on host hub: nightly done"]]);
    const road = await shim(["road", "proj/a"]);
    expect(road.code).toBe(1);
    expect(road.err.trim().split("\n")).toHaveLength(1);
    expect(road.err).toContain("only a sender token");
  });
  test("two senders: MISSION_SENDER says which, else refused", async () => {
    await installSenderVia(termRun, { name: "tick", url, token: tick, to: ["proj/a", "proj/b"] });
    const no = await shim(["send", "proj/b", "x"]);
    expect(no.code).toBe(2);
    expect(no.err).toContain("MISSION_SENDER");
    ran.length = 0;
    const r = await shim(["send", "proj/b", "x"], { MISSION_SENDER: "tick" });
    expect(r.code).toBe(0);
    expect(ran[0]?.argv).toEqual(["send", "proj/b", "From tick on host hub: x"]);
    // the sender of the other name may not send there
    const cron = await shim(["send", "proj/b", "x"], { MISSION_SENDER: "cron" });
    expect(cron.code).toBe(1);
    expect(cron.err).toContain("sends only to proj/a");
  });
  test("a lead's own call still goes as the lead, not as a sender", async () => {
    await installShimVia(termRun, { agentId: "agent-on-hub", url, token: tokens.mint({ mission: "proj/l", agentId: "agent-on-hub", serverId: "srv_hub", name: "hub" }), mission: "proj/l", cwd: wt });
    ran.length = 0;
    const r = await shim(["send", "proj/a", "from the lead"], { MISSION_LEAD_ID: "agent-on-hub", MISSION_SENDER: "tick" });
    expect(r.code).toBe(0);
    expect(ran[0]?.argv).toEqual(["send", "proj/a", "from the lead"]);
    expect(ran[0]?.env.PASEO_AGENT_ID).toBe("agent-on-hub");
  });
  test("revoke: the token goes and the file there is removed; a file left behind gets 401 and goes", async () => {
    const out: string[] = [];
    expect(await senderCmd(["hub", "cron", "--revoke"], { ledgerDir: ledgers, configFile: conf, say: (s) => out.push(s), err: (s) => out.push(s), term })).toBe(0);
    expect(out.join("")).toContain("token revoked");
    expect(existsSync(join(senders, "cron.json"))).toBe(false);
    expect(tokens.has((l) => l.agentId === "sender-cron")).toBeNull();
    tokens.revoke((l) => l.agentId === "sender-tick");
    const r = await shim(["send", "proj/a", "x"], { MISSION_SENDER: "tick" });
    expect(r.code).toBe(1);
    expect(r.err).toContain("taken back");
    expect(existsSync(join(senders, "tick.json"))).toBe(false);
  });
});
