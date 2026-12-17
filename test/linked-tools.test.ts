import { expect, test } from "bun:test";
import { createScope } from "@tinkered/core";
import { preset } from "@tinkered/core/testing";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mcpTool, type Run } from "../cmds/mcp.ts";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";

test("linked tools use the home lead's identity, validation and revocation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "linked-"));
  const tokens = tokenStore(join(dir, "test.json"));
  const lead = { agentId: "agent-b", serverId: "b", mission: "ops/probe", plugin: "mission" };
  tokens.mint(lead);
  const ran: string[][] = [];
  const run: Run = async (args, _, env) => {
    expect(env?.PASEO_AGENT_ID).toBe(lead.agentId);
    expect(env?.MISSION_FAR_HOST).toBe(lead.serverId);
    ran.push(args);
    return { out: args.join(" "), err: "", code: 0 };
  };
  const scope = await createScope({ capsules: [mcpTool], presets: [preset(mcpTool.runner, () => run)] }).ready;
  const server = await serveLeadMcp({ tokens, scope });
  const call = (tool: string, input: Record<string, unknown>) => server.linked(lead, { id: crypto.randomUUID(), tool: "mission_" + tool, input });
  const mission = lead.mission;
  try {
    expect((await call("leg_show", { mission, leg: "build" })).text).toBe("leg show ops/probe build");
    expect((await call("ledger", { mission, all: true })).text).toBe("ledger ops/probe --all");
    expect((await call("note", { mission, leg: "build", text: "found: ready" })).isError).toBe(false);
    expect((await call("send", { mission: "ops/other", text: "hello" })).isError).toBe(false);
    expect((await call("log", { mission: "ops/other", stream: "-", text: "no" })).isError).toBe(true);
    expect((await call("log", { mission, stream: "-", text: "checkout: no" })).isError).toBe(true);
    expect((await call("free", { mission, paths: ["--all"] })).isError).toBe(true);
    expect((await call("retire", { mission })).isError).toBe(true);
    tokens.revoke(() => true);
    expect((await call("road", { mission })).isError).toBe(true);
    expect(ran).toHaveLength(4);
  } finally { await server.close(); await scope.close(); rmSync(dir, { recursive: true }); }
});
