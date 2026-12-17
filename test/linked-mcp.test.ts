import { expect, test } from "bun:test";
import { createScope } from "@tinkered/core";
import { mcpTool } from "../cmds/mcp.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveLeadMcp, tokenStore } from "../server/lead-mcp.ts";
import { mcpListOf } from "../server/mcp-list.ts";

test("linked MCP discovery uses the registered mission and current grants, returning names only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "linked-mcp-"));
  const tokens = tokenStore(join(dir, "tokens.json"));
  const lead = { agentId: "agent-b", serverId: "b", mission: "ops/probe", plugin: "mission" };
  tokens.mint(lead);
  let missions = ["ops/*"];
  const scope = await createScope({ capsules: [mcpTool] }).ready;
  const server = await serveLeadMcp({ tokens, scope, mcp: () => mcpListOf({ mcp: {
    visible: { host: "home", url: "http://127.0.0.1:3001/mcp", missions },
    hidden: { host: "home", url: "http://127.0.0.1:3002/mcp", missions: ["other/*"] },
  } }) });
  const list = (input = {}) => server.linked(lead, { id: crypto.randomUUID(), tool: "mcp.list", input });
  try {
    expect(await list()).toEqual({ text: '["visible"]', isError: false });
    expect((await list({ mission: "other/probe" })).isError).toBe(true);
    missions = ["other/*"];
    expect(await list()).toEqual({ text: "[]", isError: false });
    tokens.revoke(() => true);
    expect((await list()).isError).toBe(true);
  } finally {
    await server.close();
    await scope.close();
    rmSync(dir, { recursive: true });
  }
});
