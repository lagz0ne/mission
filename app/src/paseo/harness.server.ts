import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import {
  COMPACT_KEYS,
  type Harness,
  type HarnessChange,
  type HarnessCompact,
  type HarnessRead,
  type HarnessSaid,
  type HarnessSaved,
  type HarnessServer,
} from "./account-contract";
import { accountLogin, leadInventory } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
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

/** Paseo's usage list: a provider whose usage it read holds a login. */
const usageSaid = z.object({
  providers: z.array(z.object({ providerId: z.string(), status: z.string() })),
});

/** The providers of a server that Paseo read usage for. */
const usedOf = operation({
  label: "harness.used",
  run: (_, { input }: { input: unknown }) =>
    (usageSaid.safeParse(input).data?.providers ?? [])
      .filter((one) => one.status === "available")
      .map((one) => one.providerId),
});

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
  depends: { link, usedOf, signedOf },
  run: async ({ link, usedOf, signedOf }, { input }: { input: { server?: string } }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), HOST_MS);
    });
    const read = Promise.all([
      link.call("getProvidersSnapshot", [{}], input.server),
      link.call("getDaemonConfig", [], input.server),
      link.call("listProviderUsage", [], input.server).catch(() => null),
    ]).then(async ([listed, said, usage]) => {
      const snapshot = snapshotSaid.parse(listed);
      const config = settingsSaid.parse(said).config;
      const used = usedOf.run({ input: usage });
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

/** A harness at one server: on or off, its accounts there, its pins and compact; null when the server lacks it. */
const serverOf = operation({
  label: "harness.at",
  depends: { baseOf, baseOn, compactOf, isAccount },
  run: (
    { baseOf, baseOn, compactOf, isAccount },
    { input: { id, seen, read } }: { input: { id: string; seen: Seen; read: Read } },
  ): HarnessServer | null => {
    const { snapshot, config } = read;
    const mine = snapshot.entries.filter(
      (entry) => baseOf.run({ input: { id: entry.provider, config } }) === id,
    );
    if (!mine.length) return null;

    const base = config.providers?.[id] ?? {};
    const some = (state: string) =>
      mine
        .filter((entry) => isAccount.run({ input: { entry, read } }) === state)
        .map((entry) => ({ id: entry.provider, label: entry.label ?? entry.provider }));
    return {
      server: seen.server,
      name: seen.name,
      on: baseOn.run({ input: { id, read } }),
      accounts: some("yes"),
      unknown: some("unknown"),
      pins: base.shownModels ?? [],
      compact: compactOf.run({ input: base.env ?? {} }),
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

/** A harness's name: its base provider's label on the first server that lists it, else its id. */
const labelOf = operation({
  label: "harness.label",
  run: (_, { input: { id, seen } }: { input: { id: string; seen: readonly Seen[] } }) => {
    const labels = seen.flatMap((one) =>
      (one.read?.snapshot.entries ?? []).flatMap((entry) =>
        entry.provider === id && entry.label ? [entry.label] : [],
      ),
    );
    return labels[0] ?? id;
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

/** Each provider id on a harness, on any server, once: the base and each profile. */
const providersOf = operation({
  label: "harness.providers",
  depends: { baseOf },
  run: ({ baseOf }, { input: { id, seen } }: { input: { id: string; seen: readonly Seen[] } }) => {
    const ids = seen.flatMap((one) =>
      (one.read?.snapshot.entries ?? [])
        .map((entry) => entry.provider)
        .filter(
          (provider) =>
            baseOf.run({ input: { id: provider, config: one.read?.config ?? {} } }) === id,
        ),
    );
    return [...new Set(ids)];
  },
});

/**
 * Each harness seen on any server: its accounts, pins, compact and models; this server's word first. The pins are
 * those of the first server with an account on it: pins are written only there.
 */
const harnessesOf = operation({
  label: "harness.list",
  depends: { basesOf, serverOf, labelOf, modelsOf, providersOf },
  run: (
    { basesOf, serverOf, labelOf, modelsOf, providersOf },
    { input: seen }: { input: readonly Seen[] },
  ): Harness[] => {
    const harnesses = basesOf.run({ input: seen }).map((id) => {
      const servers = seen.flatMap((one) => {
        const at = one.read ? serverOf.run({ input: { id, seen: one, read: one.read } }) : null;
        return at ? [at] : [];
      });

      const held = servers.filter((at) => at.accounts.length + at.unknown.length > 0);
      return {
        id,
        label: labelOf.run({ input: { id, seen } }),
        inUse: held.length > 0,
        providers: providersOf.run({ input: { id, seen } }),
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
  { shownModels?: string[]; env?: Record<string, string>; enabled?: boolean }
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

/** Whether a provider's env has a compact key of its own: it would win over the base's. */
const ownCompact = operation({
  label: "harness.compact.own",
  run: (_, { input: env }: { input: Readonly<Record<string, string>> | undefined }) =>
    [WINDOW, PCT, OFF].some((key) => env?.[key] !== undefined),
});

/**
 * What a change writes on one server, by provider id. Pins go on the base and each profile on it. Compact goes on the
 * base, and on a profile that has its own compact keys. Off goes on the base and each profile on it; on, on the base.
 */
const patchOf = operation({
  label: "harness.patch",
  depends: { profilesOf, ownCompact, compactEnv },
  run: (
    { profilesOf, ownCompact, compactEnv },
    { input: { change, read } }: { input: { change: HarnessChange; read: Read } },
  ): Patch => {
    const base = change.harness;
    const sets = read.config.providers ?? {};
    const on = profilesOf.run({ input: { id: base, read } });

    switch (change.kind) {
      case "pins":
        return Object.fromEntries([base, ...on].map((id) => [id, { shownModels: change.pins }]));
      case "compact": {
        const own = on.filter((id) => ownCompact.run({ input: sets[id]?.env }));
        return Object.fromEntries(
          [base, ...own].map((id) => [
            id,
            { env: compactEnv.run({ input: { env: sets[id]?.env ?? {}, change } }) },
          ]),
        );
      }
      case "on":
        return Object.fromEntries(
          (change.on ? [base] : [base, ...on]).map((id) => [id, { enabled: change.on }]),
        );
    }
  },
});

/** Whether one provider read back holds what was written: the pins, every env key (the old ones too), on or off. */
const keptOne = operation({
  label: "harness.kept.one",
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

/** One server's write: the patch, then a read back. */
const writeServer = operation({
  label: "harness.write",
  depends: { link, patchOf, keptOf },
  run: async (
    { link, patchOf, keptOf },
    { input: { change, seen } }: { input: { change: HarnessChange; seen: Seen } },
  ): Promise<HarnessSaid> => {
    const { server, name, read } = seen;
    if (!read) return { server, name, state: "offline", why: "" };

    const at = seen.home ? undefined : server;
    const patch = patchOf.run({ input: { change, read } });
    try {
      await link.call("patchDaemonConfig", [{ providers: patch }], at);
      // the daemon says nothing of what it kept: read it back
      const after = settingsSaid.parse(await link.call("getDaemonConfig", [], at)).config;
      return keptOf.run({ input: { patch, config: after } })
        ? { server, name, state: "set", why: "" }
        : { server, name, state: "failed", why: "Paseo did not keep the change" };
    } catch (failed) {
      return {
        server,
        name,
        state: "failed",
        why: failed instanceof Error ? failed.message : String(failed),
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

/** Why a change cannot go to this harness ("" when it can). */
const changeWhy = operation({
  label: "harness.why",
  depends: { pinsWhy },
  run: (
    { pinsWhy },
    { input: { change, harness } }: { input: { change: HarnessChange; harness: Harness } },
  ) => {
    switch (change.kind) {
      case "pins":
        return pinsWhy.run({ input: { pins: change.pins, harness } });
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

/** Why a harness cannot be turned off on one server: a lead on it there ("" when none). */
const leadsWhy = operation({
  label: "harness.why.leads",
  depends: { leadInventory },
  run: async (
    { leadInventory },
    { input: { harness, seen } }: { input: { harness: Harness; seen: Seen } },
  ) => {
    try {
      const leads = await leadInventory.run({ input: seen.server });
      return leads.some((lead) => harness.providers.includes(lead.provider))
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
