// The MCP servers Mission routes across hosts (docs/research/controller.md part 6): the list is in Mission's config file,
// mcp.<name> = { host, url } for an HTTP server on that host's loopback, or { host, command, args?, envFile? } for a stdio
// one (b-mcp-stdio wraps it as HTTP there), each with missions: ["<project>/<slug>" | "<project>/*", ...]. The config holds
// no secret: a server's logins stay on its host (its own env, or envFile there). The grant is checked at home, on every
// call, against the mission of the lead's token (server/lead-mcp.ts); an entry that does not read is left out with its
// reason, so a typo refuses, never opens.
import { readFileSync } from "node:fs";

import { MISSION } from "./lead-tokens.ts";

/** port: the loopback port of a stdio server's bridge on its host (none: server/mcp-bridge.ts bridgePort derives one) */
export type McpReach = { kind: "http"; url: string } | { kind: "stdio"; command: string; args: string[]; envFile?: string; port?: number };
/** host: a host's name as the commands know it (server/host-list.ts), or "home" for the controller's own machine */
export interface McpServer { name: string; host: string; reach: McpReach; missions: string[] }
export interface McpList { servers: McpServer[]; errors: string[] }

/** A name that goes in a path (/s/<name>) as it is. */
export const MCP_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const PROJECT_ALL = /^[a-z0-9][a-z0-9._-]*\/\*$/;
// a plain path, no query or fragment: a login put there would sit in the config (review 12-16)
const LOOPBACK_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(\/[A-Za-z0-9._~\/-]*)?$/;
/** A word that names a login (a flag such as --token or --api-key=…): its value would sit in the config and on the
 *  host's command line, so it goes in envFile on that host. */
const LOGIN_WORD = /^(--?)?[a-z0-9_-]*(token|secret|passw(or)?d|api[-_]?key|apikey|auth|credential)[a-z0-9_-]*(=|$)/i;
/** A word that carries a login itself (a header, a bearer, a cookie); and the flags whose next word is one (curl's -u,
 *  -H). A guard against the plain cases, not a proof: the rule stays "logins in envFile on the host" (codex 12-16). */
const LOGIN_TEXT = /(authorization|bearer\s|cookie|x-api-key)/i;
const LOGIN_FLAG = /^(-u|--user|-H|--header|--cookie)$/;
const LOGINS = "no logins in Mission's config; they stay on the server's host (its own env, or envFile there)";
const KEYS = new Set(["host", "url", "command", "args", "envFile", "port", "missions"]);

/** One entry of mcp in the config, or the reason it is left out. */
function serverOf(name: string, v: unknown): McpServer | string {
  if (!MCP_NAME.test(name)) return `a name is small letters, digits, - and _ (it goes in the path /s/<name>)`;
  if (name === "mission") return "mission is the name of the mission tools in a lead's session: name it otherwise";
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "not an object";
  const x = v as Record<string, unknown>;
  for (const k of Object.keys(x)) {
    if (KEYS.has(k)) continue;
    return k === "env" || k === "headers"
      ? `${k}: ${LOGINS}`
      : `${k}: not a word of an MCP server (${[...KEYS].join(", ")})`;
  }
  if (typeof x.host !== "string" || x.host === "") return `host: a host's name, or "home"`;
  if (!Array.isArray(x.missions) || x.missions.length === 0) return `missions: a list of "<project>/<slug>" or "<project>/*" (none: no mission may use it, so leave it out)`;
  // the place of a bad item, not its value: the reason goes to the controller's log
  const bad = x.missions.findIndex((m) => typeof m !== "string" || !(MISSION.test(m) || PROJECT_ALL.test(m)));
  if (bad >= 0) return `missions[${bad}] is not "<project>/<slug>" or "<project>/*"`;
  const missions = x.missions as string[];
  const http = x.url !== undefined, stdio = x.command !== undefined;
  if (http === stdio) return "one of url (an HTTP server) or command (a stdio one)";
  if (http) {
    if (x.args !== undefined || x.envFile !== undefined || x.port !== undefined) return "args, envFile and port are for a stdio server (command); an HTTP server's port is in its url";
    if (typeof x.url === "string" && /[?#]/.test(x.url)) return `url: a query or fragment: ${LOGINS}`;
    const m = typeof x.url === "string" ? LOOPBACK_URL.exec(x.url) : null;
    const port = m ? Number(m[2]) : 0;
    // no . or .. segment: a proxy that tidies the path would reach another endpoint there (codex 12-16)
    if (m && (m[3] ?? "").split("/").some((s) => s === "." || s === "..")) return "url: a path with no . or .. in it";
    if (!m || port < 1 || port > 65535) return "url: http://127.0.0.1:<port>/<path> on its host's loopback (home reaches it through the host link)";
    return { name, host: x.host, reach: { kind: "http", url: x.url as string }, missions };
  }
  if (typeof x.command !== "string" || x.command === "" || /[\s=]/.test(x.command)) return "command: the program to run on its host, one word (its words go in args)";
  if (x.args !== undefined && (!Array.isArray(x.args) || x.args.some((a) => typeof a !== "string"))) return "args: a list of words";
  const args = (x.args as string[] | undefined) ?? [];
  if (args.some((a, i) => LOGIN_WORD.test(a) || LOGIN_TEXT.test(a) || (i > 0 && LOGIN_FLAG.test(args[i - 1] ?? "")))) return `args: a word names or carries a login: ${LOGINS}`;
  if (x.envFile !== undefined && (typeof x.envFile !== "string" || !x.envFile.startsWith("/"))) return "envFile: a full path on the server's host";
  // the bridge's port on the server's host: not a port of the system (below 1024)
  if (x.port !== undefined && !(typeof x.port === "number" && Number.isInteger(x.port) && x.port >= 1024 && x.port <= 65535)) return "port: the bridge's loopback port on its host, 1024 to 65535";
  return { name, host: x.host, reach: { kind: "stdio", command: x.command, args: (x.args as string[] | undefined) ?? [], ...(x.envFile ? { envFile: x.envFile as string } : {}), ...(x.port !== undefined ? { port: x.port as number } : {}) }, missions };
}

/** A URL's port, with the default port of its scheme when it names none (new URL drops 80 and 443). */
const urlPort = (url: string): number => { const u = new URL(url); return u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80; };

/** The mcp part of a config (the parsed JSON). */
export function mcpListOf(raw: unknown): McpList {
  const mcp = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>).mcp : undefined;
  if (mcp === undefined) return { servers: [], errors: [] };
  if (mcp === null || typeof mcp !== "object" || Array.isArray(mcp)) return { servers: [], errors: ["mcp: an object of <name>: { host, url | command, missions }"] };
  const servers: McpServer[] = [], errors: string[] = [];
  // the loopback ports each host's servers take: an HTTP server's from its url, a stdio server's bridge port; a bridge
  // on a port another server of that host takes would fail there, so it is left out with the one that holds the port
  const taken = new Map<string, string>();
  const portOf = (s: McpServer): number => s.reach.kind === "stdio" ? bridgePortOf(s.name, s.reach.port) : urlPort(s.reach.url);
  const all: McpServer[] = [];
  for (const [name, v] of Object.entries(mcp)) {
    const s = serverOf(name, v);
    if (typeof s === "string") errors.push(`mcp.${name}: ${s}`); else all.push(s);
  }
  // HTTP servers first: two entries may name one HTTP server (other grants); a bridge may not take its port
  for (const s of [...all.filter((x) => x.reach.kind === "http"), ...all.filter((x) => x.reach.kind === "stdio")]) {
    const at = `${s.host} ${portOf(s)}`, holder = taken.get(at);
    if (s.reach.kind === "stdio" && holder !== undefined) { errors.push(`mcp.${s.name}: port ${portOf(s)} on host ${s.host} is taken by mcp.${holder}: give one of them another port (mcp.<name>.port)`); continue; }
    if (holder === undefined) taken.set(at, s.name);
  }
  // in the config's order
  for (const s of all) if (!errors.some((e) => e.startsWith(`mcp.${s.name}:`))) servers.push(s);
  return { servers, errors };
}

/** The loopback port of a stdio server's bridge on its host: the config's, else 47200 + (FNV-1a 32 of the name mod 200),
 *  next to the brokers' 47100. Two names may meet on one port: mcpListOf then leaves the second out and says so. */
export const BRIDGE_PORT_BASE = 47200, BRIDGE_PORTS = 200;
export function bridgePortOf(name: string, port?: number): number {
  if (port !== undefined) return port;
  let h = 0x811c9dc5;
  for (const c of Buffer.from(name, "utf8")) { h ^= c; h = Math.imul(h, 0x01000193) >>> 0; }
  return BRIDGE_PORT_BASE + (h % BRIDGE_PORTS);
}

/** The list in the config file, read now (a change counts at the next call); a file that does not read is no servers,
 *  with the reason (none when there is no file). */
export function mcpServersOf(configFile: string): McpList {
  let text: string;
  // no file is no servers; a file that is there and cannot be read says so (codex 12-16)
  try { text = readFileSync(configFile, "utf8"); }
  catch (e) { return { servers: [], errors: e instanceof Error && "code" in e && e.code === "ENOENT" ? [] : [`config file cannot be read: ${e instanceof Error ? e.message : String(e)}`] }; }
  try { return mcpListOf(JSON.parse(text)); } catch (e) { return { servers: [], errors: [`config file is not JSON: ${e instanceof Error ? e.message : String(e)}`] }; }
}

/** Does a missions list let this mission in. */
export function grants(missions: string[], mission: string): boolean {
  if (!MISSION.test(mission)) return false;
  const project = mission.slice(0, mission.indexOf("/"));
  return missions.some((m) => m === mission || m === `${project}/*`);
}

export type Grant = { ok: true; server: McpServer } | { ok: false; code: 403 | 404; why: string };
/** The door: may the lead of this mission use the server of this name. */
export function grantOf(list: McpList, name: string, mission: string): Grant {
  const server = list.servers.find((s) => s.name === name);
  if (!server) {
    const left = list.errors.find((e) => e.startsWith(`mcp.${name}:`));
    // the reason it is left out is in the controller's log, not told to a lead (review 12-16)
    return { ok: false, code: 404, why: left ? `MCP server ${name} is left out of Mission's config (the controller's log says why)` : `no MCP server ${name} in Mission's config` };
  }
  // the other missions it is granted to are not told
  if (!grants(server.missions, mission)) return { ok: false, code: 403, why: `MCP server ${name} is not granted to mission ${mission}` };
  return { ok: true, server };
}

/** The servers a mission may use, by name. */
export const grantedTo = (list: McpList, mission: string): McpServer[] => list.servers.filter((s) => grants(s.missions, mission));
