import { loadConfig, rotationOf } from "@repo/server/core/config.ts";
import { leadStateFile } from "@repo/server/lead-state.ts";
import { DOER_MODES, doerOnlyOf, providerFamily } from "@repo/shared/provider-mode.ts";
import { rotationStrategyOf } from "@repo/shared/rotation-strategy.ts";
import { host } from "@repo/src/mission/deps.ts";
import { operation, resource } from "@tinkered/core";
import { z } from "zod/mini";

import { configBusy, configOf, configPut, doerOnlyWrong, env } from "@/board/page.server";

import type { AccountEntry, EnginesSaved } from "./account-contract";
import { accountRows } from "./accounts.server";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { jsonOf } from "./own.server";
import { settingsSaid, snapshotSaid } from "./profile-cli.server";
import { roleImpact, roleOptions } from "./role-options";
import {
  roles,
  type Role,
  type RoleRow,
  type RoleBook,
  type RoleChange,
  type Profile,
} from "./roles-contract";

type Raw = Record<string, unknown>;
/** A login as the daemon lists it: switched on, ready or not. A role's choices come from the ready ones. */
type Listed = Profile & Pick<AccountEntry, "status">;

const keys = {
  lead: { model: "lead", effort: "thinking", mode: "mode" },
  reporter: { model: "reporter", effort: "reporterThinking", mode: "reporterMode" },
  doer: { model: "doer", effort: "doerThinking", mode: "doerMode" },
} as const;

const advertised = z.object({ roleDefaults: z.array(z.string()) });
const modes = z.array(z.string().check(z.minLength(1))).check(z.minLength(1));

/** Only the controller can opt into the extra config fields, one field at a time. */
export const roleSupport = operation({
  label: "roles.support",
  depends: { env, host: host.required, jsonOf },
  run: ({ env, host, jsonOf }, { input: raw }: { input: Raw }) => {
    const folder = typeof raw.ledgerDir === "string" ? raw.ledgerDir : "~/.local/share/mission";
    const dir = (env.MISSION_LEDGER_DIR || folder).replace(/^~(?=\/|$)/, env.HOME ?? "");
    const text = host.get().read(leadStateFile(dir));
    return advertised.safeParse(jsonOf.run({ input: text ?? "" })).data?.roleDefaults ?? [];
  },
});

const catalogue = operation({
  label: "roles.catalogue",
  depends: { link, accountRows },
  run: async ({ link, accountRows }): Promise<Listed[] | null> => {
    const [snapshot, settings] = await Promise.all([
      link
        .call("getProvidersSnapshot", [{}])
        .then((v) => snapshotSaid.parse(v))
        .catch(() => null),
      link
        .call("getDaemonConfig", [])
        .then((v) => settingsSaid.parse(v))
        .catch(() => null),
    ]);
    if (!snapshot || !settings) return null;

    const entries = accountRows.run({ input: { snapshot, config: settings.config, leads: [] } });
    const bases = Object.fromEntries(entries.map((one) => [one.id, one.base]));
    return entries
      .filter((one) => one.enabled)
      .map(({ id, base, label, model, models, modes, thinkingOptionId, status }) => ({
        id,
        status,
        base: providerFamily(id, bases) ?? base,
        label,
        models,
        modes,
        model,
        thinkingOptionId,
      }));
  },
});

const settings = resource({
  label: "roles.settings",
  depends: { env },
  factory: ({ env }) => {
    const locked = "Set by environment";
    const fromLead = "From mission lead";
    const leadLocks: RoleRow["fixed"] = {
      ...(env.MISSION_LEAD ? { model: locked } : {}),
      ...(env.MISSION_THINKING ? { effort: locked } : {}),
      ...(env.MISSION_MODE ? { mode: locked } : {}),
    };

    const leadDefault = env.MISSION_LEAD;
    const reporterEffort = env.MISSION_REPORTER_THINKING;
    const defaultMode = env.MISSION_MODE;
    const defaultThinking = env.MISSION_THINKING;
    // What Mission itself uses when the config file does not say: the loader's own answer with no file.
    const own = loadConfig({ HOME: "/" }, "");

    return (raw: Raw, profiles: Profile[], support: string[]): RoleBook => {
      const has = (field: string) => support.includes(field);
      const word = (key: string, fallback: string) =>
        typeof raw[key] === "string" && raw[key] ? raw[key] : fallback;
      const extra = (key: string, fallback: string) => (has(key) ? word(key, fallback) : fallback);
      const cap = modes.safeParse(raw.doerModes).data ?? [...DOER_MODES];

      const { rotation } = rotationOf(raw.rotation);
      const { rotationStrategy: strategy } = rotationStrategyOf(raw.rotationStrategy);
      const rolling = rotation?.accounts ?? [];
      const fallback = rotation?.fallback ?? [];

      const fixedFor = (role: Role): RoleRow["fixed"] => {
        if (role === "lead") return leadLocks;
        if (role === "doer") {
          return {
            ...(!has("doerThinking") ? { effort: leadLocks.effort ?? fromLead } : {}),
            ...(!has("doerMode") ? { mode: "First allowed permission" } : {}),
          };
        }
        return reporterLocks();
      };
      const reporterLocks = () => ({
        ...(!has("reporter") ? { model: leadLocks.model ?? fromLead } : {}),
        ...(!has("reporterMode") ? { mode: leadLocks.mode ?? fromLead } : {}),
        ...(env.MISSION_REPORTER_THINKING ? { effort: locked } : {}),
      });

      const effective = (value: string | undefined, key: string, fallback: string) =>
        value || word(key, fallback);
      const lead = effective(leadDefault, "lead", own.lead);
      const thinking = effective(defaultThinking, "thinking", own.thinking);
      const mode = effective(defaultMode, "mode", own.mode);
      const values = {
        lead: [lead, thinking, mode],
        reporter: [
          extra("reporter", lead),
          effective(reporterEffort, "reporterThinking", own.reporterThinking),
          extra("reporterMode", mode),
        ],
        doer: [
          word("doer", lead),
          extra("doerThinking", thinking),
          extra("doerMode", cap[0] ?? "auto"),
        ],
      } as const;

      const keep = (["reporter", "doer"] as const).filter(
        (role) => !fixedFor(role).model && !raw[keys[role].model],
      );
      const codex = new Set(profiles.filter((p) => p.base === "codex").map((p) => p.id));
      const chatWords = () => ({
        named: !!(reporterEffort || word("reporterThinking", "")),
        own: !!(word("reporter", "") || word("reporterMode", "")),
        ...(leadDefault ? { leadNamed: true as const } : {}),
      });
      const chats: Partial<Record<Role, RoleRow["chat"]>> = { reporter: chatWords() };
      const rows = roles.map((role): RoleRow => {
        const [engine, effort, permission] = values[role];
        const provider = engine.split("/").at(0) ?? "";
        const model = engine.slice(provider.length + 1);
        const auto = permission === "auto" && codex.has(provider);

        const current = {
          role,
          provider,
          model,
          effort,
          mode: auto ? "auto-review" : permission,
          automatic: permission === "auto",
          keep: role === "lead" ? keep : undefined,
          fixed: fixedFor(role),
          chat: chats[role],
        };
        const saved = Object.values(keys[role]).map((key) => word(key, ""));
        const was = JSON.stringify([
          current,
          saved,
          cap,
          rolling,
          strategy,
          fallback,
          profiles.map((p) => [p.id, p.base, p.thinkingOptionId, p.model]),
          role === "lead" ? [values, support, word("doer", "")] : null,
        ]);
        return { ...current, was };
      });
      return { profiles, rows, cap, rolling, strategy, fallback };
    };
  },
});

const roleBook = operation({
  label: "roles.book",
  depends: { settings, roleSupport, doerOnlyWrong },
  run: (
    { settings, roleSupport, doerOnlyWrong },
    { input: { raw, profiles } }: { input: { raw: Raw; profiles: Listed[] } },
  ): RoleBook => {
    // one for doers only takes no role here: a doer runs on it when its start names it
    const only = doerOnlyOf(raw.doerOnly).doerOnly ?? {};
    const those = profiles.filter((one) => one.status === "ready" && !Object.hasOwn(only, one.id));
    const book = settings(raw, those, roleSupport.run({ input: raw }));

    const wrong = doerOnlyWrong.run({ input: raw })?.wrong;
    return { ...book, on: profiles.map((one) => one.id), ...(wrong ? { wrong } : {}) };
  },
});

export const rolesRead = operation({
  label: "roles.read",
  input: paseoApi["roles.read"].input,
  depends: { configOf, catalogue, roleBook },
  run: async ({ configOf, catalogue, roleBook }): Promise<RoleBook | null> => {
    const { raw, text } = configOf.run();
    if (!raw || !text) return null;
    const profiles = await catalogue.run();
    return profiles && roleBook.run({ input: { raw, profiles } });
  },
});

/** JSON numbers outside the edited fields can exceed JS precision. Keep each original literal. */
const roleText = operation({
  label: "roles.text",
  run: (_, { input }: { input: { text: string; updates: Raw } }) => {
    const keep = (_: string, v: unknown, context?: { source: string }) => {
      if (typeof v !== "number") return v;
      if (!context || !("rawJSON" in JSON) || typeof JSON.rawJSON !== "function") {
        throw Error("Missing JSON number");
      }
      return JSON.rawJSON(context.source);
    };
    const original: Raw = JSON.parse(input.text, keep);
    return JSON.stringify({ ...original, ...input.updates }, null, 2) + "\n";
  },
});

const updatesFor = operation({
  label: "roles.updates",
  depends: { roleOptions },
  run: (
    { roleOptions },
    {
      input: { book, row, patch },
    }: { input: { book: RoleBook; row: RoleRow; patch: RoleChange["patch"] } },
  ) => {
    const fields = roleOptions(book, row, patch);
    if (Object.values(fields).some((field) => !field.valid)) return null;
    const updates: Raw = {};
    for (const key of ["model", "effort", "mode"] as const) {
      const value = patch[key];
      if (value === undefined) continue;
      if (fields[key].why || !fields[key].options.some((o) => o.id === value)) return null;
      updates[keys[row.role][key]] = key === "model" ? row.provider + "/" + value : value;
    }

    return Object.keys(updates).length ? updates : null;
  },
});

/** Keep inherited settings separate when this controller has a field for them. */
const preserve = resource({
  label: "roles.preserve",
  factory: () => (book: RoleBook, raw: Raw, updates: Raw, engines: RoleRow["keep"]) => {
    const keep: Raw = {};
    const find = (role: Role) => {
      const row = book.rows.find((r) => r.role === role);
      if (!row) throw Error("Missing role");
      return row;
    };
    const lead = find("lead");
    const reporter = find("reporter");
    const doer = find("doer");

    const engine = lead.provider + (lead.model ? "/" + lead.model : "");
    const hold = (source: string, target: string, old: string) => {
      if (source in updates && !raw[target] && updates[source] !== old) keep[target] = old;
    };
    for (const role of engines ?? []) keep[keys[role].model] = engine;
    if (!reporter.fixed.mode) hold("mode", "reporterMode", lead.automatic ? "auto" : lead.mode);
    if (!doer.fixed.effort) hold("thinking", "doerThinking", lead.effort);
    return { ...keep, ...updates };
  },
});

const failed = { kind: "refused", why: "Couldn’t save these settings. Read again." } as const;

const changed = {
  kind: "refused",
  why: "These settings changed. Read again.",
  changed: true,
} as const;

const roleWrite = operation({
  label: "roles.write",
  depends: { configOf, configPut, roleBook, updatesFor, roleText, roleImpact, preserve },
  run: async (
    { configOf, configPut, roleBook, updatesFor, roleText, roleImpact, preserve },
    { input: { profiles, change } }: { input: { profiles: Listed[]; change: RoleChange } },
  ) => {
    const { file, text, raw } = configOf.run();
    if (!raw || !text) return failed;
    const book = roleBook.run({ input: { raw, profiles } });
    const row = book.rows.find((r) => r.role === change.role);
    if (!row || row.was !== change.was) return changed;

    const updates = updatesFor.run({ input: { book, row, patch: change.patch } });
    if (!updates) return failed;
    const { blocked, keep } = roleImpact(book, row, change.patch);
    if (blocked) {
      return { kind: "refused", why: blocked + " couldn’t start with these settings." } as const;
    }

    const kept = row.role === "lead" ? preserve(book, raw, updates, keep) : updates;
    const next = roleText.run({ input: { text, updates: kept } });
    return configPut.run({ input: { file, was: text, text: next } });
  },
});

export const rolesSet = operation({
  label: "roles.set",
  input: paseoApi["roles.set"].input,
  depends: { catalogue, roleWrite },
  run: async ({ catalogue, roleWrite }, { input }): Promise<EnginesSaved> => {
    for (let i = 0; i < 5; i++) {
      const profiles = await catalogue.run();
      if (!profiles) return failed;
      const put = await roleWrite.run({ input: { profiles, change: input } });

      if (put === "put") return { kind: "saved" };
      if (put === "busy") return configBusy;
      if (put === "failed") return failed;
      if (put !== "moved") return put;
    }
    return changed;
  },
});
