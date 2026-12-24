import { configPath, loadConfig } from "@repo/server/core/config.ts";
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
import { daemonEnv } from "./own.server";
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

/** The config file as a whole: any JSON object. */
const fileSaid = z.record(z.string(), z.unknown());

/** The fallback of the file's rotation, as far as a change keeps it. */
const fallbackOf = z.object({ fallback: z.catch(z.array(z.string()), []) });

/** The config file's text as an object; null when it is not there to read or is not a JSON object. */
const rawOf = operation({
  label: "engines.raw",
  run: (_, { input }: { input: string | null }) => {
    if (input === null) return null;

    try {
      return fileSaid.safeParse(JSON.parse(input)).data ?? null;
    } catch {
      return null;
    }
  },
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

/** Each account's usage as the keeper reads it; null when the daemon does not say. */
const usageOf = operation({
  label: "engines.usage",
  depends: { link },
  run: async ({ link }) => {
    const said = usageSaid.safeParse(await link.call("listProviderUsage", []).catch(() => null));
    if (!said.success) return null;

    return said.data.providers.map((one) => ({
      id: one.providerId,
      status: one.status,
      error: one.error,
      windows: one.windows,
    }));
  },
});

/** What a new lead runs on, and its rolling; `failed` when the config file does not read. */
export const enginesRead = operation({
  label: "engines.read",
  input: paseoApi["engines.read"].input,
  depends: { configOf, usageOf, turnAgents, env: daemonEnv },
  run: async ({ configOf, usageOf, turnAgents, env }, { clock }): Promise<EnginesRead> => {
    const { file, home } = configOf.run();
    let config: ReturnType<typeof loadConfig>;
    try {
      config = loadConfig({ HOME: home }, file);
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }

    // The controller inherits its launcher's environment, independently of the app unit.
    // Keep the app's choice intact for every existing consumer of engines.read.
    const sources = () => {
      const preview = env.APP_ONE_PLACE === "1";
      const standard = configPath({ HOME: home, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME });
      const controller = () => {
        try {
          const current = loadConfig({ HOME: home }, standard);
          return {
            lead: current.lead,
            thinking: current.thinking,
            mode: current.mode,
            accounts: current.rotation?.accounts ?? [],
            fallback: current.rotation?.fallback ?? [],
            switchAt: current.rotation?.switchAt ?? 95,
          };
        } catch {
          return null;
        }
      };
      return preview
        ? {
            sources: {
              appOverride: file !== standard,
              doer: config.doer ?? "",
              reporterThinking: config.reporterThinking,
              appRolling: Boolean(config.rotation),
              controller: controller(),
            },
          }
        : {};
    };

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
      ...sources(),
      // the config's doer cap; the loader fills the command line's default when the file names none
      doerModes: [config.doerModes].flat().filter((one) => typeof one === "string"),
    } as const;
    if (!config.rotation) return { ...base, rotation: null };

    const usage = await usageOf.run();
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
          fallback: config.rotation.fallback ?? [],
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

/** Why a rolling account cannot run the lead's thinking level or mode ("" when each can): a lead keeps both when it rolls. */
const rollLevelWhy = operation({
  label: "engines.offered.rollLevel",
  depends: { levelWhy },
  run: ({ levelWhy }, { input }: { input: { on: Entry[]; change: EnginesChange } }) => {
    const roll = input.change.rotation?.accounts ?? [];
    const whys = input.on
      .filter((one) => roll.includes(one.provider))
      .map((entry) => ({ entry, why: levelWhy.run({ input: { entry, change: input.change } }) }));
    const lacks = whys.find((one) => one.why);
    return lacks
      ? `${lacks.entry.label ?? lacks.entry.provider}: ${lacks.why}; a lead that rolls there could not start`
      : "";
  },
});

/** Why the fallback is not a list of this daemon's accounts outside the rolling, each once ("" when it is). */
const fallbackWhy = operation({
  label: "engines.offered.fallback",
  run: (_, { input }: { input: { on: Entry[]; change: EnginesChange } }) => {
    const roll = input.change.rotation?.accounts ?? [];
    const fallback = input.change.rotation?.fallback ?? [];
    if (new Set(fallback).size !== fallback.length) return "An account is in the fallback twice";

    const both = fallback.find((id) => roll.includes(id));
    if (both) return `${both} is in the rolling: a fallback is an account outside it`;

    // the lead takes the fallback's own defaults there, so its model need not match
    const stray = fallback.find((id) => !input.on.some((one) => one.provider === id));
    return stray ? `${stray} is no account that is on here` : "";
  },
});

/** Why a change is not what this server's daemon offers ("" when it is). */
const offered = operation({
  label: "engines.offered",
  depends: { link, leadWhy, levelWhy, rollWhy, rollLevelWhy, fallbackWhy },
  run: async (
    { link, leadWhy, levelWhy, rollWhy, rollLevelWhy, fallbackWhy },
    { input }: { input: EnginesChange },
  ) => {
    const { entries } = snapshotSaid.parse(await link.call("getProvidersSnapshot", [{}]));
    const on = entries.filter((one) => one.enabled !== false);
    const lead = leadWhy.run({ input: { on, change: input } });
    if (lead) return lead;

    const entry = on.find((one) => one.provider === input.lead.provider);
    const level = entry ? levelWhy.run({ input: { entry, change: input } }) : "";
    const checks = [rollWhy, rollLevelWhy, fallbackWhy];
    return (
      level ||
      checks.map((check) => check.run({ input: { on, change: input } })).find(Boolean) ||
      ""
    );
  },
});

/** The rotation a change writes: a change that says no fallback keeps the file's; an empty one takes it out. */
const rotationNext = operation({
  label: "engines.next.rotation",
  run: (_, { input }: { input: { old: unknown; change: EnginesChange } }) => {
    const { rotation } = input.change;
    if (!rotation?.accounts.length) return null;

    const fallback = rotation.fallback ?? fallbackOf.safeParse(input.old).data?.fallback ?? [];
    const { fallback: _said, ...rest } = rotation;
    return fallback.length ? { ...rest, fallback } : rest;
  },
});

/** The config file's text with a change in it: lead, mode, thinking and rotation; the rest as it was. */
const nextConfig = operation({
  label: "engines.next",
  depends: { rotationNext },
  run: (
    { rotationNext },
    { input }: { input: { raw: Record<string, unknown>; change: EnginesChange } },
  ) => {
    const { raw, change } = input;
    const { rotation: old, ...rest } = raw;
    const lead = change.lead.provider + (change.lead.model ? "/" + change.lead.model : "");
    const rotation = rotationNext.run({ input: { old, change } });

    const next = {
      ...rest,
      lead,
      mode: change.mode,
      thinking: change.thinking,
      ...(rotation ? { rotation } : {}),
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
  depends: { host: host.required, configOf, offered, nextConfig, rawOf },
  run: async ({ host, configOf, offered, nextConfig, rawOf }, { input }): Promise<EnginesSaved> => {
    const why = await offered.run({ input });
    if (why) return { kind: "refused", why };

    const { file } = configOf.run();
    const disk = host.get();
    // one read, and the change goes into what it read: a file that is there but does not read is no empty config,
    // and writing would lose the rest of it
    const before = disk.exists(file) ? disk.read(file) : "{}";
    const raw = rawOf.run({ input: before });
    if (!raw) {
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
