import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, jsonOf, textOf } from "./own.server";

// The names a linked host answers to in `mission start --host` (server/host-list.ts, joinHosts and findHost): its Paseo
// label, its server id, or the key of the config's `hosts` entry that names it. A ledger's "host: <name>" step keeps the
// name the human gave, so the board finds the host by any of them (bugee xr2 item 8).

/** The config's `hosts`, any shape inside: each entry is read alone, so one odd entry spoils no other. */
const hostsWords = z.object({ hosts: z.record(z.string(), z.unknown()) });

/** One entry's words: the server id it names; "" for none. */
const entryWords = z.object({ serverId: z.catch(z.string(), "") });

/** A config entry of a host: its key, and the server id it names ("" for none: it names the host whose label is its key). */
export type HostEntryWords = { key: string; serverId: string };

/** The config's host entries, where `mission` reads the config (MISSION_CONFIG, else XDG_CONFIG_HOME's or HOME's). */
export const hostEntries = operation({
  label: "paseo.far.entries",
  depends: { env: daemonEnv, textOf, jsonOf },
  run: async ({ env, textOf, jsonOf }): Promise<HostEntryWords[]> => {
    const file =
      env.MISSION_CONFIG || `${env.XDG_CONFIG_HOME || `${env.HOME ?? ""}/.config`}/mission/config.json`;
    const read = hostsWords.safeParse(jsonOf.run({ input: await textOf.run({ input: file }) }));
    return Object.entries(read.success ? read.data.hosts : {}).map(([key, words]) => ({
      key,
      serverId: entryWords.safeParse(words).data?.serverId ?? "",
    }));
  },
});
