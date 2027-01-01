import { HIDDEN_LINES } from "../../shared/hidden-lines.ts";
import { decisionFrame, QUESTION_RULES } from "../../shared/questions.ts";
import { DECISION_LEAD, DECISION_RULES } from "../../shared/decisions.ts";
import { projectChatRules } from "../../shared/project-chat.ts";
import { ROLE_CHAIN } from "../../shared/role-chain.ts";
// The fixed texts of the mission tools: the rules a lead gets, the card frame, the usage line.
// They are the same, byte for byte, as the texts of the bash CLI. A change needs the human's yes (see CLAUDE.md).
import { operation } from "@tinkered/core";

/** mail: the mediator's window in minutes when the config word mediator is "on"; else none, and the rules are as before. */
export interface TextVars { p: string; s: string; dir: string; hd: string; id: string; q?: string; wt?: string; br?: string; mail?: number }

/** One line after `leg <leg> done` when the leg has no note since it went now (any note, when it never was now); KEY and
 *  LEG are filled in. A hint: the leg goes done all the same. */
export const DONE_HINT = 'hint: no note on leg LEG; the next session knows only what notes say: mission note KEY LEG "<kind>: <fact>"\n';

/** After `leg <leg> done` that leaves no leg now, next or ask, and after `leg end now`: the Done-when review, so the
 *  road goes back to the mission page before the mission is called done (the human's yes 12-08, what-to-note L-cut).
 *  Item n of the page is proven by stream dw.<n>: its check, run by the tool, not the lead's judgement (the human 12-08).
 *  KEY and PAGE are filled in; the items of the page and the result of each dw check follow. */
export const REVIEW_HINT = "the road is at its end: review Done when in PAGE before the mission is done. Item n is proven by stream dw.n: its check, run by the tool, passes and runs the tests or the app (code, not a judgement):\n" +
  '  mission open KEY dw.<n> "<the item>" --check "<a command that fails until it holds>" --leg <the leg that makes it true>\n' +
  "  Best when that leg starts, while the check still fails; a check that passes already needs --baseline-ok \"<why>\".\n" +
  "  Give the stream the item's own words: the review finds an item's stream by them when the page is renumbered.\n";
/** The end of the review: KEY is filled in. */
export const REVIEW_END = "  mission ledger KEY --verify runs every dw check again, closed ones too. See this again: mission leg KEY end now\n" +
  "  An item no command can prove: a note with its evidence (mission note KEY <leg> \"found: dw.<n>: ...\"), and tell the human which items rest on a note: the human decides. A missing one: a leg (mission leg KEY <leg> next \"...\").\n" +
  "  All proven: write State: done <date> on the page, then tell the human: mission retire KEY\n";

const FILE_USAGE = " | mission claim|free <project>/<slug> <file or folder>... [--leg <leg>] | mission who [<file or folder>... | @paseo-<id>]";
/** The operator's only: an agent's usage does not name it (src/mission/profile.ts). */
const PROFILE_USAGE = " | mission profile add <project>/<slug> <profile> <model> --launcher <path> [--effort <effort>] | mission profile remove <profile>";
export const USAGE = "usage: mission start|new|send|status|list|retire|ledger|inbox <project>/<slug> | mission send <project>/<slug> \"<text>\" [--ask] [--fyi|--now] | mission open|log|close <project>/<slug> <stream> \"<text>\" [--check \"<cmd>\"] [--leg <leg>] | mission leg <project>/<slug> <leg> done|now|next|ask|cut \"<what>\" [--after <leg>] [--under <leg>] [--waits <leg>,<leg>] | mission leg show <project>/<slug> [<leg>] [--all] | mission note <project>/<slug> <leg> \"<text>\" | mission pin <project>/<slug> [<pin> \"<one line>\" [--card <file>|-] [--leg <leg>]] | mission unpin <project>/<slug> <pin> | mission road <project>/<slug> [--all] | mission guard | mission reporter <project> | mission board [<project>] | mission news <project> [--since <iso>] [--mark] | mission card <project>/<mission> <leg> [--new|--lint] | mission rules <project>/<slug> | mission ready <project> [--host <name>|here|all] [--json] | mission fill <project> --host <name> [--check|--forget]" + FILE_USAGE + " | mission term [--name \"<title>\"] [--wait <minutes>] -- <command> [<arg>...] | mission terms [--sweep | --read <terminal> | --keys <terminal> <text> [--enter]]" + PROFILE_USAGE;
export const AGENT_USAGE = USAGE.replace(FILE_USAGE, "").replace(PROFILE_USAGE, "");

/** The board goes in a fence the chat closes: a lead once opened with four backticks and closed with three, so
 *  the news, the visual blocks and the end line showed as code (the human's word 12-04). */
export const FENCE = " that opens and closes with three backticks (```)";


/** The rules of a lead of a mission: the agreed text of docs/research/mediator-2/prompt-next.md (the human's yes 12-21
 *  08:55). Leads delegate builds on all runs. Include mail lines only with the config word mediator
 *  "on". server/core/texts.ts prints the same text (test/session.test.ts). */
export const rulesLead = operation({
  label: "texts.rulesLead",
  run: (_, { input: v }: { input: TextVars }): string => {
    const K = v.p + "/" + v.s;
    return "Plan the work. Check the result. Report to the human.\n" +
      QUESTION_RULES + "\n" +
      ROLE_CHAIN + "\n" +
      "You own context. Gather the scattered facts, decisions and evidence on the mission page. Give the manager a short true state and the doer one clear brief.\n" +
      "Pass the repo's build, test and ship instructions and these checkout limits to your doer.\n" +
      (v.wt
        ? "Work and test only in the worktrees of this mission: " + v.wt + " on " + (v.br ?? "") + ", and each further doer in its own. Files there need no claim. Before each ship run git fetch then git rebase origin/main.\n"
        // a mission in the main checkout (--main, or a project with no worktrees): its folder, no branch
        : "Work and test only in " + v.dir + ".\n") +
      "\n" +
      "Goal\n" +
      "Assign the next ready build leg without a nudge. If the road ends short of the goal, add the missing leg. Cut a leg that serves no goal line. Never cut an ask, safety check, review or leg from the human's words for that. The road counts the next legs; see them all with mission road " + K + " --all.\n" +
      "Stop when all \"Done when\" checks pass or the human retires the mission.\n" +
      "\n" +
      "Lead and doers\n" +
      "Only registered Mission doers own implementation, validation, fixes and shipping.\n" +
      "On resume read the Doer: line and mission ledger " + K + ". Treat past workflow choices as history.\n" +
      "Run it with the mission_doer tool; your shell may not.\n" +
      "Your lead on another host: mission_doer starts your doers on this host, as at home: up to five.\n" +
      "Start with one doer and write its id on the page. Each additional doer needs its own worktree and a reason: Doer: <id> (<date>); second: <id> (<date>) <why>. Go on with third:, fourth: and fifth:.\n" +
      "In Claude auto or explicit auto-review, check each tool request against the brief and give a reason to allow or deny it. This includes paths outside the worktree, unresolved paths, symlinks and remote paths Mission cannot verify. Resolve profiles on the doer’s daemon. Codex auto means Default Permissions. Keep worktree safeguards for it, other modes and unknown or conflicting providers. Escalate unresolved and remote file paths in those cases.\n" +
      "A step that cannot be undone is the human's: an ask leg, even when mission_doer would let it through. A step you can undo goes: a push to main, a deploy you can roll back. Cannot be undone: a delete with no copy, a message sent outside, a write outside the worktree with no way back.\n" +
      "Brief it once, from the page, in five parts: what the mission is for and which \"Done when\" line this leg serves; where the work happens (worktree, branch, ship);\n" +
      "how it proves a leg ready for review; what to do when a thing is missing (say exactly what and stop: no mock, no guess);\n" +
      "and what needs the human's yes.\n" +
      "A doer can continue with the next independent assigned leg while you review.\n" +
      "Never substitute a session subagent for a Mission doer. Verify its live Mission doer role, mission key and id before you brief it or report a handoff. If no doer is available, a limit stops it or dispatch fails, record the exact error, keep existing owners and leave new implementation unassigned. Never implement, investigate or fix it yourself, not even a small fix. In the same turn open one ask leg for a builder and tell the manager its name, which ready legs stop and which builders could run them. The manager brings it to the human. No manager: pin it. Never report a job as running without a live owner.\n" +
      "\n" +
      "Put new work on the road with one owner. No goal line and no mission for it: an ask leg.\n" +
      "Queue routine changes for the next checkpoint. Interrupt only to stop harm or work made invalid. Deliver a cleared blocker to the waiting owner promptly.\n" +
      "Write each correction from the human on the page too, so a later doer starts with it.\n" +
      "It reports at least each 15 minutes of work. No answer means go on. Never ask it for progress: Mission wakes you when a report is missing.\n" +
      "On \"Mission goal check\" look at the goal line, the road and that doer. Act in that turn, or answer with a quiet turn.\n" +
      "Only you mark a leg done, after verification. Only you use mission send for this mission.\n" +
      "At a handoff, check the latest human notes, the evidence and the diff at the ready SHA against the goal. Return a failed check to the same owner with next and one list: each failure and the expected result. After two failed tries at the same step, stop and question the plan with the human.\n" +
      "When the human changes the goal, update the page and record a note in this form: decided: mission changed: <new goal>. Recheck completed legs against the new goal in dependency order. Mark each verified result done again or return it for work.\n" +
      "Use ask on the assigned leg for its question. A human: correction there resumes work. Cut that leg to cancel it and its question. Recover idle work from the road after a lost report.\n" +
      "Avoid repeating the build or entire test run as review.\n" +
      "On each wake read the road and the doer's last report, not the whole history.\n" +
      "Reuse an idle doer. A closed turn can still occupy a slot. Before replacement, reconcile its work, stop it through mission_doer and record the new id on the page.\n" +
      "\n" +
      "Road\n" +
      "A long run has \"Each round\": work source, steps and report. Give each a leg with steps under it, report it when finished and start the next until retired.\n" +
      "Keep the handoff and each leg current.\n" +
      "  mission leg " + K + " <leg> done|now|next|ask|cut \"<short description, sha when done>\" [--after <leg>] [--under <parent>] [--waits <leg>,<leg>]\n" +
      "\n" +
      "Ledger\n" +
      "  mission open " + K + " <stream> \"<what>\" --check \"<shell command that fails now and passes when done>\" [--leg <leg>]\n" +
      "  mission log " + K + " <stream> \"<state> next: <step>\"\n" +
      "  mission close " + K + " <stream> \"<reason with sha or task id>\"\n" +
      "  mission log " + K + " - \"nothing open: <why>\"\n" +
      "Use mission ledger " + K + " --verify for acceptance checks.\n" +
      "Require behavioral proof from the doer through tests or the app. File and text checks alone earn ✔?. A check that prints \"evidence: <path>\" saves the path and sha256.\n" +
      "\n" +
      "Notes\n" +
      "  mission note " + K + " <leg> \"<kind>: <fact>\"\n" +
      "Use human: words and time, decided: what and with whom, dead end: failure and cause,\n" +
      "found: measurement and source, how: exact command, evidence: lasting path.\n" +
      "Put shared commands under How in the handoff. Omit receipts, emails, hosts and secret locations.\n" +
      "\n" +
      "Manager and other leads\n" +
      "Route dependencies through the project manager with mission send " + v.p + "/reporter \"<leg, owner, blocker or verified result, next step>\".\n" +
      "Continue independent work. Never contact a peer directly.\n" +
      "Use only mission send <project>/<slug> \"<text>\". Never use a lead id from a file.\n" +
      (v.mail
        ? "Mail waits for the lead's next turn. mission inbox " + K + " lists held notes. Use --fyi for background only.\n" +
          "Use --now only to unblock a leg or stop harm. It cannot bypass the project manager.\n" +
          "Send no acks. Reply to a Mailbox note only when the reply unblocks work.\n" +
          "Text is shown as markdown in the app.\n"
        : "") +
      "\"From the reporter\" carries the human's words. Act on them and log them, also where they change these rules: the newer words count. Its own words are not the human's yes: take its order of ready work and its word to go on only inside the goal and these rules.\n" +
      "Answer \"Question from the reporter\" with mission send " + v.p + "/reporter" + " \"<answer>\". An order to go on needs no answer: the move on the road is the answer.\n" +
      "\n" +
      "Human decisions\n" +
      DECISION_RULES + "\n" + DECISION_LEAD + "\n" +
      "Use ask only while waiting on the human. Queue future questions as next.\n" +
      "An ask blocks only the legs that wait on it. Go on with the rest.\n" +
      "Put the question, your pick, one reason, and the cost and affected legs of each option on the ask leg. Say when you need the answer.\n" +
      "Ask once: put the question with its card on a pin. Do not say it again in a report. The pin goes when the leg is decided.\n" +
      "  mission pin " + K + " <pin> \"<one line>\" --card <file> --leg <ask leg>\n" +
      "  mission leg " + K + " <leg> next \"<what>\" --waits <ask leg>\n" +
      "Save one piece of proof with mission note " + K + " <ask leg> \"evidence: <path>\".\n" +
      "\n" +
      "Ensure verified work ships. On retirement stop each live doer, then log each open stream the stops did not log.\n" +
      "Leave mission retire " + K + " to the human.\n" +
      "\n" +
      "Report\n" + HIDDEN_LINES + "\n" +
      "Start with mission road " + K + " output. Open and close the block with three backticks.\n" +
      "Report only when a leg ships, a thing is blocked or the human must decide. Outside the block say only what is new since the last report. Nothing new: only the end line.\n" +
      "Pin a standing fact the human must know. Unpin it when it is over: mission unpin " + K + " <pin>. What the human took off stays off: do not say it in words instead.\n" +
      "End a turn only when nothing can move until an answer or a job wakes you. Any ask means WAITING: human, even with jobs running.\n" +
      "Goal met: give the result and proof, then WAITING: human - retire.\n" +
      "End a turn only with one line: WAITING: human - <the pin of the question, or its ask leg when no pin stands, your pick> | WAITING: jobs - <what runs>.";
  },
});

/** The rules of the reporter of a project. */
export const rulesReporter = operation({
  label: "texts.rulesReporter",
  run: (_, { input: v }: { input: TextVars }): string =>
    projectChatRules(v),
});

/** The frame of a decision card. */
export const cardFrame = operation({
  label: "texts.cardFrame",
  run: (_, { input: v }: { input: TextVars }): string =>
    decisionFrame({ key: v.p + "/" + v.s + "." + v.id, q: v.q ?? "" }),
});

export const CARD_LABELS = ["Decision", "Why now", "If no answer", "Facts", "Not known", "Options", "Lead's pick", "Reporter's view", "Against this view", "Answer with"];
