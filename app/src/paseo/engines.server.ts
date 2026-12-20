import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { configOf } from "@/board/page.server";

import type { EnginesRead } from "./account-contract";
import { paseoApi } from "./contract";

// Engines > Defaults: the lead's engine as the mission config file says it, read on each call as `mission` reads it
// (server/core/config.ts of the repo). A key the file leaves out has the value `mission` uses then.

/** A key the file leaves out, or gives a wrong value, has the value `mission` uses then. */
const said = z.object({
  lead: z.catch(z.string().check(z.minLength(1)), "claude/claude-opus-5-5"),
  mode: z.catch(z.string().check(z.minLength(1)), "auto"),
  thinking: z.catch(z.string().check(z.minLength(1)), "high"),
  ctxMax: z.catch(z.number().check(z.positive()), 400_000),
  rotation: z.catch(
    z.object({
      accounts: z.catch(z.array(z.string()), []),
      switchAt: z.catch(z.number().check(z.positive(), z.lte(100)), 95),
    }),
    { accounts: [], switchAt: 95 },
  ),
});

/** What a new lead runs on, and its rolling; `failed` when the config file is no JSON object. */
export const enginesRead = operation({
  label: "engines.read",
  input: paseoApi["engines.read"].input,
  depends: { configOf },
  run: ({ configOf }): EnginesRead => {
    const { raw } = configOf.run();
    if (raw === null) {
      return { kind: "failed", error: "The mission config file is no JSON object." };
    }

    const cfg = said.parse(raw);
    const cut = cfg.lead.indexOf("/");
    const accounts = cfg.rotation.accounts.filter((one) => one !== "");

    return {
      kind: "read",
      lead: {
        provider: cut > 0 ? cfg.lead.slice(0, cut) : cfg.lead,
        model: cut > 0 ? cfg.lead.slice(cut + 1) : "",
      },
      mode: cfg.mode,
      thinking: cfg.thinking,
      ctxMax: cfg.ctxMax,
      rotation: accounts.length ? { accounts, switchAt: cfg.rotation.switchAt } : null,
    };
  },
});
