// The lead hooks: what a lead is told when its turn ends with a report that has no road, and when its context was
// compacted. The plugin and the hooks of Claude Code both use these, so both say the same.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.ts";
import { agentRecords } from "./ctx.ts";

export interface Lead { project: string; mission: string }
/** The mission of a lead, from the labels of its agent; null for each other agent. */
export function leadOf(labels: Record<string, unknown> | null | undefined): Lead | null {
  const L = labels ?? {};
  return L.role === "lead" && typeof L.project === "string" && L.project !== "" && typeof L.mission === "string" && L.mission !== "" ? { project: L.project, mission: L.mission } : null;
}

/**
 * The road nudge. A turn of a lead that ends with "WAITING: human|jobs" is a report to the human. It must show the
 * road (the output of "mission road", or the board for a reporter), and it must not say "jobs" while a leg waits on the
 * human. Gives what to tell the lead, or null when the report is good or the turn is no report.
 * Each nudge is one line in ~/.cache/lead-budget/road-nudge.log, the file the bash hook wrote, so one count goes on.
 */
export function roadNudge(cfg: Config, L: Lead, lastMessage: string, agentId: string, now: () => number = Date.now): string | null {
  const msg = String(lastMessage || "").trim(), end = msg.split("\n").filter((x) => x.trim()).pop() || "";
  const m = /^\W*WAITING:\s*(human|jobs|workers)/i.exec(end);
  if (!m) return null;
  const kind = m[1].toLowerCase(), ps = `${L.project}/${L.mission}`, last: Record<string, string> = {};
  try {
    for (const x of readFileSync(join(cfg.ledgerDir, L.project, L.mission + ".jsonl"), "utf8").split("\n")) {
      if (!x.includes('"kind":"leg"')) continue;
      try { const j = JSON.parse(x); if (j.kind === "leg" && j.leg) last[j.leg] = j.state; } catch { /* a line that is not JSON */ }
    }
  } catch { /* no ledger: no road */ }
  const hasRoad = Object.keys(last).length > 0, asks = Object.keys(last).filter((k) => last[k] === "ask");
  // A reporter shows the board of its project, not a road, and has no questions of its own.
  const rep = L.mission === "reporter", noRoad = !msg.includes("· road ·") && !(rep && msg.includes("· board ·")), hidden = !rep && kind !== "human" && asks.length > 0;
  if (!noRoad && !hidden) return null;
  try {
    const dir = join(cfg.home, ".cache", "lead-budget");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, "road-nudge.log"), `${new Date(now()).toISOString()} ${String(agentId).slice(0, 7)} ${ps} ${kind} ${!hasRoad ? "no-road" : noRoad ? "no-road-in-report" : "ok-road"}${hidden ? " ask-hidden:" + asks.join(",") : ""}\n`);
  } catch { /* the log is not worth a failure */ }
  const parts: string[] = [];
  if (!hasRoad) parts.push(`Your mission has no road yet. Write it from the mission page and plan, from the start to the end, in order: mission leg ${ps} <leg> done|now|next|ask "<what>".`);
  else if (noRoad) parts.push(rep ? `Your report to the human has no board. Run: mission board ${L.project}.` : `Your report to the human has no road. Run: mission road ${ps}.`);
  if (hidden) parts.push(`Legs on your road wait on the human: ${asks.join(", ")}. Your end line says WAITING: ${m[1]}, so the human does not see it. End with: WAITING: human - <question, your pick>, even while jobs run. A leg that does not wait on the human now: mission leg ${ps} <leg> next "<what>" [--after <leg>].`);
  // not the whole report again: the human has read its news; a second copy made each miss a doubled report (leg six,
  // the human's yes 12-08: 47 of them since 12-01 in road-nudge.log)
  parts.push(!hasRoad || noRoad
    ? `Then send only the output of ${rep ? `mission board ${L.project}` : `mission road ${ps}`}, in a code block, and the end line. Do not send the report again: the human has read the news.`
    : "Then send only the end line. Do not send the report again: the human has read the news.");
  return parts.join(" ");
}

/** The first record Paseo keeps of an agent names its mission, as the bash hook read it. */
const leadByRecord = (cfg: Config, agentId: string): Lead | null => leadOf(agentRecords(cfg, agentId)[0]?.labels);

/** Is this agent a lead: on another host, by the token file its start put there (server/lead-shim.ts, a fixed folder
 *  under home); at home, by the record Paseo keeps of it. An id that is no agent id, or a record that does not read: no. */
export function isLeadAgent(cfg: Config, agentId: string, home: string): boolean {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(agentId)) return false;
  if (home !== "" && existsSync(join(home, ".local", "state", "mission", "leads", agentId + ".json"))) return true;
  try { return leadByRecord(cfg, agentId) !== null; } catch { return false; }
}

/** The Stop hook of Claude Code: gets the event as JSON, gives the answer to print. "" lets the turn end. */
export function stopHook(cfg: Config, agentId: string, input: string, now: () => number = Date.now): string {
  let h: any;
  try { h = JSON.parse(input); } catch { return ""; }
  // stop_hook_active: this turn was sent back once already. agent_id: a helper inside the session, not the lead.
  if (!h || h.stop_hook_active || h.agent_id || !agentId) return "";
  const L = leadByRecord(cfg, agentId);
  if (!L) return "";
  const reason = roadNudge(cfg, L, h.last_assistant_message, agentId, now);
  return reason === null ? "" : JSON.stringify({ decision: "block", reason });
}

/** Runs a mission command and gives what it printed. */
export type Run = (argv: string[]) => Promise<{ code: number; stdout: string }>;
/** How long each command of the hook may take, in seconds, as the bash hook gave them with "timeout". */
export const HOOK_SECONDS = { ledger: 20, road: 20, board: 30, rules: 10 };
/** A command that takes too long counts as failed, with no output (exit 124, as "timeout" gives): the rest of the hook still speaks. */
const within = (run: Run, argv: string[], seconds: number): Promise<{ code: number; stdout: string }> => new Promise((done) => {
  const timer = setTimeout(() => done({ code: 124, stdout: "" }), seconds * 1000);
  run(argv).then((r) => { clearTimeout(timer); done(r); }, () => { clearTimeout(timer); done({ code: 1, stdout: "" }); });
});

/** The text after a compaction, from the mission commands. Self-contained: a lead in a private home runs it as a script
 *  (compactScript), so both kinds of lead are told the same. */
function compactKit() {
  const cut = (text: string): string => text.replace(/\n+$/, "");
  type Ran = { code: number; stdout: string };
  async function compactText(p: string, s: string, run: (argv: string[]) => Ran | Promise<Ran>): Promise<string> {
    const ledger = await run(["ledger", `${p}/${s}`]);
    if (ledger.code !== 0) return "";
    const road = await run(["road", `${p}/${s}`]);
    let text = `Your context was just compacted. The ledger is the source of truth for open work and the road, not the summary.\n${road.code === 0 ? cut(road.stdout) : ""}\n\n${cut(ledger.stdout)}\nBefore you act on a stream, run: mission ledger ${p}/${s} --verify\nYour next report to the human starts with: mission road ${p}/${s}\n`;
    if (s === "reporter") {
      // a reporter also gets the board of its project, so it does not build it again from memory
      const board = await run(["board", p]);
      text += `\nThe board of ${p} now:\n${board.code === 0 ? cut(board.stdout) : ""}\nNext: mission news ${p} --mark. Your next report starts with: mission board ${p}\n`;
      text += `\nYour rules (the summary can drop them):\n${cut((await run(["rules", `${p}/reporter`])).stdout)}\n`;
    } else text += `\nYour mission rules (the summary can drop them):\n${cut((await run(["rules", `${p}/${s}`])).stdout)}\n`;
    return text;
  }
  return { compactText };
}
export const { compactText } = compactKit();

/**
 * The SessionStart hook of Claude Code after a compaction: a lead gets its road, its open streams and its rules again.
 * The summary can drop them; the ledger cannot. Gives the text to print; "" for a session that is no lead.
 */
export async function sessionStartHook(cfg: Config, agentId: string, run: Run, seconds = HOOK_SECONDS): Promise<string> {
  if (!agentId) return "";
  const all = agentRecords(cfg, agentId);
  // two records for one id name no lead: the bash hook read two roles there, and neither was "lead"
  const L = all.length === 1 ? leadOf(all[0].labels) : null;
  if (!L) return "";
  return compactText(L.project, L.mission, (argv) => within(run, argv, seconds[argv[0] as keyof typeof HOOK_SECONDS]));
}

/** The same hook for a lead in a private home (server/isolated.ts), as a script that loads no module of Mission: its
 *  mission is MISSION_KEY of its launch, and "mission" on its PATH is the shell Mission gave it. "" when there is none. */
export const compactScript = (): string => `"use strict";
const k = (${compactKit.toString()})();
const SECONDS = ${JSON.stringify(HOOK_SECONDS)};
const { spawnSync } = require("node:child_process");
const run = (argv) => {
  try {
    const r = spawnSync("mission", argv, { encoding: "utf8", timeout: SECONDS[argv[0]] * 1000, killSignal: "SIGKILL", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });
    if (r.error && r.error.code === "ETIMEDOUT") return { code: 124, stdout: "" };
    return r.error || r.status === null ? { code: 1, stdout: "" } : { code: r.status, stdout: r.stdout };
  } catch { return { code: 1, stdout: "" }; }
};
const m = /^([^/\\s]+)\\/([^/\\s]+)$/.exec(process.env.MISSION_KEY || "");
(m ? k.compactText(m[1], m[2], run) : Promise.resolve("")).then((out) => { if (out !== "") process.stdout.write(out); }, () => {});
`;
