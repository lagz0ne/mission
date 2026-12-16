// Who owns a terminal (mission/terminal, the human 12-16: "those'll be added meta to make sure the project or mission on
// cleanup can also control those properly"). Paseo keeps no metadata on a terminal (TerminalInfoSchema of
// @getpaseo/protocol 0.21.0 has none), so Mission keeps it: one append-only file beside the ledgers, a line "own" when a
// terminal gets its owner and "end" when it goes, as a ledger has claim and free. An owner is a mission (<project>/<slug>)
// or a project (<project>). A live terminal with no line is unmanaged. The file sits at the root of the ledgers, so no
// glob of projects or missions reads it as a ledger.
import { type Operation, operation } from "@tinkered/core";

import { actor } from "./ctx.ts";
import { cfg, host } from "./deps.ts";
import { Die } from "./fail.ts";
import { append } from "./ledger-cmds.ts";
import { text } from "./text.ts";

/** A terminal's owner, as the last "own" line of it says. */
export interface TermOwner { id: string; owner: string; name: string; by: string; t: string }

/** An owner is a mission <project>/<slug> or a project <project>, in the words of a ledger's path. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

/** The file of the owners. */
export const ownersFile = operation({
  label: "terms.file",
  depends: { cfg },
  run: ({ cfg }): string => `${cfg.ledgerDir}/terminals.jsonl`,
});

/** The owner of each terminal that has one now, by its id: the last "own" of it, gone at its "end". A line that does not
 *  read is passed over, as one a crash cut off. */
export const readOwners = operation({
  label: "terms.read",
  depends: { host: host.required, ownersFile, text },
  run: (d): Map<string, TermOwner> => {
    const h = d.host.get(), f = d.ownersFile.run(), t = d.text, held = new Map<string, TermOwner>();
    const body = h.read(f) ?? "";
    for (const raw of body.split("\n")) {
      if (raw.trim() === "") continue;
      let l: unknown;
      try { l = JSON.parse(raw); } catch { continue; }
      const id = t.txt(t.get(l, "id")), kind = t.txt(t.get(l, "kind"));
      if (id === "") continue;
      if (kind === "end") held.delete(id);
      else if (kind === "own") held.set(id, { id, owner: t.txt(t.get(l, "owner")), name: t.txt(t.get(l, "name")), by: t.txt(t.get(l, "by")), t: t.txt(t.get(l, "t")) });
    }
    return held;
  },
});

/** Gives a terminal its owner (again: the last line holds). */
export const ownTerminal = operation({
  label: "terms.own",
  depends: { ownersFile, append, actor, text },
  run: (d, { input, clock }: Operation.Ctx<{ id: string; owner: string; name: string }>): void => {
    if (input.id === "") throw new Die("give the terminal's id");
    if (!OWNER.test(input.owner)) throw new Die(`owner: a mission <project>/<slug> or a project <project>, not "${input.owner}"`);
    d.append.run({ input: { file: d.ownersFile.run(), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "own", id: input.id, owner: input.owner, name: input.name } } });
  },
});

/** Says a terminal is gone: it has no owner from now on. */
export const endTerminal = operation({
  label: "terms.end",
  depends: { ownersFile, append, actor, text },
  run: (d, { input, clock }: Operation.Ctx<{ id: string }>): void => {
    d.append.run({ input: { file: d.ownersFile.run(), line: { t: d.text.iso(clock.currentTimeMillis()), by: d.actor.run(), kind: "end", id: input.id } } });
  },
});
