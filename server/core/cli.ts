// One entry for every surface: the bin, the agent tools and the tests give the arguments of a command and get its
// output back, the same text the bash CLI prints.
import { activeRoster, leftBehind } from "../lead-tokens.ts";
import type { Config } from "./config.ts";
import { type Ctx, die, Die } from "./ctx.ts";
import { cmdBoard } from "./board.ts";
import { cmdClaim, cmdFree, cmdWho } from "./claims.ts";
import { cmdDoctor } from "./doctor.ts";
import { cmdDoer } from "./doer-cmds.ts";
import { cmdAdopt, cmdLead, cmdList, cmdNew, cmdReporter, cmdRetire, cmdSend, cmdStart, cmdStatus, cmdWorktree } from "./lead-cmds.ts";
import { cmdClose, cmdLedger, cmdLeg, cmdLog, cmdOpen, cmdRoad } from "./ledger-cmds.ts";
import { cmdCard, cmdNews } from "./news-card.ts";
import { connect, PaseoFail, type PaseoPort, remember } from "./port.ts";
import { cmdRules } from "./rules.ts";
import { AGENT_USAGE, USAGE } from "./texts.ts";
import { ledgerIdAt, namesFileAt, nodeLook } from "../names-file.ts";
import { existsSync, realpathSync } from "node:fs";
import { missionCheck, type Names, nameStep, parseNames } from "../../shared/names.ts";

export interface Deps {
  cfg: Config;
  agentId?: string;
  /** a call of the stdio mission tools (MISSION_VIA=mcp) with no agent id: it gives keys, with no more rights (rename) */
  keysOnly?: boolean;
  /** Trusted binding from home for a lead whose agent record lives on another host. */
  linkedMission?: string;
  /** the id of the mission's lead when it runs on another host (server/lead-tokens.ts farLeadIdOf), else null; unset: none */
  farLeadOf?(mission: string): string | null;
  controllerVersion?: Ctx["controllerVersion"];
  /** false: no real terminal (a caller with no agent id reads only); unset: code in this process */
  tty?: boolean;
  taskActor?: string;
  /** the folder of the caller; default $PWD */
  cwd?: string;
  now?: () => number;
  check: Ctx["check"];
  /** Ctx.boxed */
  boxed?: string;
  paseo: () => Promise<PaseoPort>;
  /** gets each piece of output as it comes; without it the output is only in the result */
  onOut?: (text: string) => void;
  onErr?: (text: string) => void;
}
export interface Result { stdout: string; stderr: string; code: number }
type Cmd = (c: Ctx, a: string[]) => Promise<void | number>;

export const COMMANDS: Record<string, Cmd> = {
  open: cmdOpen, log: cmdLog, close: cmdClose, ledger: cmdLedger, leg: cmdLeg, road: cmdRoad, news: cmdNews, card: cmdCard, rules: cmdRules,
  claim: cmdClaim, free: cmdFree, who: cmdWho,
  // these talk to Paseo
  adopt: cmdAdopt, doctor: cmdDoctor, start: cmdStart, new: cmdNew, send: cmdSend, status: cmdStatus, list: cmdList, retire: cmdRetire, board: cmdBoard, reporter: cmdReporter, worktree: cmdWorktree, doer: cmdDoer, lead: cmdLead,
  // the operator's, and run by the app (src/mission/profile.ts): an agent and a caller with no terminal get their usage,
  // which does not name it
  profile: (c, a) => {
    if (c.agentId !== "" || c.linkedMission !== undefined || c.boxed !== undefined) die(AGENT_USAGE);
    return c.app && c.tty !== false ? c.app(["profile", ...a]) : die(USAGE);
  },
};

export async function runCli(argv: string[], deps: Deps): Promise<Result> {
  let stdout = "", stderr = "", port: PaseoPort | null = null;
  const c: Ctx = {
    cfg: deps.cfg, linkedMission: deps.linkedMission, ...(deps.farLeadOf !== undefined ? { farLeadOf: deps.farLeadOf } : {}), ...(deps.controllerVersion !== undefined ? { controllerVersion: deps.controllerVersion } : {}), ...(deps.tty !== undefined ? { tty: deps.tty } : {}), cwd: deps.cwd ?? process.env.PWD ?? process.cwd(), agentId: deps.agentId ?? "", taskActor: deps.taskActor ?? "", now: deps.now ?? (() => Date.now()),
    w: (text) => { stdout += text + "\n"; deps.onOut?.(text + "\n"); },
    e: (text) => { stderr += text + "\n"; deps.onErr?.(text + "\n"); },
    check: deps.check, ...(deps.boxed !== undefined ? { boxed: deps.boxed } : {}), paseo: async () => (port ??= remember(activeRoster(c.cfg.ledgerDir, await connect(deps.paseo)))),
    app: async (argv) => {
      const { runOnApp } = await import("../send-app.ts"), r = await runOnApp(argv, { ...deps, cfg: c.cfg }, { tool: c.agentId !== "" });
      stdout += r.stdout; stderr += r.stderr;
      return r.code;
    },
  };
  try {
    // names.json (rename): a shown name runs as its key; a merged one follows, reads its old ledger or is refused
    // Resolve parents through the filesystem before any ledger helper uses path.join.
    let dir = deps.cfg.ledgerDir;
    if (dir.split("/").includes("..")) {
      try { dir = realpathSync.native(dir); }
      catch { throw new Die("the ledger folder cannot be resolved through .."); }
      c.cfg = { ...c.cfg, ledgerDir: dir };
    }
    // Check before dispatch. Send and other commands can act without the level gate.
    if (c.agentId && leftBehind(dir, c.agentId)) throw new Die("this agent was left behind by mission retire and cannot act here.");
    const file = namesFileAt(dir);
    if ("error" in file) throw new Die(file.error);
    const { text } = file;
    let names: Names = {};
    try { names = parseNames(text); } catch (x) { throw new Die(x instanceof Error ? x.message : String(x)); }
    // an agent gives the key: its labels, grants and tokens are of keys
    c.names = names;
    // keysOnly: a call of the stdio mission tools with no agent id (bin/run.ts): it gives keys, with no more rights
    const step = nameStep(argv, names, (k) => existsSync(`${dir}/${k}.jsonl`), { agent: (deps.agentId ?? "") !== "", keysOnly: deps.keysOnly === true, ledgerId: ledgerIdAt(dir), isMission: missionCheck(nodeLook, dir, deps.cfg.projects) });
    if (step.refuse) throw new Die(step.refuse);
    if (step.line) c.w(step.line);
    const cmd = Object.hasOwn(COMMANDS, step.argv[0] ?? "") ? COMMANDS[step.argv[0] ?? ""] : null;
    if (!cmd) throw new Die(deps.agentId || deps.linkedMission || deps.keysOnly ? AGENT_USAGE : USAGE);
    const code = await cmd(c, step.argv.slice(1));
    return { stdout, stderr, code: typeof code === "number" ? code : 0 };
  } catch (e) {
    if (e instanceof Die && e.silent) return { stdout, stderr, code: e.code };
    if (e instanceof Die) { deps.onErr?.(`mission: ${e.message}\n`); return { stdout, stderr: `${stderr}mission: ${e.message}\n`, code: e.code }; }
    // a call to Paseo failed where the bash CLI has no word of its own: it ends there, with the line of the paseo CLI
    if (e instanceof PaseoFail) { c.e(`Error: ${e.message}`); return { stdout, stderr, code: 1 }; }
    throw e;
  }
}
