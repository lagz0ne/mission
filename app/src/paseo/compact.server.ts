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
  depends: { countOf, offOf, windowsOf },
  run: (
    { countOf, offOf, windowsOf },
    { input }: { input: { entry: Entry; set: Settings | undefined } },
  ): CompactRow | null => {
    const { entry } = input;
    const set: Settings = input.set ?? {};
    if ((set.extends ?? entry.provider) !== "claude") return null;

    const env = set.env ?? {};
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
  depends: { link, rowOf },
  run: async ({ link, rowOf }): Promise<CompactRead> => {
    try {
      const [snapshot, config] = await Promise.all([
        link.call("getProvidersSnapshot", [{}]),
        link.call("getDaemonConfig", []),
      ]);
      const providers = settingsSaid.parse(config).config.providers ?? {};
      const rows = windowsSaid
        .parse(snapshot)
        .entries.filter((entry) => entry.enabled !== false)
        .map((entry) => rowOf.run({ input: { entry, set: providers[entry.provider] } }));
      return { kind: "read", rows: rows.filter((row) => row !== null) };
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }
  },
});

/** Sets one Claude account's window and %: its new sessions use them. The rest of its env stays as it is. */
export const compactSet = operation({
  label: "compact.set",
  input: paseoApi["compact.set"].input,
  depends: { link, compactRead },
  run: async ({ link, compactRead }, { input }): Promise<EnginesSaved> => {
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
    await link.call("patchDaemonConfig", [{ providers: { [input.id]: { env } } }]);

    // the daemon says nothing of what it kept: read it back
    const after = await compactRead.run({ input: {} });
    const row = after.kind === "read" ? after.rows.find((one) => one.id === input.id) : undefined;
    return row?.window === input.window && row.pct === input.pct
      ? { kind: "saved" }
      : { kind: "refused", why: `Paseo did not keep the change for ${input.id}` };
  },
});
