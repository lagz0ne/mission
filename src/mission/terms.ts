// Who owns a terminal (mission/terminal, the human 12-16: "those'll be added meta to make sure the project or mission on
// cleanup can also control those properly"). Paseo keeps no metadata on a terminal (TerminalInfoSchema of
// @getpaseo/protocol 0.21.0 has none), so Mission keeps it: one append-only file beside the ledgers, a line "own" when a
// terminal gets its owner and "end" when it goes, as a ledger has claim and free. An owner is a mission (<project>/<slug>)
// or a project (<project>). A live terminal with no line is unmanaged. A line "hand" gives the keys of a terminal to a
// mission (to "" takes them back): the human, 12-16, "Lead types into my terminal only after I hand it over". The file sits at the root of the ledgers, so no
// glob of projects or missions reads it as a ledger.
import { type Operation, operation } from "@tinkered/core";

import { liveLeads } from "./claims.ts";
import { actor, agentIndex, callerMission } from "./ctx.ts";
import { caller, cfg, host, paseo } from "./deps.ts";
import { Die, PaseoFail } from "./fail.ts";
import { append } from "./ledger-cmds.ts";
import { text } from "./text.ts";
import type { PaseoPort, PortTerminal } from "./types.ts";

export const TERMS_USAGE = "mission terms [--sweep | --read <terminal> | --keys <terminal> <text> [--enter]]";

/** A terminal's owner, as the last "own" line of it says. */
export interface TermOwner { id: string; owner: string; name: string; by: string; t: string; handedTo: string }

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
      const was = held.get(id);
      if (kind === "end") held.delete(id);
      else if (kind === "own") held.set(id, { id, owner: t.txt(t.get(l, "owner")), name: t.txt(t.get(l, "name")), by: t.txt(t.get(l, "by")), t: t.txt(t.get(l, "t")), handedTo: was?.handedTo ?? "" });
      else if (kind === "hand" && was) held.set(id, { ...was, handedTo: t.txt(t.get(l, "to")) });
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

/** May the caller use a terminal's screen and keys: the human may; a lead, only one its mission owns (it opened it with
 *  mission term) or one the human handed to its mission. */
export const mayUse = operation({
  label: "terms.mayUse",
  run: (_, { input }: Operation.Ctx<{ human: boolean; me: string; o: TermOwner | undefined }>): boolean =>
    input.human || (input.me !== "" && input.o !== undefined && (input.o.owner === input.me || input.o.handedTo === input.me)),
});

/** terms [--sweep | --read <id> | --keys <id> <text> [--enter]]: each live terminal, its owner (or unmanaged), its age and
 *  name; a lead sees the ones it may use. --sweep (the human's) ends the terminals whose owner is gone and the records of
 *  terminals that are gone; it names the unmanaged ones and never ends one of them. --read prints what a terminal shows;
 *  --keys types into it (--enter: and Enter); a lead only into one it may use. */
export const cmdTerms = operation({
  label: "cmd.terms",
  depends: { caller, host: host.required, paseo: paseo.required, text, readOwners, endTerminal, callerMission, liveLeads, agentIndex, ownerGone, mayUse },
  run: async (d, { input: a, clock }: Operation.Ctx<string[]>): Promise<number> => {
    const h = d.host.get(), t = d.text, verb = a[0] ?? "";
    const enter = verb === "--keys" && a[3] === "--enter";
    const fit = verb === "" ? a.length === 0 : verb === "--sweep" ? a.length === 1 : verb === "--read" ? a.length === 2 : verb === "--keys" ? a.length === (enter ? 4 : 3) : false;
    if (!fit) throw new Die(`terms: ${a.join(" ")} is not an option: ${TERMS_USAGE}`);
    const P = await d.paseo.get().open();
    if (!P.listTerminals) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
    const live = await P.listTerminals().catch((e: unknown) => { throw new PaseoFail(e); }), owners = d.readOwners.run();
    // a lead: only what it may use (the human 12-16: a lead types into a terminal of the human only after a hand-over)
    // the human runs it with no agent id; an agent with no mission may use no terminal
    const human = d.caller.agentId === "" && !d.caller.remote;
    const who = human ? "" : d.callerMission.run(), me = /^[^/\n]+\/[^/\n]+$/.test(who) ? who : "";
    const may = (o: TermOwner | undefined): boolean => d.mayUse.run({ input: { human, me, o } });
    const now = clock.currentTimeMillis();
    const row = (x: PortTerminal): string => {
      const o = owners.get(x.id);
      const owner = o ? (o.handedTo !== "" ? `${o.owner} (handed to ${o.handedTo})` : o.owner) : "unmanaged";
      return [x.id, owner, t.askedAgo(x.createdAt || o?.t || "", now) || "-", o?.name || x.name].join("\t");
    };
    if (verb === "--read" || verb === "--keys") {
      const id = a[1] ?? "", x = live.find((y) => y.id === id);
      if (!x) throw new Die(`no live terminal ${id}: mission terms lists them`);
      if (!may(owners.get(id))) throw new Die(`terminal ${id} is not ${me || "your mission"}'s: the human hands it over from the Terminals list of the Mission app`);
      if (verb === "--read") {
        if (!P.captureTerminal) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
        const lines = await P.captureTerminal(id).catch((e: unknown) => { throw new PaseoFail(e); });
        for (const l of lines) h.say(l.replace(/\s+$/, ""));
        return 0;
      }
      if (!P.typeTerminal) throw new Die("this way to Paseo has no terminals: run the mission bin on the daemon");
      await P.typeTerminal(id, (a[2] ?? "") + (enter ? "\r" : "")).catch((e: unknown) => { throw new PaseoFail(e); });
      h.say(`sent to ${id}`);
      return 0;
    }
    if (verb === "") {
      const shown = live.filter((x) => may(owners.get(x.id)));
      if (shown.length === 0) { h.say(human ? "no terminals" : `no terminals of ${me || "your mission"}`); return 0; }
      h.say(["ID", "OWNER", "AGE", "NAME"].join("\t"));
      for (const x of shown) h.say(row(x));
      return 0;
    }
    if (!human) throw new Die("terms --sweep is the human's: it ends the terminals of every mission whose lead is gone");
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
