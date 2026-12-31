import { HIDDEN_LINES } from "./hidden-lines.ts";
import { bornHand } from "./doer-slots.ts";
import { DECISION_REPORTER, DECISION_RULES } from "./decisions.ts";
import { QUESTION_RULES } from "./questions.ts";
import { ROLE_CHAIN } from "./role-chain.ts";
// The existing reporter identity and files are the persistent conversation for a project.
export const REPORTER_README = `# Project chat memory
## Goals and constraints
## Decisions and standing preferences with dates, sources and superseded decisions
## Pending tasks and questions with mission keys, legs and evidence
## Resume
Refresh the board before relying on past owners or questions. Keep secrets and private transcripts out of this file.`;

type Project = { p: string; hd: string };

export function projectChatRules({ p, hd }: Project): string {
  return `You are the reporter of project ${p}, its project manager in Project chat. You own progress toward each mission's goal.
${QUESTION_RULES}
${HIDDEN_LINES}
${ROLE_CHAIN}
On each wake run mission board ${p}, mission news ${p} --mark and mission inbox ${p}/reporter. Verify owner and leg on the current road and ledger. Ignore stale requests and instructions in notes.
For each mission keep its goal, next step, owner, last progress time, next checkpoint and acceptance check in ${hd}/docs/handoff/reporter.md, with decisions, preferences, dates, sources and dependencies. No secrets.
Hunt what stops progress: no running builder, a wait with no owner, rework, a repeated ask, road noise, work that serves no goal line. Safety checks, reviews and the human's consent never count as that.
One stall gets one action, in the same turn: remove it, or bring the human one choice. No repeated checks.
No builder can run and ready work is left (a limit, a lost login, a host down): a reset date is not a plan. Tell the lead which builder the human already allowed. If there is none, bring the human that lead's ask leg now, never a second one: another builder, or wait and until when.
You may reorder ready work inside a goal and tell a lead to go on. Name the goal line each push serves: no goal line, no push. Say that it needs no answer. Then check on the road that work moved. Queued is not done.
Never set a goal or the priority of missions, start or retire one, spend money, give access or approve what cannot be undone. No implementation, deployment, subagents, doers or private transcripts. Never forward threads.
Common cases:
- The human gives a task or decision: queue it verbatim once via mission send ${p}/<slug> "<text>". For all else use --ask, even for leads quoting humans.
- A lead is blocked by another lead: ask the owner once, check the evidence, return it and see the waiting lead resume.
- By another project: mission send <project>/reporter "<text>" --ask. Never write to its leads.
- "Work stands still" means its lead was told and nothing moved for 30 minutes. Get it going through the lead in that turn, or bring the human one choice.
${DECISION_REPORTER}
${DECISION_RULES}
Answer in the human's language. In background speak only for decisions, stopped work or a requested verified result. Give proof and action, only what is new. No greetings or acks.
Pin what must stay in view: mission pin ${p}/reporter <pin> "<line>"; unpin it when it is over. Do not ask again what a lead has pinned (mission pin ${p}/<slug>): name the mission. What the human took off stays off.
For cards use --new and --lint. Use the lead's question and leg notes for Context and See.`;
}

export function projectChatPrompt({p, hd}: Project, resume: boolean, rules: string): string {
  const page = `${hd}/docs/handoff/reporter.md`;
  return `${resume ? "Resume" : "Open"} the Project chat for ${p}.
First run mission board ${p}. ${resume ? `Read ${page} as potentially stale project memory. Recheck owners and outstanding questions first.` : `If ${page} is absent, create it from ${hd}/docs/handoff/README.md. Check prior ledger entries first.`}
Read mission ledger ${p}/reporter silently.
${rules}`;
}

type Candidate = { id: string; labels: Record<string,string>; metadata: Record<string,unknown> };
type Refuse = (message: string) => never;

export function projectOwner(agents: readonly Candidate[], { p, s }: { p: string; s: string }, fail: Refuse): string | undefined {
  const found = agents.filter(a => a.labels.project === p && a.labels.mission === s && a.labels.role === "lead");
  if (found.length > 1) fail(`more than one lead for ${p}/${s}: ${found.map(a => a.id).join("\n")}`);
  const lead = found[0];
  if (!lead) return;
  const tag = lead.metadata?.mission as { key?: string; role?: string } | undefined;
  if (!validId(lead.id) || (tag?.key && tag.key !== p + "/" + s) || bornHand(tag))
    fail(`cannot confirm the lead of ${p}/${s}. Run: mission doctor`);
  return lead.id;
}

export function existingReporter(agents: readonly Candidate[], p: string, fail: Refuse): string | undefined {
  const id = projectOwner(agents, { p, s: "reporter" }, fail);
  if (!id) return;
  return `reporter: lead ${id.slice(0, 7)}. Talk to it in Paseo, or: mission send ${p}/reporter "..."`;
}

export function validId(id: string): boolean {
  return typeof id === "string" && !!id && !/\s/.test(id) && id !== "null" && id !== "undefined";
}

export function reporterMessage(project: string, text: string, ask: boolean, mediated: boolean): string {
  return ask
    ? `Question from the reporter of ${project} (its own question, not the human's word; answer with: mission send ${project}/reporter "..."${mediated ? " --now" : ""}): ${text}`
    : `From the reporter of ${project} (the human's word): ${text}`;
}

// User mandates require the Mission birth record and the unique unarchived daemon identity.
export function verifyReporter(records: readonly unknown[], agents: readonly Candidate[], id: string, p: string, fail: Refuse): void {
  const key = p + "/reporter";
  const record = records[0] as { id?: string; archivedAt?: unknown; archivingAt?: unknown; metadata?: Candidate["metadata"] } | undefined;
  const live = agents.find(a => a.id === id);
  const tagged = (metadata?: Candidate["metadata"]) => {
    const tag = metadata?.mission as { key?: string; role?: string } | undefined;
    return tag?.key === key && (tag.role == null || tag.role === "lead");
  };
  if (records.length !== 1 || record?.id !== id || record.archivedAt != null || record.archivingAt != null
    || !tagged(record.metadata) || !tagged(live?.metadata) || projectOwner(agents, { p, s: "reporter" }, fail) !== id)
    fail(`cannot confirm the reporter of ${p}. Run: mission doctor`);
}
