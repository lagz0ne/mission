import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import {
  type AccountUsage,
  type HostUsage,
  paseoApi,
  type Profile,
  type ProfileAdded,
  type ProfileSigning,
  type ProfilesRead,
  type ProfileTokenSaved,
} from "./contract";
import { configWords, daemonEnv, fsModule, jsonOf, textOf } from "./own.server";

// Provider profiles (the human, 12-15: "let user managing profiles (as in claude and codex etc) and then should have a
// proper channel to help user login"). A profile is one of Paseo's providers, or one built on another with its own
// label and env (agents.providers.<id> in the daemon's config: extends, label, env such as CLAUDE_CONFIG_DIR). Paseo says
// whether a provider runs here, not whether its CLI is signed in: the server asks the CLI, with that profile's env only.

/** Node's child processes, loaded when a CLI is first asked. */
const childModule = resource({
  label: "module:node:child_process",
  factory: async () => {
    const { execFile } = await import("node:child_process");
    return { execFile };
  },
});

/** What a CLI said: its exit code (0: it did it) and its output. */
type Said = { code: number; out: string };

/**
 * The CLIs on this machine, run with a clean env (HOME, PATH, and what the caller gives): a token in the server's own env
 * never makes a profile look signed in. Each CLI is found once, as a login shell finds it; a run lasts 10 s at most.
 */
export const cli = resource({
  label: "paseo.profiles.cli",
  depends: { child: childModule, env: daemonEnv },
  factory: async ({ child, env }) => {
    const plain = { HOME: env.HOME ?? "", PATH: env.PATH ?? "/usr/bin:/bin", LANG: "C.UTF-8" };
    const found = new Map<string, Promise<string>>();
    const self = {
      exec: (file: string, args: readonly string[], extra: Readonly<Record<string, string>>) =>
        new Promise<Said>((done) => {
          child.execFile(
            file,
            [...args],
            { env: { ...plain, ...extra }, timeout: 10_000 },
            (error, out, err) => done({ code: error === null ? 0 : 1, out: `${out}${err}` }),
          );
        }),
      /** Where a CLI is, as the user's login shell finds it; its name when none does. */
      where: (name: "claude" | "codex") => {
        const known =
          found.get(name) ??
          self
            .exec(env.SHELL || "/bin/sh", ["-lc", `command -v ${name}`], {})
            .then((said) => said.out.trim().split("\n").at(-1) || name);
        found.set(name, known);
        return known;
      },
      run: async (
        name: "claude" | "codex",
        args: readonly string[],
        extra: Readonly<Record<string, string>>,
      ) => self.exec(await self.where(name), args, extra),
      /** Runs a CLI with `text` on its stdin: a key it reads there never goes on its command line. */
      feed: async (
        name: "claude" | "codex",
        args: readonly string[],
        extra: Readonly<Record<string, string>>,
        text: string,
      ) => {
        const file = await self.where(name);
        return new Promise<Said>((done) => {
          const ran = child.execFile(
            file,
            [...args],
            { env: { ...plain, ...extra }, timeout: 10_000 },
            (error, out, err) => done({ code: error === null ? 0 : 1, out: `${out}${err}` }),
          );
          ran.stdin?.end(text);
        });
      },
    };
    return self;
  },
});

/** What `claude auth status --json` says. */
const claudeStatus = z.object({ loggedIn: z.boolean(), authMethod: z.optional(z.string()) });

/** Whether a profile's CLI is signed in, asked with that profile's env: "" when Mission has no way to ask it. */
export const signedIn = operation({
  label: "paseo.profiles.signed",
  depends: { cli, jsonOf },
  run: async (
    { cli, jsonOf },
    { input }: { input: { base: string; env: Readonly<Record<string, string>> } },
  ) => {
    if (input.base === "claude") {
      const said = await cli.run("claude", ["auth", "status", "--json"], input.env);
      const read = claudeStatus.safeParse(jsonOf.run({ input: said.out }));
      if (!read.success) return { signedIn: "", how: "" } as const;

      return {
        signedIn: read.data.loggedIn ? "yes" : "no",
        how: read.data.authMethod ?? "",
      } as const;
    }

    if (input.base !== "codex") return { signedIn: "", how: "" } as const;

    const said = await cli.run("codex", ["login", "status"], input.env);
    return said.code === 0
      ? ({ signedIn: "yes", how: said.out.trim().replace(/^Logged in using /, "") } as const)
      : ({ signedIn: "no", how: "" } as const);
  },
});

/** Paseo's providers as it lists them. */
const snapshotSaid = z.object({
  entries: z.array(
    z.object({
      provider: z.string(),
      label: z.optional(z.string()),
      status: z.string(),
      enabled: z.optional(z.boolean()),
      source: z.optional(z.string()),
    }),
  ),
});

/** The providers' settings in the daemon's config: what one extends, its label, its env. */
const settingsSaid = z.object({
  config: z.object({
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          extends: z.optional(z.string()),
          label: z.optional(z.string()),
          env: z.optional(z.record(z.string(), z.string())),
        }),
      ),
    ),
  }),
});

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
  depends: { link },
  run: async ({ link }, { input }: { input: { server?: string } }) => {
    try {
      const said = usageSaid.safeParse(await link.call("listProviderUsage", [], input.server));
      if (!said.success) {
        return { kind: "failed", error: "Paseo's usage list is not one Mission can read." } as const;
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
            note: one.status === "available" ? "" : one.error || one.status,
          },
        ]),
      );
      return { kind: "read", byId } as const;
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) } as const;
    }
  },
});

/** The hosts the daemon links to, as Paseo lists them. */
const hostsSaid = z.object({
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
  depends: { link, usageRead },
  run: async ({ link, usageRead }): Promise<readonly HostUsage[]> => {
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
          timer = setTimeout(() => done({ kind: "failed", error: `no answer in ${HOST_MS / 1000} s` }), HOST_MS);
        });
        const used = await Promise.race([usageRead.run({ input: { server: one.serverId } }), late]).finally(() => clearTimeout(timer));
        return used.kind === "read"
          ? {
              ...one,
              accounts: Object.entries(used.byId).map(([id, usage]) => ({ id, ...usage })),
              note: "",
            }
          : { ...one, accounts: [], note: `Could not read its usage: ${used.error}` };
      }),
    );
  },
});

/** One profile: Paseo's entry, its settings, and its CLI's word on signing in. */
export const profileOf = operation({
  label: "paseo.profiles.one",
  depends: { signedIn },
  run: async (
    { signedIn },
    {
      input: { entry, set, usage },
    }: {
      input: {
        entry: z.infer<typeof snapshotSaid>["entries"][number];
        set: { extends?: string; label?: string; env?: Record<string, string> } | undefined;
        usage: AccountUsage;
      };
    },
  ): Promise<Profile> => {
    const base = set?.extends ?? entry.provider;
    const signed = await signedIn.run({ input: { base, env: set?.env ?? {} } });
    return {
      id: entry.provider,
      label: entry.label ?? entry.provider,
      base,
      custom: entry.source !== "builtin",
      status: entry.status,
      enabled: entry.enabled !== false,
      ...signed,
      usage,
    };
  },
});

/** Settings' profiles: each of Paseo's providers with its settings, and whether its CLI is signed in. */
export const profilesRead = operation({
  label: "paseo.profiles.read",
  input: paseoApi["profiles.read"].input,
  depends: { link, profileOf, usageRead, hostsUsage },
  run: async ({ link, profileOf, usageRead, hostsUsage }): Promise<ProfilesRead> => {
    try {
      const [listed, config, used, hosts] = await Promise.all([
        link.call("getProvidersSnapshot", [{}]),
        link.call("getDaemonConfig", []),
        usageRead.run({ input: {} }),
        hostsUsage.run(),
      ]);
      const sets = settingsSaid.parse(config).config.providers ?? {};

      // an account the daemon reports nothing for shows nothing; a usage read that failed says why on each
      const byId: Record<string, AccountUsage> = used.kind === "read" ? used.byId : {};
      const unread: AccountUsage = {
        plan: "",
        windows: [],
        note: used.kind === "read" ? "" : `Could not read its usage: ${used.error}`,
      };

      const profiles = await Promise.all(
        snapshotSaid.parse(listed).entries.map((entry) =>
          profileOf.run({
            input: { entry, set: sets[entry.provider], usage: byId[entry.provider] ?? unread },
          }),
        ),
      );
      return { kind: "read", profiles, hosts };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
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

/** Settings adds a profile: a folder of its own (0700) and a provider in Paseo's config built on Claude or Codex. */
export const profileAdd = operation({
  label: "paseo.profiles.add",
  input: paseoApi["profiles.add"].input,
  depends: { link, fs: fsModule, profilesHome, os: osModule },
  run: async ({ link, fs, profilesHome, os }, { input }): Promise<ProfileAdded> => {
    const label = input.label.trim();
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!slug) return { kind: "refused", why: "A profile's name needs a letter or a digit." };

    const id = `${input.base}-${slug}`;
    try {
      const sets =
        settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers ?? {};
      if (sets[id]) return { kind: "refused", why: `There is a profile ${id} already.` };

      const folder = `${await profilesHome.run()}${os.platform() === "win32" ? "\\" : "/"}${id}`;
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await fs.chmod(folder, 0o700);
      const own = input.base === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      await link.call("patchDaemonConfig", [
        { providers: { [id]: { extends: input.base, label, env: { [own]: folder } } } },
      ]);
      return { kind: "added", id, folder };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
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
      input: { id, set, how },
    }: { input: { id: string; set: Settings; how: "login" | "token" | undefined } },
  ) => {
    const place = placeOf.run({ input: { id, set } });
    if (place.kind === "refused") return place;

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
      await cli.where(place.base),
      ...words,
    ];
    return { kind: "line", args } as const;
  },
});

/** What Paseo says when it makes a terminal. */
const madeSaid = z.object({
  terminal: z.optional(z.nullable(z.object({ id: z.string() }))),
  error: z.optional(z.nullable(z.string())),
});

/** Settings signs a profile in: a terminal on the daemon runs its CLI's login; the app opens it. */
export const profileSignIn = operation({
  label: "paseo.profiles.signin",
  input: paseoApi["profiles.signin"].input,
  depends: { link, signInLine, env: daemonEnv },
  run: async ({ link, signInLine, env }, { input }): Promise<ProfileSigning> => {
    try {
      const sets =
        settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers ?? {};
      const line = await signInLine.run({
        input: { id: input.id, set: sets[input.id], how: input.how },
      });
      if (line.kind === "refused") return line;

      const made = madeSaid.parse(
        await link.call("createTerminal", [
          env.HOME || "/",
          `Sign in: ${input.id}`,
          undefined,
          { command: "env", args: line.args },
        ]),
      );
      return made.terminal
        ? { kind: "opened", terminal: made.terminal.id }
        : { kind: "failed", error: made.error || "Paseo made no terminal." };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** What Claude keeps in a profile's settings.json: its env, and what else it holds as it is. */
const claudeSettings = z.looseObject({ env: z.optional(z.record(z.string(), z.string())) });

/**
 * A Claude token in a profile's folder: CLAUDE_CODE_OAUTH_TOKEN in the env of its settings.json (0600), which claude
 * reads for that folder, and Paseo with it (it loads the user's settings). Whatever else the file holds stays.
 */
export const claudeToken = operation({
  label: "paseo.profiles.token.claude",
  depends: { fs: fsModule, jsonOf, textOf },
  run: async (
    { fs, jsonOf, textOf },
    { input: { folder, token } }: { input: { folder: string; token: string } },
  ) => {
    const file = `${folder}/settings.json`;
    const text = await textOf.run({ input: file });
    const read = claudeSettings.safeParse(text ? jsonOf.run({ input: text }) : {});
    if (!read.success) {
      return {
        kind: "refused",
        why: `${file} is not a settings file Mission can read; it stays as it is.`,
      } as const;
    }

    const env = { ...read.data.env, CLAUDE_CODE_OAUTH_TOKEN: token };
    await fs.writeFile(file, `${JSON.stringify({ ...read.data, env }, null, 2)}\n`, {
      mode: 0o600,
    });
    await fs.chmod(file, 0o600);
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
          error: said.out.trim().replaceAll(token, "…") || "codex did not take the key.",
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
  depends: { link, placeOf, claudeToken, codexToken },
  run: async (
    { link, placeOf, claudeToken, codexToken },
    { input },
  ): Promise<ProfileTokenSaved> => {
    const token = input.token.trim();
    if (!/^\S{8,}$/.test(token)) {
      return { kind: "refused", why: "A token is one word of 8 signs or more." };
    }

    try {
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

      const keep = { input: { folder: place.folder, token } };
      return place.base === "claude" ? await claudeToken.run(keep) : await codexToken.run(keep);
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});
