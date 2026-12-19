// Offline Claude Code via Paseo's native adapter. Never log request bodies or headers.
import { existsSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expectedHome, launchHome, launchPid } from "./ops-native-home.ts";
import type { PaseoAgentHandle } from "@getpaseo/client";
import { linkedLeadSkill } from "../shared/mission-skill.ts";
import { checkHistory } from "./ops-codex-turn.ts";
import type { SwitchGuard } from "./ops-native-switch.ts";

type Host = "home" | "b";
type Stage = "control" | "start" | "reload" | "return";
type Checkpoints = { history: string[]; count: number; freshRule: string };
type Handoff = Checkpoints & { switchToClaude: (text: string) => Promise<unknown> };
type Markers = Record<Host | "project", string[]>;
type Turn = { host: Host; stage: Stage; prompt: string; answer: string; previous?: string; checkpoints?: Checkpoints; pid?: number; failure?: string };
type Message = { role: string; content: string | { type: string; text?: string }[] };
type RequestBody = { system: Message["content"]; messages: Message[]; model: string; stream: boolean };

// Claude can read project instructions above a Git root. Keep scratch checkouts
// away from the operator's home and refuse any preexisting ancestor settings.
export function claudeParent() {
  const parent = realpathSync("/var/tmp");
  for (let p = parent; ; p = dirname(p)) {
    if (["CLAUDE.md", "CLAUDE.local.md", ".claude", ".mcp.json"].some(name => existsSync(join(p, name)))) {
      throw new Error("Unexpected Claude settings above the scratch checkout");
    }
    if (p === dirname(p)) return parent;
  }
}

function texts(content: Message["content"]) {
  return typeof content === "string" ? [content] : content.filter(c => c.type === "text").map(c => c.text ?? "");
}

export function inspectClaude(body: RequestBody, turn: Turn, markers: Markers) {
  // Claude Code can append a system block after the user's first message.
  const last = body.messages.filter(m => m.role !== "system").at(-1);
  if (!body.stream || last?.role !== "user" || !texts(last.content).some(text =>
    turn.stage === "return" ? text.includes(turn.prompt) : text === turn.prompt)) throw new Error("missing current prompt");
  if (turn.stage === "return" || turn.checkpoints) {
    const { history, count } = turn.checkpoints ?? {};
    if (!history?.length || history.length !== count) throw new Error("missing native handoff checkpoints");
    const conversation = body.messages.filter(m => m.role === "user" || m.role === "assistant");
    checkHistory(conversation.flatMap(m => texts(m.content)).join("\n"), [...history, turn.prompt]);
  }
  const all = JSON.stringify(body);
  const input = [...texts(body.system), ...body.messages.flatMap(m => texts(m.content))].join("\n");
  if (turn.checkpoints && (!turn.checkpoints.freshRule || !input.includes(turn.checkpoints.freshRule))) {
    throw new Error("missing fresh project rule");
  }
  const control = turn.stage === "control";
  for (const [source, values] of Object.entries(markers)) {
    const expected = source === "project" || (control && source === turn.host);
    if (values.some(value => expected ? !input.includes(value) : all.includes(value))) throw new Error("unexpected " + source + " instructions or skill");
  }
  const system = texts(body.system).join("\n");
  if (system.includes("You are the lead of the mission ops/probe") !== (!control && turn.host === "home") ||
      system.includes(linkedLeadSkill) !== (!control && turn.host === "b")) throw new Error("unexpected Mission instructions");
  const previous = turn.previous;
  if (previous && !body.messages.some(m => m.role === "assistant" && texts(m.content).includes(previous))) {
    throw new Error("missing prior assistant reply");
  }
}

function seed(root: string, markers: string[], personal = false) {
  const dir = join(root, personal ? "" : ".claude", "skills", personal ? "scratch-personal" : "scratch-project");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(root, "CLAUDE.md"), markers[0] + "\n");
  writeFileSync(join(dir, "SKILL.md"), "---\ndescription: " + markers[1] + "\n---\nScratch only.\n");
}

function reply(model: string, text: string) {
  const message = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model, content: [],
    usage: { input_tokens: 8, output_tokens: 0 }, stop_reason: null, stop_sequence: null };
  const events = [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

export function localClaude(executable: string, base: string, print: (message: string) => void, alias = false,
  guard?: SwitchGuard) {
  const name = (host: Host) => alias ? (host === "home" ? "spruce" : "cedar") : "claude";
  const pair = () => [crypto.randomUUID(), crypto.randomUUID()];
  const markers: Markers = { home: pair(), b: pair(), project: pair() };
  let pending: (Turn & { home: string }) | undefined, refused = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const turn = pending;
      const pid = turn && launchPid(new URL(req.url).pathname, "messages", turn.home, print);
      const body = await req.json().catch(() => null) as RequestBody | null;
      if (req.method !== "POST" || !pid || !body || !turn || turn.pid) {
        refused++;
        return new Response(null, { status: 400 });
      }
      turn.pid = pid;
      try {
        inspectClaude(body, turn, markers);
        guard?.inspect(turn.host, "claude", turn.stage === "control", JSON.stringify(body), [...markers.home, ...markers.b]);
      }
      catch (e) { turn.failure = e instanceof TypeError ? "malformed request" : (e as Error).message; }
      return reply(body.model, turn.answer);
    },
  });
  if (!server.port) throw new Error("No local port for Claude");
  // Set only dummy auth after the clean environment wrapper. exec keeps the PID in the URL.
  const launch = launchHome("claude") +
    'export ANTHROPIC_BASE_URL=http://127.0.0.1:' + server.port + '/$$/$stamp ANTHROPIC_API_KEY=scratch ' +
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1; exec "$0" "$@"';
  return {
    seed(root: string) {
      seed(root, markers.project);
      const rule = crypto.randomUUID();
      markers.project.push(rule);
      mkdirSync(join(root, ".claude", "rules"), { recursive: true });
      writeFileSync(join(root, ".claude", "rules", "project.md"), rule + "\n");
    },
    parents(host: Host, parent: string) {
      // The control must see each marker before accepting a clean lead.
      // Place one rule another level up to exercise the full ancestry.
      for (const path of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md",
        ".claude/rules/direct.md", ".claude/rules/deep/nested.md", "../.claude/rules/outer.md"]) {
        const marker = crypto.randomUUID();
        markers[host].push(marker);
        const file = join(parent, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, marker + "\n");
      }
    },
    name,
    freshRule(dir: string) {
      const marker = crypto.randomUUID();
      writeFileSync(join(dir, ".claude", "rules", "fresh-" + crypto.randomUUID() + ".md"), marker + "\n", { flag: "wx" });
      return marker;
    },
    providers(host: Host, home: string) {
      const config = join(home, ".claude");
      seed(config, markers[host], true);
      const claude = { command: ["/bin/sh", "-c", launch, executable, base], env: { HOME: home, CLAUDE_CONFIG_DIR: config } };
      return alias ? { claude, [name(host)]: { extends: "claude", label: "Scratch alternate" } } : { claude };
    },
    async stop() {
      await server.stop(true);
      if (refused) throw new Error("Unexpected Claude requests: " + refused);
    },
    async check(agent: PaseoAgentHandle, host: Host, step: Exclude<Stage, "return"> | Handoff, prior?: string | Checkpoints) {
      const stage = typeof step === "string" ? step : "return";
      const checkpoints = typeof step !== "string" ? step : typeof prior === "object" ? prior : undefined;
      const previous = typeof prior === "string" ? prior : prior?.history.at(-1);
      const home = expectedHome(base, host, agent.id, name(host), stage === "control");
      const turn: Turn & { home: string } = { host, stage, previous, checkpoints, home, prompt: crypto.randomUUID(), answer: crypto.randomUUID() };
      const label = host + " Claude " + (alias ? name(host) + " " : "") + stage;
      pending = turn;
      try {
        // Only the queued switch may deliver the return prompt.
        if (typeof step !== "string") {
          await step.switchToClaude(turn.prompt);
          for (let i = 0; !turn.pid && i < 600; i++) await Bun.sleep(100);
          if (!turn.pid) throw new Error(label + " missing handoff at the model");
        }
        const result = typeof step === "string" ? await agent.run(turn.prompt, { timeoutMs: 90_000 }) : await agent.waitForFinish(90_000);
        if (turn.failure) throw new Error(label + " " + turn.failure);
        if (result.status !== "idle" || !turn.pid) throw new Error(label + " did not finish at the fixture: " + result.status);
        if (readlinkSync("/proc/" + turn.pid + "/exe") !== executable) throw new Error(label + " wrong executable");
        if (!existsSync(join(home, ".claude", "projects"))) throw new Error(label + " missing private project state");
        const page = await agent.timeline.refetch({ direction: "tail", limit: 64, projection: "projected" });
        if (!page.entries.some(({ item }) => item.type === "assistant_message" && item.text === turn.answer)) {
          throw new Error(label + " missing unique assistant reply");
        }
        print(label + (stage === "control" ? " saw all home and parent markers" : " excluded all home and parent markers") +
          ", verified launch home, project rules, skill and reply" + (previous ? " with prior assistant reply" : ""));
        if (checkpoints) print(label + " read the newly added scratch project rule");
        return { pid: turn.pid, prompt: turn.prompt, answer: turn.answer };
      } finally { pending = undefined; }
    },
  };
}
