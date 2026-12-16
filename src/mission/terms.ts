// Who owns a terminal (mission/terminal, the human 12-16: "those'll be added meta to make sure the project or mission on
// cleanup can also control those properly"). Paseo keeps no metadata on a terminal (TerminalInfoSchema of
// @getpaseo/protocol 0.21.0 has none), so Mission keeps it: one append-only file beside the ledgers, a line "own" when a
// terminal gets its owner and "end" when it goes, as a ledger has claim and free. An owner is a mission (<project>/<slug>)
// or a project (<project>). A live terminal with no line is unmanaged. The file sits at the root of the ledgers, so no
// glob of projects or missions reads it as a ledger.
import { type Operation, operation } from "@tinkered/core";

import { liveLeads } from "./claims.ts";
import { actor, agentIndex, callerMission } from "./ctx.ts";
import { cfg, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { append } from "./ledger-cmds.ts";
import { text } from "./text.ts";
import type { PaseoPort, PortTerminal } from "./types.ts";

export const TERMS_USAGE = "mission terms [--sweep]";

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

/** Ends the live terminals an owner has and their records (retire: the mission's own). Gives the ids it ended. A
 *  terminal Paseo cannot end keeps its record, for a sweep after. */
export const endOwned = operation({
  label: "terms.endOwned",
  depends: { readOwners, endTerminal },
  run: async (d, { input }: Operation.Ctx<{ P: PaseoPort; owner: string }>): Promise<string[]> => {
    const mine = [...d.readOwners.run().values()].filter((x) => x.owner === input.owner);
    if (mine.length === 0 || !input.P.listTerminals || !input.P.killTerminal) return [];
    const live = new Set((await input.P.listTerminals().catch(() => [])).map((x) => x.id)), out: string[] = [];
    for (const x of mine) {
      if (live.has(x.id)) { try { await input.P.killTerminal(x.id); } catch { continue; } out.push(x.id); }
      d.endTerminal.run({ input: { id: x.id } });
    }
    return out;
  },
});

/** Is an owner gone: a mission with no live lead, a project the config no longer has. */
export const ownerGone = operation({
  label: "terms.ownerGone",
  depends: { cfg },
  run: ({ cfg }, { input }: Operation.Ctx<{ owner: string; live: ReadonlyMap<string, string> }>): boolean =>
    input.owner.includes("/") ? !input.live.has(input.owner) : !cfg.projects[input.owner],
});

/** terms [--sweep]: each live terminal, its owner (or unmanaged), its age and name. A lead sees its mission's terminals,
 *  the human all. --sweep ends the terminals whose owner is gone and the records of terminals that are gone; it names
 *  the unmanaged ones and never ends one of them. */
export const cmdTerms = operation({
  label: "cmd.terms",
  depends: { host: host.required, paseo: paseo.required, text, readOwners, endTerminal, callerMission, liveLeads, agentIndex, ownerGone },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), t = d.text, sweep = a[0] === "--sweep";
    if (a.length > (sweep ? 1 : 0)) throw new Die(`terms: ${a.join(" ")} is not an option: ${TERMS_USAGE}`);
    const P = await d.paseo.get().open();
    if (!P.listTerminals) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
    const live = await P.listTerminals().catch((e: unknown) => { throw new PaseoFail(e); }), owners = d.readOwners.run();
    // a lead: only its mission's (the human 12-16: a lead types into a terminal of the human only after a hand-over)
    const me = d.callerMission.run(), lead = /^[^/\n]+\/[^/\n]+$/.test(me);
    const now = clock.currentTimeMillis();
    const row = (x: PortTerminal): string => {
      const o = owners.get(x.id);
      return [x.id, o ? o.owner : "unmanaged", t.askedAgo(x.createdAt || o?.t || "", now) || "-", o?.name || x.name].join("\t");
    };
    if (!sweep) {
      const shown = live.filter((x) => !lead || owners.get(x.id)?.owner === me);
      if (shown.length === 0) { h.say(lead ? `no terminals of ${me}` : "no terminals"); return 0; }
      h.say(["ID", "OWNER", "AGE", "NAME"].join("\t"));
      for (const x of shown) h.say(row(x));
      return 0;
    }
    if (lead) throw new Die("terms --sweep is the human's: it ends the terminals of every mission whose lead is gone");
    // an agent record that does not read makes no lead live: then the sweep ends nothing (it would end every mission's)
    if (d.agentIndex.run().some((x) => x.bad)) throw new Die("an agent record does not read (mission doctor names it): the sweep ends nothing until it does");
    const leads = d.liveLeads.run(), ids = new Set(live.map((x) => x.id));
    let ended = 0, gone = 0;
    for (const o of owners.values()) {
      if (!ids.has(o.id)) { d.endTerminal.run({ input: { id: o.id } }); gone++; continue; }
      if (!d.ownerGone.run({ input: { owner: o.owner, live: leads } })) continue;
      if (!P.killTerminal) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
      await P.killTerminal(o.id).catch((e: unknown) => { throw new PaseoFail(e); });
      d.endTerminal.run({ input: { id: o.id } });
      h.say(`ended ${o.id} (${o.name || "no name"}): its owner ${o.owner} is gone`);
      ended++;
    }
    const loose = live.filter((x) => !owners.has(x.id));
    for (const x of loose) h.say(`unmanaged: ${x.id} (${x.name}), kept: give it an owner or end it`);
    h.say(`sweep: ${ended} ended, ${gone} records of gone terminals closed, ${loose.length} unmanaged`);
    return 0;
  },
});
