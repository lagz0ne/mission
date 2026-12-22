// The live probe of the tool path (live-7b, 12-22): it proves with this build's code that a real lead's stdio mission
// tools count as the tool path. Read only: it reads /proc and the paseo.pid files.
// For each agent id (or a prefix that names one agent) it finds the agent's `mission mcp` servers and walks up from
// each with toolPath (server/provider-call.ts), against the daemons of Mission's own home and the live (beside) home, as
// cmds/mission.ts reads the config with "daemon": "own" (daemonHomes). For each server it prints its binary and whether
// that is still the file at its path: a server serves the tool list of the binary it loaded at start, and spawns the
// file at that path for each call. The last hop (a tool call under mission mcp) is in test/provider-call.test.ts.
// Run: bun scripts/tool-path-probe.ts --need <id> [--need <id>] [<id>...] [--exe <path>]
//   --need: that agent must give a yes under Mission's own daemon; at least one is needed. The other ids are listed.
//   --exe: a needed agent's yes counts only from a server that loaded the very file at <path> now (the same inode): the
//   check after a go-live, for a lead session started after the swap.
// "no mission tool in this session" (no mission mcp) is no failure for a listed id. Exit 1 on any NO, an id that names no
// agent (needed) or more than one, or a needed agent with no yes. One run, one exit code.
import { readdirSync, statSync } from "node:fs";

import { daemonHomes } from "../server/daemon-port.ts";
import { daemonPids, judgeServers, procFs } from "../server/provider-call.ts";

const args = process.argv.slice(2), need = new Set<string>(), ids: string[] = [];
let exe = "";
for (let i = 0; i < args.length; i++) {
  const a = args[i] ?? "";
  if (a === "--need") { const n = args[++i] ?? ""; need.add(n); ids.push(n); } else if (a === "--exe") exe = args[++i] ?? ""; else ids.push(a);
}
if (need.size === 0 || ids.some((x) => !/^[0-9a-f-]{4,}$/.test(x)) || args.includes("--exe") && exe === "") {
  process.stderr.write("usage: bun scripts/tool-path-probe.ts --need <agent id> [--need <id>] [<agent id>...] [--exe <path>]\n"); process.exit(2);
}
const { live, own } = daemonHomes(process.env);
const ownPids = new Set(daemonPids([own])), homeOf = (p: number): string => (ownPids.has(p) ? "Mission's own" : "live (beside)");
const daemons = [...new Set([...daemonPids([live]), ...ownPids])];
const pids = readdirSync("/proc").filter((x) => /^\d+$/.test(x)).map(Number);
const agentOf = new Map(pids.map((p) => [p, procFs.agentId(p)] as const));
const name = (p: number): string => `${procFs.comm(p) || "?"} ${p}`;
const ino = (path: string): string => { try { const s = statSync(path); return `${s.dev}:${s.ino}`; } catch { return ""; } };
/** the binary a server loaded, and whether it is the file at that path now */
const build = (p: number): { text: string; same: (path: string) => boolean } => {
  const path = procFs.exe(p), loaded = ino(`/proc/${p}/exe`), now = ino(path);
  const text = path === "" ? "unreadable" : loaded !== "" && loaded === now ? `${path} (the file there now)` : `${path} (an older file: replaced since the server started; its tool list is the old one, its calls run the file there now)`;
  return { text, same: (x) => loaded !== "" && loaded === ino(x) };
};
let bad = 0;
for (const id of ids) {
  const short = id.slice(0, 8), needed = need.has(id), full = [...new Set([...agentOf.values()].filter((a) => a !== "" && a !== "?" && a.startsWith(id)))];
  const say = (s: string): void => { process.stdout.write(`${short}${needed ? " (needed)" : ""}: ${s}\n`); };
  if (full.length !== 1) { say(full.length === 0 ? "no process of this agent on this machine" : `names ${full.length} agents: give more of the id`); if (full.length > 1 || needed) bad++; continue; }
  // Mission's servers: a mission bin by name (any version), cmds/mission.ts, or (with --exe) the very file at that path;
  // another product's MCP server of the same shape is listed, not judged
  const all = pids.filter((p) => agentOf.get(p) === full[0]);
  const judged = judgeServers({ proc: procFs, servers: all, agentId: full[0] ?? "", daemons, sameExe: (p) => exe !== "" && build(p).same(exe) });
  for (const j of judged.filter((x) => x.kind === "other")) say(`another MCP server, not Mission: ${procFs.exe(j.mcp) || "?"} (pid ${j.mcp}), not judged`);
  const mine = judged.filter((x) => x.kind !== "other");
  if (mine.length === 0) { say("no mission tool in this session (no mission mcp under its provider)"); if (needed) bad++; continue; }
  let yes = 0;
  for (const r of mine) {
    const chain = r.chain.map(name).join(" > "), b = build(r.mcp), end = r.chain[r.chain.length - 1] ?? 0;
    if (r.kind === "no") { bad++; say(`tool path: NO: ${r.why} (${chain}); its build: ${b.text}`); continue; }
    say(`tool path: yes, under ${homeOf(end)} daemon (${chain}); its build: ${b.text}`);
    if (!needed) continue;
    if (!ownPids.has(end)) say("  not under Mission's own daemon: no yes for a needed agent");
    else if (exe !== "" && !b.same(exe)) say(`  not the file at ${exe} now: no yes for a needed agent (start its session again after the swap)`);
    else yes++;
  }
  if (needed && yes === 0) bad++;
}
process.stdout.write(bad === 0 ? "probe: OK\n" : `probe: FAIL (${bad})\n`);
process.exit(bad === 0 ? 0 : 1);
