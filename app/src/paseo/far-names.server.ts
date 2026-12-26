import type { HostWords } from "@repo/server/host-list.ts";
import { operation, type Operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, jsonOf, textOf } from "./own.server";

// The names a linked host answers to in `mission start --host` (server/host-list.ts, joinHosts and findHost): its Paseo
// label, its server id, or the key of the config's `hosts` entry that names it. A ledger's "host: <name>" step keeps the
// name the human gave, so the board finds the host by any of them (bugee xr2 item 8).

/** The config's `hosts`, any shape inside: each entry is read alone, so one odd entry spoils no other. */
const hostsWords = z.object({ hosts: z.record(z.string(), z.unknown()) });

/**
 * One entry's words: the server id it names; "" for none; each project's folder there; and the day the server was
 * switched off for good, if it was.
 */
const entryWords = z.object({
  serverId: z.catch(z.string(), ""),
  projects: z.catch(z.record(z.string(), z.unknown()), {}),
  switchedOff: z.optional(z.unknown()),
});

/** A config's host entry, with the day its server was switched off (YYYY-MM-DD, UTC); none while it is on. */
export type HostEntry = HostWords & { off?: string };

/** An entry's day, when it is a real one; any other word counts as none, and the server's log names it, once. */
const offEntry = resource({
  label: "paseo.far.offEntry",
  factory: () => {
    const said = new Set<string>();
    const real = z.iso.date();
    return (key: string, word: unknown): { off?: string } => {
      if (word === undefined) return {};
      const day = real.safeParse(word);
      if (day.success) return { off: day.data };

      const line = `mission config: hosts "${key}": switchedOff ${JSON.stringify(word)} is no day (YYYY-MM-DD), so the server counts as on`;
      if (!said.has(line)) console.warn(line);
      said.add(line);
      return {};
    };
  },
});

/** The config's host entries, as joinHosts takes them, where `mission` reads the config (MISSION_CONFIG, else XDG_CONFIG_HOME's or HOME's). */
export const hostEntries = operation({
  label: "paseo.far.entries",
  depends: { env: daemonEnv, textOf, jsonOf, offEntry },
  run: async ({ env, textOf, jsonOf, offEntry }): Promise<HostEntry[]> => {
    const file =
      env.MISSION_CONFIG ||
      `${env.XDG_CONFIG_HOME || `${env.HOME ?? ""}/.config`}/mission/config.json`;
    const read = hostsWords.safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    // an entry that is no object is skipped, as hostWordsOf skips it
    const entries = Object.entries(read.success ? read.data.hosts : {}).filter(
      ([, words]) => typeof words === "object" && words !== null,
    );
    return entries.map(([key, words]) => {
      const read = entryWords.safeParse(words).data;
      // a folder is a whole path, as hostWordsOf takes it
      const projects = Object.entries(read?.projects ?? {}).flatMap(([name, dir]) =>
        typeof dir === "string" && dir.startsWith("/") ? [[name, dir] as const] : [],
      );
      return {
        key,
        serverId: read?.serverId ?? "",
        // the port is the CLI's
        port: 0,
        projects: Object.fromEntries(projects),
        ...offEntry(key, read?.switchedOff),
      };
    });
  },
});

/**
 * The name of a server that was switched off while its entry still lists this project; "" for none. `mission new` with
 * no --host can pick it, as the command does not read the day.
 */
export const offPicked = operation({
  label: "paseo.far.offPicked",
  depends: { hostEntries },
  run: async ({ hostEntries }, { input: project }: Operation.Ctx<string>) => {
    const entries = await hostEntries.run();
    return entries.find((one) => one.off && Object.hasOwn(one.projects, project))?.key ?? "";
  },
});

/** A host as Paseo lists it, as joinHosts takes it: its label ("" for none), its server id, whether it is online. */
export type HostRow = { label: string; serverId: string; online: boolean };

/** A host as `mission start --host` names it: its name, its server id, whether Paseo lists it now; the day it went off. */
export type HostName = { name: string; serverId: string; listed: boolean; off?: string };

/**
 * Each host's name as `mission start --host` takes it, in joinHosts' order (findHost takes the first that fits): the rule of joinHosts in
 * server/host-list.ts, which a page cannot load (it reads the disk); tests/host-names.test.ts holds the two the same.
 * A config entry's key first: one that names a server id is that host's only, one that names none is the host whose
 * label or server id is its key. Else the label, or the server id when another host has that name. An entry whose
 * server id Paseo does not list now is a host too, not listed: its key is taken. So is one that was switched off and
 * names no server id: its missions still name it, and its name stands for its id.
 */
export const hostNames = operation({
  label: "paseo.far.names",
  run: (
    _,
    {
      input: { words, rows },
    }: Operation.Ctx<{ words: readonly HostEntry[]; rows: readonly HostRow[] }>,
  ) => {
    const used = new Set<string>();
    const by = new Map<string, HostEntry>();
    const take = (serverId: string, fits: (one: HostEntry) => boolean) => {
      const word = words.find((one) => !used.has(one.key) && fits(one));
      if (word) {
        used.add(word.key);
        by.set(serverId, word);
      }
    };
    for (const row of rows) take(row.serverId, (one) => one.serverId === row.serverId);
    for (const row of rows.filter((one) => !by.has(one.serverId))) {
      take(
        row.serverId,
        (one) =>
          one.serverId === "" &&
          (one.key === row.serverId || (row.label !== "" && one.key === row.label)),
      );
    }

    // the config's names first; a label another host has goes by its server id
    const names = new Set([...by.values()].map((word) => word.key));
    const listed = rows.map((row): HostName => {
      const word = by.get(row.serverId);
      if (word) return { name: word.key, serverId: row.serverId, listed: true, off: word.off };

      const name = names.has(row.label || row.serverId) ? row.serverId : row.label || row.serverId;
      names.add(name);
      return { name, serverId: row.serverId, listed: true };
    });
    // an entry no listed host took that names a server id: a host not listed now, its name kept (findHost finds it)
    const kept = words
      .filter((one) => !used.has(one.key) && (one.serverId || one.off) && !names.has(one.key))
      .map((one): HostName => ({
        name: one.key,
        serverId: one.serverId || one.key,
        listed: false,
        off: one.off,
      }));
    return [...listed, ...kept];
  },
});
