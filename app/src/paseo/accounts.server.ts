import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import {
  COMPACT_KEYS,
  PRIVATE_LOGIN,
  type AccountBook,
  type AccountEntry,
  type AccountRequest,
  type AccountResult,
} from "./account-contract";
import { callOf, link } from "./bridge.server";
import { paseoApi } from "./contract";
import { modelRows } from "./engines";
import { loginTerminal } from "./login-terminal.server";
import { settingsSaid, snapshotSaid, signedIn } from "./profile-cli.server";
import { type Providers, type Source, usageReader } from "./profile-usage.server";

const identity = z.object({ serverId: z.string().check(z.minLength(1)) });

const agent = z.object({
  id: z.string(),
  provider: z.string(),
  archivedAt: z.nullish(z.string()),
  background: z.optional(z.boolean()),
  labels: z.nullish(z.record(z.string(), z.string())),
  model: z.nullish(z.string()),
  currentModeId: z.nullish(z.string()),
  thinkingOptionId: z.nullish(z.string()),
  title: z.nullish(z.string()),
  status: z.optional(z.string()),
  createdAt: z.nullish(z.string()),
  updatedAt: z.nullish(z.string()),
  lastUserMessageAt: z.nullish(z.string()),
  /** "<session>:<model>" while it is loaded; a reload gives a new session */
  usageScopeKey: z.nullish(z.string()),
  pendingPermissions: z.nullish(z.array(z.unknown())),
  backgroundWork: z.nullish(
    z.object({ count: z.optional(z.number()), runningCount: z.optional(z.number()) }),
  ),
});

export type Lead = z.infer<typeof agent>;

const page = z.object({
  entries: z.array(z.object({ agent })),
  pageInfo: z.object({ nextCursor: z.nullish(z.string()) }),
});

export type Settings = z.infer<typeof settingsSaid>["config"];
export type Provider = NonNullable<Settings["providers"]>[string];
type Snapshot = z.infer<typeof snapshotSaid>;

/** Every agent of one server that is not archived, every page: its leads and its chats. */
export const liveAgents = operation({
  label: "accounts.agents",
  depends: { link },
  run: async ({ link }, { input: server }: { input: string | undefined }) => {
    const seen = new Set<string>();
    const agents: Lead[] = [];
    let cursor: string | null | undefined;
    do {
      const answer = page.parse(
        await link.call(
          "fetchAgents",
          [
            {
              filter: { includeBackground: true },
              page: { limit: 200, ...(cursor ? { cursor } : {}) },
            },
          ],
          server,
        ),
      );
      agents.push(...answer.entries.map((one) => one.agent).filter((one) => !one.archivedAt));
      cursor = answer.pageInfo.nextCursor;

      if (cursor && seen.has(cursor)) throw new Error("Incomplete agent inventory");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return agents;
  },
});

/** Never use the merged UI list to authorize a move. A linked server can have the same agent IDs as home. */
export const leadInventory = operation({
  label: "accounts.leads",
  depends: { liveAgents },
  run: async ({ liveAgents }, { input: server }: { input: string }) =>
    (await liveAgents.run({ input: server })).filter((one) => one.labels?.role === "lead"),
});

// A distinct label while off survives a restart without a second store. Remove
// the suffix on activation so a later manual pause is never treated as a new add.
export const PENDING_LABEL = " · Not signed in yet";

export const pendingProfile = operation({
  label: "accounts.pendingProfile",
  run: (_, { input: set }: { input: Provider | undefined }) => {
    if (!set || set.enabled !== false || !set.label?.endsWith(PENDING_LABEL)) return "";
    const folderOf = () =>
      set.extends === "claude" ? set.env?.CLAUDE_CONFIG_DIR : set.env?.CODEX_HOME;
    const folder = folderOf();
    if (
      !folder ||
      !/[\\/]\.mission-profile-[a-f0-9-]{36}(?:-[a-f0-9-]{36})?(?:-rules|-own)?$/.test(folder)
    ) {
      return "";
    }
    return set.label.slice(0, -PENDING_LABEL.length);
  },
});

export const accountRows = operation({
  label: "accounts.rows",
  depends: { pendingProfile },
  run: (
    { pendingProfile },
    { input }: { input: { snapshot: Snapshot; config: Settings; leads: Lead[] } },
  ): AccountEntry[] => {
    const { config, leads, snapshot } = input;
    const providers = config.providers ?? {};
    const saved = (id: string) => {
      const defaults = config.agentProfiles?.find(
        (one) => one.id === "mission-" + id && one.provider === id,
      );
      if (!defaults) return {};
      return {
        hasProfile: true,
        ...(defaults.modeId ? { modeId: defaults.modeId } : {}),
        ...(defaults.model ? { model: defaults.model } : {}),
        ...(defaults.thinkingOptionId ? { thinkingOptionId: defaults.thinkingOptionId } : {}),
      };
    };

    // the pins of a provider (its own, else its base's) lead its models, as in every model picker
    const ordered = (id: string, models: Snapshot["entries"][number]["models"]) => {
      const own = providers[id]?.shownModels;
      const pins = own?.length ? own : (providers[providers[id]?.extends ?? id]?.shownModels ?? []);
      const rank = (model: string) => (pins.includes(model) ? pins.indexOf(model) : pins.length);
      return [...models].sort((a, b) => rank(a.id) - rank(b.id));
    };
    const enabled = (id: string, fallback = true) => providers[id]?.enabled ?? fallback;
    const folder = (id: string) =>
      providers[id]?.env?.CODEX_HOME || providers[id]?.env?.CLAUDE_CONFIG_DIR;
    // Disabled profiles can be absent from the running providers snapshot.
    const entries = [...snapshot.entries];
    for (const [provider, set] of Object.entries(providers)) {
      const label = pendingProfile.run({ input: set });
      if (label && !entries.some((one) => one.provider === provider)) {
        entries.push({
          provider,
          label,
          enabled: false,
          status: "disabled",
          models: [],
          modes: [],
        });
      }
    }
    return entries.map((entry) => {
      const id = entry.provider;
      const set = providers[id];
      const shared = Object.keys(providers).filter(
        (other) => other !== id && folder(id) && folder(id) === folder(other),
      );
      return {
        id,
        label: pendingProfile.run({ input: set }) || entry.label || id,
        base: set?.extends ?? id,
        enabled: enabled(id, entry.enabled),
        status: entry.status,
        ...saved(id),
        models: ordered(id, entry.models),
        modes: entry.modes,
        defaultModeId: entry.defaultModeId,
        shared,
        leads: leads
          .filter((one) => one.provider === id)
          .map((one) => ({
            id: one.id,
            name: [one.labels?.project, one.labels?.mission].filter(Boolean).join("/") || one.id,
            background: one.background === true,
          })),
      };
    });
  },
});

export const accountInventory = operation({
  label: "accounts.inventory",
  depends: { link, liveAgents, accountRows, modelRows },
  run: async (
    { link, liveAgents, accountRows, modelRows },
    { input }: { input: { server?: string; snapshot?: Snapshot; config?: Settings } },
  ) => {
    const info = identity.safeParse(await link.call("getLastServerInfoMessage", [], input.server));
    if (!info.success) {
      return { book: { server: "", entries: [] }, config: {}, leads: [], agents: [] };
    }
    const { serverId: server } = info.data;
    if (input.server !== undefined && input.server !== server) throw new Error("Wrong host");

    // one read of the agents: its leads, and the rest for whoever needs the chats too
    const [snapshot, config, agents] = await Promise.all([
      input.snapshot ??
        link.call("getProvidersSnapshot", [{}], server).then((data) => snapshotSaid.parse(data)),
      input.config ??
        link.call("getDaemonConfig", [], server).then((data) => settingsSaid.parse(data).config),
      liveAgents.run({ input: server }),
    ]);
    const leads = agents.filter((one) => one.labels?.role === "lead");
    const entries = accountRows.run({ input: { snapshot, config, leads } });
    const book: AccountBook = { server, entries, models: modelRows.run({ input: entries }) };
    return { book, config, leads, agents };
  },
});

type LoginMail = { onEmail?: (email: string) => void };

/** Keep the CLI output on its host. Pairing alone asks for the public address with the status word. */
const remoteStatus = operation({
  label: "accounts.remote.status",
  depends: { link, loginTerminal },
  run: async (
    { link, loginTerminal },
    {
      input,
      clock,
    }: {
      input: LoginMail & { server: string; base: string; folder: string };
      clock: { sleep: (ms: number) => Promise<void> };
    },
  ) => {
    const { server, base, folder } = input;

    const script = () => {
      const email = input.onEmail
        ? String.raw`printf '%s\n' "$reply" | sed -nE 's/.*"email"[[:space:]]*:[[:space:]]*"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+)".*/LOGIN_EMAIL \1/p'; `
        : "";
      const status =
        base === "codex"
          ? 'case "$(codex login status 2>&1)" in *"Logged in using"*) echo LOGIN_YES;; *"Not logged in"*) echo LOGIN_NO;; *) echo UNKNOWN;; esac'
          : 'reply=$(claude auth status --json 2>/dev/null); case "$(printf %s "$reply" | tr -d "[:space:]")" in *\'"loggedIn":true\'*) ' +
            email +
            "echo LOGIN_YES;; *'\"loggedIn\":false'*) echo LOGIN_NO;; *) echo UNKNOWN;; esac";
      return (email && base === "claude" ? "stty cols 512; " : "") + status + "; sleep 15";
    };
    const own = base === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
    const command =
      'exec env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 ' +
      (folder ? own + '="$1" ' : "") +
      '/bin/sh -c "$2"';

    const { id } = await loginTerminal(server, PRIVATE_LOGIN, [
      "-c",
      command,
      "check",
      folder,
      script(),
    ]);
    const address = (lines: string[]) => {
      if (base !== "claude" || !input.onEmail) return;
      const prefix = "LOGIN_EMAIL ";
      const line = lines.find((one) => one.startsWith(prefix));
      const read = z.email().safeParse(line?.slice(prefix.length).trim());
      if (read.success) input.onEmail(read.data);
    };
    try {
      for (let attempt = 0; attempt < 20; attempt++) {
        await clock.sleep(400);
        const screen = z
          .object({ lines: z.array(z.string()) })
          .parse(await link.call("captureTerminal", [id, { stripAnsi: true }], server));
        const word = screen.lines
          .map((line) => line.trim())
          .find((line) => ["LOGIN_YES", "LOGIN_NO", "UNKNOWN"].includes(line));
        if (word === "LOGIN_YES") address(screen.lines);
        if (word) return word === "LOGIN_YES" ? "yes" : word === "LOGIN_NO" ? "no" : "";
      }
      return "";
    } finally {
      await link.call("killTerminal", [id], server).catch(() => undefined);
    }
  },
});

/** The env keys a remote login check may see on a provider: its login folder, and the compact keys (no login). */
const COMPACT: readonly string[] = Object.values(COMPACT_KEYS);

/** The env keys of a credential Accounts > Add an account writes on a linked server (a Claude token, or an API key). */
const CREDENTIALS: readonly string[] = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"];

// Override credentials in Paseo's own environment, even when its base
// provider does not mention them. Blank is the only permitted value.
export const blankClaude = {
  CLAUDE_CODE_OAUTH_TOKEN: "",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
};

export const isolatedLogin = operation({
  label: "accounts.isolated",
  run: (
    _,
    {
      input: { base, env = {}, strict },
    }: { input: { base: string; env?: Readonly<Record<string, string>>; strict?: boolean } },
  ) => {
    const own = base === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    const blank = base === "claude" ? Object.keys(blankClaude) : [];
    const clean = (key: string) => blank.includes(key) && env[key] === "";

    const marked = /[\\/]\.mission-profile-.*-(rules|own)$/.test(env[own] ?? "");
    if (strict && marked && !blank.every(clean)) return false;
    return Object.keys(env).every(
      (key) => key === own || clean(key) || (!strict && COMPACT.includes(key)),
    );
  },
});

/** A profile inherits these settings even with a private login folder. */
export const subscriptionConflict = operation({
  label: "accounts.subscriptionConflict",
  depends: { link },
  run: async (
    { link },
    {
      input,
    }: {
      input: {
        base: "claude" | "codex";
        provider: Provider | undefined;
        server: string;
        name?: string;
      };
    },
  ) => {
    const env = input.provider?.env ?? {};
    const names =
      input.base === "claude"
        ? [
            ...CREDENTIALS,
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_BASE_URL",
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_USE_VERTEX",
            "CLAUDE_CODE_USE_FOUNDRY",
          ]
        : [
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "OPENAI_BASE_URL",
            "CODEX_BASE_URL",
            "OPENAI_API_BASE",
            "CODEX_AUTH_TOKEN",
          ];
    if (!names.some((key) => env[key])) return "";

    const label = async () => {
      const list = z
        .object({
          hosts: z.array(
            z.object({ serverId: z.nullable(z.string()), label: z.nullable(z.string()) }),
          ),
        })
        .safeParse(await link.call("listHosts", []).catch(() => null));
      return list.data?.hosts.find((one) => one.serverId === input.server)?.label;
    };
    const name = input.name || (await label()) || "The linked server";
    return name + " has a key or custom address that would override this subscription.";
  },
});

/**
 * Whether a linked server's Claude profile is one Accounts > Add an account wrote there: no folder, one credential that
 * is not empty, and nothing else but the compact keys. Its token is not run in a terminal there (it would sit on a
 * command line); its usage read says when it fails.
 */
const credentialOf = operation({
  label: "accounts.login.credential",
  run: (
    _,
    { input: { base, env } }: { input: { base: string; env: Readonly<Record<string, string>> } },
  ) => {
    const names = Object.keys(env);
    const held = names.filter((name) => CREDENTIALS.includes(name) && env[name]);
    if (base !== "claude" || held.length !== 1) return false;

    return names.every((name) => CREDENTIALS.includes(name) || COMPACT.includes(name));
  },
});

/**
 * A login on a linked server: a credential Add wrote there counts; else its CLI checks the login folder there, when that
 * folder is all of the login (the compact keys Mission writes may sit next to it); else not known ("").
 */
const remoteLogin = operation({
  label: "accounts.login.remote",
  depends: { remoteStatus, credentialOf, isolatedLogin },
  run: async (
    { remoteStatus, credentialOf, isolatedLogin },
    {
      input: { server, entry, env, onEmail },
    }: {
      input: LoginMail & {
        server: string;
        entry: Pick<AccountEntry, "id" | "base">;
        env: Readonly<Record<string, string>>;
      };
    },
  ) => {
    const { base } = entry;
    const key = base === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
    const folder = env[key] ?? "";
    // a profile of its own with no folder: only a credential Add wrote can be its login
    const bare = entry.id !== base && !folder;
    if (bare && credentialOf.run({ input: { base, env } })) return "yes";

    const alone = isolatedLogin.run({ input: { base, env } });
    if (bare || !alone) return "";
    return remoteStatus.run({ input: { server, base, folder, onEmail } });
  },
});

/**
 * No server fallback. Custom providers with no distinct home or explicit credential are unverifiable. The remote check
 * passes only the login folder to the CLI; the compact keys Mission writes are allowed next to it.
 */
export const accountLogin = operation({
  label: "accounts.login",
  depends: { link, signedIn, remoteLogin },
  run: async (
    { link, signedIn, remoteLogin },
    {
      input,
    }: {
      input: LoginMail & {
        server: string;
        entry: Pick<AccountEntry, "id" | "base">;
        set?: Provider;
      };
    },
  ) => {
    const { server, entry, set } = input;
    const { base } = entry;
    if (!["codex", "claude"].includes(base)) return "";

    const env = set?.env ?? {};
    const home = identity.parse(await link.call("getLastServerInfoMessage", [])).serverId;
    if (home === server) {
      return (await signedIn.run({ input: { base, env, custom: entry.base !== entry.id } }))
        .signedIn;
    }
    return remoteLogin.run({ input: { server, entry, env, onEmail: input.onEmail } });
  },
});

/** A chat can switch accounts without going through Move. Keep the
 * daemon's existing guarded call and discard that server's old reading. */
export const accountCall = operation({
  label: "accounts.call",
  input: paseoApi["daemon.call"].input,
  depends: { callOf, usageReader },
  run: async ({ callOf, usageReader }, { input }) => {
    const result = await callOf.run({ input });
    if (input.method === "switchAgentProvider") usageReader.drop(input.server);
    return result;
  },
});

/** The same per-profile readings for Rolling, the chat, a move and Harnesses. */
export const usageOf = operation({
  label: "accounts.usage",
  depends: { link, usageReader, liveAgents },
  run: (
    { link, usageReader, liveAgents },
    {
      input,
    }: {
      input: {
        server?: string;
        agents?: Source[];
        providers?: Providers;
        fresh?: boolean;
        display?: boolean;
      };
    },
  ) => {
    const server = input.server ?? link.localId?.();
    return usageReader.read(
      server,
      async () => input.agents ?? liveAgents.run({ input: server }),
      input,
    );
  },
});

export const eligible = operation({
  label: "accounts.eligible",
  depends: { accountLogin, usageOf },
  run: async (
    { accountLogin, usageOf },
    { input }: { input: { server: string; from: AccountEntry; to: AccountEntry; set?: Provider } },
  ) => {
    const { server, from, to, set } = input;
    const different = () =>
      to.id !== from.id && to.base === from.base && !from.shared.includes(to.id);
    if (!to.enabled || to.status !== "ready" || !different()) return false;

    const answer = await usageOf.run({ input: { server, fresh: true } });
    if (!answer) throw new Error("Could not read usage");
    const item = answer.find((one) => one.id === to.id);
    const refused = () =>
      item?.status === "error" || item?.windows.some((window) => (window.usedPct ?? 0) >= 100);
    if (refused()) return false;
    return (await accountLogin.run({ input: { entry: to, set, server } })) === "yes";
  },
});

const saveDefaults = operation({
  label: "accounts.defaults",
  depends: { link },
  run: async (
    { link },
    {
      input,
    }: {
      input: {
        entry: AccountEntry;
        config: Settings;
        request: Extract<AccountRequest, { action: "defaults" }>;
      };
    },
  ): Promise<AccountResult> => {
    const {
      entry,
      config,
      request: { server, id, model, thinking, mode, wasMode, hadProfile },
    } = input;
    const valid = () => {
      const choice = entry.models.find((one) => one.id === model);
      if (!model) return !thinking;
      return choice && (!thinking || choice.thinkingOptions?.some((one) => one.id === thinking));
    };
    const key = "mission-" + id;
    const changed = (list: Settings["agentProfiles"] = []) => {
      const matches = list.filter((one) => one.id === key);
      if (matches.length > 1) return "More than one profile has this ID. Read again.";

      const one = matches[0];
      if (!one) return hadProfile ? "The profile is gone. Read again." : "";
      if (!hadProfile || one.provider !== id) return "The profile changed. Read again.";
      return one.modeId !== entry.modeId ? "Permission changed. Read again." : "";
    };
    const initial = () => {
      if (!valid()) return "Choose a model and thinking level offered by this provider.";
      const problem = changed(config.agentProfiles);
      if (problem) return problem;

      if (wasMode !== undefined && wasMode !== (entry.modeId ?? "")) {
        return "Permission changed. Read again.";
      }
      return "";
    };
    const before = initial();
    if (before) return { ok: false, message: before };
    const invalid = () =>
      mode && mode !== entry.modeId && !entry.modes?.some((one) => one.id === mode);
    if (invalid()) return { ok: false, message: "Choose a permission offered by this provider." };

    const modeId = mode ?? entry.modeId;
    const name = "Mission · " + entry.label;
    const clearing = () => !model && !modeId;
    const merge = (list: NonNullable<Settings["agentProfiles"]>) => {
      const old = list.find((one) => one.id === key);
      const onlyDefaults = () => {
        const fields = ["id", "provider", "name", "model", "modeId", "thinkingOptionId"];
        return old?.name === name && Object.keys(old).every((field) => fields.includes(field));
      };
      if (clearing() && (!old || onlyDefaults())) return list.filter((one) => one !== old);

      const next = {
        ...(old ?? { id: key, provider: id, name }),
        model: model || undefined,
        modeId,
        thinkingOptionId: thinking || undefined,
      };
      return old ? list.map((one) => (one === old ? next : one)) : [...list, next];
    };

    // Paseo replaces the whole list. Another machine can still write between this read and the patch.
    const latest = await link.call("getDaemonConfig", [], server);
    const list = settingsSaid.parse(latest).config.agentProfiles ?? [];
    const problem = changed(list);
    if (problem) return { ok: false, message: problem };
    const profiles = merge(list);
    const result = await link.call("patchDaemonConfig", [{ agentProfiles: profiles }], server);
    const verified = () => {
      const saved: Pick<AccountEntry, "modeId" | "model" | "thinkingOptionId"> =
        settingsSaid.parse(result).config.agentProfiles?.find((one) => one.id === key) ?? {};
      return (
        saved.modeId === modeId &&
        (saved.model ?? "") === model &&
        (saved.thinkingOptionId ?? "") === thinking
      );
    };
    if (!verified()) throw new Error("Defaults not verified");
    return {
      ok: true,
      message: clearing() ? "Provider defaults restored." : "Defaults saved for new work.",
    };
  },
});

const migrate = operation({
  label: "accounts.migrate",
  depends: { link, eligible, leadInventory, usageReader },
  run: async (
    { link, eligible, leadInventory, usageReader },
    {
      input,
      clock,
    }: {
      input: {
        book: AccountBook;
        config: Settings;
        from: AccountEntry;
        request: Extract<AccountRequest, { action: "disable" }>;
      };
      clock: { sleep: (ms: number) => Promise<void> };
    },
  ): Promise<boolean> => {
    const { book, config, from, request } = input;
    const { server } = book;
    const same = () =>
      from.leads.length === request.leads.length &&
      from.leads.every((one) => request.leads.includes(one.id));
    if (!same()) return false;
    if (!from.leads.length) return true;

    const to = book.entries.find((other) => other.id === request.replacement);
    const ready = (to: AccountEntry) =>
      eligible.run({ input: { server, from, to, set: config.providers?.[to.id] } });
    if (!to || !(await ready(to))) return false;
    const moveAll = async () => {
      for (const lead of from.leads) {
        const current = (await leadInventory.run({ input: server })).find(
          (one) => one.id === lead.id,
        );
        if (current?.provider !== from.id) return false;
        await link
          .call(
            "switchAgentProvider",
            [
              lead.id,
              {
                provider: to.id,
                model: current.model,
                modeId: current.currentModeId,
                thinkingOptionId: current.thinkingOptionId,
                text: "Account migration only. Keep the current mission role. Do not run tools or start new work.",
                activeTurnBehavior: "queue",
              },
            ],
            server,
          )
          .finally(() => usageReader.drop(server));
      }

      return true;
    };
    if (!(await moveAll())) return false;

    for (let attempt = 0; attempt < 6; attempt++) {
      const now = await leadInventory.run({ input: server });
      if (
        from.leads.every((lead) => now.some((one) => one.id === lead.id && one.provider === to.id))
      ) {
        return true;
      }
      await clock.sleep(500);
    }
    return false;
  },
});

/** One account change at a time on a server: a toggle, a defaults save, a move. */
export const busy = resource({ label: "accounts.busy", factory: () => new Set<string>() });

const toggleAccount = operation({
  label: "accounts.toggle",
  depends: { link, accountInventory, migrate, pendingProfile },
  run: async (
    { link, accountInventory, migrate, pendingProfile },
    {
      input,
    }: {
      input: {
        book: AccountBook;
        entry: AccountEntry;
        config: Settings;
        request: Extract<AccountRequest, { action: "enable" | "disable" }>;
      };
    },
  ): Promise<AccountResult> => {
    const { book, entry, config, request } = input;
    const { server, id } = request;
    const enabled = request.action === "enable";
    if (enabled && pendingProfile.run({ input: config.providers?.[id] })) {
      return { ok: false, message: "Sign in before turning on this account." };
    }
    if (entry.enabled === enabled) {
      return { ok: false, message: "Already changed. Refresh Accounts." };
    }
    if (
      request.action === "disable" &&
      !(await migrate.run({ input: { book, config, from: entry, request } }))
    ) {
      return {
        ok: false,
        message:
          "Profile remains enabled. Check replacement login, quota and lead assignments. A switch may still be queued.",
      };
    }

    const assignmentsMatch = (leads: Lead[]) => {
      if (request.action === "enable") return true;
      if (leads.some((one) => one.provider === id)) return false;
      return request.leads.every((lead) =>
        leads.some((one) => one.id === lead && one.provider === request.replacement),
      );
    };

    const commit = async () => {
      const fresh = await accountInventory.run({ input: { server } });
      if (fresh.book.server !== server || !assignmentsMatch(fresh.leads)) {
        throw new Error("Lead assignment changed");
      }
      if (JSON.stringify(config.providers) !== JSON.stringify(fresh.config.providers)) {
        throw new Error("Changed configuration");
      }
      await link.call("patchDaemonConfig", [{ providers: { [id]: { enabled } } }], server);
      const after = await accountInventory.run({ input: { server } });

      if (!after.book.entries.some((one) => one.id === id && one.enabled === enabled)) {
        throw new Error("Unverified");
      }
      if (!assignmentsMatch(after.leads)) {
        await link.call("patchDaemonConfig", [{ providers: { [id]: { enabled: true } } }], server);
        throw new Error("Concurrent lead");
      }
      return {
        ok: true,
        message: enabled
          ? "Profile enabled. Existing assignments are unchanged."
          : "Profile disabled. Lead assignments verified.",
      };
    };
    return commit();
  },
});

export const accountChange = operation({
  label: "accounts.change",
  input: paseoApi["profiles.change"].input,
  depends: { busy, accountInventory, accountLogin, saveDefaults, toggleAccount },
  run: async (
    { busy, accountInventory, accountLogin, saveDefaults, toggleAccount },
    { input },
  ): Promise<AccountResult> => {
    const { server, id } = input;
    if (busy.has(server)) {
      return { ok: false, message: "Another account change is in progress on this server." };
    }
    busy.add(server);
    try {
      const { book, config } = await accountInventory.run({ input: { server } });
      const entry = book.entries.find((one) => one.id === id);
      if (input.action === "defaults") {
        if (!entry) return { ok: false, message: "The profile is gone. Read again." };
        return await saveDefaults.run({ input: { entry, config, request: input } });
      }
      if (!entry) throw new Error("No profile");
      if (input.action === "check") {
        const report = async () => {
          const login = await accountLogin.run({
            input: { entry, set: config.providers?.[id], server },
          });
          return {
            ok: login === "yes",
            message:
              login === "yes"
                ? "CLI verified signed in."
                : login === "no"
                  ? "CLI reports signed out."
                  : "Could not verify this login. Check on the provider host.",
          };
        };
        return await report();
      }

      return await toggleAccount.run({ input: { book, entry, config, request: input } });
    } catch {
      return {
        ok: false,
        message:
          "Could not verify the change on this server. Refresh and check each lead before retrying.",
      };
    } finally {
      busy.delete(server);
    }
  },
});
