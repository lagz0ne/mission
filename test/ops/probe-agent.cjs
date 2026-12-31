// A scripted ACP agent for scripts/ops-matrix.ts: no model. It speaks ACP JSON-RPC on stdio (one JSON per line).
// On session/new it writes what the session gave it (cwd, PATH, mission on PATH, MCP servers by name and type, any
// system prompt or _meta it sees) to OPS_PROBE_OUT/<agent>-session.json. On session/prompt it runs the word the prompt
// starts with ("tools", "call", "say", "shim", "commit", "cut"; JSON after it), writes OPS_PROBE_OUT/<agent>-<word>.json, and ends the turn.
// CommonJS, node: modules only. It never prints a header value of an MCP server.
"use strict";
const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const { join, delimiter } = require("node:path");

// The wrapper drops provider environment variables. Return these measurements
// through a directory passed separately on the scripted provider command line.
const canary = process.argv[2] === "--canary";
const launch = canary ? require("node:crypto").randomUUID() : undefined;
const OUT = canary ? process.argv[3] : process.env.OPS_PROBE_OUT || "";
const who = (process.env.PASEO_AGENT_ID || "noid").replace(/[^A-Za-z0-9_-]/g, "_");
const put = (name, v) => { if (OUT === "") return; mkdirSync(OUT, { recursive: true }); writeFileSync(join(OUT, who + "-" + name + ".json"), JSON.stringify(v, null, 2)); };
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const sessions = new Map();
let seq = 0;

// Inspect a fresh prompt, never a signed-in session. Only return matched synthetic markers.
function codexMarkers(cwd) {
  const { executable, base, host, markers } = JSON.parse(process.argv[5]);
  const home = process.env.HOME || "";
  const personal = join(base, "personal", host);
  const isolated = join(base, host, "lead-homes");
  if (cwd !== join(base, "ws", host) || process.env.CODEX_HOME !== join(home, ".codex") ||
      (home !== personal && require("node:path").dirname(home) !== isolated)) return { error: "unexpected scratch paths" };
  const run = spawnSync(executable, ["debug", "prompt-input"], { cwd, encoding: "utf8", timeout: 20000, maxBuffer: 4194304 });
  if (run.status !== 0) return { exit: run.status, error: run.error?.code };
  try {
    if (Array.isArray(JSON.parse(run.stdout))) return markers.filter(marker => run.stdout.includes(marker));
  } catch { /* Never log prompt content. */ }
  return { error: "invalid prompt input" };
}

const onPath = (cmd) => (process.env.PATH || "").split(delimiter).filter(Boolean).map((d) => join(d, cmd)).find((p) => existsSync(p)) || null;
// by name and type only: a URL or a command line can hold a host name or a path
const shapeOf = (s) => ({ name: s.name, type: s.type || (s.command ? "stdio" : "unknown") });
const RULES = /lead of the mission|mission rules/i;

/** One MCP client over Streamable HTTP: a JSON or an SSE answer, the session id from the header. */
async function mcp(server) {
  let sid = null, id = 0;
  const headers = {};
  for (const h of server.headers || []) headers[h.name] = h.value;
  const call = async (method, params, note) => {
    const body = note ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id: ++id, method, params };
    const r = await fetch(server.url, { method: "POST", headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify(body) });
    sid = r.headers.get("mcp-session-id") || sid;
    if (note) return null;
    const text = await r.text();
    if (!r.ok) throw new Error(method + ": HTTP " + r.status + " " + text.slice(0, 200));
    const json = (r.headers.get("content-type") || "").includes("text/event-stream")
      ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((m) => m.id === body.id)
      : JSON.parse(text);
    if (!json) throw new Error(method + ": no answer");
    if (json.error) throw new Error(method + ": " + JSON.stringify(json.error).slice(0, 300));
    return json.result;
  };
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ops-probe", version: "0" } });
  await call("notifications/initialized", {}, true);
  return call;
}

const textOf = (res) => (res && Array.isArray(res.content) ? res.content.filter((c) => c.type === "text").map((c) => c.text).join("") : JSON.stringify(res));

async function doTools(s, arg) {
  const out = { servers: [] };
  for (const server of s.mcpServers.filter((x) => x.type === "http" || x.type === "sse")) {
    const row = { name: server.name, tools: [], calls: {} };
    out.servers.push(row);
    try {
      const call = await mcp(server);
      const listed = (await call("tools/list", {})).tools || [];
      row.tools = listed.map((t) => t.name);
      if (arg.linked) row.leadSkill = listed.find(t => t.name === "mission_rules")?.description?.includes("mission_road and mission_ledger");
      const has = (n) => row.tools.includes(n);
      const tool = async (name, args) => { try { const r = await call("tools/call", { name, arguments: args }); row.calls[name] = { isError: !!r.isError, text: textOf(r) }; } catch (e) { row.calls[name] = { error: e.message }; } };
      if (arg.linked && has("probe_ping")) await tool("probe_ping", {});
      if (has("mission_road")) await tool("mission_road", { mission: arg.mission });
      if (has("mission_log")) await tool("mission_log", { mission: arg.mission, stream: "-", text: "probe note " + arg.nonce });
      if (arg.linked && has("mission_note")) {
        await tool("mission_note", { mission: arg.mission, leg: "gaps", text: "found: " + arg.nonce });
        await tool("mission_leg_show", { mission: arg.mission, leg: "gaps" });
        await tool("mission_open", { mission: arg.mission, stream: "s-" + arg.nonce, text: "probe " + arg.nonce, check: arg.check });
        await tool("mission_ledger", { mission: arg.mission });
      } else if (has("mission_open")) await tool("mission_open", { mission: arg.mission, stream: "s-" + arg.nonce, text: "probe check " + arg.nonce, check: arg.check });
      if (has("mission_rules")) await tool("mission_rules", { mission: arg.mission });
    } catch (e) { row.error = e.message; }
  }
  return out;
}

// ops-plugin: every mission tool the session has, server by server, and the calls that were asked for, in order
async function doCalls(s, arg) {
  const out = { servers: [], calls: [] };
  for (const server of s.mcpServers.filter((x) => x.type === "http" || x.type === "sse")) {
    try {
      const call = await mcp(server);
      const tools = ((await call("tools/list", {})).tools || []).map((t) => t.name);
      out.servers.push({ name: server.name, mission: tools.filter((n) => n.startsWith("mission_")) });
      for (const c of arg.calls || []) if (tools.includes(c.name)) {
        // with its mission: the reader finds a call by what it was, never by its place
        const row = { name: c.name, mission: c.args?.mission };
        try { const r = await call("tools/call", { name: c.name, arguments: c.args }); out.calls.push({ ...row, isError: !!r.isError, text: textOf(r) }); }
        catch (e) { out.calls.push({ ...row, isError: true, text: e.message }); }
      }
    } catch (e) { out.servers.push({ name: server.name, error: e.message }); }
  }
  return out;
}

// b-cut: one slow linked call, while the scratch cuts home's link to this host
async function doCut(s, arg) {
  const out = { calls: {} };
  for (const server of s.mcpServers.filter((x) => x.type === "http" || x.type === "sse")) {
    try {
      const call = await mcp(server);
      const listed = ((await call("tools/list", {})).tools || []).map((t) => t.name);
      if (!listed.includes("mission_open")) continue;
      const tool = async (name, args) => { try { const r = await call("tools/call", { name, arguments: args }); out.calls[name] = { isError: !!r.isError, text: textOf(r) }; } catch (e) { out.calls[name] = { error: e.message }; } };
      await tool("mission_open", { mission: arg.mission, stream: "s-" + arg.nonce, text: "cut " + arg.nonce, check: arg.check });
      await tool("mission_road", { mission: arg.mission });
    } catch (e) { out.error = e.message; }
  }
  return out;
}

function doShim(s, arg) {
  const r = spawnSync("sh", ["-c", "command -v mission; mission road " + arg.mission], { cwd: s.cwd, encoding: "utf8", timeout: 60000 });
  if (arg.linked) {
    const call = (...args) => {
      const p = spawnSync("mission", args, { cwd: s.cwd, encoding: "utf8", timeout: 30000 });
      return { code: p.status, stdout: p.stdout, stderr: p.stderr };
    };
    return { which: onPath("mission"), read: call("leg", "show", arg.mission, "gaps"), rules: call("rules", arg.mission),
      close: call("close", arg.mission, "s-" + arg.nonce, "verified on host"),
      write: call("log", arg.mission, "-", "shell note " + arg.nonce), ledger: call("ledger", arg.mission),
      denied: call("log", "ops/other", "-", "refuse") };
  }
  const lines = (r.stdout || "").split("\n");
  const where = r.status === 127 || !lines[0].startsWith("/") ? null : lines[0];
  return { which: where, code: r.status, stdout: where ? lines.slice(1).join("\n") : r.stdout, stderr: r.stderr };
}

function doCommit(s, arg) {
  const git = (...a) => spawnSync("git", ["-c", "user.name=probe", "-c", "user.email=probe@invalid", "-c", "commit.gpgsign=false", ...a], { cwd: s.cwd, encoding: "utf8", timeout: 60000 });
  writeFileSync(join(s.cwd, "probe-" + arg.nonce + ".txt"), arg.nonce + "\n");
  const add = git("add", "probe-" + arg.nonce + ".txt"), c = git("commit", "-q", "-m", "probe " + arg.nonce), head = git("rev-parse", "HEAD"), br = git("rev-parse", "--abbrev-ref", "HEAD");
  return { code: c.status, add: add.status, err: (add.stderr || "") + (c.stderr || ""), head: head.stdout.trim(), branch: br.stdout.trim() };
}

async function prompt(id, p) {
  const s = sessions.get(p.sessionId);
  const text = (p.prompt || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  const word = text.split(/\s/)[0] || "", rest = text.slice(word.length).trim();
  let arg = {};
  try { arg = rest ? JSON.parse(rest) : {}; } catch { arg = {}; }
  let res;
  try {
    if (!s) res = { error: "no such session" };
    else if (word === "tools") res = await doTools(s, arg);
    else if (word === "cut") res = await doCut(s, arg);
    else if (word === "grant") {
      const call = await mcp(s.mcpServers.find(server => server.name === arg.name));
      const listed = await call("tools/list", {});
      const reply = await call("tools/call", { name: arg.tool, arguments: {} });
      res = { listed: listed.tools.some(t => t.name === arg.tool), pong: !reply.isError && textOf(reply) === "pong" };
    }
    else if (word === "revoked") {
      await mcp(s.mcpServers.find(server => server.name === arg.name));
      res = { error: "still allowed" };
    }
    else if (word === "shim") res = doShim(s, arg);
    else if (word === "call") res = await doCalls(s, arg);
    else if (word === "say") res = { said: arg.text };
    else if (word === "commit") res = doCommit(s, arg);
    else res = { said: text.slice(0, 200) };
  } catch (e) { res = { error: e.message }; }
  // Paseo can prefix a switch prompt with context from the previous provider.
  const marker = canary && text.match(/handoff-[0-9a-f-]{36}/g)?.at(-1);
  if (marker) {
    const input = JSON.stringify(p);
    const markers = process.argv[5] && JSON.parse(process.argv[5]).markers.filter(value => input.includes(value));
    const expected = join(OUT, who + "-expected-history");
    let ordered;
    if (existsSync(expected)) {
      const history = JSON.parse(readFileSync(expected, "utf8"));
      let offset = 0;
      ordered = 0;
      for (const value of [...history, marker]) {
        const at = text.indexOf(value, offset);
        if (!value || at < 0) break;
        offset = at + value.length;
        ordered++;
      }
    }
    put(marker, { launch, received: !!s, markers, ordered });
  } else put(word || "prompt", canary ? { ...res, launch } : res);
  const reply = word === "say" ? String(arg.text) : word === "views" ? [
    "Checkout review", "", "[Open source](example.ts:2)", "",
    "```ui",
    'Card("Workspace review", [File("example.ts", 2), Snippet("example.ts", 2, 3), Image("badge.png"), Changes("uncommitted", ["README"])])',
    "```",
  ].join("\n") : "probe: " + (word || "prompt") + " done";
  send({ method: "session/update", params: { sessionId: p.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } } });
  send({ id, result: { stopReason: "end_turn" } });
}

function onRequest(m) {
  const p = m.params || {};
  if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: canary, mcpCapabilities: { http: true, sse: false }, promptCapabilities: {} }, authMethods: [] } });
  if (m.method === "session/new" || (canary && m.method === "session/load")) {
    const loading = m.method === "session/load";
    const sessionId = loading ? p.sessionId : "probe-" + process.pid + "-" + ++seq;
    const servers = (p.mcpServers || []).map((x) => ({ ...x, type: x.type || (x.command ? "stdio" : "unknown") }));
    sessions.set(sessionId, { cwd: p.cwd, mcpServers: servers });
    const known = new Set(["cwd", "mcpServers", "sessionId"]);
    put("session", {
      ...(canary ? { canary: {
        launch, pid: process.pid, method: m.method, provider: process.argv[4],
        ...(process.argv[5] ? { codex: codexMarkers(p.cwd) } : {}),
        native: require("node:crypto").createHash("sha256").update(sessionId).digest("hex"),
        saved: !!process.env.HOME && existsSync(join(process.env.HOME, ".probe-state")),
        homeMarker: !!process.env.HOME && existsSync(join(process.env.HOME, ".personal-marker")),
        envMarker: process.env.OPS_PERSONAL_MARKER !== undefined,
        homeDigest: require("node:crypto").createHash("sha256").update(process.env.HOME || "").digest("hex"),
        ownConfig: process.env.XDG_CONFIG_HOME === join(process.env.HOME || "", ".config"),
      } } : {}),
      probePath: (process.env.PATH || "").split(delimiter).includes("/probe-path"),
      missionOnPath: onPath("mission") !== null, mcpServers: servers.map(shapeOf),
      // only whether a system prompt or _meta came, and whether it holds the rules: never their text
      systemPrompt: (p.systemPrompt ?? p._meta?.systemPrompt) == null ? null : { rules: RULES.test(String(p.systemPrompt ?? p._meta?.systemPrompt)) },
      meta: p._meta == null ? null : { keys: Object.keys(p._meta), rules: RULES.test(JSON.stringify(p._meta)) },
      otherParams: Object.keys(p).filter((k) => !known.has(k)),
      env: { PASEO_HOME: process.env.PASEO_HOME ? "set" : null, PASEO_AGENT_ID: process.env.PASEO_AGENT_ID ?? null, MISSION_KEYS: Object.keys(process.env).filter((k) => k.startsWith("MISSION")) },
    });
    return send({ id: m.id, result: loading ? {} : { sessionId } });
  }
  if (m.method === "session/prompt") { void prompt(m.id, p); return; }
  return send({ id: m.id, result: {} });
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line === "") continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.method && m.id !== undefined) onRequest(m);
    // notifications (session/cancel) and answers to our own requests need nothing
  }
});
process.stdin.on("end", () => process.exit(0));
