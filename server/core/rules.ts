import { projectChatPrompt } from "../../shared/project-chat.ts";
// The texts a lead gets: its rules, and the first message of a new lead.
import { type Ctx, die, hfile, type Mission, split } from "./ctx.ts";
import { ledgerShow, roadLines } from "./ledger-cmds.ts";
import { rulesLead, rulesReporter } from "./texts.ts";

/** The rules of a mission; with the config word mediator "on", a lead's rules have the mailbox lines. */
export function rules(m: Mission, cfg?: { mediator?: string; mediatorWindow?: number }): string {
  const v = { p: m.p, s: m.s, dir: m.dir, hd: m.hd, id: "", wt: m.wt, br: m.br, ...(cfg?.mediator === "on" ? { mail: cfg.mediatorWindow ?? 10 } : {}) };
  return m.s === "reporter" ? rulesReporter(v) : rulesLead(v);
}
/** rules <project>/<slug>: the rules of this mission, as a new lead gets them */
export async function cmdRules(c: Ctx, a: string[]): Promise<void> {
  if (a.includes("--roles") || a.includes("--json")) die("use the mission command: mission rules [<project>/<slug>] --roles --json");
  c.w(rules(split(c, a[0]), c.cfg));
}

/** The first message of a lead that takes over a mission from its handoff file. */
export function takeover(c: Ctx, m: Mission): string {
  if (m.s === "reporter") return projectChatPrompt(m, true, rules(m, c.cfg));
  const open = ledgerShow(c, m);
  return `${m.s}: lead this mission. You start with empty context.
Read ${hfile(m)} first. Then run: mission ledger ${m.p}/${m.s} --verify. Follow its "Start here" list. Read no other file until a step needs it.
The road of this mission now (no road: write it before other work):
${roadLines(c, m, true).join("\n")}
Open streams in the ledger now (check ownership and return build work to its registered Mission doer):
${open === null ? "(no ledger yet)" : open.join("\n")}
Your first report to the human starts with: mission road ${m.p}/${m.s}.
${rules(m, c.cfg)}`;
}
