// The cases of the lead hooks. scripts/golden-record-hooks.ts runs them with the bash hooks and saves what those
// print; test/hooks.test.ts runs them with the new hooks.
import { agents, type Fx, TWIN } from "./world.ts";

export interface HookCase {
  name: string;
  hook: "stop" | "session-start" | "guard";
  /** PASEO_AGENT_ID of the session; none for a session outside Paseo */
  agent?: string;
  /** what Claude Code gives the hook on stdin */
  stdin: string;
}

const road = (a: { labels: Record<string, string> }): string => `mission road\n${a.labels.project}/${a.labels.mission} · road · 12-01 04:00 UTC\n  a leg\n  ◎  end    Done when\n`;
/** What the hold of the goal loop says (the human, 12-21; loopHold in server/core/hooks.ts), word for word: the tests
 *  of the hold and of the hooks both expect this text. key: <project>/<slug>; legs: the ready legs as it names them. */
export const holdSays = (key: string, legs: string): string => `Go on. Ready on your road: ${legs}. No doer of ${key} runs. Review returned work or assign the next build to a registered Mission doer. If no doer is available or dispatch fails, record the blocker and ask for access. Never implement it yourself or substitute a session subagent. `
  + "A turn ends only when nothing can move: a leg is ask (WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick>), a job runs (WAITING: jobs - <what runs>), or each leg is done or cut (WAITING: human - retire). "
  + `A leg that waits on another leg: mission leg ${key} <leg> next "<what>" --waits <leg>.`;
export function hookCases(fx: Fx): HookCase[] {
  const A = agents(fx), out: HookCase[] = [];
  const stop = (name: string, agent: string | undefined, last: string, more: Record<string, unknown> = {}) => out.push({ name: "stop: " + name, hook: "stop", agent, stdin: JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: last, ...more }) });
  stop("a report with its road, to the human", A.l0.id, road(A.l0) + "news\nWAITING: human - which one? my pick: A");
  stop("a report with no road", A.l0.id, "All is done.\n\nWAITING: human - which one? my pick: A");
  // the third mission of alpha has two legs that wait on the human
  stop("jobs, while legs wait on the human", A.l2.id, road(A.l2) + "WAITING: jobs - the build runs");
  stop("jobs and no road, while legs wait on the human", A.l2.id, "WAITING: jobs - the build runs");
  stop("to the human, while legs wait on the human", A.l2.id, road(A.l2) + "WAITING: human - which one?");
  stop("jobs, with a road and no leg that waits", A.l0.id, road(A.l0) + "WAITING: jobs - the build runs");
  stop("jobs, with a road", A.lb.id, road(A.lb) + "WAITING: jobs - the build runs");
  stop("a turn that is no report", A.l0.id, "I fixed the test. Next I run the build.");
  stop("WAITING in the middle is no report", A.l0.id, "WAITING: human - a question\nand more text after it");
  stop("signs before WAITING, small letters, empty lines after it", A.l0.id, "the news\n**waiting: Human** - which one?\n\n  \n");
  stop("the old word workers", A.l2.id, road(A.l2) + "> WAITING: workers - two run");
  stop("a turn that was sent back once already", A.l0.id, "WAITING: human - again", { stop_hook_active: true });
  stop("a helper inside the session", A.l0.id, "WAITING: human - a helper", { agent_id: "helper-1" });
  stop("a reporter with its board", A.rep.id, "· board ·\nWAITING: human - 2 cards");
  stop("a reporter with no board", A.rep.id, "2 cards wait.\nWAITING: human - 2 cards");
  stop("a reporter that waits on jobs", A.rep.id, "· board ·\nWAITING: jobs - the leads work");
  stop("a lead of a mission with no ledger", A.bg.id, "WAITING: human - where to start?");
  stop("a lead of a mission with no ledger, with a road in the text", A.bg.id, road(A.bg) + "WAITING: human - where to start?");
  stop("a chat that is no lead", A.chat.id, "WAITING: human - a chat");
  stop("an agent with two records", TWIN, "WAITING: human - a twin");
  stop("an agent Paseo does not know", "99999999-0000-4000-8000-000000000000", "WAITING: human - nobody");
  stop("a session outside Paseo", undefined, "WAITING: human - a shell");
  stop("no last message", A.l0.id, "", { last_assistant_message: undefined });
  out.push({ name: "stop: an event that is not JSON", hook: "stop", agent: A.l0.id, stdin: "not json" });
  out.push({ name: "stop: an event that is null", hook: "stop", agent: A.l0.id, stdin: "null" });

  const start = (name: string, agent: string | undefined) => out.push({ name: "session-start: " + name, hook: "session-start", agent, stdin: JSON.stringify({ hook_event_name: "SessionStart", source: "compact" }) });
  start("a lead that runs", A.l0.id);
  start("a lead of the second generation", A.l1.id);
  start("a lead with no metadata", A.l2.id);
  start("a lead of another project", A.lb.id);
  start("a reporter", A.rep.id);
  start("a lead of a mission with no ledger", A.bg.id);
  start("a lead that is closed", A.closed.id);
  start("a chat that is no lead", A.chat.id);
  start("a child of a lead", A.child.id);
  start("an agent with two records", TWIN);
  start("an agent Paseo does not know", "99999999-0000-4000-8000-000000000000");
  start("a session outside Paseo", undefined);

  const guard = (name: string, command: unknown) => out.push({ name: "guard: " + name, hook: "guard", stdin: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } }) });
  guard("a lead made with paseo run", 'paseo run --label role=lead --label project=alpha "lead it"');
  guard("a lead made with paseo agent update", "paseo agent update 1234567 --label role=lead");
  guard("more than one space, and a tab", "paseo   agent \t update x --label role=lead");
  guard("role=lead on another line than paseo run", "paseo run 'x' \\\n  --label role=lead");
  guard("paseo and run on two lines", "paseo \\\nrun --label role=lead");
  guard("paseo run with no lead label", 'paseo run --label role=worker "do it"');
  guard("role=lead with no paseo run", "echo role=lead; paseo ls");
  guard("a word that only starts with run", "paseo runner --label role=lead");
  guard("a word that only starts with update", "paseo agent updates --label role=lead");
  guard("run at the end of the command", "echo role=lead && paseo run");
  guard("run before a sign", "paseo run; echo role=lead");
  guard("a letter that is not ASCII after run", "paseo runé role=lead");
  guard("a wide space between paseo and run", "paseo　run --label role=lead");
  guard("the mission tool itself", "mission start alpha/x");
  guard("paseo agent archive", "paseo agent archive x # role=lead");
  guard("an empty command", "");
  guard("a command that is no text", 42);
  guard("a command that is a list", ["paseo run role=lead"]);
  out.push({ name: "guard: no command in the event", hook: "guard", stdin: JSON.stringify({ tool_input: {} }) });
  out.push({ name: "guard: an event that is not JSON", hook: "guard", stdin: "paseo run role=lead" });
  out.push({ name: "guard: an empty event", hook: "guard", stdin: "" });
  return out;
}
