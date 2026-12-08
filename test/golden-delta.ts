// The changes of output the human said yes to (docs/handoff/road-loop.md, "Decisions"), applied to what the bash CLI
// printed when its golden files were recorded. The golden files stay as bash wrote them.
import { DONE_HINT, RULES_NOTES, USAGE, FENCE, VISUAL_CARD, VISUAL_REPORT } from "../src/mission/texts.ts";
import type { Gold } from "./golden-run.ts";

/** The usage line of the bash CLI; the binary adds the commands of road-loop (note). */
const BASH_USAGE = "usage: mission start|new|send|status|list|retire|ledger <project>/<slug> | mission open|log|close <project>/<slug> <stream> \"<text>\" [--check \"<cmd>\"] [--leg <leg>] | mission leg <project>/<slug> <leg> done|now|next|ask|cut \"<what>\" [--after <leg>] | mission road <project>/<slug> [--all] | mission guard | mission reporter <project> | mission board [<project>] | mission news <project> [--since <iso>] [--mark] | mission card <project>/<mission> <leg> [--new|--lint] | mission rules <project>/<slug> | mission claim|free <project>/<slug> <file or folder>... | mission who [<file or folder>... | @paseo-<id>]";

/** `leg <leg> done` adds one hint line when the leg has no note (Done when 2 of road-loop). The bash CLI has no notes, so
 *  every leg it set done had none. */
const hinted = (s: string, argv: readonly string[]): string => {
  const m = argv[0] === "leg" && argv[3] === "done" ? /^road (\S+): (\S+) done\n$/.exec(s) : null;
  return m ? s + DONE_HINT.replace(/KEY|LEG/g, (w) => (w === "KEY" ? m[1] ?? "" : m[2] ?? "")) : s;
};

/** The lead rules gain two lines (notes, small results) after the lines of the road (the human's yes, road-loop). */
const ROAD_LINES = /(  mission leg (\S+) <leg> done\|now\|next\|ask\|cut [^\n]*\n  mission open \.\.\. --leg [^\n]*\n)/g;
const ruled = (s: string): string => s.replace(ROAD_LINES, (_, head: string, key: string) => head + RULES_NOTES.replaceAll("KEY", () => key));

/** The rules name no visual tool (the human's yes 12-04): a lead gains a line after the Stop hook line, a reporter's
 *  card line about a ui block becomes one about a visual tool. The plugin core (server/core) keeps its rules. */
const BASH_CARD = "  A ui block with answer buttons can follow the full card. It does not replace the card.\n";
const STOP_LINE = "  A Stop hook blocks a WAITING turn with no road, or WAITING: jobs while a leg is ask, once.\n";
export const visual = (s: string): string => s.split(BASH_CARD).join(VISUAL_CARD).split(STOP_LINE).join(STOP_LINE + VISUAL_REPORT);

/** The road of a lead and the board of a reporter go in a three-backtick fence (the human's word 12-04). */
const fenced = (s: string): string => s
  .split(", in a code block. Then the news. Then the end line.\n").join(", in a code block" + FENCE + ". Then the news, outside the block. Then the end line.\n")
  .replace(/(  1 Board      the output of mission board \S+), in a code block\.\n/g, (_, head: string) => head + ", in a code block" + FENCE + ".\n");

/** The lifecycle fixes (the human's yes 12-08, road-loop lifecycle), applied to a whole golden case:
 *  - a retire writes the ledger only after its leads are archived: where the bash CLI's pause or archive failed, it had
 *    already written its retired line; the binary writes nothing there;
 *  - a new lead takes the gen after the highest any lead of its mission had (the bash CLI wrote 1): after a closed lead
 *    (new beta/vogo-nohu) and after a retire (reporter alpha) that is gen 2, in the calls to Paseo and in mission status. */
const UNWRITTEN: Record<string, string[]> = { "Paseo fails an archive": ["alpha/muke-zamur.jsonl", "beta/juted.jsonl"], "Paseo fails metadata, a workspace and a schedule": ["alpha/muke-zamur.jsonl"] };
const GEN2: Record<string, string> = { new: "beta/vogo-nohu", reporter: "alpha/reporter" };
export const lifecycleFix = (name: string, gold: Gold): Gold => {
  // a check "echo smoke; ..." is a proxy now (smokeWord, below): so are the ledger lines that keep its proof kind
  const proxied = (v: string): string => v.split("\n").map((l) => (/"(check|ran)":"echo (smoke|e2e)[; ]/.test(l) ? l.replace('"proof":"behavior"', '"proof":"proxy"') : l)).join("\n");
  const wrote = Object.fromEntries(Object.entries(gold.wrote).filter(([f]) => !(UNWRITTEN[name] ?? []).includes(f)).map(([f, v]) => [f, typeof v === "string" ? proxied(v) : v]));
  const key = GEN2[name];
  if (!key) return { ...gold, wrote };
  const [p = "", s = ""] = key.split("/");
  // biome-ignore lint/suspicious/noExplicitAny: recorded JSON
  const paseo = gold.paseo.map((c: any) => c.op === "run" && c.labels?.project === p && c.labels?.mission === s ? { ...c, labels: { ...c.labels, gen: "2" } }
    : c.op === "agent-meta" && c.metadata?.mission?.key === key ? { ...c, metadata: { ...c.metadata, mission: { ...c.metadata.mission, gen: "2" } } } : c);
  const row = new RegExp(`^(${p} +${s} +\\S+ +\\S+ +)1 `, "m");
  const steps = gold.steps.map((st) => (st.argv[0] === "status" ? { ...st, stdout: st.stdout.replace(row, "$12 ") } : st));
  return { ...gold, wrote, paseo, steps };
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
export const delta = (s: string, argv: readonly string[] = []): string => smokeWord(hinted(ruled(fenced(visual(s.split(BASH_USAGE).join(USAGE)))), argv), argv);
