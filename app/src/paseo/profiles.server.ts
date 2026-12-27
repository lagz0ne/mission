import { operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { accountReasons } from "./account-reasons.server";
import { noteChange } from "./account-reload.server";
import { accountInventory, type Provider } from "./accounts.server";
import { link } from "./bridge.server";
import { configTurn } from "./config-turn.server";
import {
  type AccountCheck,
  type AccountUsage,
  type HostUsage,
  paseoApi,
  type Profile,
  type ProfileSigning,
  type ProfilesRead,
  type ProfileTokenSaved,
} from "./contract";
import { loginTerminal } from "./login-terminal.server";
import { configWords, daemonEnv, fsModule, jsonOf, pathModule, textOf } from "./own.server";
import { cli, settingsSaid, snapshotSaid, signedIn, loginChecks } from "./profile-cli.server";

// Provider profiles (the human, 12-15: "let user managing profiles (as in claude and codex etc) and then should have a
// proper channel to help user login"). A profile is one of Paseo's providers, or one built on another with its own
// label and env (agents.providers.<id> in the daemon's config: extends, label, env such as CLAUDE_CONFIG_DIR). Paseo says
// whether a provider runs here, not whether its CLI is signed in: the server asks the CLI, with that profile's env only.

/** What Paseo says of each account's usage: its plan, and each window with how full it is and when it resets. */
const usageSaid = z.object({
  providers: z.array(
    z.object({
      providerId: z.string(),
      status: z.string(),
      planLabel: z.optional(z.nullable(z.string())),
      error: z.optional(z.nullable(z.string())),
      windows: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          usedPct: z.optional(z.nullable(z.number())),
          resetsAt: z.optional(z.nullable(z.string())),
        }),
      ),
    }),
  ),
});

/**
 * Each account's usage, by its provider id, as the daemon reports it (the human, 12-16: "the account doesn't seem to
 * report to the smith's mission, as such, the ui doesn't pick it up"). Paseo reads it with each provider's own env,
 * so a profile with its own sign-in has its own usage. A failure here never stops the profiles from showing.
 */
export const usageRead = operation({
  label: "paseo.profiles.usage",
  input: paseoApi["profiles.usage"].input,
  depends: { link, accountReasons },
  run: async ({ link, accountReasons }, { input }: { input: { server?: string } }) => {
    try {
      const said = usageSaid.safeParse(await link.call("listProviderUsage", [], input.server));
      if (!said.success) {
        return {
          kind: "failed",
          error: "Paseo's usage list is not one Mission can read.",
        } as const;
      }

      const byId: Record<string, AccountUsage> = Object.fromEntries(
        said.data.providers.map((one) => [
          one.providerId,
          {
            plan: one.planLabel ?? "",
            windows: one.windows.map((window) => ({
              id: window.id,
              label: window.label,
              usedPct: window.usedPct ?? null,
              resetsAt: window.resetsAt ?? "",
            })),
            note: one.status === "available" ? "" : accountReasons.reason(one.error || one.status),
          },
        ]),
      );
      return { kind: "read", byId } as const;
    } catch {
      return {
        kind: "failed",
        error: accountReasons.unknown,
      } as const;
    }
  },
});

/** The hosts the daemon links to, as Paseo lists them. */
export const hostsSaid = z.object({
  hosts: z.array(
    z.object({
      serverId: z.nullable(z.string()),
      label: z.nullable(z.string()),
      status: z.string(),
      enabled: z.boolean(),
    }),
  ),
});

const HOST_MS = 5_000;

/**
 * The accounts of each host the daemon links to and reaches now, with their usage, read through its route (12-16:
 * Mission's own daemon runs no lead and reports no Claude usage; the leads and their accounts are on a linked host).
 * A host list that cannot be read gives none: the daemon's own profiles still show.
 */
export const hostsUsage = operation({
  label: "paseo.profiles.hosts",
  depends: { link, usageRead, accountInventory },
  run: async ({ link, usageRead, accountInventory }): Promise<readonly HostUsage[]> => {
    const listed = hostsSaid.safeParse(await link.call("listHosts", []).catch(() => null));
    if (!listed.success) return [];

    const online = listed.data.hosts.flatMap((one) =>
      one.serverId !== null && one.enabled && one.status === "online"
        ? [{ serverId: one.serverId, name: one.label || one.serverId }]
        : [],
    );
    // a slow host must not hold the profiles of this daemon: each host has HOST_MS to answer
    return Promise.all(
      online.map(async (one) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<{ kind: "failed"; error: string }>((done) => {
          timer = setTimeout(
            () => done({ kind: "failed", error: `no answer in ${HOST_MS / 1000} s` }),
            HOST_MS,
          );
        });
        const [used, book] = await Promise.all([
          Promise.race([usageRead.run({ input: { server: one.serverId } }), late]),
          Promise.race([
            accountInventory
              .run({ input: { server: one.serverId } })
              .then((result) => (result.book.server ? result.book : undefined))
              .catch(() => undefined),
            late.then(() => undefined),
          ]),
        ]).finally(() => clearTimeout(timer));
        return used.kind === "read"
          ? {
              ...one,
              ...(book ? { book } : {}),
              accounts: Object.entries(used.byId).map(([id, usage]) => ({ id, ...usage })),
              note: "",
            }
          : {
              ...one,
              ...(book ? { book } : {}),
              accounts: [],
              note: `Could not read its usage: ${used.error}`,
            };
      }),
    );
  },
});

/** One profile: Paseo's entry, its settings, and its CLI's word on signing in. */
export const profileOf = operation({
  label: "paseo.profiles.one",
  depends: { signedIn, loginChecks },
  run: async (
    { signedIn, loginChecks },
    {
      input: { entry, set },
    }: {
      input: {
        entry: z.infer<typeof snapshotSaid>["entries"][number];
        set: { extends?: string; label?: string; env?: Record<string, string> } | undefined;
      };
    },
  ): Promise<Omit<Profile, "usage">> => {
    const base = set?.extends ?? entry.provider;
    const env = set?.env ?? {};
    const folder = base === "claude" ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME;
    const signed = await loginChecks.read({ id: entry.provider, base, folder }, () =>
      signedIn.run({ input: { base, custom: entry.source === "custom", env } }),
    );
    return {
      id: entry.provider,
      label: entry.label ?? entry.provider,
      base,
      custom: entry.source !== "builtin",
      status: entry.status,
      enabled: entry.enabled !== false,
      signedIn: signed.signedIn,
      how: signed.how,
    };
  },
});

/** Start sign-in and inventory as soon as the local settings arrive. Quota can run in parallel. */
const localProfiles = resource({
  label: "paseo.profiles.local",
  depends: { link, profileOf, accountInventory },
  factory:
    async ({ link, profileOf, accountInventory }) =>
    async () => {
      const [listed, settings] = await Promise.all([
        link.call("getProvidersSnapshot", [{}]),
        link.call("getDaemonConfig", []),
      ]);
      const snapshot = snapshotSaid.parse(listed);
      const { config } = settingsSaid.parse(settings);

      const [book, profiles] = await Promise.all([
        accountInventory
          .run({ input: { snapshot, config } })
          .then((result) => (result.book.server ? result.book : undefined))
          .catch(() => undefined),
        Promise.all(
          snapshot.entries.map((entry) =>
            profileOf.run({ input: { entry, set: config.providers?.[entry.provider] } }),
          ),
        ),
      ]);
      return { book, profiles };
    },
});

/** One host's checks in the controller's file: what it shows of each account (the repo's server/probe.ts shownProbes). */
const checksSaid = z.object({
  shown: z.catch(
    z.array(
      z.object({
        id: z.string(),
        ok: z.nullable(z.boolean()),
        why: z.string(),
        at: z.number(),
        by: z.enum(["usage", "heartbeat"]),
      }),
    ),
    [],
  ),
});

/**
 * Each host's account checks, from the controller's file in the ledger folder (`.account-probes.json`, by host: "home"
 * for Mission's daemon, else the host's serverId). No ledger folder, no file, or one that does not read: none.
 */
export const accountChecks = operation({
  label: "paseo.profiles.checks",
  depends: { env: daemonEnv, textOf, jsonOf },
  run: async ({ env, textOf, jsonOf }): Promise<Record<string, Record<string, AccountCheck>>> => {
    const dir = env.APP_LEDGER_DIR;
    if (!dir) return {};

    const text = await textOf.run({ input: `${dir}/.account-probes.json` });
    const read = z
      .record(z.string(), checksSaid)
      .safeParse(text ? jsonOf.run({ input: text }) : null);
    if (!read.success) return {};

    return Object.fromEntries(
      Object.entries(read.data).map(([host, one]) => [
        host,
        Object.fromEntries(one.shown.map(({ id, ...check }) => [id, check])),
      ]),
    );
  },
});

/** Each section can settle independently. Existing clients can still request both at once. */
export const profilesRead = operation({
  label: "paseo.profiles.read",
  input: paseoApi["profiles.read"].input,
  depends: { localProfiles, usageRead, hostsUsage, accountChecks, accountReasons },
  run: async (
    { localProfiles, usageRead, hostsUsage, accountChecks, accountReasons },
    { input },
  ): Promise<ProfilesRead> => {
    try {
      // each account's last check rides on its usage; a host also gives all of its own (an account it reads no usage of)
      const raw = await accountChecks.run();
      const checks = Object.fromEntries(
        Object.entries(raw).map(([host, rows]) => [
          host,
          Object.fromEntries(
            Object.entries(rows).map(([id, one]) => [id, accountReasons.check(one)]),
          ),
        ]),
      );
      const withCheck = <T extends AccountUsage>(usage: T, host: string, id: string): T => {
        const check = checks[host]?.[id];
        return check ? { ...usage, check } : usage;
      };
      const checked = (hosts: readonly HostUsage[]) =>
        hosts.map((host) => ({
          ...host,
          ...(checks[host.serverId] ? { checks: checks[host.serverId] } : {}),
          accounts: host.accounts.map((one) => withCheck(one, host.serverId, one.id)),
        }));
      if (input.section === "hosts") {
        return { kind: "read", profiles: [], hosts: checked(await hostsUsage.run()) };
      }

      const [local, used, found] = await Promise.all([
        localProfiles(),
        usageRead.run({ input: {} }),
        input.section === "home" ? [] : hostsUsage.run(),
      ]);
      const hosts = checked(found);
      const byId: Record<string, AccountUsage> = used.kind === "read" ? used.byId : {};
      const unread: AccountUsage = {
        plan: "",
        windows: [],
        note: used.kind === "read" ? "" : `Could not read its usage: ${used.error}`,
      };

      const profiles = local.profiles.map((one) => ({
        ...one,
        usage: withCheck(byId[one.id] ?? unread, "home", one.id),
      }));
      return { kind: "read", profiles, hosts, ...(local.book ? { book: local.book } : {}) };
    } catch {
      return { kind: "failed", error: "Could not read the accounts." };
    }
  },
});

/** Which system the server runs on, loaded when a profile's folder is first placed. */
export const osModule = resource({
  label: "module:node:os",
  factory: async () => {
    const { platform } = await import("node:os");
    return { platform };
  },
});

/**
 * Where profiles keep their folders: the config's profilesHome ("~" for HOME), else the system's own place for an app's
 * data, as env-paths and most CLIs place it (the human, 12-15: "go with common place for systems (linux, windows,
 * mac)"): Linux XDG_DATA_HOME or ~/.local/share, macOS ~/Library/Application Support, Windows LOCALAPPDATA.
 * The daemon reads these folders, so this holds while the server and the daemon share a machine, as they do here.
 */
export const profilesHome = operation({
  label: "paseo.profiles.home",
  depends: { env: daemonEnv, os: osModule, configWords },
  run: async ({ env, os, configWords }) => {
    const said = (await configWords.run()).profilesHome;
    const home = env.HOME || env.USERPROFILE || "";
    if (said) return said.replace(/^~(?=[\\/]|$)/, home);

    const places: Record<string, () => string> = {
      win32: () => `${env.LOCALAPPDATA || `${home}\\AppData\\Local`}\\Mission\\profiles`,
      darwin: () => `${home}/Library/Application Support/Mission/profiles`,
    };
    const xdg = () => `${env.XDG_DATA_HOME || `${home}/.local/share`}/mission/profiles`;
    return (places[os.platform()] ?? xdg)();
  },
});

/** A profile's settings in the daemon's config, as signing in reads them. */
type Settings = { extends?: string; env?: Record<string, string> } | undefined;

/**
 * Where a profile signs in: the CLI it is built on (Claude or Codex), the variable that names that CLI's home, and the
 * profile's own folder there ("": the CLI's usual home, as Paseo's own providers have).
 */
export const placeOf = operation({
  label: "paseo.profiles.place",
  run: (_, { input: { id, set } }: { input: { id: string; set: Settings } }) => {
    const base = set?.extends ?? id;
    if (base !== "claude" && base !== "codex") {
      return {
        kind: "refused",
        why: `Mission signs in Claude and Codex profiles; ${id} is on ${base}.`,
      } as const;
    }

    const own = ({ claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const)[base];
    return { kind: "place", base, own, folder: set?.env?.[own] ?? "" } as const;
  },
});

/**
 * The sign-in a profile runs in a terminal: its CLI's own login (claude's in a browser, codex's by a device code), or
 * claude's setup-token for a long-term token, with that profile's folder as the CLI's home when it has one. Only that
 * one variable goes on the line: never a token.
 */
export const signInLine = operation({
  label: "paseo.profiles.signin.line",
  depends: { cli, placeOf },
  run: async (
    { cli, placeOf },
    {
      input: { id, set, how, remote },
    }: {
      input: { id: string; set: Settings; remote?: boolean; how: "login" | "token" | undefined };
    },
  ) => {
    const place = placeOf.run({ input: { id, set } });
    if (place.kind === "refused") return place;

    if (id !== place.base && !place.folder) {
      return {
        kind: "refused",
        why: "This profile has no separate login folder. Add a profile to sign in separately.",
      } as const;
    }

    const words = (
      {
        claude: { login: ["auth", "login"], token: ["setup-token"] },
        codex: { login: ["login", "--device-auth"], token: [] },
      } as const
    )[place.base][how ?? "login"];
    if (words.length === 0) {
      return { kind: "refused", why: "Codex takes an API key: paste it in its row." } as const;
    }

    const args = [
      ...(place.folder ? [`${place.own}=${place.folder}`] : []),
      remote ? place.base : await cli.where(place.base),
      ...words,
    ];
    return { kind: "line", args } as const;
  },
});

/** Settings signs a profile in: a terminal on the daemon runs its CLI's login; the app opens it. */
export const profileSignIn = operation({
  label: "paseo.profiles.signin",
  input: paseoApi["profiles.signin"].input,
  depends: { link, signInLine, loginTerminal, noteChange },
  run: async (
    { link, signInLine, loginTerminal, noteChange },
    { input, random },
  ): Promise<ProfileSigning> => {
    try {
      const server = input.server;
      if (server !== undefined) {
        const identity = z
          .object({ serverId: z.string() })
          .parse(await link.call("getLastServerInfoMessage", [], server));
        if (identity.serverId !== server) {
          return { kind: "refused", why: "The sign-in host changed. Refresh Accounts." };
        }
      }

      const sets = await link
        .call("getDaemonConfig", [], server)
        .then((data) => settingsSaid.parse(data).config.providers ?? {});
      const line = await signInLine.run({
        input: { id: input.id, set: sets[input.id], how: input.how, remote: server !== undefined },
      });
      if (line.kind === "refused") return line;

      // A login must never pick up an API key or profile home from the daemon's shell. It leaves a file with this
      // name in the sign-in folder when it worked: the chats loaded before that then show as on the old login.
      const mark = `signed-in-${random.uuid()}`;
      const args = [
        "-c",
        'env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 "$@" && : > "$0"',
        mark,
        ...line.args,
      ];
      const { id: terminal, dir } = await loginTerminal(server, `Sign in: ${input.id}`, args);
      // setup-token only prints a token: the login changes when that one is saved
      if (input.how !== "token") {
        await noteChange.run({
          input: { server, provider: input.id, sign: { dir, mark, terminal } },
        });
      }
      return { kind: "opened", terminal };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** Never follow a shared settings link when saving or taking off a token.
 * Rename a new private file so even a link appearing during the write is never a write target. */
export const writeSettings = resource({
  label: "paseo.profiles.settings.write",
  depends: { fs: fsModule },
  factory:
    async ({ fs }) =>
    async (file: string, data: unknown) => {
      const linked = await fs.lstat(file).then(
        (entry) => entry.isSymbolicLink(),
        (error: unknown) => !(error instanceof Error && "code" in error && error.code === "ENOENT"),
      );
      if (linked) return false;

      const temp = file + "." + crypto.randomUUID() + ".tmp";
      await fs.writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      try {
        await fs.rename(temp, file);
        return true;
      } finally {
        await fs.rm(temp, { force: true }).catch(() => undefined);
      }
    },
});

/** Resolve the parent at each hop. The last file may not exist until this save. */
const pointsTo = resource({
  label: "paseo.profiles.settings.link",
  depends: { fs: fsModule, path: pathModule },
  factory: async ({ fs, path }) => {
    return async (from: string, file: string) => {
      let at = from;
      const seen = new Set<string>();
      while (!seen.has(at) && (await fs.lstat(at)).isSymbolicLink()) {
        seen.add(at);
        const link = await fs.readlink(at);
        const absolute = path.isAbsolute(link) ? link : path.dirname(at) + "/" + link;

        const parent = await fs.realpath(path.dirname(absolute));
        at = parent + "/" + path.basename(absolute);
        if (at === file) return true;
      }
      return false;
    };
  },
});

/** Only the internal token guard can supply this: it already read the linked configs. */
export const foldersChecked = tag<boolean>({
  label: "paseo.profiles.foldersChecked",
  default: false,
});

/** Remember only Claude folder names and labels, never a provider's environment.
 * Re-evaluate their links on this disk even when the server goes offline. */
export const linkedSettings = resource({
  label: "paseo.profiles.settings.linked",
  depends: { link, path: pathModule },
  factory: async ({ link, path }) => {
    const folders = (providers: Record<string, Provider>, local: boolean) => {
      const first = providers.claude?.env?.CLAUDE_CONFIG_DIR || (local && "~/.claude");
      const all: Record<string, Provider> = { claude: {}, ...providers };
      const onDisk = (dir: string) => local || path.isAbsolute(dir);
      const folderOf = (profile: Provider) => profile.env?.CLAUDE_CONFIG_DIR || first;
      return Object.entries(all).flatMap(([id, profile]) => {
        if ((profile.extends ?? id) !== "claude") return [];
        const dir = folderOf(profile);
        if (!dir || !onDisk(dir)) return [];
        return [{ id, dir, name: profile.label?.trim() || id }];
      });
    };
    const known = new Map<string, { name: string; profiles: ReturnType<typeof folders> }>();
    const keep = (server: string, name: string, providers: Record<string, Provider>) => {
      const local = server === link.besideId?.();
      known.set(server, { name, profiles: folders(providers, local) });
    };

    // One deadline for the directory and all the linked reads together.
    const refresh = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((done) => {
        timer = setTimeout(() => done(null), 2_000);
      });
      const ask = (method: string, server?: string) =>
        Promise.race([link.call(method, [], server).catch(() => null), late]);

      try {
        const list = hostsSaid.safeParse(await ask("listHosts"));
        if (!list.success) return ["Server list"];
        const missed: string[] = [];
        const here = link.localId?.();

        await Promise.all(
          list.data.hosts.map(async ({ enabled, serverId, status, label }) => {
            if (!enabled || !serverId || status !== "online" || serverId === here) return;
            const name = label || "Linked server";
            const reply = settingsSaid.safeParse(await ask("getDaemonConfig", serverId));
            if (reply.success) keep(serverId, name, reply.data.config.providers ?? {});
            else missed.push(name);
          }),
        );
        return missed;
      } finally {
        clearTimeout(timer);
      }
    };
    return { folders, keep, refresh, servers: () => [...known.values()] };
  },
});

/** Check the readers as well as the writer. A private file may have other
 * profiles pointing at it, even before the file itself exists. */
export const settingsReaders = operation({
  label: "paseo.profiles.settings.private",
  depends: { fs: fsModule, env: daemonEnv, pointsTo, linkedSettings, foldersChecked },
  run: async (
    { fs, env, pointsTo, linkedSettings, foldersChecked },
    { input }: { input: { folder: string; providers: Record<string, Provider>; id?: string } },
  ) => {
    const home = env.HOME || env.USERPROFILE;
    const expand = (name: string) => (home ? name.replace(/^~(?=[\\/]|$)/, home) : name);
    const folder = await fs.realpath(expand(input.folder));
    const file = folder + "/settings.json";

    const sharing = async (other: string) => {
      try {
        const dir = await fs.realpath(other);
        if (dir === folder) return "profile folder";
        if (await pointsTo(dir + "/settings.json", file)) return "settings file";
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
      return "";
    };

    const missed = foldersChecked ? [] : await linkedSettings.refresh();
    const readers: { name: string; what: string; home: boolean }[] = [];
    const here = { name: "Home", profiles: linkedSettings.folders(input.providers, true) };
    for (const server of [here, ...linkedSettings.servers()]) {
      for (const { id, dir, name } of server.profiles) {
        if (server === here && id === input.id) continue;
        const what = await sharing(expand(dir));
        if (what) readers.push({ name: name + " on " + server.name, what, home: server === here });
      }
    }
    // Two Paseos can use one login folder. A settings link from a different
    // folder would give a separate login the token too.
    const conflict = () => {
      const reader = readers.find((one) => one.home || one.what === "settings file");
      if (!reader) return "";
      const { name, what } = reader;
      return (
        name + " shares this " + what + ". Give it its own " + what + " before saving a token."
      );
    };
    return { file, readers, missed, why: conflict() };
  },
});

const unread = {
  kind: "refused",
  why: "Could not read Claude settings. Nothing was changed.",
} as const;

/** What Claude keeps in a profile's settings.json: its env, and what else it holds as it is. */
const claudeSettings = z.looseObject({ env: z.optional(z.record(z.string(), z.string())) });

/**
 * A Claude token in a profile's folder: CLAUDE_CODE_OAUTH_TOKEN in the env of its settings.json (0600), which claude
 * reads for that folder, and Paseo with it (it loads the user's settings). Whatever else the file holds stays.
 */
export const claudeToken = operation({
  label: "paseo.profiles.token.claude",
  depends: { writeSettings, jsonOf, fs: fsModule, settingsReaders, link },
  run: async (
    { writeSettings, jsonOf, fs, settingsReaders, link },
    {
      input,
    }: {
      input: {
        folder: string;
        token: string;
        id?: string;
        providers?: Record<string, Provider>;
        /** the env key: a long-term token, or an API key (Accounts > Add an account); none: the one the file holds */
        name?: "CLAUDE_CODE_OAUTH_TOKEN" | "ANTHROPIC_API_KEY";
      };
    },
  ) => {
    const { folder, token, name, id } = input;
    const target = async (): Promise<{ file: string } | { why: string }> => {
      const providers =
        input.providers ??
        settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers ??
        {};
      const { file, why } = await settingsReaders.run({ input: { folder, id, providers } });
      return why ? { why } : { file };
    };
    const checked = await target().catch(() => unread);
    if ("why" in checked) return { kind: "refused", why: checked.why } as const;
    const file = checked.file;

    const text = await fs
      .readFile(file, "utf8")
      .catch((error: unknown) =>
        error instanceof Error && "code" in error && error.code === "ENOENT" ? "{}" : "",
      );
    const read = claudeSettings.safeParse(jsonOf.run({ input: text }));
    if (!read.success) return unread;

    // a replace keeps the kind: an API key stays an API key (codex on the ship review)
    const was = read.data.env ?? {};
    const apiKey = Boolean(was.ANTHROPIC_API_KEY) && !was.CLAUDE_CODE_OAUTH_TOKEN;
    const key = name ?? (apiKey ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN");
    const env = { ...was, [key]: token };
    if (!(await writeSettings(file, { ...read.data, env }))) {
      return {
        kind: "refused",
        why: "This profile needs its own settings file to save a token.",
      } as const;
    }
    return { kind: "saved" } as const;
  },
});

/** A Codex API key in a profile's folder: codex login reads it on stdin and keeps it in that CODEX_HOME. */
export const codexToken = operation({
  label: "paseo.profiles.token.codex",
  depends: { cli },
  run: async (
    { cli },
    { input: { folder, token } }: { input: { folder: string; token: string } },
  ) => {
    const said = await cli.feed(
      "codex",
      ["login", "--with-api-key"],
      { CODEX_HOME: folder },
      token,
    );
    return said.code === 0
      ? ({ kind: "saved" } as const)
      : ({
          kind: "failed",
          error: "codex did not take the key.",
        } as const);
  },
});

/**
 * Settings keeps a long-term token for a profile of its own (the human, 12-15: "or create long term token"): in that
 * profile's folder, in the system's place for an app's data, never in Paseo's config. A provider with no folder of its
 * own keeps its sign-in where its CLI does, which Mission leaves alone.
 */
export const profileToken = operation({
  label: "paseo.profiles.token",
  input: paseoApi["profiles.token"].input,
  depends: { link, placeOf, claudeToken, codexToken, turn: configTurn },
  run: async (
    { link, placeOf, claudeToken, codexToken, turn },
    { input },
  ): Promise<ProfileTokenSaved> => {
    const token = input.token.trim();
    if (!/^\S{8,}$/.test(token)) {
      return { kind: "refused", why: "A token is one word of 8 signs or more." };
    }

    const save = async (): Promise<ProfileTokenSaved> => {
      const sets =
        settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers ?? {};
      const place = placeOf.run({ input: { id: input.id, set: sets[input.id] } });
      if (place.kind === "refused") return place;

      if (!place.folder) {
        return {
          kind: "refused",
          why: `${input.id} keeps its sign-in where its CLI does; add a profile to keep a token in a folder of its own.`,
        };
      }

      const folder = place.folder;
      return place.base === "claude"
        ? claudeToken.run({ input: { folder, token, id: input.id, providers: sets } })
        : codexToken.run({ input: { folder, token } });
    };

    try {
      return await turn.run(undefined, save);
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});
