import { table, SEND } from "../server/core/table.ts";
import { projectChatPrompt, projectChatRules, REPORTER_README } from "../shared/project-chat.ts";
// The changes of output the human said yes to (docs/handoff/road-loop.md, "Decisions"), applied to what the bash CLI
// printed when its golden files were recorded. The golden files stay as bash wrote them.
import { decisionFrame } from "../shared/questions.ts";
import { barOf, someOf } from "../shared/road-short.ts";
import { DONE_HINT, AGENT_USAGE, FENCE } from "../src/mission/texts.ts";
import { rulesLead } from "../server/core/texts.ts";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Gold } from "./golden-run.ts";
import { agents, fixtures, readGold, ROOT } from "./world.ts";

/** The Bash list recorded only handoffs. The extra unarchived leads in the test world
 *  have no handoff. Keep the original rows and the unreadable-daemon case unchanged. */
export function listed(name: string, argv: readonly string[], output: string): string {
  if (name === "send" && argv[0] === "send" && argv[2] === "from another lead")
    return table(SEND, { agentId: agents(fixtures()).rep.id, status: "sent", message: "Coordination queued for alpha/reporter about alpha/levuh-r" }) + "\n";
  if (argv[0] === "status" && argv.length === 1) return output.replace(/^\S+ +reporter +.*\n/gm, "");
  if (argv[0] !== "list" || name === "Paseo cannot be read") return output;
  const extra = [
    name === "new" ? "beta    vogo-nohu                    a000000,aaaaaaa" : "beta    vogo-nohu                    aaaaaaa",
    "gamma   bgm                          bbbbbbb",
  ];
  if (name === "new") extra.push("alpha   gone                         a000000", "gamma   idea                         a000000");
  if (name === "a name with signs of two bytes") extra.push("alpha   été                        2222222");
  if (name === "doctor of a mess") extra.push("zeta    far                          ccccccc");
  return [...output.trimEnd().split("\n"), ...extra].sort((a, b) => a.localeCompare(b, "en")).join("\n") + "\n";
}

/** The usage line of the bash CLI; the binary adds the commands of road-loop (note). */
const BASH_USAGE = "usage: mission start|new|send|status|list|retire|ledger <project>/<slug> | mission open|log|close <project>/<slug> <stream> \"<text>\" [--check \"<cmd>\"] [--leg <leg>] | mission leg <project>/<slug> <leg> done|now|next|ask|cut \"<what>\" [--after <leg>] | mission road <project>/<slug> [--all] | mission guard | mission reporter <project> | mission board [<project>] | mission news <project> [--since <iso>] [--mark] | mission card <project>/<mission> <leg> [--new|--lint] | mission rules <project>/<slug> | mission claim|free <project>/<slug> <file or folder>... | mission who [<file or folder>... | @paseo-<id>]";

/** `leg <leg> done` adds one hint line when the leg has no note (Done when 2 of road-loop). The bash CLI has no notes, so
 *  every leg it set done had none. */
const hinted = (s: string, argv: readonly string[]): string => {
  const m = argv[0] === "leg" && argv[3] === "done" ? /^road (\S+): (\S+) done\n$/.exec(s) : null;
  return m ? s + DONE_HINT.replace(/KEY|LEG/g, (w) => (w === "KEY" ? m[1] ?? "" : m[2] ?? "")) : s;
};

/** The rules name no visual tool (the human's yes 12-04): a reporter's card line about a ui block becomes one about a
 *  visual tool. The plugin core (server/core) keeps its reporter rules. */
const BASH_CARD = "  A ui block with answer buttons can follow the full card. It does not replace the card.\n";
export const visual = (s: string): string => s.replaceAll(BASH_CARD, "");

/** The board of a reporter goes in a three-backtick fence (the human's word 12-04). */
const fenced = (s: string): string => s
  .replace(/(  1 Board      the output of mission board \S+), in a code block\.\n/g, (_, head: string) => head + ", in a code block" + FENCE + ".\n");

/** The golden missions all use the project checkout. New streams remember that
 *  exact folder so a close and a verify have the same starting directory. */
export function withCheckFolders(gold: Gold): Gold {
  return { ...gold, wrote: Object.fromEntries(Object.entries(gold.wrote).map(([file, body]) => {
    if (!file.endsWith(".jsonl")) return [file, body];
    const dir = join(ROOT, "proj", file.split("/")[0] ?? "");
    return [file, body.replace(/^(\+?)(\{.*"kind":"open".*\})$/gm, (_, prefix, row) =>
      prefix + JSON.stringify({ ...JSON.parse(row), checkDir: dir }))];
  })) };
}

/** A retire writes the ledger only after its leads are archived (the human's yes 12-08, road-loop lifecycle; in the plugin's core too since
 *  the "retired" line wakes the project's chat, 12-27): where the bash CLI's pause or archive failed, it had already written its retired
 *  line. In both cores. */
export const unwritten = (name: string, gold: Gold): Gold => {
  const wrote = Object.fromEntries(Object.entries(gold.wrote).filter(([f]) => !(UNWRITTEN[name] ?? []).includes(f)));
  // The reporter case starts alpha again after retiring it, in both cores.
  if (name === "reporter") wrote["alpha/reporter.jsonl"] += JSON.stringify({
    t: "2026-12-01T04:00:00Z", by: "human", stream: "-", kind: "step", text: "restarted: mission start",
  }) + "\n";
  return withCheckFolders({ ...gold, wrote });
};
const UNWRITTEN: Record<string, string[]> = { "Paseo fails an archive": ["alpha/muke-zamur.jsonl", "beta/juted.jsonl"], "Paseo fails metadata, a workspace and a schedule": ["alpha/muke-zamur.jsonl"] };
/** The lifecycle fixes (the human's yes 12-08, road-loop lifecycle), applied to a whole golden case:
 *  - a new lead takes the gen after the highest any lead of its mission had (the bash CLI wrote 1): after a closed lead
 *    (new beta/vogo-nohu) and after a retire (reporter alpha) that is gen 2, in the calls to Paseo and in mission status. */
const GEN2: Record<string, string> = { new: "beta/vogo-nohu", reporter: "alpha/reporter" };
/** That gen alone, in the calls to Paseo and in mission status: also for the tools start, new and reporter, which run on the app. */
export const gen2 = (name: string, gold: Gold): Gold => {
  const key = GEN2[name];
  if (!key) return gold;
  const [p = "", s = ""] = key.split("/");
  // biome-ignore lint/suspicious/noExplicitAny: recorded JSON
  const paseo = gold.paseo.map((c: any) => c.op === "run" && c.labels?.project === p && c.labels?.mission === s ? { ...c, labels: { ...c.labels, gen: "2" } }
    : c.op === "agent-meta" && c.metadata?.mission?.key === key ? { ...c, metadata: { ...c.metadata, mission: { ...c.metadata.mission, gen: "2" } } } : c);
  const row = new RegExp(`^(${p} +${s} +\\S+ +\\S+ +)1 `, "m");
  const steps = gold.steps.map((st) => (st.argv[0] === "status" ? { ...st, stdout: st.stdout.replace(row, "$12 ") } : st));
  return { ...gold, paseo, steps };
};
/** A verify result runs the check as written (asWritten, below): the bash CLI wrote the doubled command as "ran". */
const asRun = (v: string): string => {
  const checks = new Map<string, string>();
  return v.split("\n").map((l) => {
    let o: unknown = null;
    try { o = JSON.parse(l); } catch { return l; }
    if (o === null || typeof o !== "object" || Array.isArray(o)) return l;
    const r = Object.fromEntries(Object.entries(o));
    if (r.kind === "open" && typeof r.check === "string") checks.set(String(r.stream), r.check);
    const c = checks.get(String(r.stream));
    if (r.kind !== "result" || r.when !== "verify" || c === undefined || r.ran === c) return l;
    const doubled = c.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
    return r.ran === doubled ? JSON.stringify({ ...r, ran: c }) : l;
  }).join("\n");
};
/** Cases the human said yes to changing as a whole: their golden file is the binary's own run (checkCase record), not
 *  bash's. A retire ran on past a lead with no agent record here, where the bash CLI ended with a silent exit 1 (the
 *  human's yes 12-16, make-mission-works-cross-hosts ask-retire-skip): every step after it sees the retire. */
const REBASED: Record<string, string> = { "retire with claims and work": "golden-new/retire_with_claims_and_work.json" };
/** A lead of this machine says whose message it is (mission-mediator, design 7; the human's yes 12-17): the bash CLI
 *  sent the text alone. Its mission is the labels of its agent record (role lead), as cmdSend reads them; the reporter's
 *  forms stay. */
// biome-ignore lint/suspicious/noExplicitAny: recorded JSON
export const managerSends = (calls: Gold["paseo"]): Gold["paseo"] => {
  const { l0, l1, rep } = agents(fixtures());
  return calls.map(c => c.op === "send" && c.from === l1.id && c.to === l0.id
    ? { ...c, to: rep.id, text: "Coordination from the lead of alpha/muke-zamur for alpha/levuh-r (plain, no human mandate).\n" + c.text }
    : c);
};
export const markSends = (paseo: any[]): any[] => {
  const leads = new Map(agents(fixtures()).all.map((a): [string, Record<string, string>] => [a.id, a.labels]).filter(([, l]) => l.role === "lead" && l.project && l.mission && l.mission !== "reporter").map(([id, l]) => [id, `${l.project}/${l.mission}`]));
  return managerSends(paseo).map((c) => (c.op === "send" && leads.has(c.from) && !c.text.startsWith("Coordination ") ? { ...c, text: `(from the lead of ${leads.get(c.from)}) ${c.text}` } : c));
};
export const lifecycleFix = (name: string, gold: Gold): Gold => {
  const rebased = REBASED[name];
  if (rebased) return readGold(join(import.meta.dir, rebased)) as Gold;
  // a check "echo smoke; ..." is a proxy now (smokeWord, below): so are the ledger lines that keep its proof kind
  const proxied = (v: string): string => v.split("\n").map((l) => (/"(check|ran)":"echo (smoke|e2e)[; ]/.test(l) ? l.replace('"proof":"behavior"', '"proof":"proxy"') : l)).join("\n");
  const wrote = Object.fromEntries(Object.entries(gold.wrote).map(([f, v]) => [f, typeof v === "string" ? (f.endsWith(".jsonl") ? asRun(proxied(v)) : proxied(v)) : v]));
  return gen2(name, { ...gold, wrote, paseo: markSends(gold.paseo) });
};

/** A claim for a mission with no live lead is refused (the human's yes 12-25, docs/handoff/road-loop.md "Claims and locks"). The bash
 *  CLI took it, so the lines it printed later about that claim go too. In both cores. */
export const refusedClaim = (name: string, gold: Gold): Gold => {
  if (name !== "claim free who") return gold;
  const key = "alpha/nolead";
  return {
    ...gold,
    steps: gold.steps.map((st) => (st.argv[0] === "claim" && st.argv[1] === key
      ? { ...st, stdout: "", stderr: `mission: ${key} has no live lead, so a claim would hold nothing. Start it first: mission start ${key}\n`, code: 1 }
      : { ...st, stdout: st.stdout.split("\n").filter((l) => !l.includes(key)).join("\n") })),
    wrote: Object.fromEntries(Object.entries(gold.wrote).filter(([f]) => f !== `${key}.jsonl`)),
  };
};

/** What the binary prints where the bash CLI printed `s` (on stdout, for the step `argv`). */
// smoke and e2e count as behavior only as the command that runs (Fable 12-08); the bash CLI took the bare word, so
// its "echo smoke; exit 1" was behavior, and is a proxy now
// (the stream b.1 of gamma/fresh, "write a road and streams": each line about it, and the count of proof kinds)
const smokeWord = (s: string, argv: readonly string[]): string => {
  const c = argv[argv.indexOf("--check") + 1] ?? "", a = argv.join(" ");
  if (argv.includes("--check") && /^echo (smoke|e2e)[;\s]/.test(c)) return s.replaceAll("[behavior]", "[proxy]").replace("(check: behavior,", "(check: proxy,");
  if (!a.includes("gamma/fresh") && !(argv[0] === "news" && argv[1] === "gamma")) return s;
  return s.split("\n").map((l) => (/\bb\.1\b|echo smoke/.test(l) ? l.replace(/\bbehavior\b/, "proxy") : l))
    .join("\n").replace("proof: 1 behavior, 3 proxy, 1 todo", "proof: 4 proxy, 1 todo")
    .replace(/ · 1 proven by a run( · |$)/m, " · 0 proven by a run$1").replace(/^  ✔  b( +)second leg/m, (_, sp: string) => `  ✔? b${sp}second leg`);
};
// leg six (the human's yes 12-08): the question rule names the legs an answer moves (--waits), and the end line the asks
// that block the now or next leg
const OLD_Q = "A question to the human: put it on the road (leg state ask) with your pick, one reason, and what each option costs. The reporter makes a decision card from it.\n";
const OLD_W = "  WAITING: human while any leg on your road is ask, even while jobs run. A leg that does not wait on the human now: set it to next.\n";
// recall (the human's word 12-09): a question to the human opens with what to recall it by and shows the one thing that
// makes it plain; the card frame has room for both
const RECALL = (key: string): string => `  The human has been away and reads it cold. Start the question in your report with two or three short sentences they can recall it by: what you were doing, what you found, why it is theirs to decide. Show the one thing that makes it plain: the code (file:line, a diff), the design, a screenshot, a diagram. Note where it is on the ask leg: mission note ${key} <ask leg> "evidence: <path>".\n`;
const FRAME_DECISION = "**Decision:** <one question that A or B answers, 30 words at most, ends with ?>\n";
const FRAME_CONTEXT = "**Context:** <2-3 short sentences the human can recall it by: what the lead was doing, what it found>\n**See:** <where to look, not the thing itself: file:line, a diff, a design, a screenshot; or: none>\n";
const PUT = "     Put the card in the report as it is in the file.\n";
const REPORTER_CONTEXT = "     Context and See come from the lead's question and the notes on its leg (mission card shows them). None there: write See: none, and ask the lead (--ask).\n";
const recalled = (s: string): string => s
  .replace(/(  The legs its answer moves wait on it: mission leg (\S+) <leg> next [^\n]*ask it again in full\.\n)(?!  The human has been away)/g, (_, line: string, key: string) => line + RECALL(key))
  .replace(new RegExp(FRAME_DECISION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\*\\*Context:)", "g"), () => FRAME_DECISION + FRAME_CONTEXT)
  .split(PUT + REPORTER_CONTEXT).join(PUT).split(PUT).join(PUT + REPORTER_CONTEXT);
/** The lead rules and first message of mediator-2 (the human's yes 12-21 08:55, docs/research/mediator-2/prompt-next.md):
 *  a new text as a whole. The old rules of a lead become the rules of now for the same mission, worktree and mail
 *  window, as both cores print them (test/session.test.ts holds them to the agreed text); the old first message of new
 *  becomes the new one. The rules of a reporter stay. */
const OLD_RULES = /These are your lead rules\. [\s\S]*?\nKeep docs\/handoff\/[^\n]*?\.md current: mission start reads it when the human starts this mission again\./g;
const OLD_FIRST = /Write the mission page and get the human's yes\. Then create docs\/handoff\/([^\n]+?)\.md from docs\/handoff\/README\.md and keep it current\.\n/g;
const OLD_LONG = "This is a long run: it goes on round after round, with no end. Its page has \"Each round\" in place of \"Done when\": where the work comes from, what one round does, how a round reports. Put each round on the road as a leg, with its legs under it (--under).\n";
function chatDelta(s: string): string {
  if (s.startsWith("# Reporter start notes (at most 40 lines")) return REPORTER_README + "\n";
  const old = /You are the reporter of project (\S+): one lead above[\s\S]*?Keep (\S+)\/docs\/handoff\/reporter\.md current: mission reporter \S+ reads it when the human starts it again\./;
  const match = old.exec(s);
  if (!match) return s;
  const m = { p: match[1]!, hd: match[2]! }, rules = projectChatRules(m);
  const resume = s.startsWith("reporter: lead this mission.");
  return resume || s.startsWith("reporter of ") ? projectChatPrompt(m, resume, rules) : s.replace(old, () => rules);
}

export const mediated = (s: string): string => chatDelta(s)
  .replace(OLD_RULES, (old) => {
    const [, p = "", sl = ""] = /The human runs: mission retire ([^/\s]+)\/(\S+?)\.\n/.exec(old) ?? [];
    const wt = /this mission works in its own worktree: (\S+) on branch (\S*)\./.exec(old), mail = /\(one a window, (\d+) min\)/.exec(old)?.[1];
    const dir = join(ROOT, "proj", p);
    return rulesLead({ p, s: sl, dir, hd: dir, id: "", ...(wt ? { wt: wt[1], br: wt[2] } : {}), ...(mail ? { mail: Number(mail) } : {}) });
  })
  .replaceAll("Open streams in the ledger now (each one is yours until you close it or log it):", "Open streams in the ledger now (check ownership and return build work to its registered Mission doer):")
  .split(OLD_LONG).join("Long run. Repeat until stopped.\n")
  .replace(OLD_FIRST, (_, slug: string) => `Write the mission page at the top of docs/handoff/${slug}.md. Use docs/handoff/README.md for the rest.\nGet the human's yes before anyone builds.\n`);
// First asks in the recorded worlds, including questions closed before the recorded command.
const numbers: Record<string, number> = {
  "alpha/levuh-r.z5": 1, "alpha/levuh-r.z9": 2, "alpha/temuro-gozako.lodu": 6, "alpha/temuro-gozako.civow-ratotes": 7,
  "alpha/voca-buhep.ask-f712": 3, "alpha/voca-buhep.dafoc-kasaci": 4, "alpha/voca-buhep.poterow-jag": 5, "beta/juted.f9": 3,
  "gamma/fresh.c": 1,
};
export const questioned = (s: string, argv: readonly string[] = []): string => {
  const frame = /^### (\S+)\n\*\*Decision:\*\* <one question/.exec(s);
  if (frame?.[1]) return decisionFrame({ key: frame[1], q: "" }) + "\n";
  const facts = s.replace("2:**Decision:** <one question that A or B answers, 30 words ", "2:**Context:** <2-3 short sentences on the goal or previous ").replace(/^card (\S+) (\S+) · ledger facts · .* UTC\n/, (line, mission, leg) => {
    const key = mission + "." + leg;
    return numbers[key] ? line + "Q" + numbers[key] + " · " + key + "\n" : line;
  });
  return paired(mediated(recalled(sixed(roled(facts)))), argv);
};
/** "board of a day" step 4: the human writes the line the untagged lead l2 wrote for the bash CLI (roles-build.2: a lead
 *  that mission start did not tag reads only; test/paseo-cases.ts). */
const roled = (s: string): string => s.replace('{"t":"2026-12-01T04:04:00Z","by":"paseo-5555555","stream":"ask-', '{"t":"2026-12-01T04:04:00Z","by":"human","stream":"ask-')
  .replace(/^(- ask-[a-z-]+ \(since 12-01T04:04, last 12-01T04:04 by )paseo-5555555(\): the lead read the answer)/m, "$1human$2");
const sixed = (s: string): string => {
  if (!s.includes(OLD_Q) && !s.includes(OLD_W)) return s;
  const key = /mission retire (\S+?)\.\n/.exec(s)?.[1] ?? "KEY";
  return s.split(OLD_Q).join("A question to the human: put it on the road (leg state ask) with your pick, one reason, what each answer does to which legs with its cost, and by when (what you do until then). The reporter makes a decision card from it.\n"
    + `  The legs its answer moves wait on it: mission leg ${key} <leg> next "<what>" --waits <ask leg>; the road shows them under the ask. When such a leg starts (mission leg ... now), it prints the question: ask it again in full.\n`)
    .split(OLD_W).join("  WAITING: human while any leg on your road is ask, even while jobs run. Name in it the asks that block your now or next leg; the road shows the rest. A leg that does not wait on the human now: set it to next.\n");
};
/** The age of an ask on the road (" · asked 3d ago"): the bash CLI had none, so it is left out of what the new code said
 *  when the golden has none; test/six.test.ts checks the age itself, and the two roads against each other. */
export const noAge = (s: string): string => s.replace(/ · asked \d+[mhd] ago/g, "");
/** An end line names the pin of a question, not the question (the human, 12-25, pins).
 *  The Stop block asks for the road alone, not the report again (leg six, the human's yes 12-08). */
export const stopDelta = (s: string): string => s.replaceAll("<question, your pick>", "<the pin of the question, or its ask leg when no pin stands, your pick>").replace("\nYour mission rules", "\nOnly a registered Mission doer builds, validates and fixes. If dispatch fails, record the blocker and ask for access. Never take over or use session subagents.\n\nYour mission rules").replace(/Then send the report again: the output of (mission (?:road|board) [^ ]+) first, in a code block, then the news, then the end line\./g,
  (all, cmd: string, at: number, whole: string) => (/has no road|has no board|no road yet/.test(whole.slice(0, at))
    ? `Then send only the output of ${cmd}, in a code block, and the end line. Do not send the report again: the human has read the news.`
    : "Then send only the end line. Do not send the report again: the human has read the news."));
/** verify runs every check as written (the human, 12-15): the bash CLI doubled a backslash there, so its result was of
 *  another command and the open streams' list showed no last run for a check with one. The golden world has one such
 *  check (evidence and odd checks, stream bs); its verify result is now of the check itself, so the lists after the first
 *  verify (step 8 of 13: the list is printed before its checks run) show it. */
const asWritten = (s: string): string => !/^- slow \(|^closed \(last 10\):/m.test(s) ? s : s.split("    check [proxy]: test -f 'a\\.b'\n").join("    check [proxy]: test -f 'a\\.b' · last run: fail 12-01T04:00\n");
/** The pair is first class (the human, 12-21 14:40; docs/handoff/mediator-2.md, Done when): status and board have a
 *  DOER column after the lead's and the doer's half of CTX (lead/doer). The golden world has no doer: "-" in each. */
const padBytes = (x: string, n: number): string => x + " ".repeat(Math.max(0, n - Buffer.byteLength(x)));
const padChars = (x: string, n: number): string => x + " ".repeat(Math.max(0, n - [...x].length));
const STATUS_W = [7, 24, 8, 8, 20, 4, 10, 6];
const statusRow = (v: string[]): string => v.map((x, i) => (i < STATUS_W.length ? padBytes(x, STATUS_W[i] ?? 0) : x)).join(" ");
export const paired = (s: string, argv: readonly string[] = []): string => shortened(tabled(s), argv);
const tabled = (s: string): string => {
  // a table starts at its header (in status and board, and in what a hook or a step prints with one) and ends at a blank line
  let table: "" | "status" | "board" = "";
  return s.split("\n").map((l) => {
    if (l === "") { table = ""; return l; }
    if (/^PROJECT +MISSION +LEAD +STATUS +GEN +CTX +AGE-H +ROAD$/.test(l)) { table = "status"; return statusRow(["PROJECT", "MISSION", "LEAD", "STATUS", "DOER", "GEN", "CTX", "AGE-H", "ROAD"]); }
    if (/^  MISSION +LEAD +GEN CTX +ROAD/.test(l)) { table = "board"; return `  ${padChars("MISSION", 24)} ${padChars("LEAD", 7)} ${padChars("DOER", 15)} GEN ${padChars("CTX", 12)} ${padChars("ROAD", 30)} ${padChars("PROVEN", 6)} LAST LINE`; }
    if (table === "status") {
      // a status or a gen can be empty (a record with no labels): the first that is there is the status
      const r = /^(\S+) +(\S+) +(\S+) +(\S*) +(\S*) +(\d+k) +(\d*) +(.*)$/.exec(l);
      return r ? statusRow([r[1] ?? "", r[2] ?? "", r[3] ?? "", r[4] ?? "", "-", r[5] ?? "", `${r[6] ?? ""}/-`, r[7] ?? "", r[8] ?? ""]) : l;
    }
    if (table === "board") {
      // a gen can be longer than its 3 (a record with odd labels) or empty
      const r = /^  (.{24}) (\S{7}) (\S*) +(\d+k!?) +(.*)$/u.exec(l);
      return r ? `  ${r[1]} ${r[2]} ${padChars("-", 15)} ${padChars(r[3] ?? "", 3)} ${padChars(`${r[4] ?? ""}/-`, 12)} ${r[5]}` : l;
    }
    return l;
  }).join("\n");
};
/** mission road is short, and --all prints it whole (the human, 12-25: "make it short"; docs/handoff/mediator-2.md). The bash CLI folded only old
 *  done legs, so its text does not say all that the short one needs (the time of a leg): golden-new/short-road.json has the short text of
 *  each road that the cases print (scripts/golden-record-short.ts, read by hand). A whole road (--all, a prompt that hands a mission over) changes only in
 *  its second line: the bar has 40 signs at most, and the names of what is now or waits stop at 5. */
export const ROAD_BLOCK = /^.* · road · \d\d-\d\d \d\d:\d\d UTC\n[\s\S]*?^ {2}◎ .*$(?:\n {2}✔ = a run passed.*)?(?:\n\nopen, on no leg: .*)?/gm;
export const SHORT_ROADS = join(import.meta.dir, "golden-new", "short-road.json");
let shorts: Map<string, string> | null = null;
export const isShort = (s: string, argv: readonly string[]): boolean => (argv[0] === "road" ? !argv.includes("--all") : s.startsWith("Your context was just compacted"));
const shortened = (s: string, argv: readonly string[]): string => {
  shorts ??= new Map((existsSync(SHORT_ROADS) ? readGold(SHORT_ROADS) : []).map((x: { bash: string; short: string }) => [x.bash, x.short]));
  const short = isShort(s, argv);
  return s.replace(ROAD_BLOCK, (block) => (short ? shorts?.get(block) ?? block : block.replace(/^([█░]+)(  .*legs done.*)$/m, (_, bar: string, said: string) =>
    barOf([...bar].filter((x) => x === "█").length, [...bar].length) + said.replace(/( · (?:now|waits on you): )([^·]+?)(?= · |$)/g, (_all, head: string, names: string) => head + someOf(names.split(", "))))));
};
export const delta = (s: string, argv: readonly string[] = []): string => asWritten(questioned(smokeWord(hinted(fenced(visual(s.split(BASH_USAGE).join(AGENT_USAGE))), argv), argv), argv));
