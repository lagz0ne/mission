// What a lead on another host may not do through the lead MCP (mcp.refusal): a bad mission word, a write to another
// mission, a tool line in the mission note. Its own mission, a read and a send are fine.
import { expect, test } from "bun:test";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";

import { type FarCaller, type Msg, mcpTool } from "../../cmds/mcp.ts";

test("the calls a lead on another host may make", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), mcpTool] }).ready;
  const lead: FarCaller = { mission: "p/m", agentId: "a1", serverId: "srv-b", name: "b" };
  const ask = (m: Msg) => live.run(mcpTool.refusal, { input: { lead, m } });
  const call = (name: string, args: Record<string, unknown>): Msg => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  try {
    expect(await ask({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toEqual({ kind: "ok" });
    expect(await ask(call("nope", { mission: "x" }))).toEqual({ kind: "ok" });
    expect(await ask(call("road", { mission: "other/one" }))).toEqual({ kind: "ok" });
    expect(await ask(call("log", { mission: "p/m", stream: "s", text: "running next: x" }))).toEqual({ kind: "ok" });
    expect(await ask(call("send", { mission: "other/one", text: "hi" }))).toEqual({ kind: "ok" });
    expect(await ask(call("road", { mission: "../etc" }))).toEqual({ kind: "badMission", text: "mission: a mission is <project>/<slug>, letters, digits, . _ -" });
    expect(await ask(call("log", { mission: "other/one", stream: "s", text: "x" }))).toEqual({ kind: "notOwn", text: "mission: a lead on host b writes only its own mission, p/m" });
    expect(await ask(call("log", { mission: "p/m", stream: "-", text: "host: here" }))).toEqual({ kind: "toolLine", text: "mission: worktree, checkout, run and host lines of the mission note are the tool's own" });
  } finally { await live.close(); }
});

test("a sender (a plain process on a host) lists and sends, only to the missions of its token", async () => {
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), mcpTool] }).ready;
  const lead: FarCaller = { mission: "", agentId: "sender-guard", serverId: "srv-b", name: "b", kind: "sender", to: ["p/m"] };
  const ask = (m: Msg) => live.run(mcpTool.refusal, { input: { lead, m } });
  const call = (name: string, args: Record<string, unknown>): Msg => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  try {
    expect(await ask({ jsonrpc: "2.0", id: 1, method: "tools/list" })).toEqual({ kind: "ok" });
    expect(await ask(call("send", { mission: "p/m", text: "hi" }))).toEqual({ kind: "ok" });
    expect(await ask(call("send", { mission: "other/one", text: "hi" }))).toEqual({ kind: "notSender", text: "mission: a sender on host b sends only to p/m, not other/one" });
    expect(await ask(call("road", { mission: "p/m" }))).toEqual({ kind: "notSender", text: "mission: a sender on host b only sends (send), not road" });
    expect(await ask({ jsonrpc: "2.0", id: 1, method: "resources/list" })).toEqual({ kind: "notSender", text: "mission: a sender on host b only sends (send), not resources/list" });
  } finally { await live.close(); }
});
