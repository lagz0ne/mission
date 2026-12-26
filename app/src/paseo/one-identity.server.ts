import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { daemonEnv, fsModule } from "./own.server";

// Display only. Never return file contents, credential fields, parse errors or the claims object.
const email = z.email();
const claude = z.object({ oauthAccount: z.object({ emailAddress: email }) });

const codex = z.object({
  email: z.optional(email),
  tokens: z.optional(z.object({ id_token: z.optional(z.string()) })),
});

const login = /^@?[a-z\d][a-z\d_.-]{0,38}$/i;
const opaque = /(?:\bsk-|gh[pousr]_|github_pat_|^eyJ|[a-z\d_-]{40})/i;

export const localEmail = operation({
  label: "accounts.identity.email",
  depends: { env: daemonEnv, fs: fsModule },
  run: async (
    { env, fs },
    { input }: { input: { base: string; custom: boolean; folder?: string } },
  ) => {
    const { base, custom, folder } = input;
    const home = !custom && env.HOME;
    if (!folder && !home) return;
    const claudeEmail = async () => {
      const file = folder ? folder + "/.claude.json" : home + "/.claude.json";
      const text = await fs.readFile(file, "utf8");
      return claude.safeParse(JSON.parse(text)).data?.oauthAccount.emailAddress;
    };

    const codexEmail = async () => {
      const text = await fs.readFile((folder || home + "/.codex") + "/auth.json", "utf8");
      const account = codex.parse(JSON.parse(text));
      if (account.email) return account.email;

      // Unverified display metadata only. Never use a claim for authorization.
      const payload = account.tokens?.id_token?.split(".")[1];
      if (!payload) return;
      return z
        .object({ email })
        .parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).email;
    };
    try {
      if (base === "claude") return await claudeEmail();
      if (base === "codex") return await codexEmail();
      return undefined;
    } catch {
      return undefined;
    }
  },
});

export const displayIdentity = operation({
  label: "accounts.identity.display",
  run: (_, { input }: { input: { label?: string; profile: string; base: string } }) => {
    const { base, profile } = input;
    const label = input.label?.trim() ?? "";
    const usable = label.toLowerCase() !== base && !opaque.test(label);

    const known = () => email.safeParse(label).success || login.test(label);
    const signInLabel = usable && known() ? label : undefined;
    const profileLabel = opaque.test(profile) || profile.toLowerCase() === base ? "" : profile;
    return { signInLabel, profileLabel };
  },
});

/** Where gh keeps its logins on this machine, for this user; "" with no home. */
export const githubFolder = operation({
  label: "accounts.identity.github.folder",
  depends: { env: daemonEnv },
  run: ({ env }) => {
    const config = env.XDG_CONFIG_HOME || (env.HOME && env.HOME + "/.config");
    return env.GH_CONFIG_DIR || (config ? config + "/gh" : "");
  },
});

// gh may keep several users with their credentials in the system keyring. A name proves
// only that the login is configured here; github.server.ts asks whether it works.
const hosts = z.object({
  "github.com": z.object({
    user: z.optional(z.string()),
    users: z.optional(z.record(z.string(), z.unknown())),
  }),
});

export const githubLogins = operation({
  label: "accounts.identity.github",
  depends: { githubFolder, fs: fsModule },
  run: async ({ githubFolder, fs }): Promise<string[]> => {
    const dir = githubFolder.run();
    if (!dir) return [];
    try {
      const text = await fs.readFile(dir + "/hosts.yml", "utf8");
      const host = hosts.parse(Bun.YAML.parse(text))["github.com"];
      const names = [host.user ?? "", ...Object.keys(host.users ?? {})];
      const logins = new Map<string, string>();

      const unseen = (name: string) =>
        /^[a-z\d][a-z\d-]{0,38}$/i.test(name) &&
        !opaque.test(name) &&
        !logins.has(name.toLowerCase());
      for (const name of names) {
        if (unseen(name)) {
          logins.set(name.toLowerCase(), "@" + name);
        }
      }
      return [...logins.values()];
    } catch {
      return [];
    }
  },
});
