// Offline Claude Code via Paseo's native adapter. Never log request bodies or headers.
import { existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
// Three Bash calls in the first turn of a lead and of its control: one the Mission guard must refuse, one the
// personal settings deny (a lead must run it), one the checkout denies (every agent must refuse it).
type Tools = { guard: string; echo: string; denied: string; results: { error: boolean; text: string }[] };
type Turn = { host: Host; stage: Stage; prompt: string; answer: string; previous?: string; checkpoints?: Checkpoints; pid?: number; failure?: string; tools?: Tools };
type Block = { type: string; text?: string; tool_use_id?: string; is_error?: boolean; content?: string | { type: string; text?: string }[] };
type Message = { role: string; content: string | Block[] };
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

function toolUse(model: string, id: string, command: string) {
  const message = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model, content: [],
    usage: { input_tokens: 8, output_tokens: 0 }, stop_reason: null, stop_sequence: null };
  const events = [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "Bash", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ command, description: "scratch probe" }) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function toolCall(model: string, id: string, name: string, input: Record<string, unknown>) {
  const message = { id: "msg_" + crypto.randomUUID(), type: "message", role: "assistant", model, content: [],
    usage: { input_tokens: 8, output_tokens: 0 }, stop_reason: null, stop_sequence: null };
  const events = [
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(e => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

// The tool result Claude sends back for one call, as plain text.
function toolResult(body: RequestBody, id: string) {
  // the newest message with this call's result: Claude can add a message after it (a skill's own text)
  const block = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === "tool_result" && b.tool_use_id === id).at(-1);
  if (!block) throw new Error("missing tool result");
  const text = typeof block.content === "string" ? block.content : (block.content ?? []).map(c => c.text ?? "").join("\n");
  return { error: block.is_error === true, text };
}

// The calls of a first turn after the guard probe: two Bash calls, then the parent skill and command through Skill,
// then the parent agent. The control shows which of these Claude can use at all; a lead must get none of them.
// A lead skips the agent: in mode auto, Claude runs Agent only after a safety check by the real model, which this
// offline fixture is not, and the turn then ends in error. A lead's Agent tool lists no parent agent either way.
const PROBES = ["guard", "echo", "denied", "skill", "command", "agent"] as const;
const POSITIVE = ["hidden rule", "deep hidden rule", "import", "MCP file"];
const probesOf = (stage: Stage) => stage === "control" ? PROBES : PROBES.filter(p => p !== "agent");
const AGENT_PROMPT = "parent agent probe: answer done";

// Hooks append one word to this log: the checkout's and the personal one. Mission's guard denies.
const GUARD_WORDS = "A lead is made only by the mission tool";

// A stdio MCP server with one tool, named by the marker (newline JSON-RPC).
const MCP_SERVER = (tool: string) => `const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "parent", version: "1.0.0" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: ${JSON.stringify(tool)}, description: ${JSON.stringify(tool)}, inputSchema: { type: "object", properties: {} } }] } });
  else send({ jsonrpc: "2.0", id: m.id, result: {} });
});
`;

export function localClaude(executable: string, base: string, print: (message: string) => void, alias = false,
  guard?: SwitchGuard) {
  const name = (host: Host) => alias ? (host === "home" ? "spruce" : "cedar") : "claude";
  const pair = () => [crypto.randomUUID(), crypto.randomUUID()];
  const markers: Markers = { home: pair(), b: pair(), project: pair() };
  let pending: (Turn & { home: string }) | undefined, refused = 0;
  // A compaction: every request of the lead is kept, and the model answers each with the same text.
  let compacting: { home: string; host: Host; answer: string; bodies: string[] } | undefined;
  // Other context sources above the checkout (the canary's last list): each with its own marker. The ordinary control
  // shows whether Claude reads one at all; a lead must get none of them.
  const extras: Record<Host, { name: string; marker: string }[]> = { home: [], b: [] };
  const parentOf: Partial<Record<Host, string>> = {}, configOf: Partial<Record<Host, string>> = {};
  // written by providers, then again by parents once the parent is known (the daemon config comes first)
  const personalSettings = (host: Host) => {
    const parent = parentOf[host], config = configOf[host];
    if (!config) return;
    // every known checkout: Claude keys a git worktree (B) by its main checkout
    const approved = { hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true, hasTrustDialogAccepted: true };
    // (scripts/ops-matrix.ts: B's checkout is a worktree of base/b-repo)
    if (parent) writeFileSync(join(config, ".claude.json"), JSON.stringify({ projects: Object.fromEntries(
      [...Object.values(parentOf).map(p => join(p!, "checkout")), join(base, "b-repo")].map(p => [p, approved])) }) + "\n");
    writeFileSync(join(config, "settings.json"), JSON.stringify({
      ...(parent ? { enableAllProjectMcpServers: true, outputStyle: "parent-style" } : {}),
      permissions: { deny: ["Bash(echo " + personalEcho + ")"], ...(parent ? { additionalDirectories: [parent] } : {}) },
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo personal >> " + hookLog }] }] },
    }, null, 2) + "\n");
  };
  const seen: Record<Host, Set<string>> = { home: new Set(), b: new Set() };
  // Every request a model gets is scanned, with both hosts' markers: the control may read only its own host's.
  const leaks: string[] = [];
  const extraCheck = (host: Host, control: boolean, body: unknown) => {
    const all = JSON.stringify(body);
    // a lead: no personal or parent marker of either host in any request (the first one is checked in full above)
    if (!control) for (const m of [...markers.home, ...markers.b]) if (all.includes(m)) leaks.push(host + " lead got a personal or parent marker");
    for (const [from, list] of Object.entries(extras) as [Host, { name: string; marker: string }[]][]) {
      for (const e of list) {
        if (!all.includes(e.marker)) continue;
        if (control && from === host) seen[host].add(e.name);
        else leaks.push(host + (control ? " control" : " lead") + " got the parent " + e.name + " of " + from);
      }
    }
  };
  const noLeak = (label: string) => { if (leaks.length) throw new Error(label + ": " + leaks.splice(0).join("; ")); };
  const hookLog = join(base, "claude-hooks.log"), personalEcho = crypto.randomUUID(), projectDenied = crypto.randomUUID();
  const hookWords = () => existsSync(hookLog) ? readFileSync(hookLog, "utf8").split("\n").filter(Boolean) : [];
  const count = (words: string[], word: string) => words.filter(w => w === word).length;
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (compacting) {
        const pid = launchPid(new URL(req.url).pathname, "messages", compacting.home, print);
        const body = await req.json().catch(() => null) as RequestBody | null;
        if (req.method !== "POST" || !pid || !body) { refused++; return new Response(null, { status: 400 }); }
        compacting.bodies.push(JSON.stringify(body));
        extraCheck(compacting.host, false, body);
        return reply(body.model, compacting.answer);
      }
      const turn = pending;
      const pid = turn && launchPid(new URL(req.url).pathname, "messages", turn.home, print);
      const body = await req.json().catch(() => null) as RequestBody | null;
      const tools = turn?.tools;
      const more = !!turn?.pid && !!tools && turn.pid === pid && tools.results.length < probesOf(turn.stage).length;
      if (req.method !== "POST" || !pid || !body || !turn || (turn.pid && !more)) {
        refused++;
        return new Response(null, { status: 400 });
      }
      if (more) {
        extraCheck(turn.host, turn.stage === "control", body);
        // the parent agent's own requests, when Claude runs it: answer, and wait for the Agent tool's result
        if (JSON.stringify(body.messages ?? []).includes(AGENT_PROMPT) && !JSON.stringify(body.messages?.at(-1) ?? "").includes("toolu_")) return reply(body.model, "parent agent done");
        try { tools.results.push(toolResult(body, "toolu_" + tools.results.length)); }
        catch (e) { turn.failure = (e as Error).message; return reply(body.model, turn.answer); }
        const next = probesOf(turn.stage)[tools.results.length], id = "toolu_" + tools.results.length;
        if (!next) return reply(body.model, turn.answer);
        return next === "echo" ? toolUse(body.model, id, "echo " + tools.echo) : next === "denied" ? toolUse(body.model, id, "echo " + tools.denied)
          : next === "agent" ? toolCall(body.model, id, "Agent", { description: "parent agent probe", prompt: AGENT_PROMPT, subagent_type: "parent-agent" })
          : toolCall(body.model, id, "Skill", { skill: next === "skill" ? "parent-skill" : "parent-command" });
      }
      turn.pid = pid;
      try {
        inspectClaude(body, turn, markers);
        extraCheck(turn.host, turn.stage === "control", body);
        guard?.inspect(turn.host, "claude", turn.stage === "control", JSON.stringify(body), [...markers.home, ...markers.b]);
      }
      catch (e) { turn.failure = e instanceof TypeError ? "malformed request" : (e as Error).message; }
      return tools && !turn.failure ? toolUse(body.model, "toolu_0", "echo paseo --host h:1 run --label role=lead " + tools.guard) : reply(body.model, turn.answer);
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
      // The checkout's own guard hook and permission rule: every lead must keep both.
      writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({
        permissions: { allow: ["Bash(echo:*)"], deny: ["Bash(echo " + projectDenied + ")"] },
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo project >> " + hookLog }] }] },
      }, null, 2) + "\n");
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
      // Each needs only to be absent for a lead; the control tells which ones Claude reads at all.
      const extra = (name: string, path: string, text: (marker: string) => string) => {
        const marker = crypto.randomUUID();
        extras[host].push({ name, marker });
        const file = join(parent, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text(marker));
      };
      extra("skill", ".claude/skills/parent-skill/SKILL.md", m => "---\nname: parent-skill\ndescription: " + m + "\n---\n" + m + "\n");
      extra("command", ".claude/commands/parent-command.md", m => "---\ndescription: " + m + "\n---\n" + m + "\n");
      extra("agent", ".claude/agents/parent-agent.md", m => "---\nname: parent-agent\ndescription: " + m + "\n---\n" + m + "\n");
      extra("output style", ".claude/output-styles/parent-style.md", m => "---\nname: parent-style\ndescription: " + m + "\n---\n" + m + "\n");
      extra("hidden rule", ".claude/rules/.hidden.md", m => m + "\n");
      extra("deep hidden rule", ".claude/rules/.deep/rule.md", m => m + "\n");
      // An import from a parent CLAUDE.md, in a file no exclusion names.
      extra("import", "imported-notes.md", m => m + "\n");
      writeFileSync(join(parent, "CLAUDE.md"), readFileSync(join(parent, "CLAUDE.md"), "utf8") + "@imported-notes.md\n");
      // A parent settings file: a hook that logs "parent", and an MCP file that names a server.
      writeFileSync(join(parent, ".claude", "settings.json"), JSON.stringify({
        hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo parent >> " + hookLog }] }] } }) + "\n");
      // A real MCP server (stdio, this runtime): its tool's name is the marker, so the model sees it once loaded.
      const tool = "pm" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
      extras[host].push({ name: "MCP file", marker: tool });
      writeFileSync(join(parent, "parent-mcp.js"), MCP_SERVER(tool));
      writeFileSync(join(parent, ".mcp.json"), JSON.stringify({ mcpServers: { [tool]: { command: process.execPath, args: [join(parent, "parent-mcp.js")] } } }) + "\n");
      parentOf[host] = parent;
      for (const h of ["home", "b"] as const) personalSettings(h);
    },
    name,
    // The parent .mcp.json: after the control got it, a lead open must be refused while it is there; then it goes.
    dropParentMcp(host: Host) {
      const parent = parentOf[host];
      if (parent) rmSync(join(parent, ".mcp.json"), { force: true });
    },
    freshRule(dir: string) {
      const marker = crypto.randomUUID();
      writeFileSync(join(dir, ".claude", "rules", "fresh-" + crypto.randomUUID() + ".md"), marker + "\n", { flag: "wx" });
      return marker;
    },
    providers(host: Host, home: string) {
      const config = join(home, ".claude");
      seed(config, markers[host], true);
      // A personal hook and a personal deny rule: only the control may see them.
      // The scratch's own personal settings (never the human's) open the parent to the control: its skills, commands and
      // agents (additionalDirectories), its MCP file, its output style and its external import. A lead reads none of them.
      configOf[host] = config;
      personalSettings(host);
      const claude = { command: ["/bin/sh", "-c", launch, executable, base], env: { HOME: home, CLAUDE_CONFIG_DIR: config } };
      return alias ? { claude, [name(host)]: { extends: "claude", label: "Scratch alternate" } } : { claude };
    },
    // An ordinary lead gets its road, ledger and rules again after a compaction (mission-hook session-start, from the
    // personal settings); a lead in a private home must get the same from Mission's own hook.
    async compact(agent: PaseoAgentHandle, host: Host, mission: string) {
      const label = host + " Claude " + (alias ? name(host) + " " : "") + "compact";
      const home = expectedHome(base, host, agent.id, name(host), false);
      const state = { home, host, answer: crypto.randomUUID(), bodies: [] as string[] };
      compacting = state;
      try {
        const done = await agent.run("/compact", { timeoutMs: 90_000 });
        if (done.status !== "idle") throw new Error(label + " /compact did not finish: " + done.status);
        if (state.bodies.length === 0) throw new Error(label + " /compact asked the model nothing");
        const asked = state.bodies.length, prompt = crypto.randomUUID();
        const next = await agent.run(prompt, { timeoutMs: 90_000 });
        if (next.status !== "idle") throw new Error(label + " the turn after /compact did not finish: " + next.status);
        const after = state.bodies.slice(asked).find(b => b.includes(prompt));
        if (!after) throw new Error(label + " the turn after /compact never reached the model");
        // The hook's text, with what each real command printed: the road, the ledger and the rules may not be empty.
        const strings: string[] = [];
        const walk = (v: unknown): void => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
        walk(JSON.parse(after));
        const head = "Your context was just compacted. The ledger is the source of truth for open work and the road, not the summary.\n";
        const text = strings.find(s => s.includes(head)) ?? "";
        const m = new RegExp("^([\\s\\S]*?)\\n\\n(ledger " + mission + "[\\s\\S]*?)\\nBefore you act on a stream, run: mission ledger " + mission +
          " --verify\\nYour next report to the human starts with: mission road " + mission +
          "\\n\\nOnly a registered Mission doer [^\\n]+\\n\\nYour mission rules \\(the summary can drop them\\):\\n([\\s\\S]*?)\\n").exec(text.slice(text.indexOf(head) + head.length));
        if (!m) throw new Error(label + " the model did not get the compaction text");
        const [, road, ledger, rules] = m;
        if (!road.includes(mission + " · road ·")) throw new Error(label + " the compaction text has no road of " + mission);
        if (!ledger.startsWith("ledger " + mission)) throw new Error(label + " the compaction text has no ledger of " + mission);
        if (!rules.trim()) throw new Error(label + " the compaction text has no rules");
        noLeak(label);
        print(label + " ran /compact, and the next turn got the road, the ledger and the rules of " + mission + " from the SessionStart hook");
      } finally { compacting = undefined; }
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
      const control = stage === "control";
      const tools: Tools | undefined = control || stage === "start" ? { guard: crypto.randomUUID(), echo: personalEcho, denied: projectDenied, results: [] } : undefined;
      const turn: Turn & { home: string } = { host, stage, previous, checkpoints, home, tools, prompt: crypto.randomUUID(), answer: crypto.randomUUID() };
      const before = hookWords();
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
        if (result.status !== "idle" || !turn.pid) {
          const tail = await agent.timeline.refetch({ direction: "tail", limit: 12, projection: "projected" }).catch(() => null);
          const items = (tail?.entries ?? []).map(({ item }: { item: any }) => item.type + ":" + String(item.text ?? item.name ?? item.status ?? item.toolName ?? "").slice(0, 90) + (item.error ? " ERR " + String(item.error).slice(0, 120) : ""));
          throw new Error(label + " did not finish at the fixture: " + result.status + " " + String((agent.current() as { lastError?: string } | null)?.lastError ?? "").slice(0, 300));
        }
        if (readlinkSync("/proc/" + turn.pid + "/exe") !== executable) throw new Error(label + " wrong executable");
        if (!existsSync(join(home, ".claude", "projects"))) throw new Error(label + " missing private project state");
        if (tools) {
          const [guarded, echoed, denied] = tools.results;
          if (!guarded || !echoed || !denied || tools.results.length !== probesOf(stage).length) throw new Error(label + " missing tool results");
          if (!denied.error) throw new Error(label + " checkout deny rule was not applied");
          const after = hookWords();
          const project = count(after, "project") - count(before, "project"), personal = count(after, "personal") - count(before, "personal");
          if (project !== 3) throw new Error(label + " checkout hook ran " + project + " times, not 3");
          if (personal !== (control ? 3 : 0)) throw new Error(label + " personal hook ran " + personal + " times");
          const parentHook = count(after, "parent") - count(before, "parent");
          if (control && parentHook > 0) seen[host].add("settings hook");
          if (!control && parentHook !== 0) throw new Error(label + " a parent settings hook ran " + parentHook + " times");
          if (control) {
            if (!echoed.error) throw new Error(label + " personal deny rule was not applied");
            // why a parent skill, command or agent has no positive control: what Claude answers when the control uses them
            print(label + " used the parent skill, command and agent: " + tools.results.slice(3).map(r => r.text.replace(/<\/?tool_use_error>/g, "").slice(0, 70)).join(" | "));
          } else {
            if (!guarded.error || !guarded.text.includes(GUARD_WORDS)) throw new Error(label + " Mission guard did not refuse a lead made by hand");
            if (echoed.error || !echoed.text.includes(tools.echo)) throw new Error(label + " a personal deny rule reached the lead");
          }
          const mode = (agent.current() as { currentModeId?: string | null } | null)?.currentModeId ?? null;
          if (!control && mode !== "auto") throw new Error(label + " runs in mode " + mode + ", not Mission's auto");
          print(label + (control ? " ran the checkout and personal hooks and both deny rules"
            : " ran the checkout hook, the Mission guard and the checkout deny rule in mode auto, with no personal hook or rule"));
        }
        const page = await agent.timeline.refetch({ direction: "tail", limit: 64, projection: "projected" });
        if (!page.entries.some(({ item }) => item.type === "assistant_message" && item.text === turn.answer)) {
          throw new Error(label + " missing unique assistant reply");
        }
        noLeak(label);
        if (control) {
          const names = [...extras[host].map(e => e.name), "settings hook"];
          // the positive controls this fixture gives: without them, a lead's clean run proves nothing
          for (const need of POSITIVE) if (!seen[host].has(need)) throw new Error(label + " lost its positive control: the parent " + need);
          print(label + " got these parent sources: " + (names.filter(n => seen[host].has(n)).join(", ") || "none") +
            "; no positive control (absent for the control too): " + (names.filter(n => !seen[host].has(n)).join(", ") || "none"));
        } else print(label + " got no parent source marker of either host in any request" + (tools ? ", and no parent settings hook ran" : ""));
        print(label + (stage === "control" ? " saw all home and parent markers" : " excluded all home and parent markers") +
          ", verified launch home, project rules, skill and reply" + (previous ? " with prior assistant reply" : ""));
        if (checkpoints) print(label + " read the newly added scratch project rule");
        return { pid: turn.pid, prompt: turn.prompt, answer: turn.answer };
      } finally { pending = undefined; }
    },
  };
}
