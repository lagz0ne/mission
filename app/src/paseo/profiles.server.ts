import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { link } from "./bridge.server";
import { paseoApi, type Profile, type ProfilesRead } from "./contract";
import { daemonEnv, jsonOf } from "./own.server";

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

/** One profile: Paseo's entry, its settings, and its CLI's word on signing in. */
export const profileOf = operation({
  label: "paseo.profiles.one",
  depends: { signedIn },
  run: async (
    { signedIn },
    {
      input: { entry, set },
    }: {
      input: {
        entry: z.infer<typeof snapshotSaid>["entries"][number];
        set: { extends?: string; label?: string; env?: Record<string, string> } | undefined;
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
    };
  },
});

/** Settings' profiles: each of Paseo's providers with its settings, and whether its CLI is signed in. */
export const profilesRead = operation({
  label: "paseo.profiles.read",
  input: paseoApi["profiles.read"].input,
  depends: { link, profileOf },
  run: async ({ link, profileOf }): Promise<ProfilesRead> => {
    try {
      const [listed, config] = await Promise.all([
        link.call("getProvidersSnapshot", [{}]),
        link.call("getDaemonConfig", []),
      ]);
      const sets = settingsSaid.parse(config).config.providers ?? {};
      const profiles = await Promise.all(
        snapshotSaid
          .parse(listed)
          .entries.map((entry) => profileOf.run({ input: { entry, set: sets[entry.provider] } })),
      );
      return { kind: "read", profiles };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});
