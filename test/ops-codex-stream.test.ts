import { expect, test } from "bun:test";
import { pingStream } from "../scripts/ops-codex-stream.ts";
import { toolExchange } from "../scripts/ops-codex-tools.ts";

async function open(stream: ReturnType<typeof pingStream>, peer: AbortController) {
  const response = stream.open(peer.signal, 12, { text: "pong-current" });
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  const event = async () => {
    const { value } = await reader.read();
    const line = new TextDecoder().decode(value).split("data: ")[1];
    return JSON.parse(line);
  };
  const first = await event();
  expect(first.method).toBe("ping");
  expect(first.id).toStartWith("stream-");
  return { reader, event, ack: { jsonrpc: "2.0", id: first.id, result: {} } };
}

test("a fresh acknowledgement permits one final response on the original request", async () => {
  const stream = pingStream(undefined, 40);
  const { reader, event, ack } = await open(stream, new AbortController());
  stream.acknowledge(ack);
  expect(() => stream.acknowledge(ack)).toThrow("invalid scratch stream");
  expect(await event()).toEqual({ jsonrpc: "2.0", id: 12, result: { text: "pong-current" } });
  expect((await reader.read()).done).toBe(true);
  await stream.verify();
});

test("only the matching successful response can trigger withdrawal, and a disconnect is required", async () => {
  const peer = new AbortController();
  let withdrawals = 0;
  const stream = pingStream(() => { withdrawals++; peer.abort(); }, 500);
  const { reader, ack } = await open(stream, peer);
  for (const bad of [{ ...ack, id: 12 }, { ...ack, id: "stale" }, { ...ack, result: null },
    { ...ack, error: {} }, { ...ack, jsonrpc: "1.0" }]) {
    expect(() => stream.acknowledge(bad)).toThrow("invalid scratch stream");
  }
  expect(withdrawals).toBe(0);
  stream.acknowledge(ack);
  await stream.verify();
  expect(withdrawals).toBe(1);
  await reader.cancel();
});

test("an early disconnect, missing acknowledgement or uncut stream fails closed", async () => {
  for (const mode of ["early", "no-ack", "no-cut"]) {
    const peer = new AbortController();
    const stream = pingStream(() => {}, 25);
    const { reader, ack } = await open(stream, peer);
    if (mode === "early") peer.abort();
    if (mode === "no-cut") stream.acknowledge(ack);
    await expect(stream.verify()).rejects.toThrow(mode === "no-cut" ? "revoked ping stayed open" : "missing stream acknowledgement");
    await expect(reader.read()).rejects.toThrow("scratch stream failed");
  }
});

test("the stream failure must match the ping, exclude the receipt and leave the road usable", () => {
  const exchange = toolExchange("stream-cut", "home-marker");
  const tools = [
    { type: "namespace", name: "mcp__paseo", tools: [{ name: "mission_road" }, { name: "mission_rules" }] },
    { type: "namespace", name: "mcp__probe_mcp", tools: [{ name: "probe_ping" }] },
  ];
  const ping = exchange.next({ tools, input: [] })!;
  const reply = (call: typeof ping, output: string) => exchange.next({ tools, input: [
    call, { type: "function_call_output", call_id: call.call_id, output },
  ] });
  const error = "tool call error: Transport closed";
  expect(() => reply(ping, error)).toThrow("probe_ping");
  const receipt = exchange.ping(ping.name);
  for (const wrong of [receipt, error + " " + receipt, "tool call error: HTTP 502", "timeout"]) {
    expect(() => reply(ping, wrong)).toThrow("probe_ping");
  }
  const road = reply(ping, error)!;
  expect(road.name).toBe("mission_road");
  reply(road, "home-marker");
  expect(exchange.complete()).toBe(true);
});
