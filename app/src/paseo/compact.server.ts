import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { CompactRead, CompactRow, EnginesSaved } from "./account-contract";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";
import { settingsSaid } from "./profile-cli.server";

// Engines > Auto compacting (the human, 12-20: "Missed out auto compacting as well"). Paseo has no compaction setting:
// each harness compacts by itself. Claude Code reads CLAUDE_CODE_AUTO_COMPACT_WINDOW (the tokens it counts as the
// window) and CLAUDE_AUTOCOMPACT_PCT_OVERRIDE (the % of it at which it compacts) from its env, and Paseo gives each
// provider its own env. Only these keys are read here: the env also holds tokens, and they stay on the server.

/** Each provider's models with their whole window, as the daemon lists them. */
const windowsSaid = z.object({
  entries: z.array(
    z.object({
      provider: z.string(),
      label: z.optional(z.string()),
      enabled: z.optional(z.boolean()),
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

type Entry = z.infer<typeof windowsSaid>["entries"][number];
type Settings = NonNullable<z.infer<typeof settingsSaid>["config"]["providers"]>[string];

/** Claude's --settings, as Paseo keeps it (options.extraArgs.settings): its env, and the rest as it is. */
const flagSaid = z.looseObject({ env: z.optional(z.record(z.string(), z.unknown())) });

/** Claude's options as far as compacting reads them: its --settings text in extraArgs; the rest kept as it is. */
const optionsSaid = z.looseObject({
  extraArgs: z.optional(z.looseObject({ settings: z.optional(z.nullable(z.string())) })),
});

type Options = z.infer<typeof optionsSaid>;

/**
 * An account's options as Paseo runs it: its own, else those of the provider it extends (Paseo's provider registry
 * gives an override with no options its base's), so a profile on Claude has Claude's --settings until it has its own.
 */
const optionsOf = operation({
  label: "compact.options",
  run: (_, { input }: { input: { providers: Record<string, Settings>; id: string } }) => {
    const set = input.providers[input.id];
    const base = set?.extends ? input.providers[set.extends] : undefined;

    // options of another shape: none to read (and none to copy)
    const read = optionsSaid.safeParse(set?.options ?? base?.options);
    return read.success ? read.data : undefined;
  },
});

/**
 * The env in an account's --settings text (found 12-20: Paseo's claude provider sets CLAUDE_CODE_AUTO_COMPACT_WINDOW
 * there, not in its env); none or a text that does not read: null.
 */
const flagOf = operation({
  label: "compact.flag",
  run: (_, { input }: { input: Options | undefined }) => {
    const text = input?.extraArgs?.settings;
    if (!text) return null;

    try {
      const read = flagSaid.safeParse(JSON.parse(text));
      return read.success ? read.data : null;
    } catch {
      return null;
    }
  },
});

/** The env of an account's --settings as text, as Claude Code reads it (a number there is its digits); none: empty. */
const flagEnvOf = operation({
  label: "compact.flagEnv",
  depends: { flagOf },
  run: ({ flagOf }, { input }: { input: Options | undefined }): Record<string, string> =>
    Object.fromEntries(
      Object.entries(flagOf.run({ input })?.env ?? {}).map(([key, value]) => [key, String(value)]),
    ),
});

/** An env value as a whole number above 0; null when it is not one (Claude Code then uses its own). */
const countOf = operation({
  label: "compact.count",
  run: (_, { input }: { input: string | undefined }) => {
    const n = Number(input);
    return input && Number.isInteger(n) && n > 0 ? n : null;
  },
});

/** DISABLE_AUTO_COMPACT as Claude Code reads it: set and not empty or 0. */
const offOf = operation({
  label: "compact.off",
  run: (_, { input }: { input: string | undefined }) =>
    input !== undefined && input !== "" && input !== "0",
});

/** Each model's whole window, as the daemon says it (null: not said). */
const windowsOf = operation({
  label: "compact.windows",
  run: (_, { input }: { input: Entry["models"] }) =>
    input.map((model) => ({
      id: model.id,
      label: model.label || model.id,
      max: model.contextWindowMaxTokens ?? null,
    })),
});

/** One account's compaction; null for an account that is not Claude Code. */
const rowOf = operation({
  label: "compact.row",
  depends: { countOf, offOf, windowsOf, flagEnvOf },
  run: (
    { countOf, offOf, windowsOf, flagEnvOf },
    { input }: { input: { entry: Entry; set: Settings | undefined; options: Options | undefined } },
  ): CompactRow | null => {
    const { entry } = input;
    const set: Settings = input.set ?? {};
    if ((set.extends ?? entry.provider) !== "claude") return null;

    // a key in --settings wins: Claude Code sets its env from there over the one it starts with
    const env = { ...set.env, ...flagEnvOf.run({ input: input.options }) };
    return {
      id: entry.provider,
      label: set.label || entry.label || entry.provider,
      window: countOf.run({ input: env.CLAUDE_CODE_AUTO_COMPACT_WINDOW }),
      pct: countOf.run({ input: env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE }),
      off: offOf.run({ input: env.DISABLE_AUTO_COMPACT }),
      models: windowsOf.run({ input: entry.models }),
    };
  },
});

/** Each Claude account that is on, with when its sessions compact. */
export const compactRead = operation({
  label: "compact.read",
  input: paseoApi["compact.read"].input,
  depends: { link, rowOf, optionsOf },
  run: async ({ link, rowOf, optionsOf }): Promise<CompactRead> => {
    try {
      const [snapshot, config] = await Promise.all([
        link.call("getProvidersSnapshot", [{}]),
        link.call("getDaemonConfig", []),
      ]);
      const providers = settingsSaid.parse(config).config.providers ?? {};
      const rows = windowsSaid
        .parse(snapshot)
        .entries.filter((entry) => entry.enabled !== false)
        .map((entry) =>
          rowOf.run({
            input: {
              entry,
              set: providers[entry.provider],
              options: optionsOf.run({ input: { providers, id: entry.provider } }),
            },
          }),
        );
      return { kind: "read", rows: rows.filter((row) => row !== null) };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** One account's change of its keys: its env, and its --settings text too when that holds one of them (the rest of
 *  that text stays). */
const patchOf = operation({
  label: "compact.patch",
  depends: { link, flagOf, optionsOf },
  run: async (
    { link, flagOf, optionsOf },
    { input }: { input: { id: string; env: Record<string, string> } },
  ) => {
    const providers = settingsSaid.parse(await link.call("getDaemonConfig", [])).config.providers;
    const options = optionsOf.run({ input: { providers: providers ?? {}, id: input.id } });
    const flag = flagOf.run({ input: options });
    const inFlag = Object.keys(input.env).some((key) => flag?.env?.[key] !== undefined);
    if (!flag || !inFlag) return { env: input.env };

    // its own options from now on (inherited ones are copied, so nothing else of them changes), with the new text
    // only the keys it holds: a key it does not hold may be a profile's own, in the env of a profile that inherits this
    const held = Object.entries(input.env).filter(([key]) => flag.env?.[key] !== undefined);
    const settings = JSON.stringify({ ...flag, env: { ...flag.env, ...Object.fromEntries(held) } });
    return {
      env: input.env,
      options: { ...options, extraArgs: { ...options?.extraArgs, settings } },
    };
  },
});

/** Sets one Claude account's window and %: its new sessions use them. The rest of its env stays as it is. */
export const compactSet = operation({
  label: "compact.set",
  input: paseoApi["compact.set"].input,
  depends: { link, compactRead, patchOf },
  run: async ({ link, compactRead, patchOf }, { input }): Promise<EnginesSaved> => {
    const before = await compactRead.run({ input: {} });
    if (before.kind === "failed") return { kind: "refused", why: before.error };

    const was = before.rows.find((row) => row.id === input.id);
    if (!was) return { kind: "refused", why: `${input.id} is no Claude account that is on here` };

    // the env can only gain keys here: a window and % under DISABLE_AUTO_COMPACT would say a thing that does not hold
    if (was.off) {
      return {
        kind: "refused",
        why: `${input.id} has DISABLE_AUTO_COMPACT: it never compacts by itself`,
      };
    }

    // Paseo merges a provider's env key by key (its daemon-config-store deepMerge): only these two keys change
    const env = {
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(input.window),
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: String(input.pct),
    };
    // keys in its --settings are written there too (the same value both ways): the rest of that text stays
    const patch = await patchOf.run({ input: { id: input.id, env } });
    await link.call("patchDaemonConfig", [{ providers: { [input.id]: patch } }]);

    // the daemon says nothing of what it kept: read it back
    const after = await compactRead.run({ input: {} });
    const row = after.kind === "read" ? after.rows.find((one) => one.id === input.id) : undefined;
    return row?.window === input.window && row.pct === input.pct
      ? { kind: "saved" }
      : { kind: "refused", why: `Paseo did not keep the change for ${input.id}` };
  },
});
