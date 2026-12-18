// One HTTP request goes home as a link event. Stream the response back in order, waiting
// for each write before reading more (a tools/call can reply with server-sent events).
import { randomUUID } from "node:crypto";
import { request, type IncomingMessage } from "node:http";
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import type { Lead } from "./lead-tokens.ts";
import { MCP_NAME } from "./mcp-list.ts";

export const maxRequest = 1 << 20;
export const requestHeaders = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
export const responseHeaders = ["content-type", "mcp-session-id", "mcp-protocol-version", "retry-after"];
const headers = z.record(z.string(), z.string());
const http = z.object({
  stream: z.uuid(), name: z.string().regex(MCP_NAME), method: z.enum(["POST", "GET", "DELETE"]),
  headers, body: z.string().max(maxRequest),
}).strict();
export const frames = defineRpc({
  name: "mission.mcp",
  input: z.object({ agent: z.string(), stream: z.uuid(), frame: z.union([
    z.object({ status: z.number().int().min(200).max(599), headers }),
    z.object({ data: z.string() }),
    z.object({ alive: z.literal(true) }),
  ]) }),
  output: z.boolean(),
});
export type Frame = z.infer<typeof frames.input>;
export type Deliver = (message: Frame) => Promise<boolean>;

// Only the controller knows this single-use key. It lets the existing /s route
// serve a registered lead without storing or forwarding the lead's bearer token.
export function linkedMcp(heartbeatMs = 20_000) {
  const pending = new Map<string, { lead: Lead; name: string; still: () => boolean }>();
  function take(key: string, name: string) {
    const entry = pending.get(key);
    if (!entry || entry.name !== name) return;
    pending.delete(key);
    return entry;
  }
  async function forward(port: number, lead: Lead, input: unknown, still: () => boolean, deliver: Deliver) {
    const { name, method, headers, body, stream } = http.parse(input);
    if (!still() || Buffer.byteLength(body) > maxRequest) throw new Error("invalid linked MCP request");
    const key = randomUUID();
    const send = async (frame: Frame["frame"]) => {
      if (!await deliver({ agent: lead.agentId, stream, frame })) throw new Error("MCP client closed");
    };
    const onward = Object.fromEntries(Object.entries(headers).filter(([k]) => requestHeaders.includes(k)));
    const req = request({ hostname: "127.0.0.1", port, path: "/s/" + name, method, agent: false,
      headers: { ...onward, authorization: "Bearer " + key },
    });
    // Stop an idle SSE connection even if the downstream client disappears between events.
    let checking = false;
    const heartbeat = setInterval(async () => {
      if (checking) return;
      checking = true;
      try { await send({ alive: true }); }
      catch { req.destroy(new Error("MCP client closed")); }
      finally { checking = false; }
    }, heartbeatMs);
    pending.set(key, { lead, name, still });
    try {
      const res = await new Promise<IncomingMessage>((resolve, reject) => {
        req.once("error", reject);
        req.once("response", resolve);
        req.end(method === "POST" ? body : undefined);
      });
      const back: Record<string, string> = {};
      for (const k of responseHeaders) if (typeof res.headers[k] === "string") back[k] = res.headers[k];
      await send({ status: res.statusCode ?? 502, headers: back });
      for await (const value of res) {
        for (let i = 0; i < value.length; i += 32768) {
          await send({ data: Buffer.from(value.subarray(i, i + 32768)).toString("base64") });
        }
      }
      return { text: "", isError: false };
    } finally {
      pending.delete(key);
      clearInterval(heartbeat);
      req.destroy();
    }
  }
  return { take, forward };
}
