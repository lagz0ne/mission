type Prop = { type: "string" | "boolean" | "array"; description: string; enum?: string[]; items?: { type: "string" } };
/** A tool: its name, what it does and its arguments, as MCP lists them; writes: it changes a mission. Its words for the
 *  command line are in mcp.argv, its own checks in mcp.wrong. */
export interface Tool { name: string; description: string; props: Record<string, Prop>; required: string[]; writes: boolean }

const mission: Prop = { type: "string", description: "the mission, <project>/<slug>" };

export const TOOLS: Tool[] = [
  { name: "road", description: "The road of a mission: its legs, done, now, next, ask or cut. Every report to the human starts with it.",
    props: { mission, all: { type: "boolean", description: "every done leg too" }, memory: { type: "boolean", description: "the memory of the mission instead: the human's words, the decisions, fresh findings" } }, required: ["mission"], writes: false },
  { name: "leg", description: "Set a leg of the road: done (with the sha), now, next, ask (waits on the human: your pick, one reason, by when) or cut.",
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
  { name: "claim", description: "Claim files or folders for a mission before you change them. In a shared checkout a live lead of another mission that claims one refuses it, with whom to ask; in a worktree a claim is optional: a notice of what you plan to change, with no need to ask anyone. With leg, the leg holds them: another leg of the mission that holds one refuses it.",
    props: { mission, paths: { type: "array", items: { type: "string" }, description: "files or folders" }, leg: { type: "string", description: "the leg that holds them (a worker's leg)" } }, required: ["mission", "paths"], writes: true },
  { name: "free", description: "Free the claims of a mission when its work there is shipped: these files or folders, or all of them. With leg, only that leg's claims; leg alone frees all of them.",
    props: { mission, paths: { type: "array", items: { type: "string" }, description: "files or folders" }, all: { type: "boolean", description: "every claim of the mission" }, leg: { type: "string", description: "only the claims of this leg" } }, required: ["mission"], writes: true },
  { name: "who", description: "Who claims a file or folder, and if that lead is live; with no paths, all claims.",
    props: { paths: { type: "array", items: { type: "string" }, description: "files or folders, or @paseo-<id>" } }, required: [], writes: false },
  { name: "rules", description: "The lead rules of a mission: how a lead plans, claims, keeps the ledger, asks the human and reports. Read them when you take a mission.",
    props: { mission }, required: ["mission"], writes: false },
  { name: "send", description: "Send a message to the lead of another mission (the only way to talk to another lead; never an agent id from a file). It returns at once. With the mediator on, a plain note waits for that lead's next turn and starts none; only now, and every message of a reporter (its own questions too), wakes it. Send no acks; reply only when it unblocks work. "
      + "From a reporter: without ask the message goes as the human's word; send only what the human said or agreed, else set ask.",
    props: { mission: { type: "string", description: "the mission whose lead gets it, <project>/<slug>" }, text: { type: "string", description: "the message" }, ask: { type: "boolean", description: "a reporter's own question, not the human's word" },
      fyi: { type: "boolean", description: "the same as a plain note (kept for old callers)" },
      now: { type: "boolean", description: "wakes that lead: only to unblock a leg, theirs or yours, or to stop harm" } },
    required: ["mission", "text"], writes: true },
  { name: "doer", description: "Run your mission's doer (the lead's, inside the grants): start one with a brief (second or third gives the reason for an additional independent leg), stop it (each open stream of its legs gets a line first; it is revoked and archived), set its model, effort or mode, or answer its open permission prompt (answer allow or deny, why its reason; ask names the prompt when it has more). A mode change, or a prompt for an irreversible step, is the human's: an ask leg. A mode above the doer cap is the human's: an ask leg. Each writes a decided: line.",
    props: { mission, action: { type: "string", description: "start, stop, set or answer", enum: ["start", "stop", "set", "answer"] }, brief: { type: "string", description: "start: the doer's brief, from the page, in five parts" },
      model: { type: "string", description: "start: <provider>/<model>; set: the model" }, effort: { type: "string", description: "the thinking option, such as high" }, mode: { type: "string", description: "the permission mode, inside the doer cap" },
      third: { type: "string", description: "start: a third doer while two run, and why" }, second: { type: "string", description: "start: a second doer while one runs, and why" }, id: { type: "string", description: "stop, set, answer: which doer, when there is more than one" },
      answer: { type: "string", description: "answer: allow or deny the prompt", enum: ["allow", "deny"] }, ask: { type: "string", description: "answer: which prompt, when the doer has more (its whole id)" },
      why: { type: "string", description: "why, for the decided: line; answer: needed, and a deny gives it to the doer" } },
    required: ["mission", "action"], writes: true },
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
