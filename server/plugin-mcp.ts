import { LINK_TOOLS, listedTool } from "../shared/lead-tools.ts";
import { randomUUID } from "node:crypto";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { maxRequest, requestHeaders, responseHeaders, type Frame } from "./linked-mcp.ts";
import { grantedTo, MCP_NAME, mcpServersOf } from "./mcp-list.ts";
import { toolsCalled } from "./mcp-route.ts";
import type { missionLink } from "./mission-link.ts";

// Only the verified home checkout can use this route. Other hosts and
// stdio bridges require the controller. Never put their settings in a lead.
export function homeGrants(file: string, mission: string, verified: () => boolean) {
  return () => {
    const urls = new Map<string, string>();
    try {
      if (verified()) for (const s of grantedTo(mcpServersOf(file), mission)) {
        if (s.host === "home" && s.reach.kind === "http" && s.name !== "paseo") urls.set(s.name, s.reach.url);
      }
    } catch { urls.clear(); }
    return urls;
  };
}

// Pin the endpoint at open. Recheck the grant on each request and during
// long-lived streams. Use the same header allowlists as the linked route.
async function forwardHome(url: string, method: string, headers: IncomingMessage["headers"], body: Buffer,
  res: ServerResponse, allowed: () => boolean, firstReplyMs: number) {
  if (!allowed()) { res.writeHead(403).end(); return; }
  const target = new URL(url);
  const upstream = request({
    hostname: target.hostname === "[::1]" ? "::1" : "127.0.0.1", port: target.port || 80,
    path: target.pathname, method, agent: false, headers,
  });
  const stop = () => upstream.destroy(new Error("MCP session ended"));
  res.once("close", stop);
  const timer = setInterval(() => { if (!allowed()) stop(); }, 5000);
  // Bound the wait for response headers, without cutting off idle SSE streams.
  const deadline = setTimeout(stop, firstReplyMs);
  try {
    const reply = await new Promise<IncomingMessage>((resolve, reject) => {
      upstream.once("error", reject);
      upstream.once("response", resolve);
      upstream.end(method === "POST" ? body : undefined);
    });
    clearTimeout(deadline);
    if (!allowed()) { res.writeHead(403).end(); return; }
    const back = Object.fromEntries(Object.entries(reply.headers).filter(([k]) => responseHeaders.includes(k)));
    res.writeHead(reply.statusCode ?? 502, back);
    res.flushHeaders();
    await pipeline(reply, res);
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
    res.off("close", stop);
    upstream.destroy();
  }
}

// A plugin-linked lead has no saved Mission server. When Paseo cannot
// deliver plugin tools, use the same private listener as its other grants.
// The link still binds the agent and validates every command at home.
type Delivery = { call: ReturnType<typeof missionLink>["call"]; disabled: readonly string[] };
async function missionRequest(agent: string, delivery: Delivery, body: string, res: ServerResponse) {
  const m = JSON.parse(body);
  if (m?.id === undefined) { res.writeHead(202).end(); return; }
  const reply = (data: object) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, ...data }));
  const tools = LINK_TOOLS.filter(t => !delivery.disabled.includes("mission_" + t.name));
  if (m.method === "initialize") return reply({ result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mission", version: "1" } } });
  if (m.method === "ping") return reply({ result: {} });
  if (m.method === "tools/list") return reply({ result: { tools: tools.map(listedTool) } });
  const spec = tools.find(t => t.name === m.params?.name), input = m.params?.arguments ?? {};
  if (m.method !== "tools/call" || !spec || typeof input !== "object" || Array.isArray(input)) return reply({ error: { code: -32602, message: "invalid linked Mission tool or arguments" } });
  const { text, isError } = await delivery.call(agent, "mission_" + spec.name, input);
  return reply({ result: { content: [{ type: "text", text }], isError } });
}

// Each session gets a private loopback endpoint. The host knows only granted names.
export function pluginMcp(call: ReturnType<typeof missionLink>["call"], firstReplyMs = 125_000) {
  const sessions = new Map<string, ReturnType<typeof createServer>>();
  const pending = new Map<string, { agent: string; res: ServerResponse; refresh?: () => void }>();
  function archive(agent: string) {
    const server = sessions.get(agent);
    sessions.delete(agent);
    server?.close();
    server?.closeAllConnections();
    for (const [id, p] of pending) if (p.agent === agent) {
      pending.delete(id);
      p.res.destroy();
    }
  }
  async function receive({ agent, stream, frame }: Frame) {
    const p = pending.get(stream);
    if (!p || p.agent !== agent || p.res.destroyed) return false;
    p.refresh?.();
    if ("alive" in frame) return true;
    const { res } = p;
    if ("status" in frame) {
      if (res.headersSent) return false;
      res.writeHead(frame.status, frame.headers);
      res.flushHeaders();
      return true;
    }
    if (!res.headersSent) return false;
    return new Promise<boolean>(resolve => {
      const closed = () => resolve(false);
      res.once("close", closed);
      res.write(Buffer.from(frame.data, "base64"), err => {
        res.off("close", closed);
        resolve(!err);
      });
    });
  }
  // record: the call log of a home-checkout lead, whose calls do not pass home's route (server/mcp-route.ts logs those)
  async function open(agent: string, local?: ReturnType<typeof homeGrants>, record?: (server: string, tools: string[]) => void, delivery?: Delivery) {
    const urls = local?.();
    // Mission has its own delivery. Losing the other grants must not remove it at open.
    let granted: unknown = [];
    if (urls) granted = [...urls.keys()];
    else {
      try {
        const list = await call(agent, "mcp.list", {});
        if (!list.isError) granted = JSON.parse(list.text);
      } catch (e) {
        if (!delivery || local) throw e;
      }
    }
    const names: string[] = Array.isArray(granted) && granted.every(n => typeof n === "string" && MCP_NAME.test(n)) ? granted : [];
    archive(agent);
    if (delivery && !local && !names.includes("mission")) names.push("mission");
    if (!names.length) return {};
    const auth = "Bearer " + randomUUID();
    const server = createServer(async (req, res) => {
      const name = req.url?.slice(1);
      if (!name || req.headers.authorization !== auth || req.headers.origin || !names.includes(name)) {
        res.writeHead(403).end(); return;
      }
      const method = req.method;
      if (method !== "POST" && method !== "GET" && method !== "DELETE") {
        res.writeHead(405).end(); return;
      }
      const stream = randomUUID();
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxRequest) { res.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        if (delivery && !local && name === "mission") {
          if (method !== "POST") { res.writeHead(405).end(); return; }
          if (sessions.get(agent) !== server) { res.writeHead(403).end(); return; }
          await missionRequest(agent, delivery, Buffer.concat(chunks).toString(), res);
          return;
        }
        const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => requestHeaders.includes(k)));
        if (local && urls) {
          const url = urls.get(name);
          if (!url) { res.writeHead(403).end(); return; }
          // the body is at most maxRequest here (a bigger one is a 413 above), so every call is read whole
          if (record) { try { record(name, toolsCalled(Buffer.concat(chunks).toString())); } catch { /* record says its own errors; the log never stops a call */ } }
          await forwardHome(url, method, headers, Buffer.concat(chunks), res,
            () => sessions.get(agent) === server && local().get(name) === url, firstReplyMs);
          return;
        }
        const active = { agent, res, refresh: undefined };
        pending.set(stream, active);
        res.once("close", () => pending.delete(stream));
        const result = await call(agent, "mcp.http", { name, stream, method, headers, body: Buffer.concat(chunks).toString() }, undefined, active);
        if (result.isError || !res.headersSent) throw new Error("MCP request failed");
        res.end();
      } catch {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
      } finally { pending.delete(stream); }
    });
    sessions.set(agent, server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no MCP port");
    return Object.fromEntries(names.map(name => [name, {
      type: "http" as const, url: `http://127.0.0.1:${address.port}/${name}`, headers: { Authorization: auth },
    }]));
  }
  return { open, archive, receive, close: () => { for (const agent of sessions.keys()) archive(agent); } };
}
