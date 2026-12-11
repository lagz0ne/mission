// The texts a lead gets: its rules, and the first message of a new lead.
import { type Operation, operation } from "@tinkered/core";

import { type Mission, split } from "./ctx.ts";
import { host } from "./deps.ts";
import { ledgerShow, roadLines } from "./ledger-cmds.ts";
import { rulesLead, rulesReporter } from "./texts.ts";

/** The rules of this mission, as a new lead gets them. */
export const rules = operation({
  label: "rules.text",
  depends: { rulesLead, rulesReporter },
  run: ({ rulesLead, rulesReporter }, { input: m }: { input: Mission }): string => {
    const v = { p: m.p, s: m.s, dir: m.dir, hd: m.hd, id: "", wt: m.wt, br: m.br };
    return m.s === "reporter" ? rulesReporter.run({ input: v }) : rulesLead.run({ input: v });
  },
});

/** rules <project>/<slug> */
export const cmdRules = operation({
  label: "cmd.rules",
  depends: { host: host.required, split, rules },
  run: ({ host, split, rules }, { input: a }: Operation.Ctx<string[]>): void => { host.get().out(rules.run({ input: split.run({ input: a[0] }) }) + "\n"); },
});

/** The first message of a lead that takes over a mission from its handoff file. */
export const takeover = operation({
  label: "rules.takeover",
  depends: { ledgerShow, roadLines, rules },
  run: ({ ledgerShow, roadLines, rules }, { input: m }: { input: Mission }): string => {
    const open = ledgerShow.run({ input: m });
    const hf = m.s === "reporter" ? `${m.hd}/docs/handoff/${m.s}.md` : `docs/handoff/${m.s}.md`;
    return `${m.s}: lead this mission. You start with empty context.
Read ${hf} first. Then run: mission ledger ${m.p}/${m.s} --verify. Follow its "Start here" list. Read no other file until a step needs it.
The road of this mission now (no road: write it before other work):
${roadLines.run({ input: { m, all: true } }).join("\n")}
Open streams in the ledger now (each one is yours until you close it or log it):
${open === null ? "(no ledger yet)" : open.join("\n")}
Your first report to the human starts with: mission road ${m.p}/${m.s}.
${rules.run({ input: m })}`;
  },
});
