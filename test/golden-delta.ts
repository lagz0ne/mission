// The changes of output the human said yes to (docs/handoff/road-loop.md, "Decisions"), applied to what the bash CLI
// printed when its golden files were recorded. The golden files stay as bash wrote them.
import { USAGE } from "../src/mission/texts.ts";

/** The usage line of the bash CLI; the binary adds the commands of road-loop (note). */
const BASH_USAGE = "usage: mission start|new|send|status|list|retire|ledger <project>/<slug> | mission open|log|close <project>/<slug> <stream> \"<text>\" [--check \"<cmd>\"] [--leg <leg>] | mission leg <project>/<slug> <leg> done|now|next|ask|cut \"<what>\" [--after <leg>] | mission road <project>/<slug> [--all] | mission guard | mission reporter <project> | mission board [<project>] | mission news <project> [--since <iso>] [--mark] | mission card <project>/<mission> <leg> [--new|--lint] | mission rules <project>/<slug> | mission claim|free <project>/<slug> <file or folder>... | mission who [<file or folder>... | @paseo-<id>]";

/** What the binary prints where the bash CLI printed `s`. */
export const delta = (s: string): string => s.split(BASH_USAGE).join(USAGE);
