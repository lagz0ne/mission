// The live probe of the tool path (live-7b, 12-22): before the go-live swaps the bin, it proves with the new build's code
// that a real lead's stdio mission tools count as the tool path. Read only: it reads /proc and the paseo.pid files.
// For each agent id (or its first 8 signs) it finds the `mission mcp` processes of that agent and walks up from each
// with toolPath (server/provider-call.ts), against the daemons of the live home and Mission's own home (daemonHomes, as
// cmds/mission.ts reads the config). The last hop (a tool call under mission mcp) is in test/provider-call.test.ts.
// Run: bun scripts/tool-path-probe.ts <agent id>... One line per server; "no mission tool in this session" for an agent
// whose provider started none (not a failure). Exit 1 when a server is not the tool path, or no agent gave a yes.
import { readdirSync } from "node:fs";

import { daemonHomes } from "../server/daemon-port.ts";
import { daemonPids, isMissionMcp, procFs, toolPath } from "../server/provider-call.ts";

const ids = process.argv.slice(2);
if (ids.length === 0) { process.stderr.write("usage: bun scripts/tool-path-probe.ts <agent id>...\n"); process.exit(2); }
const { live, own } = daemonHomes(process.env);
const daemons = daemonPids([...new Set([live, own])]);
const pids = readdirSync("/proc").filter((x) => /^\d+$/.test(x)).map(Number);
const agentOf = new Map(pids.map((p) => [p, procFs.agentId(p)] as const));
const name = (p: number): string => `${procFs.comm(p) || "?"} ${p}`;
let bad = 0, yes = 0;
for (const id of ids) {
  const short = id.slice(0, 8), mine = (p: number): boolean => { const a = agentOf.get(p) ?? ""; return a !== "" && a !== "?" && a.startsWith(id); };
  const all = pids.filter(mine);
  if (all.length === 0) { process.stdout.write(`${short}: no process of this agent on this machine\n`); continue; }
  const servers = all.filter((p) => isMissionMcp(procFs.cmdline(p)));
  if (servers.length === 0) { process.stdout.write(`${short}: no mission tool in this session (no mission mcp under its provider)\n`); continue; }
  for (const mcp of servers) {
    const r = toolPath({ mcp, agentId: agentOf.get(mcp) ?? "", daemons, proc: procFs });
    const chain = r.chain.map(name).join(" > ");
    if (r.why === "") { yes++; process.stdout.write(`${short}: tool path: yes (${chain} = paseo.pid)\n`); }
    else { bad++; process.stdout.write(`${short}: tool path: NO: ${r.why} (${chain})\n`); }
  }
}
process.stdout.write(bad === 0 && yes > 0 ? `probe: OK (${yes} yes)\n` : `probe: FAIL (${bad} no, ${yes} yes)\n`);
process.exit(bad === 0 && yes > 0 ? 0 : 1);
