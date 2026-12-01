// One entry for every surface: the bin, the agent tools and the tests give the arguments of a command and get its
// output back, the same text the bash CLI prints.
import type { Config } from "./config.ts";
import { type Ctx, Die } from "./ctx.ts";
import { cmdClose, cmdLedger, cmdLeg, cmdLog, cmdOpen, cmdRoad } from "./ledger-cmds.ts";
import { cmdCard, cmdNews } from "./news-card.ts";
import type { PaseoPort } from "./port.ts";
import { cmdRules } from "./rules.ts";
import { USAGE } from "./texts.ts";

export interface Deps {
  cfg: Config;
  agentId?: string;
  taskActor?: string;
  now?: () => number;
  check: Ctx["check"];
  paseo: () => Promise<PaseoPort>;
  /** gets each piece of output as it comes; without it the output is only in the result */
  onOut?: (text: string) => void;
}
export interface Result { stdout: string; stderr: string; code: number }
type Cmd = (c: Ctx, a: string[]) => Promise<void | number>;

export const COMMANDS: Record<string, Cmd> = {
  open: cmdOpen, log: cmdLog, close: cmdClose, ledger: cmdLedger, leg: cmdLeg, road: cmdRoad, news: cmdNews, card: cmdCard, rules: cmdRules,
};
/** More commands (the ones that talk to Paseo) join here. */
export function addCommands(more: Record<string, Cmd>): void { Object.assign(COMMANDS, more); }

export async function runCli(argv: string[], deps: Deps): Promise<Result> {
  let stdout = "";
  const c: Ctx = {
    cfg: deps.cfg, agentId: deps.agentId ?? "", taskActor: deps.taskActor ?? "", now: deps.now ?? (() => Date.now()),
    w: (text) => { stdout += text + "\n"; deps.onOut?.(text + "\n"); },
    check: deps.check, paseo: deps.paseo,
  };
  try {
    const cmd = Object.hasOwn(COMMANDS, argv[0] ?? "") ? COMMANDS[argv[0]] : null;
    if (!cmd) throw new Die(USAGE);
    const code = await cmd(c, argv.slice(1));
    return { stdout, stderr: "", code: typeof code === "number" ? code : 0 };
  } catch (e) {
    if (e instanceof Die) return { stdout, stderr: `mission: ${e.message}\n`, code: e.code };
    throw e;
  }
}
