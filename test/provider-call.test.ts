// The stdio mission tools as the tool path (roles-build.3; the lead, 12-22 06:2x): a tool call of a `mission mcp` that
// the agent's provider process started, under the Paseo daemon, may steer; one under a shell may not.
import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canWrite, daemonPids, isMissionMcp, judgeServers, peerOf, type Proc, procFs, providerCalls, statPpid, toolPath } from "../server/provider-call.ts";

/** pid -> parent, name, arguments, PASEO_AGENT_ID, the other end of its stdin, the open files it can write to. */
type Row = [number, string, string[], string, string, string[]];
/** A made-up process tree. */
const tree = (rows: Record<number, Row>): Proc => ({
  ppid: (p) => rows[p]?.[0] ?? null, comm: (p) => rows[p]?.[1] ?? "", cmdline: (p) => rows[p]?.[2] ?? [], agentId: (p) => rows[p]?.[3] ?? "",
  stdinPeer: (p) => rows[p]?.[4] ?? "", writes: (p) => rows[p]?.[5] ?? [],
  // the program: its first word; the script: its second word, in /w unless it is a full path
  exe: (p) => rows[p]?.[2]?.[0] ?? "", script: (p) => { const a = rows[p]?.[2]?.[1] ?? ""; return a === "" ? "" : a.startsWith("/") ? a : `/w/${a}`; },
});
const ID = "64d5b05a-51e7-4a76-954b-7ac6b06e4d86";
// supervisor 10 (paseo.pid) -> worker 11 "Paseo Daemon" -> claude 20 -> mission mcp 30 -> the tool call 40
// claude 20 holds socket:[901], the other end of the server's stdin (a socket pair, as on the box)
const live: Record<number, Row> = { 10: [1, "Paseo Supervisor", ["node"], "", "", []], 11: [10, "Paseo Daemon", ["node"], "", "", []],
  20: [11, "claude", ["claude"], ID, "", ["socket:[900]", "socket:[901]"]], 30: [20, "mission", ["/x/mission", "mcp"], ID, "socket:[901]", []],
  40: [30, "mission", ["/x/mission", "leg"], ID, "", []] };

test("a tool call of the provider's own stdio server, under the daemon, is the tool path", () => {
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree(live) })).toBe(true);
  // the worker itself in paseo.pid, or a provider run as bun: the same
  expect(providerCalls({ self: 40, agentId: ID, daemons: [11], proc: tree(live) })).toBe(true);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 30: [20, "bun", ["bun", "cmds/mission.ts", "mcp"], ID, "socket:[901]", []] }) })).toBe(true);
});

// Paseo 0.22.3 on the box (live-7b, 12-22): supervisor 10 (paseo.pid) -> worker 11 "Paseo Daemon" -> 15 the node launcher
// helper ("node -e ...", no PASEO_AGENT_ID) -> claude 20 -> mission mcp 30 -> the tool call 40
const launched: Record<number, Row> = { ...live, 15: [11, "node-MainThread", ["node", "-e", "\"use strict\";"], "", "", []],
  20: [15, "claude", ["claude"], ID, "", ["socket:[900]", "socket:[901]"]] };
test("the 4-level chain of Paseo 0.22.3 (provider, launcher helper, worker, daemon) is the tool path", () => {
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree(launched) })).toBe(true);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [11], proc: tree(launched) })).toBe(true);
  // on the way up: a shell, an agent, an unreadable one, or no daemon within DAEMON_DEPTH: a shell
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "zsh", ["zsh"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "node-MainThread", ["node"], "other-agent", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "node-MainThread", ["node"], "?", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [16, "node", ["node"], "", "", []], 16: [17, "node", ["node"], "", "", []], 17: [11, "node", ["node"], "", "", []] }) })).toBe(false);
  // only Paseo's shapes: an unrelated helper with no id where the launcher is, a process with no name, a fourth hop
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "tmux: server", ["tmux"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "", ["node", "-e", "x"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 20: [15, "", ["claude"], ID, "", ["socket:[900]", "socket:[901]"]] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [16, "node-MainThread", ["node", "-e", "x"], "", "", []], 16: [11, "node-MainThread", ["node", "-e", "y"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [99], proc: tree(launched) })).toBe(false);
  // a terminal the daemon opened: worker -> zsh -> claude with an agent id set by hand: a shell
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 20: [25, "claude", ["claude"], ID, "", ["socket:[900]", "socket:[901]"]], 25: [11, "zsh", ["zsh"], "", "", []] }) })).toBe(false);
});

test("toolPath gives the chain it read, or the step that fails (scripts/tool-path-probe.ts prints it)", () => {
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: tree(launched) })).toEqual({ why: "", chain: [30, 20, 15, 11, 10] });
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "zsh", ["zsh"], "", "", []] }) }).why).toBe("no daemon above the provider in a shape Paseo runs it (15 is no node -e launcher)");
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: tree({ ...launched, 30: [20, "mission", ["/x/mission", "mcp"], ID, "pipe:[77]", []] }) }).why).toBe("its parent 20 does not hold the other end of its stdin");
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [], proc: tree(launched) }).why).toBe("no daemon pid in the homes (paseo.pid)");
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [99], proc: tree(launched) }).why).toBe("no daemon above the provider in a shape Paseo runs it");
  expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: tree({ ...launched, 15: [11, "tmux: server", ["tmux"], "", "", []] }) }).why).toBe("no daemon above the provider in a shape Paseo runs it (15 is no node -e launcher)");
  // which argv is mission mcp, exactly as cmds/mission.ts runs it: the bin under any name (self), bun on a script
  for (const a of [["/x/mission", "mcp"], ["/x/mission.0.22.3-c515f51", "mcp"], ["bun", "/w/cmds/mission.ts", "mcp"], ["/x/msn", "mcp"]]) expect(isMissionMcp(a)).toBe(true);
  for (const a of [["/x/mission", "lead-mcp"], ["mcp"], ["/x/mission", "mcp", "--x"], ["/x/mission", "x", "mcp"], ["", "mcp"]]) expect(isMissionMcp(a)).toBe(false);
});

test("codex round 2: the server is this program; the worker and the daemon are Paseo's", () => {
  const srv = (argv: string[]) => tree({ ...launched, 30: [20, argv[0] ?? "", argv, ID, "socket:[901]", []] });
  // another MCP server under the same provider (same id, same stdin peer, same ancestors): by name, it is no mission mcp
  for (const a of [["/x/paseo", "mcp"], ["/x/missionary", "mcp"], ["bun", "/x/other.ts", "mcp"], ["/x/mission-helper", "mcp"], ["/x/mission.x", "mcp"]]) expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: srv(a) }).why).toBe("30 is no mission mcp");
  for (const a of [["/x/mission", "mcp"], ["/x/mission.0.22.3-c515f51", "mcp"], ["bun", "/w/cmds/mission.ts", "mcp"], ["bun", "cmds/mission.ts", "mcp"]]) expect(toolPath({ mcp: 30, agentId: ID, daemons: [10], proc: srv(a) }).why).toBe("");
  // a tool call: the server must be the same program as the call (its binary, and its script under a runtime)
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["/x/mission", "mcp"]), me: { exe: "/x/mission", script: "" } })).toBe(true);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["/x/term", "mcp"]), me: { exe: "/x/mission", script: "" } })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["/x/msn", "mcp"]), me: { exe: "/x/msn", script: "" } })).toBe(true);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["bun", "cmds/mission.ts", "mcp"]), me: { exe: "bun", script: "/w/cmds/mission.ts" } })).toBe(true);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["bun", "/x/other.ts", "mcp"]), me: { exe: "bun", script: "/w/cmds/mission.ts" } })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: srv(["/x/mission", "mcp"]), me: { exe: "", script: "" } })).toBe(false);
  // an unrelated worker, in both shapes
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 11: [10, "tmux: server", ["tmux"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 11: [10, "tmux: server", ["tmux"], "", "", []] }) })).toBe(false);
  // a paseo.pid that names a process that is not Paseo's (stale), or one with an agent id
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 10: [1, "nginx", ["nginx"], "", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 10: [1, "Paseo Supervisor", ["node"], "x", "", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [20], proc: tree({ ...live, 20: [11, "claude", ["claude"], ID, "", ["socket:[900]", "socket:[901]"]] }) })).toBe(false);
  // the supervisor's name as /proc has it on the box (cut to 15 signs)
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...launched, 10: [1, "Paseo Superviso", ["node"], "", "", []] }) })).toBe(true);
});

test("procFs reads a real server's script with links followed, and its arguments as UTF-8 (codex round 3)", async () => {
  const d = mkdtempSync(join(tmpdir(), "pc-")), real = join(d, "café"), via = join(d, "lien-é");
  let p: ReturnType<typeof spawn> | null = null;
  try {
    mkdirSync(real);
    symlinkSync(real, via);
    writeFileSync(join(real, "mission.ts"), "setTimeout(() => {}, 5000);\n");
    // the argument itself holds a sign outside ASCII, through a link to another such folder
    p = spawn(process.execPath, ["lien-é/mission.ts", "mcp"], { cwd: d, stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 300));
    const pid = p.pid ?? 0;
    expect(procFs.cmdline(pid)).toEqual([process.execPath, "lien-é/mission.ts", "mcp"]);
    expect(procFs.script(pid)).toBe(realpathSync(join(real, "mission.ts")));
    expect(procFs.script(pid)).toContain("café");
    expect(procFs.exe(pid)).toBe(realpathSync(process.execPath));
  } finally { p?.kill(); rmSync(d, { recursive: true, force: true }); }
});

test("the probe's verdict on an agent's servers: another product's server is not judged; a broken Mission server is", () => {
  const two = (a: string[], b: string[], bChain: Row = [20, b[0] ?? "", b, ID, "socket:[902]", []]) => tree({ ...launched, 20: [15, "claude", ["claude"], ID, "", ["socket:[900]", "socket:[901]", "socket:[902]"]], 30: [20, a[0] ?? "", a, ID, "socket:[901]", []], 31: bChain });
  const kinds = (proc: Proc, servers: number[], sameExe?: (p: number) => boolean) => judgeServers({ proc, servers, agentId: ID, daemons: [10], ...(sameExe ? { sameExe } : {}) }).map((j) => j.kind);
  // one Mission server beside another product's MCP: yes and other, no veto
  expect(kinds(two(["/x/mission", "mcp"], ["/x/paseo", "mcp"]), [30, 31])).toEqual(["yes", "other"]);
  // another product alone: other (the probe says "no mission tool"), never a no
  expect(kinds(two(["/x/paseo", "mcp"], ["/x/term", "mcp"]), [30, 31])).toEqual(["other", "other"]);
  // a good Mission server and a broken one (its provider holds no end of its stdin): yes and no
  expect(kinds(two(["/x/mission", "mcp"], ["/x/mission", "mcp"], [20, "mission", ["/x/mission", "mcp"], ID, "pipe:[77]", []]), [30, 31])).toEqual(["yes", "no"]);
  // a renamed bin the probe was given (--exe): Mission by its file, not its name
  expect(kinds(two(["/x/msn", "mcp"], ["/x/paseo", "mcp"]), [30, 31], (p) => p === 30)).toEqual(["yes", "other"]);
  // a process that is no MCP server is left out
  expect(kinds(tree(launched), [20, 40])).toEqual([]);
});

test("a shell is a shell: mission mcp under a shell, a command under the provider's shell, another agent's id, no daemon", () => {
  // the agent's Bash tool runs `mission mcp` itself: its parent is zsh
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 30: [25, "mission", ["/x/mission", "mcp"], ID, "socket:[901]", []], 25: [20, "zsh", ["zsh", "-c"], ID, "", []] }) })).toBe(false);
  // the agent's Bash tool runs `mission leg ...`: its parent is a shell, no mcp
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 40: [25, "mission", ["/x/mission", "leg"], ID, "", []], 25: [20, "bash", ["bash"], ID, "", []] }) })).toBe(false);
  // the shell runs `exec mission mcp` (so its parent is the provider), fed by a pipe the shell holds, or by a file
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 30: [20, "mission", ["/x/mission", "mcp"], ID, "pipe:[77]", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [10], proc: tree({ ...live, 30: [20, "mission", ["/x/mission", "mcp"], ID, "", []] }) })).toBe(false);
  // the provider holds the pipe only at its read end; a wrapper the shell runs under the provider feeds the server
  expect(providerCalls({ self: 40, agentId: ID, daemons: [11], proc: tree({ ...live, 30: [20, "mission", ["/x/mission", "mcp"], ID, "pipe:[78]", []] }) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [11], proc: tree({ ...live, 30: [21, "mission", ["/x/mission", "mcp"], ID, "socket:[903]", []], 21: [20, "python3", ["python3", "w.py"], ID, "", ["socket:[903]"]] }) })).toBe(false);
  // an id set by hand that is not the provider's
  expect(providerCalls({ self: 40, agentId: "someone-else", daemons: [10], proc: tree(live) })).toBe(false);
  // a provider that the daemon did not start
  expect(providerCalls({ self: 40, agentId: ID, daemons: [99], proc: tree(live) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: ID, daemons: [], proc: tree(live) })).toBe(false);
  expect(providerCalls({ self: 40, agentId: "", daemons: [10], proc: tree(live) })).toBe(false);
});

test("stat: the parent is read after the last ), whatever the name; the peer of a pipe or a socket", () => {
  expect(statPpid("3 (x) S 12345) R 2 1 1 0")).toBe(2);
  expect(statPpid("40 (mission) S 30 40 40 0")).toBe(30);
  expect(statPpid("garbage")).toBe(null);
  const ss = "u_str ESTAB 0 0 * 858087899 * 858087900\nu_str ESTAB 0 0 /run/a.sock 5 * 6\n";
  expect(peerOf("socket:[858087899]", ss)).toBe("socket:[858087900]");
  expect(peerOf("socket:[858087900]", ss)).toBe("");
  expect(peerOf("pipe:[7]", "")).toBe("pipe:[7]");
  expect(peerOf("/dev/null", ss)).toBe("");
  expect(canWrite("pos:\t0\nflags:\t01\nmnt_id:\t15\n")).toBe(true);
  expect(canWrite("pos:\t0\nflags:\t02004002\n")).toBe(true);
  expect(canWrite("pos:\t0\nflags:\t00\n")).toBe(false);
  expect(canWrite("")).toBe(false);
});

test("daemonPids reads paseo.pid of each home; /proc gives this process's own parent and name", () => {
  const d = mkdtempSync(join(tmpdir(), "pc-"));
  try {
    writeFileSync(join(d, "paseo.pid"), JSON.stringify({ pid: 79448, listen: "x" }));
    expect(daemonPids([d, join(d, "none"), ""])).toEqual([79448]);
  } finally { rmSync(d, { recursive: true, force: true }); }
  expect(procFs.ppid(process.pid)).toBe(process.ppid);
  expect(procFs.cmdline(process.pid).length).toBeGreaterThan(0);
  // a process gone (or not ours): its id is "?", so it is neither the agent nor "no agent"
  expect(procFs.agentId(2 ** 22 + 4321)).toBe("?");
  expect(procFs.ppid(2 ** 22 + 4321)).toBe(null);
  // this test runs under bun test, not under a provider the daemon started
  expect(providerCalls({ self: process.pid, agentId: "x", daemons: [1], proc: procFs })).toBe(false);
});
