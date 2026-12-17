// Scratch entry only. No Mission config, real tools or ledger access.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";

export default function contribute(server: PluginServerContext) {
  const challenge = randomUUID();
  let url = "";
  server.handle(defineSubscription({
    name: "probe.events", input: z.object({}), event: z.string(),
  }), async (_, { push }) => {
    await push(challenge);
  });
  server.handle(defineRpc({
    name: "probe.reply", input: z.object({ challenge: z.string(), port: z.number().int().positive() }),
    output: z.boolean(),
  }), (reply) => {
    if (reply.challenge !== challenge) return false;
    url = "http://127.0.0.1:" + reply.port + "/mcp";
    return typeof server.registerProvider === "function";
  });
  return server.addHook("agent.open.before", async ({ request }) => {
    if (!url || request.labels.project !== "ops") return;
    return {
      ...request,
      env: { ...request.env, PATH: "/probe-path:" + (request.env.PATH ?? process.env.PATH ?? "") },
      mcpServers: { ...request.mcpServers, "probe-mcp": { type: "http" as const, url } },
    };
  });
}
