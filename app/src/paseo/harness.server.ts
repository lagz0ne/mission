import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  COMPACT_KEYS,
  heldServers,
  type Harness,
  type HarnessChange,
  type HarnessCompact,
  type HarnessRead,
  type HarnessSaid,
  type HarnessSaved,
  type HarnessServer,
} from "./account-contract";
import { accountLogin, leadInventory, usageOf } from "./accounts.server";
import { link } from "./bridge.server";
import { configTurn } from "./config-turn.server";
import { paseoApi } from "./contract";
import { fsModule, stateFile } from "./own.server";
import { settingsSaid, signedIn, snapshotSaid } from "./profile-cli.server";
import { hostsSaid } from "./profiles.server";

// Engines > Harnesses (mission horrible-account, Success 7 and 8): a harness is Paseo's base provider (claude, codex,
// ...). Its pins and its auto compact are set once, on the base provider of each server. A profile built on it takes
// the base's env (Paseo's mergeRuntimeSettings: base env, then its own), so compact set there reaches every account.
// Pins (shownModels) are kept per provider, with no inheritance: they go on the base and on each profile on it.
// Paseo keeps a provider's env on disk as one value ({...prev, ...patch}): an env write always sends the whole env.

/** A host must answer in this long, or it counts as offline. */
const HOST_MS = 5_000;

/** Each model of a provider with its whole window, as the daemon lists it. */
const windowsSaid = z.object({
  entries: z.array(
    z.object({
      provider: z.string(),
      models: z.catch(
        z.array(
          z.object({
            id: z.string(),
            label: z.optional(z.string()),
            contextWindowMaxTokens: z.catch(z.optional(z.number()), undefined),
          }),
        ),
        [],
      ),
    }),
  ),
});

type Config = z.infer<typeof settingsSaid>["config"];
type Snapshot = z.infer<typeof snapshotSaid>;

/** One server as a read found it: its providers and its config, or offline. */
type Seen = {
  server: string;
  name: string;
  /** this server: its calls name no host */
  home: boolean;
  read: {
    snapshot: Snapshot;
    config: Config;
    windows: z.infer<typeof windowsSaid>["entries"];
    /** the providers that hold a login: a CLI that says so, or usage Paseo could read */
    signed: string[];
    /** the providers whose login a read cannot check: a linked server's CLI with no login env and no usage */
    unknown: string[];
  } | null;
};

/** Claude's --settings, as Paseo keeps it (options.extraArgs.settings): its env, and the rest as it is. */
const flagSaid = z.looseObject({ env: z.optional(z.record(z.string(), z.unknown())) });

/** A provider's options as far as compact reads them: its --settings text in extraArgs; the rest kept as it is. */
const optionsSaid = z.looseObject({
  extraArgs: z.optional(z.looseObject({ settings: z.optional(z.nullable(z.string())) })),
});

type Options = z.infer<typeof optionsSaid>;

/** The env keys Claude Code reads for auto compact. */
const WINDOW = COMPACT_KEYS.window;
const PCT = COMPACT_KEYS.pct;
const OFF = COMPACT_KEYS.off;

/** An env value as a whole number above 0; null when it is not one (Claude Code then uses its own). */
const countOf = operation({
  label: "harness.count",
  run: (_, { input }: { input: string | undefined }) => {
    const n = Number(input);
    return input && Number.isInteger(n) && n > 0 ? n : null;
  },
});

/**
 * A provider's options as Paseo runs it: its own, else those of the provider it extends (Paseo's provider registry
 * gives an override with no options its base's). Options of another shape: none to read, and none to copy.
 */
const optionsOf = operation({
  label: "harness.options",
  run: (_, { input }: { input: { id: string; config: Config } }) => {
    const sets = input.config.providers ?? {};
    const base = sets[input.id]?.extends;
    const from = (id: string) => sets[id]?.options ?? sets[id]?.params;
    const read = optionsSaid.safeParse(from(input.id) ?? (base ? from(base) : undefined));
    return read.success ? read.data : undefined;
  },
});

/**
 * The --settings text of a provider's options, read (found 12-20: Paseo's claude provider sets
 * CLAUDE_CODE_AUTO_COMPACT_WINDOW there, not in its env); none, or a text that does not read: null.
 */
const flagOf = operation({
  label: "harness.flag",
  run: (_, { input }: { input: Options | undefined }) => {
    const text = input?.extraArgs?.settings;
    if (!text) return null;

    try {
      return flagSaid.safeParse(JSON.parse(text)).data ?? null;
    } catch {
      return null;
    }
  },
});

/** The env of a provider's --settings as text, as Claude Code reads it (a number there is its digits); none: empty. */
const flagEnvOf = operation({
  label: "harness.flag.env",
  depends: { flagOf },
  run: ({ flagOf }, { input }: { input: Options | undefined }): Record<string, string> =>
    Object.fromEntries(
      Object.entries(flagOf.run({ input })?.env ?? {}).map(([key, value]) => [key, String(value)]),
    ),
});

/**
 * The env a provider's sessions start with, as far as compact reads it: its env, then its --settings env, which wins
 * (Claude Code sets its env from there over the one it starts with).
 */
const runEnvOf = operation({
  label: "harness.env",
  depends: { optionsOf, flagEnvOf },
  run: ({ optionsOf, flagEnvOf }, { input }: { input: { id: string; config: Config } }) => ({
    ...input.config.providers?.[input.id]?.env,
    ...flagEnvOf.run({ input: optionsOf.run({ input }) }),
  }),
});

/** When a provider's sessions compact, from its env. DISABLE_AUTO_COMPACT counts when set and not empty or 0. */
const compactOf = operation({
  label: "harness.compact",
  depends: { countOf },
  run: (
    { countOf },
    { input: env }: { input: Readonly<Record<string, string>> },
  ): HarnessCompact => {
    const off = env[OFF];
    return {
      window: countOf.run({ input: env[WINDOW] }),
      pct: countOf.run({ input: env[PCT] }),
      off: off !== undefined && off !== "" && off !== "0",
    };
  },
});

/** The harness a provider runs: what it extends, else itself (a custom ACP provider is its own). */
const baseOf = operation({
  label: "harness.base",
  run: (_, { input }: { input: { id: string; config: Config } }) => {
    const said = input.config.providers?.[input.id]?.extends;
    return said && said !== "acp" ? said : input.id;
  },
});

/** The env keys that hold a login of their own: a token, a key, or a CLI home apart. */
const OWN_LOGIN = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
];

/** Whether a provider holds its own login env, or Paseo read its usage. */
const holdsLogin = operation({
  label: "harness.holds",
  run: (
    _,
    {
      input: { id, env, used },
    }: { input: { id: string; env: Record<string, string>; used: string[] } },
  ) => used.includes(id) || OWN_LOGIN.some((key) => Boolean(env[key])),
});

/**
 * The providers on a server that hold a login: their own login env, usage Paseo read, or (on this server, where the
 * CLI runs) the CLI's own word. An installed CLI with no login holds none. A login no read can check (a linked
 * server's CLI, or a CLI that cannot say) is unknown: it counts in use, so nothing turns it off unchecked.
 */
const signedOf = operation({
  label: "harness.signed",
  depends: { signedIn, holdsLogin },
  run: async (
    { signedIn, holdsLogin },
    {
      input: { snapshot, config, used, home },
    }: { input: { snapshot: Snapshot; config: Config; used: string[]; home: boolean } },
  ) => {
    const sets = config.providers ?? {};
    const checks = snapshot.entries.map(async (entry) => {
      const id = entry.provider;
      const set = sets[id] ?? {};
      const env = set.env ?? {};
      if (holdsLogin.run({ input: { id, env, used } })) return { id, state: "yes" };
      if (entry.status === "unavailable") return { id, state: "no" };
      if (!home) return { id, state: "" };

      const base = set.extends ?? id;
      const said = await signedIn.run({ input: { base, env, custom: id !== base } });
      return { id, state: said.signedIn };
    });
    const states = await Promise.all(checks);
    return {
      signed: states.filter((one) => one.state === "yes").map((one) => one.id),
      unknown: states.filter((one) => one.state === "").map((one) => one.id),
    };
  },
});

/** One server's providers and config, read with HOST_MS to answer; null when it does not. */
const readServer = operation({
  label: "harness.server",
  depends: { link, usageOf, signedOf },
  run: async ({ link, usageOf, signedOf }, { input }: { input: { server?: string } }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), HOST_MS);
    });
    const read = Promise.all([
      link.call("getProvidersSnapshot", [{}], input.server),
      link.call("getDaemonConfig", [], input.server),
      usageOf.run({ input }),
    ]).then(async ([listed, said, usage]) => {
      const snapshot = snapshotSaid.parse(listed);
      const config = settingsSaid.parse(said).config;
      const used = (usage ?? []).filter((one) => one.status === "available").map((one) => one.id);
      const home = input.server === undefined;

      const { signed, unknown } = await signedOf.run({
        input: { snapshot, config, used, home },
      });
      return {
        snapshot,
        config,
        windows: windowsSaid.safeParse(listed).data?.entries ?? [],
        signed,
        unknown,
      };
    });
    try {
      return await Promise.race([read, late]);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  },
});

/** Every server: this one, then each linked host that is on; a host not online, or slow, is offline. */
const seeServers = operation({
  label: "harness.servers",
  depends: { link, readServer },
  run: async ({ link, readServer }): Promise<Seen[]> => {
    const [info, listed] = await Promise.all([
      link.call("getLastServerInfoMessage", []),
      link.call("listHosts", []).catch(() => null),
    ]);
    const home = z.object({ serverId: z.string() }).parse(info).serverId;
    const hosts = (hostsSaid.safeParse(listed).data?.hosts ?? []).flatMap((one) =>
      one.serverId !== null && one.serverId !== home && one.enabled
        ? [
            {
              server: one.serverId,
              name: one.label || one.serverId,
              online: one.status === "online",
            },
          ]
        : [],
    );

    return Promise.all([
      readServer
        .run({ input: {} })
        .then((read) => ({ server: home, name: "This server", home: true, read })),
      ...hosts.map(async (one) => ({
        server: one.server,
        name: one.name,
        home: false,
        read: one.online ? await readServer.run({ input: { server: one.server } }) : null,
      })),
    ]);
  },
});

/** One server's read, as far as a harness needs it. */
type Read = NonNullable<Seen["read"]>;
type Entry = Snapshot["entries"][number];

/**
 * Whether a provider is an account: on, able to run (a CLI not installed is "unavailable"), and it holds a login
 * ("yes"); on and able to run, with a login no read can check ("unknown"); else "".
 */
const isAccount = operation({
  label: "harness.account",
  run: (_, { input: { entry, read } }: { input: { entry: Entry; read: Read } }) => {
    const on = read.config.providers?.[entry.provider]?.enabled ?? entry.enabled;
    if (on === false || entry.status === "unavailable") return "";
    if (read.signed.includes(entry.provider)) return "yes";

    return read.unknown.includes(entry.provider) ? "unknown" : "";
  },
});

/** Whether a harness's base provider is on at a server: its config says, else the daemon's list. */
const baseOn = operation({
  label: "harness.on",
  run: (_, { input: { id, read } }: { input: { id: string; read: Read } }) => {
    const said = read.config.providers?.[id]?.enabled;
    if (said !== undefined) return said;

    return read.snapshot.entries.find((entry) => entry.provider === id)?.enabled !== false;
  },
});

/** Each model of a harness's providers once, with its whole window (null: not said). */
const modelsOf = operation({
  label: "harness.models",
  depends: { baseOf },
  run: ({ baseOf }, { input: { id, seen } }: { input: { id: string; seen: readonly Seen[] } }) => {
    const listed = seen.flatMap((one) => {
      const config = one.read?.config ?? {};
      return (one.read?.windows ?? [])
        .filter((entry) => baseOf.run({ input: { id: entry.provider, config } }) === id)
        .flatMap((entry) => entry.models);
    });

    const first = listed.filter(
      (model, at) => listed.findIndex((one) => one.id === model.id) === at,
    );
    return first.map((model) => ({
      id: model.id,
      label: model.label || model.id,
      max: model.contextWindowMaxTokens ?? null,
    }));
  },
});

// Claude's options.extraArgs maps a flag name (without --) to a string, or null for a switch.
// Only these values may cross the window in either direction. Never send raw arguments or --settings.
const startArgs = z
  .strictObject({
    "thinking-display": z.optional(z.enum(["summarized", "omitted"])),
    "max-turns": z.optional(z.string().check(z.regex(/^[1-9][0-9]{0,4}$/))),
    "max-budget-usd": z.optional(
      z.string().check(
        z.regex(/^(?:[1-9][0-9]{0,4}|0)(?:\.[0-9]{1,2})?$/),
        z.refine((v) => Number(v) > 0),
      ),
    ),
  })
  .check(z.refine((args) => Object.keys(args).length > 0));

const startOf = operation({
  label: "harness.start",
  depends: { optionsOf },
  run: (
    { optionsOf },
    { input: { providers, config } }: { input: { providers: string[]; config: Config } },
  ) => {
    let hidden = false;
    const rows = providers.map((id) => {
      const args = optionsOf.run({ input: { id, config } })?.extraArgs ?? {};
      return Object.fromEntries(
        Object.entries(args).filter(([key, value]) => {
          if (key === "settings") return false;
          if (startArgs.safeParse({ [key]: value }).success) return true;
          hidden = true;
          return false;
        }),
      );
    });

    const keys = new Set(rows.flatMap((row) => Object.keys(row)));
    const values: Record<string, string> = {};
    for (const key of keys) {
      const first = rows[0]?.[key];
      values[key] =
        typeof first === "string" && rows.every((row) => row[key] === first) ? first : "varies";
    }
    return { values, hidden };
  },
});

/** A harness at one server: on or off, its accounts there, its pins and compact; null when the server lacks it. */
const serverOf = operation({
  label: "harness.at",
  depends: { baseOf, baseOn, compactOf, isAccount, runEnvOf, modelsOf, startOf },
  run: (
    { baseOf, baseOn, compactOf, isAccount, runEnvOf, modelsOf, startOf },
    { input: { id, seen, read } }: { input: { id: string; seen: Seen; read: Read } },
  ): HarnessServer | null => {
    const { snapshot, config } = read;
    const mine = snapshot.entries.filter(
      (entry) => baseOf.run({ input: { id: entry.provider, config } }) === id,
    );
    if (!mine.length) return null;

    const providers = mine.map((entry) => entry.provider);
    const base = config.providers?.[id] ?? {};
    const some = (state: string) =>
      mine
        .filter((entry) => isAccount.run({ input: { entry, read } }) === state)
        .map((entry) => ({ id: entry.provider, label: entry.label ?? entry.provider }));
    return {
      server: seen.server,
      name: seen.name,
      home: seen.home,
      providers,
      models: modelsOf.run({ input: { id, seen: [seen] } }),
      start: id === "claude" ? startOf.run({ input: { providers, config } }) : undefined,
      permissions: mine.map(({ provider, modes, defaultModeId }) => ({
        defaultModeId,
        provider,
        modes,
        saved: config.agentProfiles?.find(
          (p) => p.provider === provider && p.id === "mission-" + provider,
        )?.modeId,
      })),
      on: baseOn.run({ input: { id, read } }),
      accounts: some("yes"),
      unknown: some("unknown"),
      pins: base.shownModels ?? [],
      compact: compactOf.run({ input: runEnvOf.run({ input: { id, config } }) }),
    };
  },
});

/** Each harness id seen on any server, once. */
const basesOf = operation({
  label: "harness.bases",
  depends: { baseOf },
  run: ({ baseOf }, { input: seen }: { input: readonly Seen[] }) => {
    const ids = seen.flatMap((one) =>
      one.read
        ? one.read.snapshot.entries.map((entry) =>
            baseOf.run({ input: { id: entry.provider, config: one.read?.config ?? {} } }),
          )
        : [],
    );
    return [...new Set(ids)];
  },
});

/** The names of the harnesses Mission knows, for a server that names one only by its id. */
const KNOWN: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex" };

/**
 * A harness's name: its base provider's label on the first server that gives it one of its own (not just its id),
 * else the name Mission knows it by, else its id.
 */
const labelOf = operation({
  label: "harness.label",
  run: (_, { input: { id, seen } }: { input: { id: string; seen: readonly Seen[] } }) => {
    const labels = seen.flatMap((one) =>
      (one.read?.snapshot.entries ?? []).flatMap((entry) =>
        entry.provider === id && entry.label && entry.label !== id ? [entry.label] : [],
      ),
    );
    return labels[0] ?? KNOWN[id] ?? id;
  },
});

/**
 * Each harness seen on any server: its accounts, pins, compact and models; this server's word first. The pins are
 * those of the first server with an account on it: pins are written only there.
 */
const harnessesOf = operation({
  label: "harness.list",
  depends: { basesOf, serverOf, labelOf, modelsOf, heldServers },
  run: (
    { basesOf, serverOf, labelOf, modelsOf, heldServers },
    { input: seen }: { input: readonly Seen[] },
  ): Harness[] => {
    const harnesses = basesOf.run({ input: seen }).map((id) => {
      const servers = seen.flatMap((one) => {
        const at = one.read ? serverOf.run({ input: { id, seen: one, read: one.read } }) : null;
        return at ? [at] : [];
      });

      const held = heldServers.run({ input: servers });
      return {
        id,
        label: labelOf.run({ input: { id, seen } }),
        inUse: held.length > 0,
        // the first server with an account that pins any model gives the harness its pins: this server is first
        pins: held.find((at) => at.pins.length)?.pins ?? [],
        compact: servers[0]?.compact ?? { window: null, pct: null, off: false },
        compacts: id === "claude",
        models: modelsOf.run({ input: { id, seen } }),
        servers,
      };
    });
    return harnesses.sort((a, b) => a.label.localeCompare(b.label));
  },
});

/** Each harness every server has, with the servers that did not answer. */
export const harnessRead = operation({
  label: "harness.read",
  input: paseoApi["harness.read"].input,
  depends: { seeServers, harnessesOf },
  run: async ({ seeServers, harnessesOf }): Promise<HarnessRead> => {
    try {
      const seen = await seeServers.run();
      return {
        kind: "read",
        harnesses: harnessesOf.run({ input: seen }),
        offline: seen.filter((one) => !one.read).map(({ server, name }) => ({ server, name })),
      };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** The env a compact change leaves: the whole env as it was, with the window and % given, and off when asked or set. */
const compactEnv = operation({
  label: "harness.compact.env",
  run: (
    _,
    {
      input: { env, change },
    }: {
      input: {
        env: Readonly<Record<string, string>>;
        change: Extract<HarnessChange, { kind: "compact" }>;
      };
    },
  ) => {
    const next: Record<string, string> = { ...env };
    if (change.window !== null) {
      next[WINDOW] = String(change.window);
    }
    if (change.pct !== null) {
      next[PCT] = String(change.pct);
    }

    if (change.off || env[OFF] !== undefined) {
      next[OFF] = change.off ? "1" : "0";
    }
    return next;
  },
});

type Patch = Record<
  string,
  { shownModels?: string[]; env?: Record<string, string>; options?: Options; enabled?: boolean }
>;

/** The profiles built on a harness at one server (not the base itself). */
const profilesOf = operation({
  label: "harness.profiles",
  depends: { baseOf },
  run: ({ baseOf }, { input: { id, read } }: { input: { id: string; read: Read } }) =>
    read.snapshot.entries
      .map((entry) => entry.provider)
      .filter(
        (one) => one !== id && baseOf.run({ input: { id: one, config: read.config } }) === id,
      ),
});

/** Whether a provider has a compact key of its own, in its env or its own --settings: it would win over the base's. */
const ownCompact = operation({
  label: "harness.compact.own",
  depends: { flagEnvOf },
  run: ({ flagEnvOf }, { input: { id, read } }: { input: { id: string; read: Read } }) => {
    const set = read.config.providers?.[id];
    const own = optionsSaid.safeParse(set?.options ?? set?.params).data;
    const env = { ...set?.env, ...flagEnvOf.run({ input: own }) };
    return [WINDOW, PCT, OFF].some((key) => env[key] !== undefined);
  },
});

/**
 * One provider's compact write: its whole env with the new keys, and its --settings text too when that holds one of
 * them, the same value both ways (only the keys it holds; the rest of that text stays). Inherited options are copied:
 * the provider gets its own, so nothing else of its base's changes.
 */
/**
 * The compact keys a change sets, as text: the window and the % only when given (null keeps the value there), off
 * always (on writes 0, so an off flag in --settings does not stay).
 */
const changedKeys = operation({
  label: "harness.compact.keys",
  run: (_, { input: change }: { input: Extract<HarnessChange, { kind: "compact" }> }) => {
    const keys: Record<string, string> = { [OFF]: change.off ? "1" : "0" };
    if (change.window !== null) {
      keys[WINDOW] = String(change.window);
    }
    if (change.pct !== null) {
      keys[PCT] = String(change.pct);
    }
    return keys;
  },
});

const compactPatch = operation({
  label: "harness.compact.patch",
  depends: { optionsOf, flagOf, compactEnv, changedKeys },
  run: (
    { optionsOf, flagOf, compactEnv, changedKeys },
    {
      input: { id, read, change },
    }: { input: { id: string; read: Read; change: Extract<HarnessChange, { kind: "compact" }> } },
  ): Patch[string] => {
    const env = compactEnv.run({ input: { env: read.config.providers?.[id]?.env ?? {}, change } });
    const options = optionsOf.run({ input: { id, config: read.config } });
    const flag = flagOf.run({ input: options });

    // only the keys its text holds, and only those the change sets
    const held = Object.entries(changedKeys.run({ input: change })).filter(
      ([key]) => flag?.env?.[key] !== undefined,
    );
    if (!flag || !held.length) return { env };

    const settings = JSON.stringify({ ...flag, env: { ...flag.env, ...Object.fromEntries(held) } });
    return { env, options: { ...options, extraArgs: { ...options?.extraArgs, settings } } };
  },
});

/** Profiles with options replace all base options. Leave inheriting profiles inheriting. */
const argumentPatch = operation({
  label: "harness.args.patch",
  run: (
    _,
    {
      input: { ids, config, extraArgs },
    }: { input: { ids: string[]; config: Config; extraArgs: Record<string, string | null> } },
  ): Patch => {
    const patch: Patch = {};
    for (const id of ids) {
      const current = config.providers?.[id] ?? {};
      const raw = current.options ?? current.params;
      if (id !== "claude" && raw === undefined) continue;

      // Options hide legacy params. Paseo 0.22 deep-merges in memory but
      // replaces options on disk, so both forms need the whole current value.
      const options = optionsSaid.parse(raw ?? {});
      patch[id] = { options: { ...options, extraArgs: { ...options.extraArgs, ...extraArgs } } };
    }
    return patch;
  },
});

/**
 * What a change writes on one server, by provider id. Pins go on the base and each profile on it. Compact goes on the
 * base, and on a profile that has its own compact keys. Off goes on the base and each profile on it; on, on the base.
 */
const patchOf = operation({
  label: "harness.patch",
  depends: { profilesOf, ownCompact, compactPatch, argumentPatch },
  run: (
    { profilesOf, ownCompact, compactPatch, argumentPatch },
    { input: { change, read } }: { input: { change: HarnessChange; read: Read } },
  ): Patch => {
    const base = change.harness;
    const on = profilesOf.run({ input: { id: base, read } });

    switch (change.kind) {
      case "args":
        return argumentPatch.run({
          input: { ids: [base, ...on], config: read.config, extraArgs: change.extraArgs },
        });
      case "pins":
        return Object.fromEntries([base, ...on].map((id) => [id, { shownModels: change.pins }]));
      case "compact": {
        const own = on.filter((id) => ownCompact.run({ input: { id, read } }));
        return Object.fromEntries(
          [base, ...own].map((id) => [id, compactPatch.run({ input: { id, read, change } })]),
        );
      }
      case "on":
        return Object.fromEntries(
          (change.on ? [base] : [base, ...on]).map((id) => [id, { enabled: change.on }]),
        );
    }
  },
});

/** Whether a provider read back holds the env written, every key (the old ones too), and its --settings text. */
const keptEnv = operation({
  label: "harness.kept.env",
  run: (
    _,
    {
      input: { want, got },
    }: { input: { want: Patch[string]; got: NonNullable<Config["providers"]>[string] } },
  ) => {
    const env = Object.entries(want.env ?? {});
    if (env.some(([key, value]) => got.env?.[key] !== value)) {
      return false;
    }

    const read = optionsSaid.safeParse(got.options).data?.extraArgs;
    return Object.entries(want.options?.extraArgs ?? {}).every(
      ([key, value]) => read?.[key] === value,
    );
  },
});

/**
 * Whether one provider read back holds what was written: the pins, every env key (the old ones too), its --settings
 * text, on or off.
 */
const keptOne = operation({
  label: "harness.kept.one",
  depends: { keptEnv },
  run: (
    { keptEnv },
    {
      input: { want, got },
    }: { input: { want: Patch[string]; got: NonNullable<Config["providers"]>[string] } },
  ) => {
    if (!keptEnv.run({ input: { want, got } })) {
      return false;
    }

    const pins = want.shownModels;
    if (pins && JSON.stringify(got.shownModels ?? []) !== JSON.stringify(pins)) {
      return false;
    }

    return want.enabled === undefined || (got.enabled ?? true) === want.enabled;
  },
});

/** Whether the config read back holds each value of a patch. */
const keptOf = operation({
  label: "harness.kept",
  depends: { keptOne },
  run: ({ keptOne }, { input: { patch, config } }: { input: { patch: Patch; config: Config } }) =>
    Object.entries(patch).every(([id, want]) =>
      keptOne.run({ input: { want, got: config.providers?.[id] ?? {} } }),
    ),
});

const lockModule = resource({
  label: "module:@repo/server/core/lock.ts",
  factory: async () => {
    const { tryFlock } = await import("@repo/server/core/lock.ts");
    return { tryFlock };
  },
});

// Serialize options changes across Mission workers sharing the state directory.
// Keep the last read and patch together, including when params become options.
const optionsLock = operation({
  label: "harness.options.lock",
  depends: { fs: fsModule, lock: lockModule },
  run: async ({ fs, lock }, { input: file }: { input: string }) => {
    try {
      await fs.mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      const release = await lock.tryFlock(file, 5);
      if (release !== "busy") return release;
    } catch {
      // The file operation's error may include a private path.
    }
    return "busy" as const;
  },
});

/** One server's write: the patch, then a read back. */
const writeServer = operation({
  label: "harness.write",
  depends: { link, turn: configTurn, patchOf, keptOf, stateFile, optionsLock },
  run: async (
    { link, turn, patchOf, keptOf, stateFile, optionsLock },
    { input: { change, seen } }: { input: { change: HarnessChange; seen: Seen } },
  ): Promise<HarnessSaid> => {
    const { server, name, read } = seen;
    if (!read) return { server, name, state: "offline", why: "" };

    const at = seen.home ? undefined : server;
    const configOf = async () =>
      settingsSaid.parse(await link.call("getDaemonConfig", [], at)).config;
    try {
      const written = await turn.run(at, async () => {
        const file =
          change.kind === "args" || change.kind === "compact"
            ? stateFile.run({ input: "harness-" + encodeURIComponent(server) + ".lock" })
            : "";
        const release = file ? await optionsLock.run({ input: file }) : undefined;
        if (release === "busy") return;
        try {
          // the first read waited for every server: the config can be another one now
          const patch = patchOf.run({
            input: { change, read: { ...read, config: await configOf() } },
          });
          await link.call("patchDaemonConfig", [{ providers: patch }], at);
          // the daemon says nothing of what it kept: read it back
          return { patch, after: await configOf() };
        } finally {
          await release?.();
        }
      });
      if (!written) {
        return { server, name, state: "failed", why: "Couldn’t lock the settings. Try again." };
      }
      return keptOf.run({ input: { patch: written.patch, config: written.after } })
        ? { server, name, state: "set", why: "" }
        : { server, name, state: "failed", why: "Paseo did not keep the change" };
    } catch (failed) {
      return {
        server,
        name,
        state: "failed",
        why:
          change.kind === "args"
            ? "Couldn’t save start arguments."
            : failed instanceof Error
              ? failed.message
              : String(failed),
      };
    }
  },
});

/** Why these pins cannot go on this harness ("" when they can). */
const pinsWhy = operation({
  label: "harness.why.pins",
  run: (
    _,
    { input: { pins, harness } }: { input: { pins: readonly string[]; harness: Harness } },
  ) => {
    if (new Set(pins).size !== pins.length) return "A model is pinned twice";

    const stray = pins.find((pin) => !harness.models.some((one) => one.id === pin));
    return stray ? `${harness.label} has no model ${stray}` : "";
  },
});

/** A scoped change cannot fall back to another server or its model catalogue. */
const settingsWhy = operation({
  label: "harness.why.settings",
  depends: { pinsWhy },
  run: (
    { pinsWhy },
    {
      input: { change, harness },
    }: { input: { change: Extract<HarnessChange, { kind: "args" | "pins" }>; harness: Harness } },
  ) => {
    const selected = harness.servers.find((one) => one.server === change.server);
    if (change.server !== undefined && !selected) {
      return "This server is unavailable. Refresh and try again.";
    }
    if (change.kind === "pins") {
      return pinsWhy.run({
        input: {
          pins: change.pins,
          harness: selected?.models ? { ...harness, models: selected.models } : harness,
        },
      });
    }
    if (harness.id !== "claude") return "Only Claude Code takes start arguments.";
    return startArgs.safeParse(change.extraArgs).success
      ? ""
      : "Only thinking summaries, a turn limit and a budget are allowed. No permissions or secrets.";
  },
});

/** Why a change cannot go to this harness ("" when it can). */
const changeWhy = operation({
  label: "harness.why",
  depends: { settingsWhy },
  run: (
    { settingsWhy },
    { input: { change, harness } }: { input: { change: HarnessChange; harness: Harness } },
  ) => {
    switch (change.kind) {
      case "args":
      case "pins":
        return settingsWhy.run({ input: { harness, change } });
      case "compact":
        return harness.compacts
          ? ""
          : `${harness.label} compacts by its own settings: Mission sets Claude Code's only`;
      case "on":
        return !change.on && harness.servers.some((at) => at.accounts.length)
          ? `${harness.label} has an account: retire its accounts first`
          : "";
    }
  },
});

/** Why a harness cannot be turned off on one server: a lead on it there, by that server's own providers ("" when none). */
const leadsWhy = operation({
  label: "harness.why.leads",
  depends: { leadInventory },
  run: async (
    { leadInventory },
    { input: { harness, seen } }: { input: { harness: Harness; seen: Seen } },
  ) => {
    try {
      const leads = await leadInventory.run({ input: seen.server });
      // a profile id can be on another harness on another server: only this server's say
      const here = harness.servers.find((at) => at.server === seen.server)?.providers ?? [];
      return leads.some((lead) => here.includes(lead.provider))
        ? `${harness.label} has leads on ${seen.name}: move them first`
        : "";
    } catch {
      return `${harness.label}: cannot read the leads on ${seen.name}`;
    }
  },
});

/** Why a provider whose login a read could not check stops a turn off: it holds a login, or no check can say. */
const loginWhy = operation({
  label: "harness.why.login",
  depends: { accountLogin },
  run: async (
    { accountLogin },
    {
      input: { harness, at, id, seen },
    }: { input: { harness: Harness; at: HarnessServer; id: string; seen: readonly Seen[] } },
  ) => {
    const set = seen.find((one) => one.server === at.server)?.read?.config.providers?.[id];
    const login = await accountLogin
      .run({ input: { server: at.server, entry: { id, base: harness.id }, set } })
      .catch(() => "");
    if (login === "no") return "";

    return login === "yes"
      ? `${harness.label} has an account on ${at.name}: retire its accounts first`
      : `${harness.label}: cannot check its login on ${at.name}`;
  },
});

/**
 * Why a harness cannot be turned off ("" when it can): a lead on it on any server, or a provider whose login is
 * unknown and, checked now, holds one or cannot be checked.
 */
const offWhy = operation({
  label: "harness.why.off",
  depends: { leadsWhy, loginWhy },
  run: async (
    { leadsWhy, loginWhy },
    { input: { harness, seen } }: { input: { harness: Harness; seen: readonly Seen[] } },
  ) => {
    const leads = await Promise.all(
      seen.filter((one) => one.read).map((one) => leadsWhy.run({ input: { harness, seen: one } })),
    );
    const led = leads.find(Boolean);
    if (led) return led;

    const logins = await Promise.all(
      harness.servers.flatMap((at) =>
        at.unknown.map((one) => loginWhy.run({ input: { harness, at, id: one.id, seen } })),
      ),
    );
    return logins.find(Boolean) ?? "";
  },
});

/** The servers a change goes to: pins where the harness has an account; compact, on and off where it is. */
const targetsOf = operation({
  label: "harness.targets",
  run: (
    _,
    {
      input: { change, harness, seen },
    }: { input: { change: HarnessChange; harness: Harness; seen: readonly Seen[] } },
  ) =>
    seen.filter((one) => {
      if ("server" in change && change.server !== undefined) return change.server === one.server;
      const here = harness.servers.find((at) => at.server === one.server);
      // a server that did not answer may have it: it is named offline
      if (!one.read) return true;
      const held = here ? here.accounts.length + here.unknown.length > 0 : false;
      return change.kind === "pins" ? held : Boolean(here);
    }),
});

/**
 * Sets a harness's pins, its auto compact, or turns it on or off, on every server that has it. Each server answers
 * set, failed or offline; a failed one does not stop the others.
 */
export const harnessSet = operation({
  label: "harness.set",
  input: paseoApi["harness.set"].input,
  depends: { seeServers, harnessesOf, changeWhy, offWhy, targetsOf, writeServer },
  run: async (
    { seeServers, harnessesOf, changeWhy, offWhy, targetsOf, writeServer },
    { input },
  ): Promise<HarnessSaved> => {
    let seen: Seen[];
    try {
      seen = await seeServers.run();
    } catch (failed) {
      return { kind: "refused", why: failed instanceof Error ? failed.message : String(failed) };
    }

    const harness = harnessesOf.run({ input: seen }).find((one) => one.id === input.harness);
    if (!harness) return { kind: "refused", why: `${input.harness} is no harness on any server` };
    const why = changeWhy.run({ input: { change: input, harness } });
    if (why) return { kind: "refused", why };

    // a turn off never takes a lead, or a login it could not check, with it
    const off =
      input.kind === "on" && !input.on ? await offWhy.run({ input: { harness, seen } }) : "";
    if (off) return { kind: "refused", why: off };

    const targets = targetsOf.run({ input: { change: input, harness, seen } });
    const servers = await Promise.all(
      targets.map((one) => writeServer.run({ input: { change: input, seen: one } })),
    );
    return { kind: "saved", servers };
  },
});
