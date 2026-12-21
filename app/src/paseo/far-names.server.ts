import type { HostWords } from "@repo/server/host-list.ts";
import { operation, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, jsonOf, textOf } from "./own.server";

// The names a linked host answers to in `mission start --host` (server/host-list.ts, joinHosts and findHost): its Paseo
// label, its server id, or the key of the config's `hosts` entry that names it. A ledger's "host: <name>" step keeps the
// name the human gave, so the board finds the host by any of them (bugee xr2 item 8).

/** The config's `hosts`, any shape inside: each entry is read alone, so one odd entry spoils no other. */
const hostsWords = z.object({ hosts: z.record(z.string(), z.unknown()) });

/** One entry's words: the server id it names; "" for none. */
const entryWords = z.object({ serverId: z.catch(z.string(), "") });

/** The config's host entries, as joinHosts takes them, where `mission` reads the config (MISSION_CONFIG, else XDG_CONFIG_HOME's or HOME's). */
export const hostEntries = operation({
  label: "paseo.far.entries",
  depends: { env: daemonEnv, textOf, jsonOf },
  run: async ({ env, textOf, jsonOf }): Promise<HostWords[]> => {
    const file =
      env.MISSION_CONFIG || `${env.XDG_CONFIG_HOME || `${env.HOME ?? ""}/.config`}/mission/config.json`;
    const read = hostsWords.safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    return Object.entries(read.success ? read.data.hosts : {}).map(([key, words]) => ({
      key,
      serverId: entryWords.safeParse(words).data?.serverId ?? "",
      // the board needs only the names: the port and the projects are the CLI's
      port: 0,
      projects: {},
    }));
  },
});

/** A host as Paseo lists it, as joinHosts takes it: its label ("" for none), its server id, whether it is online. */
export type HostRow = { label: string; serverId: string; online: boolean };

/**
 * Each listed host's name, by its server id, as `mission start --host` takes it: the rule of joinHosts in
 * server/host-list.ts, which a page cannot load (it reads the disk); tests/host-names.test.ts holds the two the same.
 * A config entry's key first: one that names a server id is that host's only, one that names none is the host whose
 * label or server id is its key. Else the label, or the server id when another host has that name. An entry whose
 * server id Paseo does not list now is a host too, not listed: its key is taken.
 */
export const hostNames = operation({
  label: "paseo.far.names",
  run: (
    _,
    { input: { words, rows } }: Operation.Ctx<{ words: readonly HostWords[]; rows: readonly HostRow[] }>,
  ) => {
    const used = new Set<string>();
    const by = new Map<string, string>();
    const take = (serverId: string, fits: (one: HostWords) => boolean) => {
      const word = words.find((one) => !used.has(one.key) && fits(one));
      if (word) {
        used.add(word.key);
        by.set(serverId, word.key);
      }
    };
    for (const row of rows) take(row.serverId, (one) => one.serverId === row.serverId);
    for (const row of rows.filter((one) => !by.has(one.serverId))) {
      take(
        row.serverId,
        (one) => one.serverId === "" && (one.key === row.serverId || (row.label !== "" && one.key === row.label)),
      );
    }

    // the config's names first; a label another host has goes by its server id
    const names = new Set(by.values());
    const named = new Map(
      rows.map((row): [string, string] => {
        const key = by.get(row.serverId);
        if (key !== undefined) return [row.serverId, key];

        const name = names.has(row.label || row.serverId) ? row.serverId : row.label || row.serverId;
        names.add(name);
        return [row.serverId, name];
      }),
    );
    // an entry that names a server id Paseo does not list now keeps its name (findHost finds it before a server id)
    for (const word of words.filter((one) => !used.has(one.key) && one.serverId !== "" && !names.has(one.key))) {
      named.set(word.serverId, word.key);
    }
    return named;
  },
});
