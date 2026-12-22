// The live probe of the tool path (live-7b, 12-22): before the go-live swaps the bin, it proves with the new build's code
// that a real lead's stdio mission tools count as the tool path. Read only: it reads /proc and the paseo.pid files.
// For each agent id (or a prefix that names one agent) it finds the agent's `mission mcp` servers and walks up from
// each with toolPath (server/provider-call.ts), against the daemons of Mission's own home and the live (beside) home, as
// cmds/mission.ts reads the config (daemonHomes). It prints which build each server runs (its binary: a server spawns
// its own binary for each tool call, so a server started before a swap keeps the old build) and which daemon it is
// under. The last hop (a tool call under mission mcp) is in test/provider-call.test.ts.
// Run: bun scripts/tool-path-probe.ts --need <id> [<id>...]. --need: that agent must give a yes; the others are listed.
// "no mission tool in this session" (no mission mcp) is no failure. Exit 1 on any NO, an id that names no agent or
// more than one, or a --need agent with no yes. One run, one exit code.
import { readdirSync, readlinkSync, statSync } from "node:fs";

import { daemonHomes } from "../server/daemon-port.ts";
import { daemonPids, isMissionMcp, procFs, toolPath } from "../server/provider-call.ts";

const args = process.argv.slice(2), need = new Set<string>(), ids: string[] = [];
for (let i = 0; i < args.length; i++) { const a = args[i] ?? ""; if (a === "--need") { const n = args[++i] ?? ""; need.add(n); ids.push(n); } else ids.push(a); }
if (ids.length === 0 || ids.some((x) => !/^[0-9a-f-]{4,}$/.test(x))) { process.stderr.write("usage: bun scripts/tool-path-probe.ts --need <agent id> [<agent id>...]\n"); process.exit(2); }
const { live, own } = daemonHomes(process.env);
const homeOf = new Map<number, string>([...daemonPids([live]).map((p) => [p, "live (beside)"] as const), ...daemonPids([own]).map((p) => [p, "Mission's own"] as const)]);
const daemons = [...homeOf.keys()];
const pids = readdirSync("/proc").filter((x) => /^\d+$/.test(x)).map(Number);
const agentOf = new Map(pids.map((p) => [p, procFs.agentId(p)] as const));
const name = (p: number): string => `${procFs.comm(p) || "?"} ${p}`;
// its binary; one replaced since the server started shows " (deleted)": its tool calls spawn the path, so they run the
// file at that path now (a bin swap reaches them), and the time is that file's
const build = (p: number): string => {
  let e = "";
  try { e = readlinkSync(`/proc/${p}/exe`); } catch { return "unreadable"; }
  const path = e.replace(/ \(deleted\)$/, ""), when = ((): string => { try { return statSync(path).mtime.toISOString().slice(0, 16) + "Z"; } catch { return "gone"; } })();
  return path !== e ? `${path} (replaced since the server started; its calls run the file there now, ${when})` : `${path} (${when})`;
};
let bad = 0;
for (const id of ids) {
  const short = id.slice(0, 8), full = [...new Set([...agentOf.values()].filter((a) => a !== "" && a !== "?" && a.startsWith(id)))];
  const say = (s: string): void => { process.stdout.write(`${short}${need.has(id) ? " (needed)" : ""}: ${s}\n`); };
  if (full.length !== 1) { say(full.length === 0 ? "no process of this agent on this machine" : `names ${full.length} agents: give more of the id`); if (full.length > 1 || need.has(id)) bad++; continue; }
  const servers = pids.filter((p) => agentOf.get(p) === full[0] && isMissionMcp(procFs.cmdline(p)));
  if (servers.length === 0) { say("no mission tool in this session (no mission mcp under its provider)"); if (need.has(id)) bad++; continue; }
  let yes = 0;
  for (const mcp of servers) {
    const r = toolPath({ mcp, agentId: full[0] ?? "", daemons, proc: procFs }), chain = r.chain.map(name).join(" > ");
    if (r.why === "") { yes++; say(`tool path: yes, under ${homeOf.get(r.chain[r.chain.length - 1] ?? 0) ?? "?"} daemon (${chain}); its build: ${build(mcp)}`); }
    else { bad++; say(`tool path: NO: ${r.why} (${chain}); its build: ${build(mcp)}`); }
  }
  if (need.has(id) && yes === 0) bad++;
}
process.stdout.write(bad === 0 ? "probe: OK\n" : `probe: FAIL (${bad})\n`);
process.exit(bad === 0 ? 0 : 1);
