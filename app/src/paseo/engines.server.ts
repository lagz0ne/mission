import { type Config, loadConfig } from "@repo/server/core/config.ts";
import {
  type AccountRoom,
  accountRooms,
  heartbeatAnswers,
  heartbeatOuts,
  modelOuts,
  refusalOuts,
  startAccount,
  turnLimits,
} from "@repo/src/mission/accounts.ts";
import { cfg, host, hostOf } from "@repo/src/mission/deps.ts";
import type { PortAgent } from "@repo/src/mission/types.ts";
import { capsule, createScope, operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { configChange, configOf, doerOnlyWrong, env } from "@/board/page.server";

import type { EnginesChange, EnginesRead, EnginesSaved, EnginesWords } from "./account-contract";
import { probesFile } from "./account-probes.server";
import { accountReasons } from "./account-reasons.server";
import { usageOf } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { settingsSaid, snapshotSaid } from "./profile-cli.server";
import type { Source } from "./profile-usage.server";
import { roleSupport } from "./roles.server";

// Engines > Defaults and Rolling: the lead's engine as `mission` reads the config file (server/core/config.ts of the
// repo), and rolling as its keeper judges each account (src/mission/accounts.ts), so the page cannot tell another story.
// The shell's MISSION_* overrides are not the server's to see: the page shows the file.

/** The rotation of the file, as far as a change keeps it: its other keys, and its fallback. */
const rotationSaid = z.catch(z.record(z.string(), z.unknown()), {});

const fallbackSaid = z.catch(z.array(z.string()), []);

/** A lead as the config names it ("account/model", or an account alone), in its two parts. */
const leadParts = operation({
  label: "engines.lead",
  run: (_, { input }: { input: string }) => {
    const cut = input.indexOf("/");
    return cut > 0
      ? { provider: input.slice(0, cut), model: input.slice(cut + 1) }
      : { provider: input, model: "" };
  },
});

/** What a change writes, as the config file has it now, with the loader's defaults; null when the file does not read. */
const fileWords = operation({
  label: "engines.words",
  depends: { configOf, leadParts },
  run: ({ configOf, leadParts }): EnginesWords | null => {
    const { file, home } = configOf.run();
    try {
      const { lead, mode, thinking, rotation } = loadConfig({ HOME: home }, file);
      return {
        lead: leadParts.run({ input: lead }),
        mode,
        thinking,
        rotation: rotation ? { ...rotation, fallback: rotation.fallback ?? [] } : null,
      };
    } catch {
      return null;
    }
  },
});

/** The keeper's own judges, in a scope of their own with the config they judge by. */
const judges = capsule({
  label: "engines.judges",
  config: { cfg, host: host.required },
  exports: {
    accountRooms,
    startAccount,
    turnLimits,
    heartbeatOuts,
    heartbeatAnswers,
    modelOuts,
    refusalOuts,
  },
});

/** The command's own port to a daemon, loaded at the first read: a browser test that imports this file has no disk. */
const daemonPort = resource({
  label: "module:command-port",
  factory: () => import("./command-port.mjs"),
});

// The command's port keeps the turn facts. Keep the original usage scope too, so a
// change of login during the read discards the answer without a second list of agents.
const sources = z.object({
  entries: z.array(
    z.object({
      agent: z.object({
        id: z.string(),
        provider: z.string(),
        status: z.string(),
        updatedAt: z.nullish(z.string()),
        archivedAt: z.nullish(z.string()),
        usageScopeKey: z.nullish(z.string()),
      }),
    }),
  ),
});

const turnAgents = operation({
  label: "engines.agents",
  depends: { link, daemonPort },
  run: async ({ link, daemonPort }) => {
    const rows: Source[] = [];
    const port = daemonPort.portOn({
      fetchAgents: async (ask: unknown) => {
        const page = await link.call("fetchAgents", [ask]);
        for (const { agent } of sources.safeParse(page).data?.entries ?? []) {
          if (!agent.archivedAt) rows.push(agent);
        }
        return page;
      },
    });
    return { agents: await port.agents("all"), rows };
  },
});

/** Loaded when the server first asks for a token's room: a page that imports the server's side (a browser test) has no disk. */
const tokenRoom = resource({
  label: "module:token-room",
  factory: async () => {
    const { tokenKeys, withTokenRoom } = await import("@repo/server/token-room.ts");
    return { tokenKeys, withTokenRoom };
  },
});

/** Each account's settings in the daemon's config, for the two reads below; undefined when it does not read. */
const settingsOf = operation({
  label: "engines.settings",
  depends: { link },
  run: async ({ link }) => {
    const said = settingsSaid.safeParse(await link.call("getDaemonConfig", []).catch(() => null));
    return said.success ? (said.data.config.providers ?? {}) : undefined;
  },
});

/** The accounts this daemon has on; null when it does not say (then each may be). */
const onHere = operation({
  label: "engines.on",
  depends: { link },
  run: async ({ link }) => {
    const said = snapshotSaid.safeParse(
      await link.call("getProvidersSnapshot", [{}]).catch(() => null),
    );
    if (!said.success) return null;

    return said.data.entries.filter((one) => one.enabled !== false).map((one) => one.provider);
  },
});

type Pick = { config: Config; rows: Source[]; agents: PortAgent[]; now: number };

/**
 * What the command knows when it picks a new lead's account (src/mission/lead-cmds.ts, spawnLead), beside its usage and
 * its agents: the accounts this daemon has on, what each is built on, and a token's room from the app's own probe.
 */
const pickFacts = operation({
  label: "engines.next.facts",
  depends: { settingsOf, onHere, probesFile, tokenRoom, usageOf },
  run: async (
    { settingsOf, onHere, probesFile, tokenRoom, usageOf },
    { input: { config, rows, now } }: { input: Pick },
  ) => {
    const [have, sets] = await Promise.all([onHere.run(), settingsOf.run()]);
    if (!sets) return { have, usage: null, bases: undefined };

    const providers = Object.fromEntries(
      Object.entries(sets).map(([id, { enabled, extends: base, env }]) => [
        id,
        {
          enabled,
          extends: base,
          env: { CLAUDE_CONFIG_DIR: env?.CLAUDE_CONFIG_DIR, CODEX_HOME: env?.CODEX_HOME },
        },
      ]),
    );
    const usage = (await usageOf.run({ input: { agents: rows, providers } })) ?? null;

    const bases = Object.fromEntries(
      Object.entries(sets).flatMap(([id, set]) => (set.extends ? [[id, set.extends]] : [])),
    );
    const ids = [...(config.rotation?.accounts ?? []), ...(config.rotation?.fallback ?? [])];
    const keys = await tokenRoom.tokenKeys(sets, ids, true);
    return {
      have,
      bases,
      usage: await tokenRoom.withTokenRoom(probesFile.run(), keys, usage, now),
    };
  },
});

// The picker quotes provider errors, which can include a path or account details.
// Only these labels and a reset time may leave the server.
const reasons = resource({
  label: "engines.reasons",
  depends: { accountReasons },
  factory: ({ accountReasons }) => {
    const room = (one: AccountRoom, have: string[] | null) => {
      const back = z.iso.datetime({ offset: true }).safeParse(one.back).data ?? "";
      if (have && !have.includes(one.id)) {
        return { ...one, back, out: true, why: "Not on this server" };
      }

      const limited =
        !one.why.startsWith("heartbeat failed:") &&
        (!!back || one.why.endsWith(" full") || one.why.endsWith(" limit"));
      const why = one.out ? accountReasons.reason(one.why, limited) : "";
      return { ...one, back, why };
    };
    const next = (account: string, reason: string, rooms: AccountRoom[]) => {
      if (!reason) return "";
      if (reason.startsWith("what the accounts are built on")) {
        return "Couldn’t read the account types.";
      }
      return rooms.find((one) => one.id === account)?.why || "No eligible account has room.";
    };
    return { room, next };
  },
});

/** How each rolling account stands, and the account a new lead starts on: the command's own pick, from the same facts. */
const judged = operation({
  label: "engines.judged",
  depends: { host: host.required, pickFacts, reasons, leadParts },
  run: async ({ host, pickFacts, reasons, leadParts }, { input }: { input: Pick }) => {
    const { config, agents, now } = input;
    const facts = await pickFacts.run({ input });

    // Both pairs of judges must see the same files. A missing file means no history,
    // as in the command. If a file cannot be read, do not guess the next account.
    const files = new Map<string, string | null>();
    let unreadable = false;
    const backend = resource({
      label: "engines.judges.disk",
      factory: () => ({
        ...host.get(),
        read: (path: string) => {
          if (files.has(path)) return files.get(path) ?? null;
          let text = null;
          try {
            text = host.get().read(path, true);
            if (text !== null) {
              const value: unknown = JSON.parse(text);
              if (!value || typeof value !== "object" || Array.isArray(value)) unreadable = true;
            }
          } catch {
            unreadable = true;
          }
          files.set(path, text);
          return text;
        },
      }),
    });
    const scope = await createScope({
      capsules: [judges({ cfg: { ...config, cacheDir: "" }, host: hostOf({ backend }) })],
    }).ready;
    try {
      // a turn that stopped on the usage limit: out until its reset, as the keeper counts it
      const limits = scope.run(judges.turnLimits, { input: { agents, now } });

      // and what the controller found out on this daemon
      const home = { input: { host: "home", now } };
      const beats = scope.run(judges.heartbeatOuts, home);
      const models = scope.run(judges.modelOuts, home);
      const refusals = scope.run(judges.refusalOuts, home);
      const answered = scope.run(judges.heartbeatAnswers, home);

      const known = { ...facts, now, limits: [...limits, ...beats, ...models, ...refusals] };
      // A regular lead, never the project chat (slug "reporter").
      const next = unreadable
        ? null
        : scope.run(judges.startAccount, { input: { ...known, slug: "", answered } });

      // each account of the rolling keeps its place in it, also one that is not on here: the pick leaves that one out
      const model = config.lead.split("/").slice(1).join("/");
      const all = { input: { ...known, model, have: null } };
      const rooms = scope.run(judges.accountRooms, all).map((one) => reasons.room(one, facts.have));

      if (!next) {
        return { rooms, next: { account: null, why: "Couldn’t read Mission’s account checks." } };
      }
      const account = leadParts.run({ input: next.provider }).provider;
      return { rooms, next: { account, why: reasons.next(account, next.why, rooms) } };
    } finally {
      await scope.close();
    }
  },
});

/** What a new lead runs on, and its rolling; `failed` when the config file does not read. */
export const enginesRead = operation({
  label: "engines.read",
  input: paseoApi["engines.read"].input,
  depends: { configOf, env, leadParts, turnAgents, judged, roleSupport, doerOnlyWrong },
  run: async (
    { configOf, env, leadParts, turnAgents, judged, roleSupport, doerOnlyWrong },
    { clock },
  ): Promise<EnginesRead> => {
    const { file, home, raw } = configOf.run();
    // not the parser's own word: it can hold a piece of the file, and a tab gets no key of it that is not shown here
    const unread = { kind: "failed", error: "Couldn’t read the settings file." } as const;
    if (!raw) return unread;

    const named = doerOnlyWrong.run({ input: raw });
    if (named) return { kind: "failed", error: named.wrong, wrong: true };

    let config;
    try {
      config = loadConfig({ HOME: home, MISSION_LEDGER_DIR: env.MISSION_LEDGER_DIR }, file);
    } catch {
      return unread;
    }

    const doerDefault = (current: Config) =>
      current.doerMode &&
      current.doerModes?.includes(current.doerMode) &&
      roleSupport.run({ input: raw }).includes("doerMode")
        ? { doerMode: current.doerMode }
        : {};
    const base = {
      kind: "read",
      lead: leadParts.run({ input: config.lead }),
      mode: config.mode,
      thinking: config.thinking,
      ctxMax: config.ctxMax,
      // the config's doer cap; the loader fills the command line's default when the file names none
      ...(config.doer ? { doerProvider: leadParts.run({ input: config.doer }).provider } : {}),
      ...doerDefault(config),
      ...(config.doerOnly ? { doerOnly: Object.keys(config.doerOnly) } : {}),
      doerModes: [config.doerModes].flat().filter((one) => typeof one === "string"),
    } as const;
    if (!config.rotation) return { ...base, rotation: null };

    const { agents, rows } = await turnAgents.run().catch(() => ({ agents: [], rows: [] }));
    const now = clock.currentTimeMillis();
    const { rooms, next } = await judged.run({ input: { config, rows, agents, now } });

    return {
      ...base,
      rotation: {
        switchAt: config.rotation.switchAt,
        fallback: config.rotation.fallback ?? [],
        rooms,
        next,
      },
    };
  },
});

type Entry = z.infer<typeof snapshotSaid>["entries"][number];

/** The accounts that are on, the change, and the account ids the file names now: those may stay when they are off here. */
type Offer = { on: Entry[]; change: EnginesChange; named: { lead: string; roll: string[] } };

/** Why the lead's account and model are not what the daemon offers ("" when they are). */
const leadWhy = operation({
  label: "engines.offered.lead",
  run: (_, { input }: { input: Offer }) => {
    const { provider, model } = input.change.lead;
    const entry = input.on.find((one) => one.provider === provider);
    if (!entry && provider === input.named.lead) return "";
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

/** The first of these ids that is no account of this daemon, and not one the file names already. */
const strayOf = operation({
  label: "engines.offered.stray",
  run: (_, { input: { ids, offer } }: { input: { ids: readonly string[]; offer: Offer } }) =>
    ids.find(
      (id) => !offer.named.roll.includes(id) && !offer.on.some((one) => one.provider === id),
    ),
});

/** Why the rolling is not a list of this daemon's accounts, each once ("" when it is). */
const rollWhy = operation({
  label: "engines.offered.roll",
  depends: { strayOf },
  run: ({ strayOf }, { input }: { input: Offer }) => {
    const roll = input.change.rotation?.accounts ?? [];
    if (new Set(roll).size !== roll.length) return "An account is in the rolling twice";

    const stray = strayOf.run({ input: { ids: roll, offer: input } });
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
  run: ({ levelWhy }, { input }: { input: Offer }) => {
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
  depends: { strayOf },
  run: ({ strayOf }, { input }: { input: Offer }) => {
    const roll = input.change.rotation?.accounts ?? [];
    const fallback = input.change.rotation?.fallback ?? [];
    if (new Set(fallback).size !== fallback.length) return "An account is in the fallback twice";

    const both = fallback.find((id) => roll.includes(id));
    if (both) return `${both} is in the rolling: a fallback is an account outside it`;

    // the lead takes the fallback's own defaults there, so its model need not match
    const stray = strayOf.run({ input: { ids: fallback, offer: input } });
    return stray ? `${stray} is no account that is on here` : "";
  },
});

/** The account ids the config file names now: the lead's, and those of the rolling and its fallback. */
const namedIds = operation({
  label: "engines.offered.named",
  depends: { fileWords },
  run: ({ fileWords }): Offer["named"] => {
    const now = fileWords.run();
    if (!now) return { lead: "", roll: [] };

    const { accounts = [], fallback = [] } = now.rotation ?? {};
    return { lead: now.lead.provider, roll: [...accounts, ...fallback] };
  },
});

/** Why a change is not what this server's daemon offers ("" when it is). */
const offered = operation({
  label: "engines.offered",
  depends: { link, namedIds, leadWhy, levelWhy, rollWhy, rollLevelWhy, fallbackWhy },
  run: async (
    { link, namedIds, leadWhy, levelWhy, rollWhy, rollLevelWhy, fallbackWhy },
    { input }: { input: EnginesChange },
  ) => {
    const { entries } = snapshotSaid.parse(await link.call("getProvidersSnapshot", [{}]));
    const on = entries.filter((one) => one.enabled !== false);
    const offer = { on, change: input, named: namedIds.run() };
    const lead = leadWhy.run({ input: offer });
    if (lead) return lead;

    const entry = on.find((one) => one.provider === input.lead.provider);
    const level = entry ? levelWhy.run({ input: { entry, change: input } }) : "";
    const checks = [rollWhy, rollLevelWhy, fallbackWhy];
    return level || checks.map((check) => check.run({ input: offer })).find(Boolean) || "";
  },
});

/** Whether a rotation of the file has no accounts: rolling is off there already, and what else it holds stays. */
const rollingOff = z.looseObject({ accounts: z.optional(z.array(z.unknown()).check(z.length(0))) });

/**
 * The rotation a change writes: the file's other keys stay; a change that says no fallback keeps the file's, an empty
 * one takes it out. Rolling off: null, so the key goes, but for one that was off with the key there.
 */
const rotationNext = operation({
  label: "engines.next.rotation",
  run: (_, { input }: { input: { old: unknown; change: EnginesChange } }) => {
    const { rotation } = input.change;
    if (!rotation?.accounts.length) return rollingOff.safeParse(input.old).data ?? null;

    const { fallback: had, ...kept } = rotationSaid.parse(input.old);
    const { fallback = fallbackSaid.parse(had), ...said } = rotation;
    return { ...kept, ...said, ...(fallback.length ? { fallback } : {}) };
  },
});

/** What the config file holds with a change in it: lead, mode, thinking and rotation; the rest as it was, in its order. */
const nextConfig = operation({
  label: "engines.next",
  depends: { rotationNext },
  run: (
    { rotationNext },
    { input }: { input: { raw: Record<string, unknown>; change: EnginesChange } },
  ) => {
    const { raw, change } = input;
    const { rotation: old, ...rest } = raw;
    const said = {
      lead: change.lead.provider + (change.lead.model ? "/" + change.lead.model : ""),
      mode: change.mode,
      thinking: change.thinking,
    };

    // rolling off: the key goes, so mission reads no rotation
    const rotation = rotationNext.run({ input: { old, change } });
    return rotation ? { ...raw, ...said, rotation } : { ...rest, ...said };
  },
});

/** Why a change gives a provider that is for doers only other work ("" when it does not). */
const doersWhy = operation({
  label: "engines.next.doerOnly",
  depends: { configOf, nextConfig, doerOnlyWrong },
  run: ({ configOf, nextConfig, doerOnlyWrong }, { input: change }: { input: EnginesChange }) => {
    const { raw } = configOf.run();
    if (!raw) return "";
    return doerOnlyWrong.run({ input: nextConfig.run({ input: { raw, change } }) })?.why ?? "";
  },
});

/** Whether the file still says what the page read before the change; a change that does not name that is taken as it is. */
const stillSaid = operation({
  label: "engines.still",
  depends: { fileWords },
  run: ({ fileWords }, { input: was }: { input: EnginesWords | undefined }) => {
    if (!was) return true;

    const now = fileWords.run();
    if (!now) return false;

    const [says, said] = [now, was].map(({ lead, mode, thinking, rotation }) => {
      const roll = rotation && [rotation.switchAt, rotation.accounts, rotation.fallback];
      return JSON.stringify([lead.provider, lead.model, mode, thinking, roll]);
    });
    return says === said;
  },
});

/**
 * Writes a change to the mission config file: only lead, mode, thinking and rotation change; the rest of the file
 * stays as it was. The CLI and the rotation keeper read the file at each use, so it holds from the next one.
 */
export const enginesSet = operation({
  label: "engines.set",
  input: paseoApi["engines.set"].input,
  depends: { configChange, offered, doersWhy, nextConfig, stillSaid },
  run: async (
    { configChange, offered, doersWhy, nextConfig, stillSaid },
    { input },
  ): Promise<EnginesSaved> => {
    const changed = {
      kind: "refused",
      why: "The defaults changed in the meantime. Try again.",
      changed: true,
    } as const;
    if (!stillSaid.run({ input: input.was })) return changed;

    const why = doersWhy.run({ input }) || (await offered.run({ input }));
    if (why) return { kind: "refused", why };

    const said = await configChange.run({
      input: (raw) =>
        stillSaid.run({ input: input.was })
          ? { next: nextConfig.run({ input: { raw, change: input } }) }
          : changed,
    });
    if (said.kind !== "refused") return { kind: "saved" };
    if ("changed" in said) return changed;
    // the file can take a new "doerOnly" between the check and the write
    return {
      kind: "refused",
      why: "plain" in said ? said.why : "Couldn’t save the settings file.",
    };
  },
});
