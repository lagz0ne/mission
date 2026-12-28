import { PLACES, REVIEWER_SAYS } from "./doer-slots.ts";
type Prop = { type: "string" | "boolean" | "array"; description: string; enum?: string[]; items?: { type: "string" } };
/** A tool: its name, what it does and its arguments, as MCP lists them; writes: it changes a mission. Its words for the
 *  command line are in mcp.argv, its own checks in mcp.wrong. */
export interface Tool { name: string; description: string; props: Record<string, Prop>; required: string[]; writes: boolean }
/** A tool that can write, including pin, never advertises a read-only call. */
export const listedTool = (t: Tool) => ({
  name: t.name, description: t.description, inputSchema: { type: "object" as const, properties: t.props, required: t.required },
  ...(t.writes ? {} : { annotations: { readOnlyHint: true } }),
});
/** Whether this call of a tool changes a mission: the list of the pins (pin with no name) is a read. */
export const changes = (t: Pick<Tool, "name" | "writes">, a: unknown): boolean => t.writes && !(t.name === "pin" && a !== null && typeof a === "object" && (!("pin" in a) || a.pin === ""));

// This only narrows discovery. Every command still goes through who.ts.
export const CHILD_TOOLS = {
  doer: ["road", "leg", "open", "log", "close", "note", "rules"],
  reviewer: ["road", "rules", "verdict"],
};
export const childAllows = (role: string | undefined, name: string) =>
  role !== "doer" && role !== "reviewer" || CHILD_TOOLS[role].includes(name);

const mission: Prop = { type: "string", description: "the mission, <project>/<slug>" };

export const TOOLS: Tool[] = [
  { name: "road", description: "The road of a mission: the asks, the legs that are now, the last 3 done, and a count for the rest. Every report to the human starts with it.",
    props: { mission, all: { type: "boolean", description: "every leg, the next ones too, with the open streams on each" }, memory: { type: "boolean", description: "the memory of the mission instead: the human's words, the decisions, fresh findings" } }, required: ["mission"], writes: false },
  { name: "leg", description: "Only the lead marks done after checking the ready SHA. A doer takes next with now, checks shipping <sha> before pushing, then reports ready for check <sha> with now. Set a leg of the road: done (with the sha), now, next, ask (waits on the human: your pick, one reason, by when) or cut.",
    props: { mission, leg: { type: "string", description: "the leg's name" }, state: { type: "string", description: "the new state", enum: ["done", "now", "next", "ask", "cut"] },
      what: { type: "string", description: "what the leg is, short; with the sha when done; empty keeps the leg's text" }, after: { type: "string", description: "put a new leg after this leg" },
      under: { type: "string", description: "a step of this leg; empty takes it out" }, waits: { type: "array", items: { type: "string" }, description: "legs that must be done first; empty clears" } },
    required: ["mission", "leg", "state"], writes: true },
  { name: "open", description: "Open a stream in the ledger: a task, a slice, a ship or a design round, with a check: a shell command that fails now and passes when the work is done (best: one that runs the tests or the app). A stream named <leg>.x or ask-<leg> goes on that leg.",
    props: { mission, stream: { type: "string", description: "the stream's name" }, text: { type: "string", description: "what the work is" }, check: { type: "string", description: "the shell command that proves it done" },
      leg: { type: "string", description: "the leg it is on" }, baseline_ok: { type: "string", description: "why a check that passes already is fine (a state you only track)" } },
    required: ["mission", "stream", "text"], writes: true },
  { name: "log", description: "Log the state of a stream and its next step (job started, ship queued, waiting on the human). The stream \"-\" is a note of the mission.",
    props: { mission, stream: { type: "string", description: "the stream, or - for a note" }, text: { type: "string", description: "\"<state> next: <step>\"" } }, required: ["mission", "stream", "text"], writes: true },
  { name: "close", description: "Close a stream, with the reason and the sha or task id. Its check runs again.",
    props: { mission, stream: { type: "string", description: "the stream" }, text: { type: "string", description: "the reason, with the sha or task id" } }, required: ["mission", "stream", "text"], writes: true },
  { name: "note", description: "Put a fact on a leg, \"<kind>: <fact>\", at most 1000 signs. Kinds: human, decided, dead end, found, how, evidence. No secrets, hosts or emails.",
    props: { mission, leg: { type: "string", description: "the leg" }, text: { type: "string", description: "\"<kind>: <fact>\"" } }, required: ["mission", "leg", "text"], writes: true },
  { name: "pin", description: "Keep one line over the message box of your chat, with a card that opens: an open question or a standing fact the human must keep in view. Pin it once and do not say it again in reports. With mission alone: the pins that stand, and what went off lately and by whom. off: take a pin off when it is answered. At most 5 stand.",
    props: { mission, pin: { type: "string", description: "the pin's name, short; the same name changes that pin" }, text: { type: "string", description: "its one line, at most 120 signs" },
      card: { type: "string", description: "the full context: chat text (markdown with ui blocks), at most 32 KB; left out, the old card stays" }, leg: { type: "string", description: "the ask leg it is about: the pin ends by itself when that leg is answered" },
      off: { type: "boolean", description: "take the pin off" } }, required: ["mission"], writes: true },
  { name: "rules", description: "The lead rules of a mission: how a lead plans, keeps the ledger, asks the human and reports. Read them when you take a mission.",
    props: { mission }, required: ["mission"], writes: false },
  { name: "send", description: "Queue dependencies with the project manager at <project>/reporter. Same-project peer requests go to that manager for review, even with now. Include the blocked leg, needed result and evidence. Send no acks. "
      + "From a reporter: without ask the message goes as the human's word; send only what the human said or agreed, else set ask.",
    props: { mission: { type: "string", description: "intended mission, <project>/<slug>" }, text: { type: "string", description: "the message" }, ask: { type: "boolean", description: "use for the reporter's own questions and coordination" },
      fyi: { type: "boolean", description: "background information that can wait" },
      now: { type: "boolean", description: "urgent, only to unblock a leg or stop harm" } },
    required: ["mission", "text"], writes: true },
  { name: "doer", description: "Run your mission's doer (the lead's, inside the grants): start one with a brief (second, third, fourth or fifth, the next free place, gives the reason for an additional independent leg), stop it (each open stream of its legs gets a line first; it is revoked and archived), set its model, effort or mode, or answer its open permission prompt (answer allow or deny, why its reason; ask names the prompt when it has more). An agent that works for the mission without a place (mission status shows it as not registered): adopt it (id and why; it takes the next free place and keeps its session, folder and work; it is told nothing) or close it (id and why; its turn ends and it is archived, its files stay). In Claude auto or explicit auto-review, the lead decides tool prompts even for outside, unresolved, symlink or unverifiable remote paths. Keep ordinary safeguards for Codex auto and unknown providers in auto. A mode change, or a prompt for an irreversible step, is the human's: an ask leg. A mode above the doer cap is the human's: an ask leg. Each writes a decided: line.",
    props: { mission, action: { type: "string", description: "start, stop, set, answer, adopt or close", enum: ["start", "stop", "set", "answer", "adopt", "close"] }, brief: { type: "string", description: "start: the doer's brief, from the page, in five parts" },
      model: { type: "string", description: "start: <provider>/<model>; set: the model" }, effort: { type: "string", description: "the thinking option, such as high" }, mode: { type: "string", description: "the permission mode, inside the doer cap" },
      ...Object.fromEntries(PLACES.map((x): [string, Prop] => [x.label, { type: "string", description: x.says }])), reviewer: { type: "boolean", description: REVIEWER_SAYS }, id: { type: "string", description: "stop, set, answer: which doer, when there is more than one; adopt, close: the agent with no place" },
      answer: { type: "string", description: "answer: allow or deny the prompt", enum: ["allow", "deny"] }, ask: { type: "string", description: "answer: which prompt, when the doer has more (its whole id)" },
      why: { type: "string", description: "why, for the decided: line; answer: needed, and a deny gives it to the doer; adopt, close: needed" } },
    required: ["mission", "action"], writes: true },
  { name: "verdict", description: "The reviewer's only: its verdict on a leg, pass or return, on the commit it read and tested, with why (the worst finding first, each with its file and line). Refused when its worktree has a changed file that git tracks, a commit of its own, or stands on another commit; new files that git does not track may be there. It is a note on the leg, and the lead hears it once. The lead moves the leg.",
    props: { mission, leg: { type: "string", description: "the leg" }, verdict: { type: "string", description: "pass or return", enum: ["pass", "return"] }, sha: { type: "string", description: "the commit under review" }, why: { type: "string", description: "the reason; the full report goes in your last message" } },
    required: ["mission", "leg", "verdict", "sha", "why"], writes: true },
  { name: "term", description: "Ask the human to type in a terminal: it opens one in your workspace that runs the command (sudo, a sign-in, a yes), tells the human, waits, and gives the screen and the exit code. You never see the keys the human types (a password stays theirs). 124: the human did not come in time.",
    props: { command: { type: "array", items: { type: "string" }, description: "the command and its arguments, such as [\"sudo\", \"dnf\", \"install\", \"-y\", \"jq\"]" }, name: { type: "string", description: "a title for the terminal, what the human sees" }, wait: { type: "string", description: "minutes to wait for the human, at most 9 (the call ends at 10); 9 when left out" } },
    required: ["command"], writes: true },
  { name: "terms", description: "The terminals your mission may use: the ones it opened with term and the ones the human handed to it (a lead types into a terminal of the human only after the human hands it over). read: what one shows. keys: type into one (enter: and Enter). Use this, not Paseo's terminal tools, for a terminal of the human.",
    props: { read: { type: "string", description: "a terminal id: print what it shows" }, keys: { type: "string", description: "a terminal id: type text into it" }, text: { type: "string", description: "the text to type, with keys" }, enter: { type: "boolean", description: "press Enter after the text" } },
    required: [], writes: true },
];

// Remote leads can list their own streams. Verification runs separately.
export const HTTP_TOOLS: Tool[] = [...TOOLS,
  { name: "ledger", description: "Read this mission's ledger.", props: { mission, all: { type: "boolean", description: "include closed streams" } }, required: ["mission"], writes: false },
];

export const LINK_TOOLS: Tool[] = [...HTTP_TOOLS,
  { name: "leg_show", description: "Read the notes and streams of a leg.", props: { mission, leg: { type: "string", description: "leg name" }, all: { type: "boolean", description: "include all notes" } }, required: ["mission", "leg"], writes: false },
];

// The private shell can request a board without advertising another agent tool.
export const SHELL_TOOLS: Tool[] = [...LINK_TOOLS,
  { name: "board", description: "Read the reporter's project board.",
    props: { project: { type: "string", description: "the reporter's project" } }, required: ["project"], writes: false },
];

export function ownBoard(mission: string, input: Record<string, unknown>): boolean {
  const p = input.project;
  return Object.keys(input).length === 1 && typeof p === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(p) && mission === p + "/reporter";
}
