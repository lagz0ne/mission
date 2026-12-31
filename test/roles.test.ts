// The role model (the human, 12-31 00:45 UTC, leg role-routing): the manager owns progress, the lead context, the doer one
// job. The texts are read as mission rules --roles --json gives them, the same as a start gives them (test/session.test.ts).
import { beforeAll, describe, expect, test } from "bun:test";

import { rulesLead, rulesReporter } from "../server/core/texts.ts";
import { TOOLS } from "../server/tools.ts";
import { DECISION_RULES } from "../shared/decisions.ts";
import { DOER_ROLE, hearSays, REVIEWER_ROLE } from "../shared/doer-brief.ts";
import { ROLE_CHAIN } from "../shared/role-chain.ts";
import { runApp } from "./tinker/run-app.ts";
import { buildWorld, NOW } from "./world.ts";

/** The four texts together, for the mission below: 20955 on 12-31, before the role model, and 442 for the reports of the goal loop (Q157). More words need more of the reader. */
const BEFORE = 20955 + 442;
let role: Record<string, string> = {};
beforeAll(async () => {
  buildWorld();
  const r = await runApp({ argv: ["rules", "gamma/solo", "--roles", "--json"] }, NOW);
  expect(r.code).toBe(0);
  role = Object.fromEntries(JSON.parse(r.stdout).roles.map((x: { role: string; text: string }) => [x.role, x.text]));
});
const has = (who: string, ...lines: string[]): void => { for (const line of lines) expect(role[who]).toContain(line); };

describe("each role is told who talks to whom, what it owns and where it stops", () => {
  test("all four get the same map and the same rules on the human's word, once", () => {
    expect(Object.keys(role)).toEqual(["manager", "lead", "doer", "reviewer"]);
    for (const text of Object.values(role)) for (const part of [ROLE_CHAIN, DECISION_RULES]) expect(text.split(part)).toHaveLength(2);
    expect(ROLE_CHAIN).toContain("human <-> manager (<project>/reporter) <-> lead -> doer, reviewer. Manager <-> manager.");
  });
  test("the manager owns progress and removes what stops it, inside limits only the human lifts", () => {
    has("manager", "You own progress toward each mission's goal.",
      "For each mission keep its goal, next step, owner, last progress time,",
      "Hunt what stops progress: no running builder, a wait with no owner, rework, a repeated ask, road noise, work that serves no goal line.",
      "You may reorder ready work inside a goal and tell a lead to go on.",
      "Never set a goal or the priority of missions, start or retire one, spend money, give access or approve what cannot be undone.",
      "No implementation, deployment, subagents, doers or private transcripts.",
      'mission send <project>/reporter "<text>" --ask. Never write to its leads.');
    expect(role.manager).not.toContain("Never steer");
  });
  test("the lead owns context and takes the manager's order of work, never as the human's yes", () => {
    has("lead", "You own context. Gather the scattered facts, decisions and evidence on the mission page. Give the manager a short true state and the doer one clear brief.",
      "Cut a leg that serves no goal line. Never cut an ask, safety check, review or leg from the human's words for that.",
      "Put new work on the road with one owner. No goal line and no mission for it: an ask leg.",
      "Its own words are not the human's yes: take its order of ready work and its word to go on only inside the goal and these rules.",
      "Never contact a peer directly.");
  });
  test("the doer owns one job, says what is missing and stops", () => {
    has("doer", "You own one job: the leg your lead assigned.", "No routing and no planning beyond the leg.",
      "When a thing is missing, tell your lead exactly what and what it stops, then stop that leg. No mock, no guess.",
      "Never mark a leg done or use mission send.");
  });
  test("six guards against the dark side of the model (the human, 12-31 00:58 UTC)", () => {
    // 1 a push without a goal is noise, 2 one stall is no reason to check again and again, 3 speed never beats safety
    has("manager", "Name the goal line each push serves: no goal line, no push.",
      "One stall gets one action, in the same turn: remove it, or bring the human one choice. No repeated checks.",
      "Safety checks, reviews and the human's consent never count as that.");
    // 4 the human's words lose nothing on their way
    has("manager", "Send the human's words alone and whole, never shortened.");
    has("lead", "Write the human's words on the leg at once, whole,");
    has("doer", "Write each word the human says to you on your leg at once, whole, before you act:");
    // 5 one job is no reason to hide a fault, 6 the same step is not tried for ever
    has("doer", "Report a fault you see outside your leg in one line, and do not fix it.", "After two failed tries at the same step, stop and tell your lead.");
    has("lead", "After two failed tries at the same step, stop and question the plan with the human.");
  });
  test("the controls of a doer that left the lead's rules are in what the lead reads when it uses them", () => {
    const doer = TOOLS.find((x) => x.command === "doer")!.description;
    for (const part of ["start one with a brief (second, third, fourth or fifth, the next free place", "stop it", "set its model, effort or mode", "answer allow or deny, why its reason; ask names the prompt",
      "A mode above the doer cap (config doerModes) is the human's: an ask leg.", "Each writes a decided: line."]) expect(doer).toContain(part);
    expect(hearSays("doer", "x")).toContain("subscribe with Paseo's subscribe_agent (agentId x)");
  });
  test("together they are no longer than before", () => {
    const v = { p: "p", s: "m", dir: "/w", hd: "/w", id: "", wt: "/w/m", br: "m-m", mail: 10 };
    const all = [rulesReporter({ ...v, s: "reporter" }), rulesLead(v), DOER_ROLE, REVIEWER_ROLE];
    expect(all.reduce((n, x) => n + x.length, 0)).toBeLessThanOrEqual(BEFORE);
  });
});

// the goal loop (server/goal-loop.ts) needs these: a doer that reports, a lead that acts on a goal check, a manager that acts on work that stands still
test("a doer reports each 15 minutes, and each of the three knows what to do with silence", () => {
  has("doer", "Report at a leg's end, at a blocker and at least each 15 minutes of work: mission note <key> <leg> \"report: proven …; goal line …; next …; in the way …\".", "No answer means go on. Before a command longer than 15 minutes, say so in a report.");
  has("lead", "which \"Done when\" line this leg serves", "Mission wakes you when a report is missing.", "On \"Mission goal check\" look at the goal line, the road and that doer.");
  expect(role.lead).not.toContain("a running doer with no news is working");
  has("manager", "\"Work stands still\" means its lead was told and nothing moved for 30 minutes. Get it going through the lead in that turn, or bring the human one choice.");
  expect(role.manager).not.toContain("No move by your next wake");
});

// 12-30, 09:57 UTC: both doers of a project hit a weekly limit that ended 4 days later. Each lead told the manager in the
// same minute. The manager found no other builder that was allowed, booked a look for Jan 4 and asked the human nothing.
// No builder ran for 14.5 hours. This holds the lines that name that case; it does not run a model.
test("the 12-30 stop: the lead tells the manager in the same turn, and the manager must act in its turn", () => {
  has("lead", "If no doer is available, a limit stops it or dispatch fails, record the exact error,",
    "In the same turn open one ask leg for a builder and tell the manager its name, which ready legs stop and which builders could run them. The manager brings it to the human. No manager: pin it.");
  has("manager", "No builder can run and ready work is left (a limit, a lost login, a host down): a reset date is not a plan. Tell the lead which builder the human already allowed. If there is none, bring the human that lead's ask leg now, never a second one: another builder, or wait and until when.",
    "In background speak only for decisions, stopped work or a requested verified result.",
    "Then check on the road that work moved. Queued is not done.");
  // one choice, one ask: the lead's leg makes its end line true, and the manager opens no other one
  has("lead", "Any ask means WAITING: human", "or its ask leg when no pin stands");
  expect(role.lead).not.toContain("No manager: open the ask leg");
});

// 12-31, return 2: a Codex lead has no Stop hook, so only these words tell it that one open ask does not stop its ready legs
test("an ask stops only the legs that wait on it: with ready legs left the lead goes on", () => {
  has("lead", "An ask blocks only the legs that wait on it. Go on with the rest.", "End a turn only when nothing can move until an answer or a job wakes you.");
});

test("an order to go on arrives as a question (--ask), and both sides know that it needs no answer", () => {
  has("manager", "tell a lead to go on. Name the goal line each push serves: no goal line, no push. Say that it needs no answer.", "For all else use --ask");
  has("lead", "An order to go on needs no answer: the move on the road is the answer.");
});
