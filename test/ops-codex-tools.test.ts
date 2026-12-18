import { expect, test } from "bun:test";
import { holdPing, toolExchange } from "../scripts/ops-codex-tools.ts";

const paseo = { type: "namespace", name: "mcp__paseo", tools: [{ name: "mission_road" }, { name: "mission_rules" }] };
const grant = { type: "namespace", name: "mcp__probe_mcp", tools: [{ name: "probe_ping" }] };
const tools = [paseo, grant];
const start = { tools, input: [] };
const lead = () => toolExchange("granted", "home-road-current");
function response(call: { call_id: string }, text: string) {
  return { type: "function_call_output", call_id: call.call_id, output: [{ type: "input_text", text }] };
}

test("controls have just Paseo, leads require the home grant and refuse other servers", () => {
  expect(toolExchange("control", "").next({ tools: [paseo], input: [] })).toBeUndefined();
  expect(() => toolExchange("control", "").next(start)).toThrow("unexpected native MCP");
  for (const list of [[paseo], [grant], [...tools, { ...grant, name: "mcp__decoy" }], [paseo, { ...grant, tools: [] }]]) {
    expect(() => lead().next({ tools: list, input: [] })).toThrow("unexpected native MCP");
  }
});

test("the road must come from this run in the matching output text", () => {
  const exchange = lead();
  const road = exchange.next(start)!;
  const result = response(road, "home-road-current");
  for (const wrong of [response(road, "old"), { ...result, call_id: "other" }, { ...result, output: { metadata: "home-road-current" } }]) {
    expect(() => exchange.next({ tools, input: [road, wrong] })).toThrow("mission_road");
  }
  expect(() => exchange.next({ tools, input: [road, result, result] })).toThrow("mission_road");
});

test("ping needs a fresh receipt from exactly one call in this turn", () => {
  const exchange = lead();
  const road = exchange.next(start)!;
  expect(() => exchange.ping("probe_ping")).toThrow("unexpected MCP ping");
  const ping = exchange.next({ tools, input: [road, response(road, "home-road-current")] })!;
  const finish = (text: string) => exchange.next({ tools, input: [ping, response(ping, text)] });
  expect(() => finish("")).toThrow("probe_ping");
  const receipt = exchange.ping("probe_ping");
  expect(() => exchange.ping("probe_ping")).toThrow("unexpected MCP ping");
  expect(() => finish("pong-stale")).toThrow("probe_ping");
  expect(exchange.complete()).toBe(false);
  expect(finish(receipt)).toBeUndefined();
  expect(exchange.complete()).toBe(true);
  expect(() => finish(receipt)).toThrow("extra Codex request");
});

test("a held ping requires a live request, withdrawal and a peer disconnect before the deadline", async () => {
  const peer = new AbortController();
  await holdPing(peer.signal, undefined, 5);
  let withdrawals = 0;
  await holdPing(peer.signal, () => { withdrawals++; peer.abort(); }, 500);
  await expect(holdPing(peer.signal, () => { withdrawals++; })).rejects.toThrow("already closed");
  expect(withdrawals).toBe(1);
  const open = new AbortController();
  await expect(holdPing(open.signal, () => {}, 5)).rejects.toThrow("stayed open");
  await expect(holdPing(open.signal, () => { throw new Error("write failed"); })).rejects.toThrow("write failed");
  const granted = holdPing(open.signal);
  open.abort();
  await expect(granted).rejects.toThrow("closed early");
});

test("an interrupted call must reach the server once, fail without returning its receipt and preserve road access", () => {
  const exchange = toolExchange("interrupted", "home-road-current");
  const ping = exchange.next(start)!;
  const next = (text: string) => exchange.next({ tools, input: [ping, response(ping, text)] });
  const error = "tool call error: unexpected server response HTTP 502";
  expect(() => next(error)).toThrow("probe_ping");
  const receipt = exchange.ping("probe_ping");
  expect(() => exchange.ping("probe_ping")).toThrow("unexpected MCP ping");
  for (const wrong of [receipt, error + " " + receipt, "HTTP 502", "tool call error: HTTP 403", "timeout"]) {
    expect(() => next(wrong)).toThrow("probe_ping");
  }
  const road = next(error)!;
  expect(road.name).toBe("mission_road");
  exchange.next({ tools, input: [road, response(road, "home-road-current")] });
  expect(exchange.complete()).toBe(true);
});

test("a revoked ping must be forbidden before reaching the MCP server, then the road must still work", () => {
  const exchange = toolExchange("revoked", "home-road-current");
  const ping = exchange.next(start)!;
  expect(ping.name).toBe("probe_ping");
  expect(() => exchange.ping(ping.name)).toThrow("unexpected MCP ping");
  const next = (text: string) => exchange.next({ tools, input: [ping, response(ping, text)] });
  const error = "tool call error: unexpected server response HTTP 403";
  for (const wrong of ["pong-stale", "tool call error: HTTP 502", error + " pong-stale", "HTTP 403", "permission denied", "timeout"]) {
    expect(() => next(wrong)).toThrow("probe_ping");
  }
  const denied = response(ping, error);
  expect(() => exchange.next({ tools, input: [ping, { ...denied, call_id: "other" }] })).toThrow("probe_ping");
  const road = next(error)!;
  expect(road.name).toBe("mission_road");
  expect(exchange.complete()).toBe(false);
  expect(() => exchange.next({ tools, input: [road, response(road, "403 Forbidden")] })).toThrow("mission_road");
  exchange.next({ tools, input: [road, response(road, "home-road-current")] });
  expect(exchange.complete()).toBe(true);
});

test("only one matching scratch Codex permission per call can receive a one-time reply", async () => {
  const exchange = lead();
  const road = exchange.next(start)!;
  const mcp = { server: "paseo", tool: road.name };
  const request = { id: "id", name: road.name, mcp, provider: "codex", kind: "tool" } as const;
  const replies: unknown[] = [];
  const respondToPermission = async (value: unknown) => { replies.push(value); };
  for (const pendingPermissions of [[], [request, request], [{ ...request, kind: "plan" as const }],
    [{ ...request, provider: "claude" as const }], [{ ...request, mcp: { ...mcp, server: "other" } }],
    [{ ...request, mcp: { ...mcp, tool: "mission_close" } }]]) {
    await expect(exchange.approve({ pendingPermissions, respondToPermission })).rejects.toThrow("unexpected permission");
  }
  const agent = { pendingPermissions: [request], respondToPermission };
  expect(await exchange.approve(agent)).toBe(road.name);
  await expect(exchange.approve(agent)).rejects.toThrow("unexpected permission");
  expect(replies).toEqual([{ requestId: "id", response: { behavior: "allow" } }]);
});
