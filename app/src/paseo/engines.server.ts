import { loadConfig } from "@repo/server/core/config.ts";
import { accountRooms, pickAccount } from "@repo/src/mission/accounts.ts";
import { cfg } from "@repo/src/mission/deps.ts";
import { capsule, createScope, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import type { EnginesRead } from "./account-contract";
import { link } from "./bridge.server";
import { paseoApi } from "./contract";

// Engines > Defaults and Rolling: the lead's engine as `mission` reads the config file (server/core/config.ts of the
// repo), and rolling as its keeper judges each account (src/mission/accounts.ts), so the page cannot tell another story.
// The shell's MISSION_* overrides are not the server's to see: the page shows the file.

/** The daemon's word on usage, as the keeper reads it (server/daemon-port.ts). */
const usageSaid = z.object({
  providers: z.catch(
    z.array(
      z.object({
        providerId: z.string(),
        status: z.string(),
        error: z.catch(z.string(), ""),
        windows: z.catch(
          z.array(
            z.object({
              id: z.string(),
              usedPct: z.catch(z.nullable(z.number()), null),
              resetsAt: z.catch(z.string(), ""),
            }),
          ),
          [],
        ),
      }),
    ),
    [],
  ),
});

/** The keeper's own judges, in a scope of their own with the config they judge by. */
const judges = capsule({
  label: "engines.judges",
  config: { cfg },
  exports: { accountRooms, pickAccount },
});

/** What a new lead runs on, and its rolling; `failed` when the config file does not read. */
export const enginesRead = operation({
  label: "engines.read",
  input: paseoApi["engines.read"].input,
  depends: { configOf, link },
  run: async ({ configOf, link }, { clock }): Promise<EnginesRead> => {
    const { file, home } = configOf.run();
    let config;
    try {
      config = loadConfig({ HOME: home }, file);
    } catch (failed) {
      return { kind: "failed", error: failed instanceof Error ? failed.message : String(failed) };
    }

    const cut = config.lead.indexOf("/");
    const lead = {
      provider: cut > 0 ? config.lead.slice(0, cut) : config.lead,
      model: cut > 0 ? config.lead.slice(cut + 1) : "",
    };
    const base = {
      kind: "read",
      lead,
      mode: config.mode,
      thinking: config.thinking,
      ctxMax: config.ctxMax,
    } as const;
    if (!config.rotation) return { ...base, rotation: null };

    const said = usageSaid.safeParse(await link.call("listProviderUsage", []).catch(() => null));
    const usage = said.success
      ? said.data.providers.map((one) => ({
          id: one.providerId,
          status: one.status,
          error: one.error,
          windows: one.windows,
        }))
      : null;
    const now = clock.currentTimeMillis();
    const scope = await createScope({ capsules: [judges({ cfg: { ...config, cacheDir: "" } })] })
      .ready;
    try {
      const rooms = await scope.run(judges.accountRooms, { input: { usage, now } });
      const next = await scope.run(judges.pickAccount, {
        input: { lead: config.lead, usage, now },
      });
      const slash = next.provider.indexOf("/");
      return {
        ...base,
        rotation: {
          switchAt: config.rotation.switchAt,
          rooms,
          next: {
            account: slash > 0 ? next.provider.slice(0, slash) : next.provider,
            why: next.why,
          },
        },
      };
    } finally {
      await scope.close();
    }
  },
});
