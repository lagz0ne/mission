import { loadConfig } from "@repo/server/core/config.ts";
import { accountRooms, pickAccount, turnLimits } from "@repo/src/mission/accounts.ts";
import { cfg } from "@repo/src/mission/deps.ts";
import { host } from "@repo/src/mission/deps.ts";
import type { PortAgent } from "@repo/src/mission/types.ts";
import { capsule, createScope, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import type { EnginesChange, EnginesRead, EnginesSaved } from "./account-contract";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { snapshotSaid } from "./profile-cli.server";

// Engines > Defaults and Rolling: the lead's engine as `mission` reads the config file (server/core/config.ts of the
// repo), and rolling as its keeper judges each account (src/mission/accounts.ts), so the page cannot tell another story.
// The shell's MISSION_* overrides are not the server's to see: the page shows the file.

/** The daemon's word on usage, as the keeper reads it (server/daemon-port.ts). */
const usageSaid = z.object({
  providers: z.catch(
    z.array(
      z.object({
        providerId: z.string(),
        status: z.string(),
        error: z.catch(z.string(), ""),
        windows: z.catch(
          z.array(
            z.object({
              id: z.string(),
              usedPct: z.catch(z.nullable(z.number()), null),
              resetsAt: z.catch(z.string(), ""),
            }),
          ),
          [],
        ),
      }),
    ),
    [],
  ),
});

/** The keeper's own judges, in a scope of their own with the config they judge by. */
const judges = capsule({
  label: "engines.judges",
  config: { cfg },
  exports: { accountRooms, pickAccount, turnLimits },
});

/** The daemon's agents, as far as the keeper reads them for a turn that stopped on a usage limit. */
const agentsSaid = z.object({
  entries: z.catch(
    z.array(
      z.object({
        agent: z.object({
          id: z.string(),
          status: z.catch(z.string(), ""),
          provider: z.catch(z.optional(z.string()), undefined),
          lastError: z.catch(z.optional(z.nullable(z.string())), undefined),
          updatedAt: z.catch(z.optional(z.string()), undefined),
          archivedAt: z.catch(z.nullish(z.string()), null),
        }),
      }),
    ),
    [],
  ),
  pageInfo: z.catch(z.object({ nextCursor: z.nullish(z.string()) }), { nextCursor: null }),
});

/** Each agent's account and last error, every page, for the keeper's turnLimits. */
const turnAgents = operation({
  label: "engines.agents",
  depends: { link },
  run: async ({ link }) => {
    const agents: PortAgent[] = [];
    const seen = new Set<string>();
    let cursor: string | null | undefined;
    do {
      const page = agentsSaid.parse(
        await link.call("fetchAgents", [
          {
            filter: { includeBackground: true },
            page: { limit: 200, ...(cursor ? { cursor } : {}) },
          },
        ]),
      );
      // an archived agent is no lead: the keeper's port leaves it out too
      for (const { agent } of page.entries.filter((one) => !one.agent.archivedAt)) {
        agents.push({
          ...agent,
          lastError: agent.lastError ?? undefined,
          title: null,
          labels: {},
          metadata: {},
          workspaceId: null,
          cwd: "",
          createdAt: "",
          background: false,
        });
      }
      cursor = page.pageInfo.nextCursor;
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return agents;
  },
});

/** What a new lead runs on, and its rolling; `failed` when the config file does not read. */
export const enginesRead = operation({
  label: "engines.read",
  input: paseoApi["engines.read"].input,
  depends: { configOf, link, turnAgents },
  run: async ({ configOf, link, turnAgents }, { clock }): Promise<EnginesRead> => {
    const { file, home } = configOf.run();
    let config;
    try {
      config = loadConfig({ HOME: home }, file);
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }

    const cut = config.lead.indexOf("/");
    const lead = {
      provider: cut > 0 ? config.lead.slice(0, cut) : config.lead,
      model: cut > 0 ? config.lead.slice(cut + 1) : "",
    };
    const base = {
      kind: "read",
      lead,
      mode: config.mode,
      thinking: config.thinking,
      ctxMax: config.ctxMax,
    } as const;
    if (!config.rotation) return { ...base, rotation: null };

    const said = usageSaid.safeParse(await link.call("listProviderUsage", []).catch(() => null));
    const usage = said.success
      ? said.data.providers.map((one) => ({
          id: one.providerId,
          status: one.status,
          error: one.error,
          windows: one.windows,
        }))
      : null;
    const now = clock.currentTimeMillis();
    const scope = await createScope({ capsules: [judges({ cfg: { ...config, cacheDir: "" } })] })
      .ready;
    try {
      // a turn that stopped on the usage limit: out until its reset, as the keeper counts it
      const agents = await turnAgents.run().catch(() => []);
      const limits = await scope.run(judges.turnLimits, { input: { agents, now } });

      const rooms = await scope.run(judges.accountRooms, { input: { usage, now, limits } });
      const next = await scope.run(judges.pickAccount, {
        input: { lead: config.lead, usage, now, limits },
      });

      const slash = next.provider.indexOf("/");
      return {
        ...base,
        rotation: {
          switchAt: config.rotation.switchAt,
          rooms,
          next: {
            account: slash > 0 ? next.provider.slice(0, slash) : next.provider,
            why: next.why,
          },
        },
      };
    } finally {
      await scope.close();
    }
  },
});

type Entry = z.infer<typeof snapshotSaid>["entries"][number];

/** Why the lead's account and model are not what the daemon offers ("" when they are). */
const leadWhy = operation({
  label: "engines.offered.lead",
  run: (_, { input }: { input: { on: Entry[]; change: EnginesChange } }) => {
    const { provider, model } = input.change.lead;
    const entry = input.on.find((one) => one.provider === provider);
    if (!entry) return `${provider} is no account that is on here`;

    const has = !model || entry.models.some((one) => one.id === model);
    return has ? "" : `${entry.label ?? provider} has no model ${model}`;
  },
});

/** Why the thinking level or the mode are not what the lead's model and account offer ("" when they are). */
const levelWhy = operation({
  label: "engines.offered.level",
  run: (_, { input }: { input: { entry: Entry; change: EnginesChange } }) => {
    const { entry, change } = input;
    const levels = entry.models.find((one) => one.id === change.lead.model)?.thinkingOptions ?? [];
    if (levels.length && !levels.some((one) => one.id === change.thinking)) {
      return `${change.lead.model} has no thinking level ${change.thinking}`;
    }

    const known = !entry.modes.length || entry.modes.some((one) => one.id === change.mode);
    return known ? "" : `${entry.label ?? entry.provider} has no mode ${change.mode}`;
  },
});

/** Why the rolling is not a list of this daemon's accounts, each once ("" when it is). */
const rollWhy = operation({
  label: "engines.offered.roll",
  run: (_, { input }: { input: { on: Entry[]; change: EnginesChange } }) => {
    const roll = input.change.rotation?.accounts ?? [];
    if (new Set(roll).size !== roll.length) return "An account is in the rolling twice";

    const stray = roll.find((id) => !input.on.some((one) => one.provider === id));
    if (stray) return `${stray} is no account that is on here`;

    // a lead keeps its model when it rolls: each account of the rolling must have it
    const { model } = input.change.lead;
    const lacks = input.on.find(
      (one) => roll.includes(one.provider) && model && !one.models.some((m) => m.id === model),
    );
    return lacks
      ? `${lacks.label ?? lacks.provider} has no model ${model}: a lead that rolls there could not start`
      : "";
  },
});

/** Why a change is not what this server's daemon offers ("" when it is). */
const offered = operation({
  label: "engines.offered",
  depends: { link, leadWhy, levelWhy, rollWhy },
  run: async ({ link, leadWhy, levelWhy, rollWhy }, { input }: { input: EnginesChange }) => {
    const { entries } = snapshotSaid.parse(await link.call("getProvidersSnapshot", [{}]));
    const on = entries.filter((one) => one.enabled !== false);
    const lead = leadWhy.run({ input: { on, change: input } });
    if (lead) return lead;

    const entry = on.find((one) => one.provider === input.lead.provider);
    const level = entry ? levelWhy.run({ input: { entry, change: input } }) : "";
    return level || rollWhy.run({ input: { on, change: input } });
  },
});

/** The config file's text with a change in it: lead, mode, thinking and rotation; the rest as it was. */
const nextConfig = operation({
  label: "engines.next",
  run: (_, { input }: { input: { raw: Record<string, unknown>; change: EnginesChange } }) => {
    const { raw, change } = input;
    const { rotation: _old, ...rest } = raw;
    const lead = change.lead.provider + (change.lead.model ? "/" + change.lead.model : "");
    const next = {
      ...rest,
      lead,
      mode: change.mode,
      thinking: change.thinking,
      ...(change.rotation?.accounts.length ? { rotation: change.rotation } : {}),
    };
    return `${JSON.stringify(next, null, 2)}\n`;
  },
});

/**
 * Writes a change to the mission config file: only lead, mode, thinking and rotation change; the rest of the file
 * stays as it was. The CLI and the rotation keeper read the file at each use, so it holds from the next one.
 */
export const enginesSet = operation({
  label: "engines.set",
  input: paseoApi["engines.set"].input,
  depends: { host: host.required, configOf, offered, nextConfig },
  run: async ({ host, configOf, offered, nextConfig }, { input }): Promise<EnginesSaved> => {
    const why = await offered.run({ input });
    if (why) return { kind: "refused", why };

    const { file, raw } = configOf.run();
    const disk = host.get();
    // a file that is there but does not read is no empty config: writing would lose the rest of it
    if (!raw || (disk.exists(file) && disk.read(file) === null)) {
      return {
        kind: "refused",
        why: `${file} does not read as a JSON object; it is left as it is`,
      };
    }

    const text = nextConfig.run({ input: { raw, change: input } });
    disk.replace(file, text);
    // the disk says nothing when a write fails: read it back
    if (disk.read(file) !== text) return { kind: "refused", why: `Could not write ${file}` };

    return { kind: "saved" };
  },
});
