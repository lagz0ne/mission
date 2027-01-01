// One agent tool for each command of the mission tools. A tool takes named fields, makes from them the arguments
// the command line takes, runs the same core, and gives back the same text.
import { z } from "zod";
import { type Deps, runCli } from "./core/cli.ts";
import { ORDINALS, PLACES, REVIEWER_SAYS } from "../shared/doer-slots.ts";
import { runOnApp } from "./send-app.ts";

export interface ToolSpec {
  /** the name agents see: mission_<command> */
  name: string;
  command: string;
  description: string;
  input: z.ZodObject<any>;
  argv(input: any): string[];
}

const M = z.string().describe("The mission: <project>/<slug>");
const P = z.string().describe("The project, as the config file names it");
const flag = (what: string) => z.boolean().optional().describe(what);
const opt = (v: string | undefined): string[] => (v === undefined ? [] : [v]);
const pair = (name: string, v: string | undefined): string[] => (v === undefined ? [] : [name, v]);
const on = (name: string, v: boolean | undefined): string[] => (v ? [name] : []);
const tool = (command: string, description: string, shape: Record<string, z.ZodType>, argv: (i: any) => string[]): ToolSpec =>
  // strict: a field with a wrong name ("checks", "baseline-ok") is an error, not a stream that opens with no check
  ({ name: `mission_${command}`, command, description, input: z.object(shape).strict(), argv });

const STREAM = {
  mission: M,
  stream: z.string().describe('The stream: a-z 0-9 . _ - (such as t577, slice-6.6, design). "-" is the note of the mission, for log only'),
  text: z.string().describe("What is done now and the next step, short"),
  check: z.string().optional().describe("A shell command that fails now and passes when the work is done. Best: one that runs the tests or the app"),
  leg: z.string().optional().describe("The leg of the road this stream is on"),
  baseline_ok: z.string().optional().describe("Why the check passes already (the state is true and you only track it)"),
};
const streamArgs = (i: any): string[] => [i.mission, i.stream, i.text, ...pair("--check", i.check), ...pair("--leg", i.leg), ...pair("--baseline-ok", i.baseline_ok)];

export const TOOLS: ToolSpec[] = [
  tool("road", "The road of a mission: the asks, the legs that are now with their open streams, the last 3 done, and a count for the rest. all: every leg. Each report to the human starts with it. memory: the memory of the mission instead (the human's words, the decisions, fresh findings).",
    { mission: M, all: flag("Every leg, the next ones too, with the open streams on each"), memory: flag("The memory of the mission instead of its road") }, (i) => [i.mission, ...on("--all", i.all), ...on("--memory", i.memory)]),
  tool("ledger", "The open streams of a mission. verify: run the check of each open stream now and write the results. all: closed streams too.",
    { mission: M, verify: flag("Run each check now and write the result"), all: flag("Show closed streams too") }, (i) => [i.mission, ...on("--verify", i.verify), ...on("--all", i.all)]),
  tool("open", "Open a stream in the ledger of your mission: a new task, slice, ship or design round. The tool runs the check now; a check that passes before the work is refused.", STREAM, streamArgs),
  tool("note", "Save a fact or human correction on one leg. The lead records approved changes in this form: decided: mission changed: <new goal>.",
    { mission: M, leg: z.string(), text: z.string() }, (i) => [i.mission, i.leg, i.text]),
  tool("log", "Add a line to an open stream of your mission (a job started, a ship queued, a wait on the human), or a note of the mission with stream \"-\".", STREAM, streamArgs),
  tool("close", "Close a stream of your mission, with the reason (a sha or a task id). The tool runs its check and writes the result.", STREAM, streamArgs),
  tool("leg", "Only the lead marks done after checking the ready SHA. A doer takes next with now, checks shipping <sha> before pushing, then reports ready for check <sha> with now. Set a leg of the road of your mission: done (shipped), now (in work), next (not started), ask (waits on the human) or cut (off the road).",
    { mission: M, leg: z.string().describe("The leg: a-z 0-9 . _ - (such as p6, slice-6)"), state: z.string().describe("done, now, next, ask or cut"),
      text: z.string().optional().describe("What this leg is, short; with the sha when done. Left out: the text stays"), after: z.string().optional().describe("Put the leg behind this leg"),
      waits: z.string().optional().describe("The ask leg this leg waits on: its answer moves this leg. An empty text clears it"),
      under: z.string().optional().describe("Put the leg under this leg (depth 1). An empty text takes it out") },
    (i) => [i.mission, i.leg, i.state, ...(i.text !== undefined || i.after !== undefined || i.waits !== undefined || i.under !== undefined ? [i.text ?? ""] : []), ...pair("--after", i.after), ...pair("--waits", i.waits), ...pair("--under", i.under)]),
  tool("status", "The lead of each mission, or of one: status, generation, context size, age in hours and road.", { mission: M.optional() }, (i) => opt(i.mission)),
  tool("list", "Each handoff file of each project, and its lead.", {}, () => []),
  tool("board", "The live missions of a project (or of all) on one screen: road, proof, what waits on the human, checks that fail.", { project: P.optional() }, (i) => opt(i.project)),
  tool("news", "What happened in the missions of a project since the reporter last looked. mark: remember that it is read.",
    { project: P, since: z.string().optional().describe("From this time on, such as 2026-11-29T06:00:00Z"), mark: flag("Mark as read (the reporter only)") },
    (i) => [i.project, ...pair("--since", i.since), ...on("--mark", i.mark)]),
  tool("card", "The ledger facts for a question to the human (a leg in state ask). mode new: write the frame of a decision card. mode lint: check the card.",
    { mission: M, leg: z.string().describe("The leg or the stream of the question"), mode: z.enum(["new", "lint"]).optional().describe("new: write the card frame. lint: check the card. Left out: show the facts") },
    (i) => [i.mission, i.leg, ...(i.mode ? [`--${i.mode}`] : [])]),
  tool("rules", "The rules of a mission, as a new lead gets them.", { mission: M }, (i) => [i.mission]),
  tool("send", "Queue dependencies with the project manager at <project>/reporter. Same-project peer requests go to that manager for review, even with now. Reporters must set ask for all coordination except explicit human instructions.",
    { mission: M, text: z.string().refine((t) => t !== "--ask", "the text cannot be only --ask: set the field ask").refine((t) => t !== "--fyi" && t !== "--now", "the text cannot be only --fyi or --now: set the field fyi or now").describe("The message"),
      ask: flag("The reporter's own question or coordination"), fyi: flag("Background information that can wait"),
      now: flag("Urgent, only to unblock a leg or stop harm") },
    (i) => [i.mission, i.text, ...on("--ask", i.ask), ...on("--fyi", i.fyi), ...on("--now", i.now)]),
  tool("doctor", "Check that each mission has one lead and one workspace. A conflict names the thing to use. fix: write missing metadata and names (the human only: an agent gets one line).",
    { fix: flag("Write the missing metadata and names: the human only") }, (i) => on("--fix", i.fix)),
  tool("start", "Start a new lead for a mission from its handoff file. Refused when the mission has a lead.", { mission: M }, (i) => [i.mission]),
  tool("new", "Start a mission that has no handoff file yet, with a lead and a goal. It works in a worktree of its own unless main is set.",
    { mission: M, goal: z.string().describe("The goal, with what is done when it is reached"), main: flag("Work in the main checkout, not in a worktree of its own"), long: flag("A long run: it goes on round after round, with no end") },
    (i) => [i.mission, i.goal, ...on("--main", i.main), ...on("--long", i.long)]),
  tool("retire", "The mission is done or parked: pause its schedules, archive its lead and its workspace.", { mission: M }, (i) => [i.mission]),
  tool("adopt", "This chat becomes the lead of the mission. The only way to take over a mission by hand.", { mission: M }, (i) => [i.mission]),
  tool("reporter", "Start the reporter of a project, or show its lead.", { project: P }, (i) => [i.project]),
  tool("inbox", "The messages that wait for the lead of your mission, the oldest first, and when the next delivery goes.", { mission: M }, (i) => [i.mission]),
  tool("doer", "Run your mission's doer (the lead's, inside the grants): start one with a brief (second, third, fourth or fifth, the next free place, gives the reason for an additional independent leg), stop it (each open stream of its legs gets a line first; it is revoked and archived), set its model, effort or mode, or answer its open permission prompt (answer allow or deny, why its reason; ask names the prompt when it has more). An agent that works for the mission without a place (mission status shows it as not registered): adopt it (id and why; it takes the next free place and keeps its session, folder and work; it is told nothing) or close it (id and why; its turn ends and it is archived, its files stay). In Claude auto or explicit auto-review, the lead decides tool prompts even for outside, unresolved, symlink or unverifiable remote paths. Keep ordinary safeguards for Codex auto and unknown providers in auto. A mode change, or a prompt for an irreversible step, is the human's: an ask leg. A mode above the doer cap (config doerModes) is the human's: an ask leg. Each writes a decided: line.",
    { mission: M, action: z.enum(["start", "stop", "set", "answer", "adopt", "close"]).describe("start, stop, set, answer, adopt or close"), brief: z.string().optional().describe("start: the doer's brief, from the page, in five parts"),
      model: z.string().optional().describe("start: <provider>/<model>; set: the model"), effort: z.string().optional().describe("The thinking option, such as high"), mode: z.string().optional().describe("The permission mode, inside the doer cap"),
      ...Object.fromEntries(PLACES.map((x) => [x.label, z.string().optional().describe(x.says)])), reviewer: flag(REVIEWER_SAYS), id: z.string().optional().describe("stop, set, answer: which doer, when there is more than one (a start of its id); adopt, close: the agent with no place"),
      answer: z.enum(["allow", "deny"]).optional().describe("answer: allow or deny the prompt"), ask: z.string().optional().describe("answer: which prompt, when the doer has more (its whole id)"),
      why: z.string().optional().describe("Why, for the decided: line; left out: by the lead. answer: needed; a deny gives it to the doer. adopt, close: needed") },
    // an empty value is left out, as the stdio tool leaves it out (cmds/mcp.ts opt)
    // answer: its verdict and why go as words, not flags (mission doer answer <key> allow|deny "<why>"); so does the why of adopt and close
    (i) => [i.action, i.mission, ...(i.action === "start" ? [i.brief ?? ""] : i.action === "answer" ? [i.answer ?? "", i.why ?? ""] : i.action === "adopt" || i.action === "close" ? [i.why ?? ""] : []),
      ...(i.action === "answer" ? ["id", "ask"] : i.action === "adopt" ? [...ORDINALS, "id"] : i.action === "close" ? ["id"] : ["model", "effort", "mode", ...ORDINALS, "id", "why"]).flatMap((k) => (typeof i[k] === "string" && i[k] !== "" ? [`--${k}`, i[k]] : [])), ...on("--reviewer", i.reviewer)]),
  tool("verdict", "The reviewer's only: its verdict on a leg, pass or return, on the commit it read and tested, with why (the worst finding first, each with its file and line). Refused when its worktree has a changed file that git tracks, a commit of its own, or stands on another commit; new files that git does not track may be there. It is a note on the leg, and the lead hears it once. The lead moves the leg.",
    { mission: M, leg: z.string().describe("The leg"), verdict: z.enum(["pass", "return"]), sha: z.string().describe("The commit under review"), why: z.string().describe("The reason; the full report goes in your last message") },
    (i) => [i.mission, i.leg, i.verdict, i.sha, i.why]),
];

/** Runs a tool for an agent. The text is what the command line prints: stdout, then stderr. */
export async function runTool(spec: ToolSpec, input: unknown, agentId: string, deps: Omit<Deps, "agentId">): Promise<{ text: string; isError: boolean }> {
  // send runs on the app, as the bin's send: its mark, flags and shadow lines (mission-mediator; codex review 12-17)
  // inbox and a leg --under are the app's alone (roles-build.3: every lead command has its tool)
  // start, new and reporter: the app's too, as the bin's, with the rotation's room and the daemon's answers
  const argv = spec.argv(input), run = spec.command === "note" || spec.command === "verdict" || spec.command === "send" || spec.command === "inbox" || spec.command === "start" || spec.command === "new" || spec.command === "reporter" || (spec.command === "leg" && argv.includes("--under")) ? runOnApp : runCli;
  const r = await run([spec.command, ...argv], { ...deps, agentId });
  return { text: r.stdout + r.stderr, isError: r.code !== 0 };
}
