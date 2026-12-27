import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, jsonOf } from "./own.server";

/** Node's child processes, loaded when a CLI is first asked. */
export const childModule = resource({
  label: "module:node:child_process",
  factory: async () => {
    const { execFile, spawn } = await import("node:child_process");
    return { execFile, spawn };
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
      where: (name: "claude" | "codex" | "gh") => {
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
const claudeStatus = z.object({
  loggedIn: z.boolean(),
  email: z.nullish(z.string()),
  authMethod: z.optional(z.string()),
});

/** Whether a profile's CLI is signed in, asked with that profile's env: "" when Mission has no way to ask it. */
export const signedIn = operation({
  label: "paseo.profiles.signed",
  depends: { cli, jsonOf },
  run: async (
    { cli, jsonOf },
    { input }: { input: { base: string; custom?: boolean; env: Readonly<Record<string, string>> } },
  ) => {
    const explicit = () =>
      input.base === "claude"
        ? input.env.CLAUDE_CONFIG_DIR ||
          input.env.CLAUDE_CODE_OAUTH_TOKEN ||
          input.env.ANTHROPIC_API_KEY
        : input.env.CODEX_HOME;
    const inherited = () => input.custom && !explicit();
    if (inherited()) return { signedIn: "", how: "" } as const;
    if (input.base === "claude") {
      const said = await cli.run("claude", ["auth", "status", "--json"], input.env);
      const read = claudeStatus.safeParse(jsonOf.run({ input: said.out }));
      if (!read.success) return { signedIn: "", how: "" } as const;

      const email = () =>
        z.email().safeParse(read.data.email).success ? { email: read.data.email } : {};
      return {
        ...email(),
        signedIn: read.data.loggedIn ? "yes" : "no",
        how:
          ["oauth_token", "claude.ai", "api_key", "console", "oauth", "claudeAi"].find(
            (one) => one === read.data.authMethod,
          ) ?? "",
      } as const;
    }

    if (input.base !== "codex") return { signedIn: "", how: "" } as const;

    const said = await cli.run("codex", ["login", "status"], input.env);
    const method = () =>
      /ChatGPT/i.test(said.out) ? "ChatGPT" : /api key/i.test(said.out) ? "API key" : "";
    const loggedOut = () => (/not logged in/i.test(said.out) ? "no" : "");
    return said.code === 0
      ? ({ signedIn: "yes", how: method() } as const)
      : ({ signedIn: loggedOut(), how: "" } as const);
  },
});

/** Paseo's providers as it lists them. */
export const snapshotSaid = z.object({
  entries: z.array(
    z.object({
      provider: z.string(),
      label: z.optional(z.string()),
      status: z.string(),
      enabled: z.optional(z.boolean()),
      source: z.optional(z.string()),
      defaultModeId: z.nullish(z.string()),
      modes: z.catch(
        z.array(
          z.object({
            id: z.string(),
            label: z.optional(z.string()),
            isUnattended: z.optional(z.boolean()),
          }),
        ),
        [],
      ),
      models: z.catch(
        z.array(
          z.object({
            id: z.string(),
            label: z.optional(z.string()),
            thinkingOptions: z.catch(z.array(z.object({ id: z.string() })), []),
          }),
        ),
        [],
      ),
    }),
  ),
});

/** The providers' settings in the daemon's config: what one extends, its label, its env. */
export const settingsSaid = z.object({
  config: z.object({
    agentProfiles: z.optional(
      z.array(
        z.looseObject({
          id: z.string(),
          provider: z.string(),
          modeId: z.optional(z.string()),
          model: z.optional(z.string()),
          thinkingOptionId: z.optional(z.string()),
        }),
      ),
    ),
    providers: z.optional(
      z.record(
        z.string(),
        z.object({
          enabled: z.optional(z.boolean()),
          extends: z.optional(z.string()),
          label: z.optional(z.string()),
          env: z.optional(z.record(z.string(), z.string())),
          // the harness's own options, opaque here (Claude's --settings text is read in harness.server.ts)
          options: z.optional(z.unknown()),
          /** the models pinned, in order: Paseo shows them first */
          shownModels: z.optional(z.array(z.string())),
        }),
      ),
    ),
  }),
});

export type CheckedPlace = {
  id: string;
  base: string;
  server?: string;
  folder?: string;
  recheck?: boolean;
};

const checkKey = operation({
  label: "accounts.login.checkKey",
  run: (_, { input: p }: { input: CheckedPlace }) =>
    JSON.stringify([p.server, p.id, p.base, p.folder ?? ""]),
});

/** A recent CLI answer proves this folder's sign-in even when Paseo has no usage for it.
 * Never carry a check across a change of provider, server or folder. */
export const loginChecks = resource({
  label: "accounts.login.checks",
  depends: { checkKey },
  factory: ({ checkKey }, { clock }) => {
    const checks = new Map<string, { ok: boolean; at: number }>();
    const changes = new Map<string, { at: number; email?: string }>();
    const pending = new Map<string, Promise<void>>();
    const asked = new Map<string, number>();
    const put = (p: CheckedPlace, ok: boolean, changed = false, email?: string) => {
      const at = clock.currentTimeMillis();
      const k = checkKey.run({ input: p });
      checks.set(k, { ok, at });
      if (changed) changes.set(k, { at, email });
    };
    const get = (p: CheckedPlace) => {
      const check = checks.get(checkKey.run({ input: p }));
      if (check && clock.currentTimeMillis() - check.at < 900_000) return check;
      return undefined;
    };

    // A new timestamp can still be the old agent reporting its own login.
    // If we know the owner, only a matching report can supply the balance.
    const changeSince = (p: CheckedPlace, fetchedAt?: string, label?: string | null) => {
      const k = checkKey.run({ input: p });
      const change = changes.get(k);
      if (!change) return undefined;

      const newer = !!fetchedAt && Date.parse(fetchedAt) > change.at;
      const matches = () =>
        !change.email || label?.trim().toLowerCase() === change.email.toLowerCase();
      if (newer && matches()) {
        changes.delete(k);
        return undefined;
      }
      return { ...change, recheck: newer };
    };

    // Share active questions. Only automatic reads wait before retrying an inconclusive one.
    const ask = async (
      p: CheckedPlace,
      read: () => Promise<{ signedIn: string; email?: string | null }>,
      manual: boolean,
    ) => {
      const k = checkKey.run({ input: p });
      const running = pending.get(k);
      if (running) return running;
      if (!manual && !p.recheck && get(p)) return;

      const at = clock.currentTimeMillis();
      const last = asked.get(k);
      if (!manual && last !== undefined && at - last < 300_000) return;
      asked.set(k, at);

      const before = checks.get(k);
      const owner = changes.get(k);
      const done = read()
        .then(({ signedIn: word, email }) => {
          // A sign-in completed while this question was out wins even in the same millisecond.
          if (checks.get(k) !== before || !word) return;
          put(p, word === "yes");
          // Keep the boundary at the in-app sign-in, even if the person
          // subsequently changed accounts in the CLI.
          if (owner && changes.get(k) === owner && word === "yes" && email) owner.email = email;
        })
        .catch(() => undefined);
      pending.set(k, done);
      await done;
      pending.delete(k);
    };
    return { get, put, ask, changeSince };
  },
});
