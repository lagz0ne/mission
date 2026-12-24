/** The Q number is for display. Only ledger order counts, including past asks. */
export function questionNumber(lines: readonly Record<string, unknown>[], id: string): string {
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.kind !== "leg" || line.state !== "ask" || typeof line.leg !== "string" || !line.leg) continue;
    seen.add(line.leg);
    if (line.leg === id) return "Q" + seen.size;
  }
  return "";
}

export const QUESTION_RULES = `Before asking, summarize goal or prior decision, concrete change, proof, impact, why now, recommendation, tradeoff and what waits.
Use GenUI even for one question. Name each topic separately. Copy Q1, Q2, etc. and full project/slug.leg key from mission card project/slug leg.
Use topic-labeled buttons like Button("Export now", Send("key A")). Always allow free text. Initialize a distinct empty variable per question: $export = "", Input($export), Button("Send export answer", Send("key custom: " + $export)). Replace key with the full key. Never preselect consent. Without GenUI offer both in plain text. Never duplicate cards in prose.
Recheck the current ask and options before asking or acting. Blank, ambiguous or stale replies are never consent. Never execute them. Clarify first.`;

export interface Question { key: string; q: string }
export const heading = ({ key, q }: Question): string => `${q || "Draft"} · ${key}`;

// Older cards used slug.leg and predate Q numbers and free text.
export function answerErrors(lines: string[], cid: string, question?: Question): string[] {
  const answer = lines.find(l => l.startsWith("**Answer with:**")) ?? "";
  if (!question || (lines[0] === "### " + question.key && !answer.includes(question.key + " "))) {
    return lines.some(l => l.includes("**Answer with:**") && l.includes(cid + " A")) ? [] : ["Answer with must show: " + cid + " A"];
  }
  const errors: string[] = [];
  if (lines[0] !== "### " + heading(question)) errors.push("Expected heading: " + heading(question));
  for (const label of ["Context", "See", "Why now", "If no answer"]) {
    const prefix = "**" + label + ":**";
    if (!lines.some(l => l.startsWith(prefix) && l.slice(prefix.length).trim())) errors.push("Missing " + label);
  }
  const choices = lines.some(l => /^\|\s*\|.*\|\s*C:/.test(l)) ? ["A", "B", "C"] : ["A", "B"];
  for (const choice of choices) {
    const reply = question.key + " " + choice;
    if (!answer.includes("`" + reply + "`")) errors.push("Answer with must show: " + reply);
  }
  const custom = question.key + " custom: ";
  if (!answer.split("`").some((s, i) => i % 2 && s.startsWith(custom) && s.slice(custom.length).trim()))
    errors.push("Include a custom answer: " + question.key + " custom: your own answer");
  return errors;
}

export function decisionFrame(v: Question): string {
  return "### " + heading(v) + "\n" +
    "**Context:** <2-3 short sentences on the goal or previous decision, concrete change, proof and impact>\n" +
    "**See:** <one source: file:line, diff, design, screenshot or none>\n" +
    "**Decision:** <one open question, 30 words at most, ends with ?>\n" +
    "**Why now:** <why decide now, what waits and which legs it affects>\n" +
    "**If no answer:** <what the lead does meanwhile, and what stays blocked>\n" +
    "**Facts**\n" +
    "- F1 <fact> [<source>]\n" +
    "- F2 <fact> [<source>]\n" +
    "**Not known**\n" +
    "- <what nobody checked, and how to find out; or: none>\n" +
    "**Options**\n" +
    "| | A: <name> | B: <name> |\n" +
    "|---|---|---|\n" +
    "| Does | <what happens> | <what happens> |\n" +
    "| Gain | <...> | <...> |\n" +
    "| Cost | <...> | <...> |\n" +
    "| Risk | <...> | <...> |\n" +
    "| Undo | <...> | <...> |\n" +
    "**Lead's pick:** <option letter or none> - \"<the lead's reason, in its words>\"\n" +
    "**Reporter's view:** <option letter or no view>, confidence <low, medium or high> - <reason, with F numbers>\n" +
    "**Against this view:** <the strongest tradeoff against the recommendation>\n" +
    "**Answer with:** `" + v.key + " A`, `" + v.key + " B` or `" + v.key + " custom: your own answer`";
}
