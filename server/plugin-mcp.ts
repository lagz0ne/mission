import { randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { maxRequest, requestHeaders, type Frame } from "./linked-mcp.ts";
import { MCP_NAME } from "./mcp-list.ts";
import type { missionLink } from "./mission-link.ts";

// Each session gets a private loopback endpoint. The host knows only granted names.
export function pluginMcp(call: ReturnType<typeof missionLink>["call"]) {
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
  async function open(agent: string) {
    const list = await call(agent, "mcp.list", {});
    if (list.isError) return {};
    const names: unknown = JSON.parse(list.text);
    if (!Array.isArray(names) || !names.every(n => typeof n === "string" && MCP_NAME.test(n))) return {};
    archive(agent);
    if (!names.length) return {};
    const auth = "Bearer " + randomUUID();
    const server = createServer(async (req, res) => {
      const name = req.url?.slice(1);
      if (req.headers.authorization !== auth || req.headers.origin || !names.includes(name)) {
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
        const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => requestHeaders.includes(k)));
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
