import { expect, test } from "bun:test";
import { toolExchange } from "../scripts/ops-codex-tools.ts";

const paseo = { type: "namespace", name: "mcp__paseo", tools: [{ name: "mission_road" }, { name: "mission_rules" }] };
const grant = { type: "namespace", name: "mcp__probe_mcp", tools: [{ name: "probe_ping" }] };
const tools = [paseo, grant];
const start = { tools, input: [] };
const lead = () => toolExchange(false, "home-road-current");
function response(call: { call_id: string }, text: string) {
  return { type: "function_call_output", call_id: call.call_id, output: [{ type: "input_text", text }] };
}

test("controls have just Paseo, leads require the home grant and refuse other servers", () => {
  expect(toolExchange(true, "").next({ tools: [paseo], input: [] })).toBeUndefined();
  expect(() => toolExchange(true, "").next(start)).toThrow("unexpected native MCP");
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
