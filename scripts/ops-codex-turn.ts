// The actual Paseo Codex adapter, with a local Responses endpoint in place of a remote model.
// Use only from an offline network namespace. Never keep the prompt, headers or transcript.
import { networkInterfaces } from "node:os";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { basename } from "node:path";
import type { PaseoAgentHandle } from "@getpaseo/client";
import type { codexFixture } from "./ops-codex.ts";
import { linkedLeadSkill } from "../shared/mission-skill.ts";
import type { SwitchGuard } from "./ops-native-switch.ts";
import { expectedHome, launchHome, launchPid } from "./ops-native-home.ts";
import { holdPing, toolExchange, type PingSignal } from "./ops-codex-tools.ts";
import { pingStream, type StreamReply } from "./ops-codex-stream.ts";

export function requireLoopback() {
  const addresses = Object.values(networkInterfaces()).flat();
  if (!addresses.some(a => a?.address === "127.0.0.1") || addresses.some(a => !a?.internal)) {
    throw new Error("Run native checks in a private loopback-only network namespace");
  }
}

type Exchange = ReturnType<typeof toolExchange>;

function reply(text: string, call?: ReturnType<Exchange["next"]>) {
  const item = call ?? { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
  const id = "resp_" + crypto.randomUUID();
  const payload = [
    { type: "response.created", response: { id, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", ...(call ? { arguments: "" } : { content: [] }) } },
    ...(call ? [] : [{ type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text }]),
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id, status: "completed", output: [item] } },
  ];
  return new Response(payload.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function codexCommand(executable: string, port: number, base: string) {
  // exec preserves $$ into the CLI. Keep the executable and all arguments out of the shell source.
  const launch = launchHome("codex") + `exec "$0" -c 'model_providers.scratch.base_url="http://127.0.0.1:${port}/'$$'/'"$stamp"'/v1"' "$@"`;
  return ["/bin/sh", "-c", launch, executable, base, "-c", 'model_provider="scratch"',
    "-c", 'model_providers.scratch.name="Scratch"', "-c", 'model_providers.scratch.wire_api="responses"',
    "-c", 'model_providers.scratch.requires_openai_auth=false', "-c", "analytics.enabled=false"];
}

type Host = "home" | "b";
type Stage = "control" | "start" | "reload" | "interrupted" | "revoked" | "restored" | "switch";
// writable: the move must keep Mission's mode auto, so Codex runs workspace-write (a move by Mission's rotation).
type Switch = { switchToCodex: (text: string) => Promise<unknown>; history: string[]; writable?: boolean };
type Probe = ReturnType<typeof codexFixture>;
type Message = { role?: string; content?: { text?: string }[] };
type Turn = {
  home: string;
  prompt: string; answer: string; previous?: string; host: Host; stage: Stage;
  pid?: number; markers?: string[]; instructions?: boolean; replay?: boolean;
  exchange?: Exchange; failure?: string; sandbox?: string | null;
  withdraw?: () => void; held?: boolean;
  stream?: ReturnType<typeof pingStream>;
  history?: string[];
};

// Compare only synthetic messages. Never keep the text that surrounds them.
export function checkHistory(text: string, history: string[]) {
  let offset = 0;
  for (const [i, value] of history.entries()) {
    const at = text.indexOf(value, offset);
    if (!value || at < 0) throw new Error(`missing or reordered handoff message ${i + 1} of ${history.length}`);
    offset = at + value.length;
  }
}

function inspect(turn: Turn, body: unknown, fixture: Probe) {
  if (!body || typeof body !== "object" || !("input" in body) || !Array.isArray(body.input)) return false;
  const messages: Message[] = body.input;
  const texts = (role: string) => messages.filter(m => m.role === role)
    .flatMap(m => Array.isArray(m.content) ? m.content.map(c => c.text ?? "") : []);
  if (!texts("user").some(t => t.includes(turn.prompt))) return false;
  if (turn.history) {
    const input = messages.filter(m => m.role === "user" || m.role === "assistant")
      .flatMap(m => Array.isArray(m.content) ? m.content.map(c => c.text ?? "") : []).join("\n");
    try { checkHistory(input, [...turn.history, turn.prompt]); }
    catch (e) { turn.failure = (e as Error).message; }
  }
  const markers = fixture.match(JSON.stringify(body));
  if (turn.markers && (!turn.exchange || JSON.stringify(markers) !== JSON.stringify(turn.markers))) return false;
  turn.markers = markers;
  const instructions = "instructions" in body && typeof body.instructions === "string" ? body.instructions : "";
  const developer = [...texts("developer"), instructions].join("\n");
  // The sandbox Codex tells the model it runs under: its own sentence, not words from other prose.
  turn.sandbox ??= /`sandbox_mode` is `([a-z-]+)`/.exec(developer)?.[1] ?? null;
  const local = developer.includes("You are the lead of the mission ops/probe");
  const linked = developer.includes(linkedLeadSkill);
  turn.instructions = turn.instructions !== false && local === (turn.stage !== "control" && turn.host === "home") &&
    linked === (turn.stage !== "control" && turn.host === "b");
  turn.replay = turn.replay !== false && (!turn.previous || texts("assistant").includes(turn.previous));
  return true;
}

export function localCodex(executable: string, fixture: Probe, print: (message: string) => void, mode: "turn" | "tools" | "stream",
  guard?: SwitchGuard) {
  const tools = mode !== "turn", streaming = mode === "stream";
  const roadMarker = "home-road-" + crypto.randomUUID().slice(0, 12);
  let pending: Turn | undefined;
  let refused = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const turn = pending;
      const pid = turn && launchPid(path, "responses", turn.home, print);
      const body = await request.json().catch(() => null);
      if (request.method !== "POST" || !pid || !turn || !inspect(turn, body, fixture)) {
        refused++;
        return new Response(null, { status: 400 });
      }
      try { guard?.inspect(turn.host, "codex", turn.stage === "control", JSON.stringify(body), fixture.privateMarkers); }
      catch (error) { turn.failure = (error as Error).message; }
      if (turn.pid && turn.pid !== pid) turn.failure = "Codex process changed during a turn";
      turn.pid = pid;
      try { return reply(turn.answer, turn.exchange?.next(body)); }
      catch (error) {
        turn.failure = (error as Error).message;
        return reply("scratch check failed");
      }
    },
  });
  if (!server.port) throw new Error("No local port for the scratch model");
  return {
    roadMarker,
    command: codexCommand(executable, server.port, fixture.base),
    acknowledge(message: StreamReply) {
      try {
        if (!pending?.stream) throw new Error("unexpected scratch MCP response");
        pending.stream.acknowledge(message);
        return new Response(null, { status: 202 });
      } catch {
        refused++;
        return new Response(null, { status: 400 });
      }
    },
    async ping(name: unknown, signal: PingSignal, id: unknown) {
      try {
        const turn = pending;
        if (!turn?.exchange) throw new Error("unexpected MCP call outside a scratch turn");
        const result = { content: [{ type: "text", text: turn.exchange.ping(name) }] };
        if (turn.stream) return turn.stream.open(signal, id, result);
        if (turn.stage === "reload" || turn.stage === "interrupted") {
          await holdPing(signal, turn.withdraw);
          turn.held = true;
        }
        return Response.json({ jsonrpc: "2.0", id, result });
      } catch (error) {
        refused++;
        throw error;
      }
    },
    async stop() {
      await server.stop(true);
      if (refused) throw new Error("Unexpected scratch model or MCP requests: " + refused);
    },
    async check(agent: PaseoAgentHandle, host: Host, step: Exclude<Stage, "switch"> | Switch, prior?: string | { history: string[] }, withdraw?: () => void) {
      const stage = typeof step === "string" ? step : "switch";
      const label = host + " Codex " + stage;
      if ((stage === "interrupted") !== !!withdraw) throw new Error(label + " unexpected withdrawal setup");
      const history = typeof step !== "string" ? step.history : typeof prior === "object" ? prior.history : undefined;
      const previous = typeof prior === "string" ? prior : prior?.history.at(-1);
      const home = expectedHome(fixture.base, host, agent.id, "codex", stage === "control");
      const turn: Turn = { host, stage, home, prompt: crypto.randomUUID(), answer: crypto.randomUUID(), previous, withdraw, history };
      const approvals: string[] = [];
      const hookWords = () => existsSync(fixture.hookLog) ? readFileSync(fixture.hookLog, "utf8").split("\n").filter(Boolean) : [];
      const before = hookWords();
      if (tools) {
        const held = stage === "reload" || stage === "interrupted";
        if (streaming && held) turn.stream = pingStream(withdraw);
        const access = stage === "start" || stage === "reload" || stage === "restored" || stage === "switch" ? "granted" : stage;
        turn.exchange = toolExchange(streaming && access === "interrupted" ? "stream-cut" : access, roadMarker);
      }
      pending = turn;
      try {
        // The provider switch sends its own turn. A follow-up prompt would mask a lost handoff.
        if (typeof step !== "string") {
          await step.switchToCodex(turn.prompt);
          for (let i = 0; !turn.pid && i < 600; i++) await Bun.sleep(100);
          if (!turn.pid) throw new Error(label + " missing handoff at the model");
        }
        let result = typeof step === "string" ? await agent.run(turn.prompt, { timeoutMs: 90_000 }) : await agent.waitForFinish(90_000);
        while (result.status === "permission" && turn.exchange) {
          approvals.push(await turn.exchange.approve(agent));
          result = await agent.waitForFinish(90_000);
        }
        if (turn.failure) throw new Error(label + " " + turn.failure);
        if (turn.stream) await turn.stream.verify();
        else if (tools && (stage === "reload" || stage === "interrupted") && !turn.held) throw new Error(label + " missing upstream observation");
        if (turn.exchange && !turn.exchange.complete()) throw new Error(label + " incomplete tool exchange: " + result.status);
        if (result.status !== "idle" || !turn.markers) throw new Error(label + " did not finish through the local endpoint: " + result.status);
        if (!turn.pid || !basename(readlinkSync("/proc/" + turn.pid + "/exe")).startsWith("codex")) {
          const exe = turn.pid ? (() => { try { return basename(readlinkSync("/proc/" + turn.pid + "/exe")); } catch (e) { return String(e); } })() : "no pid";
          throw new Error(label + " did not identify a live Codex executable (the caller is " + exe + ")");
        }
        print(fixture.verify(host + " " + stage, turn.markers, stage === "control" ? host : undefined));
        if (!turn.instructions) throw new Error(label + " unexpected Mission instructions");
        if (!turn.replay) throw new Error(label + " lost the previous reply");
        const page = await agent.timeline.refetch({ direction: "tail", limit: 64, projection: "projected" });
        if (!page.entries.some(({ item }) => item.type === "assistant_message" && item.text === turn.answer)) {
          throw new Error(label + " missing unique assistant reply");
        }
        print(label + " launch home, instructions and reply verified" + (previous ? ", prior reply replayed" : ""));
        if (stage === "control" || stage === "start" || stage === "switch") {
          const after = hookWords(), ran = (w: string) => after.filter(x => x === w).length - before.filter(x => x === w).length;
          const mode = (agent.current() as { currentModeId?: string | null } | null)?.currentModeId ?? null;
          // Mission's mode auto is workspace-write in Paseo's Codex presets; its approvals are the mode's, not checked here.
          // The control too: the human's personal config trusts its checkout, so Codex picks workspace-write itself.
          // The lead that rotation moved to Codex keeps Mission's mode auto (src/mission/accounts.ts planMoves).
          if ((stage === "start" || stage === "control" || (typeof step !== "string" && step.writable)) && (mode !== "auto" || turn.sandbox !== "workspace-write")) {
            throw new Error(label + " runs in mode " + mode + " with sandbox " + turn.sandbox + ", not Mission's auto");
          }
          // Codex runs a hook only once its hash is trusted in user config, so neither hook runs: this proves nothing about hooks.
          print(label + " mode " + mode + ", sandbox " + turn.sandbox + "; hooks run (none is hash-trusted): checkout " + ran("project") + ", personal " + ran("personal"));
        }
        if (turn.exchange && stage !== "control") {
          const result = stage === "revoked" ? "probe_ping denied with 403, mission_road still works"
            : turn.stream && stage === "interrupted" ? "client acknowledged stream, proxy disconnected on withdrawal, road still works"
            : turn.stream ? "client acknowledged stream and received fresh ping after full hold"
            : stage === "interrupted" ? "upstream closed after withdrawal, probe_ping failed with 502, mission_road still works"
            : stage === "reload" ? "granted ping survived a full grant check interval and returned a fresh receipt"
            : "mission_road and granted probe_ping returned verified results";
          print(label + " " + result + ", one-time approvals: " + (approvals.join(", ") || "none"));
        }
        if (history) print(label + " received " + history.length + " prior checkpoint messages in order");
        return { prompt: turn.prompt, answer: turn.answer, pid: turn.pid };
      } finally { pending = undefined; }
    },
  };
}
