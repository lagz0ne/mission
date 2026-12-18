// The actual Paseo Codex adapter, with a local Responses endpoint in place of a remote model.
// Use only from an offline network namespace. Never keep the prompt, headers or transcript.
import { networkInterfaces } from "node:os";
import type { PaseoAgentHandle } from "@getpaseo/client";
import type { codexFixture } from "./ops-codex.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";

export function requireLoopback() {
  const addresses = Object.values(networkInterfaces()).flat();
  if (!addresses.some(a => a?.address === "127.0.0.1") || addresses.some(a => !a?.internal)) {
    throw new Error("Run --codex-turn in a private loopback-only network namespace");
  }
}

function reply(text: string) {
  const item = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const id = "resp_" + crypto.randomUUID();
  const payload = [
    { type: "response.created", response: { id, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id, status: "completed", output: [item] } },
  ];
  return new Response(payload.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function codexCommand(executable: string, port: number) {
  return [executable, "-c", 'model_provider="scratch"', "-c", 'model_providers.scratch.name="Scratch"', "-c",
    'model_providers.scratch.base_url="http://127.0.0.1:' + port + '/v1"', "-c", 'model_providers.scratch.wire_api="responses"',
    "-c", 'model_providers.scratch.requires_openai_auth=false', "-c", "analytics.enabled=false"];
}

type Host = "home" | "b";
type Stage = "control" | "start" | "reload";
type Probe = ReturnType<typeof codexFixture>;
type Message = { role?: string; content?: { text?: string }[] };
type Turn = {
  prompt: string; answer: string; previous?: string; host: Host; stage: Stage;
  markers?: string[]; instructions?: boolean; replay?: boolean; duplicate?: boolean;
};

function inspect(turn: Turn, body: unknown, fixture: Probe) {
  if (!body || typeof body !== "object" || !("input" in body) || !Array.isArray(body.input)) return false;
  const messages: Message[] = body.input;
  const texts = (role: string) => messages.filter(m => m.role === role)
    .flatMap(m => Array.isArray(m.content) ? m.content.map(c => c.text ?? "") : []);
  if (!texts("user").some(t => t.includes(turn.prompt))) return false;
  if (turn.markers) { turn.duplicate = true; return false; }
  turn.markers = fixture.match(JSON.stringify(body));
  const instructions = "instructions" in body && typeof body.instructions === "string" ? body.instructions : "";
  const developer = [...texts("developer"), instructions].join("\n");
  const local = developer.includes("You are the lead of the mission ops/probe");
  const linked = developer.includes(linkedLeadSkill);
  turn.instructions = local === (turn.stage !== "control" && turn.host === "home") &&
    linked === (turn.stage !== "control" && turn.host === "b");
  turn.replay = !turn.previous || texts("assistant").includes(turn.previous);
  return true;
}

export function localCodex(executable: string, fixture: Probe, print: (message: string) => void) {
  let pending: Turn | undefined;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/responses") return new Response(null, { status: 404 });
      const body = await request.json();
      const turn = pending;
      if (!turn || !inspect(turn, body, fixture)) return new Response(null, { status: 400 });
      return reply(turn.answer);
    },
  });
  if (!server.port) throw new Error("No local port for the scratch model");
  return {
    command: codexCommand(executable, server.port),
    stop: () => server.stop(true),
    async check(agent: PaseoAgentHandle, host: Host, stage: Stage, previous?: string) {
      const label = host + " Codex " + stage;
      const turn: Turn = { host, stage, prompt: crypto.randomUUID(), answer: crypto.randomUUID(), previous };
      pending = turn;
      try {
        const result = await agent.run(turn.prompt, { timeoutMs: 90_000 });
        if (result.status !== "idle" || !turn.markers) throw new Error(label + " did not finish through the local endpoint: " + result.status);
        if (turn.duplicate) throw new Error(label + " duplicate request");
        print(fixture.verify(host + " " + stage, turn.markers, stage === "control" ? host : undefined));
        if (!turn.instructions) throw new Error(label + " unexpected Mission instructions");
        if (!turn.replay) throw new Error(label + " lost the previous reply");
        const page = await agent.timeline.refetch({ direction: "tail", limit: 64, projection: "projected" });
        if (!page.entries.some(({ item }) => item.type === "assistant_message" && item.text === turn.answer)) {
          throw new Error(label + " missing unique assistant reply");
        }
        print(label + " instructions and reply verified" + (previous ? ", prior reply replayed" : ""));
        return turn.answer;
      } finally { pending = undefined; }
    },
  };
}
