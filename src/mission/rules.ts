import { projectChatPrompt } from "../../shared/project-chat.ts";
// The texts a lead gets: its rules, and the first message of a new lead.
import { type Operation, operation } from "@tinkered/core";

import { hostNote, type Mission, split } from "./ctx.ts";
import { caller, cfg, host } from "./deps.ts";
import { ledgerShow, roadLines } from "./ledger-cmds.ts";
import { pinLines } from "./pins.ts";
import { rulesLead, rulesReporter } from "./texts.ts";

/** The home machine's Cloudflare choice does not follow a lead to a different host. */
export type RuleMission = Mission & { away?: boolean };

/** The rules of this mission, as a new lead gets them; with mediator on, a lead's rules have the mailbox lines. */
export const rules = operation({
  label: "rules.text",
  depends: { cfg, host: host.required, rulesLead, rulesReporter },
  run: ({ cfg, host, rulesLead, rulesReporter }, { input: m }: { input: RuleMission }): string => {
    const v = { p: m.p, s: m.s, dir: m.dir, hd: m.hd, id: "", wt: m.wt, br: m.br, ...(cfg.mediator === "on" ? { mail: cfg.mediatorWindow ?? 10 } : {}) };
    const base = m.s === "reporter" ? rulesReporter.run({ input: v }) : rulesLead.run({ input: v });
    const hint = !m.away && host.get().cloudflare?.hint(m.p);
    return hint ? base.trimEnd() + "\n" + hint : base;
  },
});

/** rules <project>/<slug> */
export const cmdRules = operation({
  label: "cmd.rules",
  depends: { host: host.required, caller, split, hostNote, rules },
  run: (d, { input: a }: Operation.Ctx<string[]>): void => {
    const m = d.split.run({ input: a[0] });
    const remote = d.caller.remote?.mission === `${m.p}/${m.s}` ? d.caller.remote : undefined;
    let checkout = remote?.checkout;
    if (remote && !checkout) {
      const note = d.hostNote.run({ input: m });
      if (note.name && (note.name === remote.name || note.name === remote.host)) checkout = note.checkout;
    }
    // Build a fresh mission so a main checkout never inherits a worktree from home.
    const assigned = checkout ? { p: m.p, s: m.s, dir: checkout.dir, hd: checkout.dir,
      ...(checkout.branch ? { wt: checkout.dir, br: checkout.branch } : {}) } : m;
    const main = checkout && !checkout.branch ? `Work in the main checkout on this host (${checkout.dir}).\n` : "";
    d.host.get().out(d.rules.run({ input: assigned }) + "\n" + main);
  },
});

/** The first message of a lead that takes over a mission from its handoff file. */
export const takeover = operation({
  label: "rules.takeover",
  depends: { ledgerShow, roadLines, rules, pinLines },
  run: ({ ledgerShow, roadLines, rules, pinLines }, { input: m }: { input: RuleMission }): string => {
    // the pins the last lead left: they stand, so they are not said again
    const pins = pinLines.run({ input: m }).join("\n"), pinned = /^Pins of \S+: \d/.test(pins) ? pins + "\n" : "";
    if (m.s === "reporter") return projectChatPrompt(m, true, pinned + rules.run({ input: m }));
    const open = ledgerShow.run({ input: m });
    const hf = `docs/handoff/${m.s}.md`;
    return `${m.s}: lead this mission. You start with empty context.
Read ${hf} first. Then run: mission ledger ${m.p}/${m.s} --verify. Follow its "Start here" list. Read no other file until a step needs it.
The road of this mission now (no road: write it before other work):
${roadLines.run({ input: { m, all: true } }).join("\n")}
Open streams in the ledger now (check ownership and return build work to its registered Mission doer):
${open === null ? "(no ledger yet)" : open.join("\n")}
${pinned}Your first report to the human starts with: mission road ${m.p}/${m.s}.
${rules.run({ input: m })}`;
  },
});
