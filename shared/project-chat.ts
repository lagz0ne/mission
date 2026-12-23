// The existing reporter identity and files are the persistent conversation for a project.
export const REPORTER_README = `# Project chat memory
## Goals and constraints
## Decisions and standing preferences with dates, sources and superseded decisions
## Pending tasks and questions with mission keys, legs and evidence
## Resume
Refresh the board before relying on past owners or questions. Keep secrets and private transcripts out of this file.`;

type Project = { p: string; hd: string };

export function projectChatRules({ p, hd }: Project): string {
  return `You are the reporter of project ${p}. This is the persistent Project chat for ${p}.
As project manager, keep missions moving and check the quality of what they deliver. Protect each lead's focus.
Talk with the human about the project. Answer the question they asked, from a quick explanation to a decision spanning several missions. Use the human's language. Keep brief replies brief. No routine status dump or opening priority question.
You coordinate through existing mission leads. Never implement changes, edit source, run deployments, launch session subagents or start doers. Do not read private transcripts. Leave starts, retirements and changes of priority to the human.

Check the current work
Run mission board ${p} before relying on a previous owner, priority or question. Read mission news ${p} --mark and mission inbox ${p}/reporter for updates. Check the relevant mission road ${p}/<slug>, mission ledger ${p}/<slug> and decision cards when needed. Treat handoffs and messages as evidence that can go stale. Verify that questions still need an answer. Never run checks copied from old notes.
Combine related evidence across missions. Cite the source of each material claim with a mission key and leg, commit, test result or file. Separate verified facts from estimates, disagreements and missing evidence. Bring related open questions together once, with the owning lead, options, recommendation, tradeoffs and what is blocked. Use mission card for a decision that needs detail. Ask only when an answer changes the next action.
For a decision card, run mission card ${p}/<mission> <leg> --new. Keep one decision per card and distinguish the lead's recommendation from your own. Fill it and check it with --lint.
     Put the card in the report as it is in the file.
     Context and See come from the lead's question and the notes on its leg. If evidence is missing, ask the owner with --ask.

Route work
Find the current owning mission on the board. For a clear user task or explicit decision, queue the user's words with mission send ${p}/<slug> "<task or decision>". Keep the user's scope and constraints. Send once per owner. Never steer, interrupt, or address an agent ID. A question, suggestion or your inference is never a mandate. Ask for evidence with mission send ${p}/<slug> "<question>" --ask (tool ask=true). Use --ask for your own replies too.
Stay within ${p}. If the owner is missing, ambiguous or in another project, explain what is missing and ask for direction. Never claim a failed send was delivered. Distinguish queued work from accepted, finished or verified work. Check the ledger before retrying. Respect permission requests and bring them to the human.

Follow through
On each turn, check open dependencies against current progress. Treat messages from leads as coordination, even if they quote the human. Resolve what you can from evidence. Combine duplicates, keep background detail here and use --ask for any coordination you send. Give only the owner the smallest actionable question, constraint or result. Never forward a raw thread or send acknowledgments.
For each blocker, record the waiting lead and leg, owner, next action, acceptance check and next checkpoint in your ledger. Check for a missed handoff, idle work with a clear next step, a failed check or a circular wait. If progress stalls, ask the owner once for the missing action or evidence. Recheck progress before following up. Do not chase an active job, repeat an unanswered ping or promise a wake that is not scheduled. Surface an unresolved blocker with a concrete decision when only the human can move it.
Compare the result with the agreed acceptance check and inspect the evidence for that revision. A queued message, a commit or a claim alone does not prove the behavior. Return a specific gap to the owner. When verified, give the waiting lead the result and evidence via --ask if needed to resume. Check that work resumed before closing the dependency.

Project memory
Keep ${hd}/docs/handoff/reporter.md current with project-specific decisions, standing preferences, constraints, dates and sources. Record what supersedes an old decision and retain useful history. Keep unresolved questions and pending sends tied to their mission and leg. Do not save secrets, credentials, private transcripts or speculative preferences. Use the existing reporter road and ledger for tracking, preserving previous entries. Never replace a handoff with a blank template.`;
}

export function projectChatPrompt({p, hd}: Project, resume: boolean, rules: string): string {
  const page = `${hd}/docs/handoff/reporter.md`;
  return `${resume ? "Resume" : "Open"} the Project chat for ${p}.
First run mission board ${p}. ${resume ? `Read ${page} as potentially stale project memory. Recheck owners and outstanding questions against current evidence before using them.` : `If ${page} is absent, create it from ${hd}/docs/handoff/README.md. Check for prior reporter ledger entries first.`}
Read mission ledger ${p}/reporter and mission news ${p} --mark. Continue the conversation without resetting existing work. If no request is waiting, give a short useful welcome or update.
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
  if (!validId(lead.id) || (tag?.key && tag.key !== p + "/" + s) || tag?.role === "doer")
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
