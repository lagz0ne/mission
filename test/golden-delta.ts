// The changes of output the human said yes to (docs/handoff/road-loop.md, "Decisions"), applied to what the bash CLI
// printed when its golden files were recorded. The golden files stay as bash wrote them.
import { DONE_HINT, RULES_NOTES, USAGE, FENCE, VISUAL_CARD, VISUAL_REPORT } from "../src/mission/texts.ts";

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

/** What the binary prints where the bash CLI printed `s` (on stdout, for the step `argv`). */
export const delta = (s: string, argv: readonly string[] = []): string => hinted(ruled(fenced(visual(s.split(BASH_USAGE).join(USAGE)))), argv);
