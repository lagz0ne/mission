import { leadStateFile } from "@repo/server/lead-state.ts";
import { STRATEGY } from "@repo/shared/rotation-strategy.ts";
import { host } from "@repo/src/mission/deps.ts";
import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { configChange, configOf, env } from "@/board/page.server";

import type { EnginesSaved, StrategyBook } from "./account-contract";
import { paseoApi } from "./contract";
import { jsonOf } from "./own.server";

const fields = z.record(z.string(), z.unknown());

const answers = z.object({
  fallback: z.optional(z.string()),
  running: z.optional(z.string()),
  recover: z.optional(z.string()),
});

const controller = z.object({ rotationStrategy: z.record(z.string(), z.array(z.string())) });

/** Read only the three answers. Keep an unrecognised word, but offer only choices the installed controller advertises. */
const strategyOf = operation({
  label: "strategy.of",
  depends: { env, host: host.required, jsonOf },
  run: ({ env, host, jsonOf }, { input: raw }: { input: Record<string, unknown> }) => {
    const saved = fields.safeParse(raw.rotationStrategy === undefined ? {} : raw.rotationStrategy);
    if (!saved.success) return null;
    const current = answers.safeParse(saved.data);
    if (!current.success) return null;

    const folder = typeof raw.ledgerDir === "string" ? raw.ledgerDir : "~/.local/share/mission";
    const dir = (env.MISSION_LEDGER_DIR || folder).replace(/^~(?=\/|$)/, env.HOME ?? "");
    const text = host.get().read(leadStateFile(dir));
    const state = controller.safeParse(jsonOf.run({ input: text ?? "" }));
    const choices = (key: keyof typeof STRATEGY) =>
      STRATEGY[key].filter((value) => state.data?.rotationStrategy[key]?.includes(value));
    const offered = {
      fallback: choices("fallback"),
      running: choices("running"),
      recover: choices("recover"),
    };
    return { saved: saved.data, book: { current: current.data, offered } };
  },
});

export const strategyRead = operation({
  label: "strategy.read",
  input: paseoApi["strategy.read"].input,
  depends: { configOf, strategyOf },
  run: ({ configOf, strategyOf }): StrategyBook | null => {
    const { raw } = configOf.run();
    return raw && (strategyOf.run({ input: raw })?.book ?? null);
  },
});

/** Check the old answer and the controller again on each retry of the atomic file change. */
export const strategySet = operation({
  label: "strategy.set",
  input: paseoApi["strategy.set"].input,
  depends: { configChange, strategyOf },
  run: async (
    { configChange, strategyOf },
    { input: { key, was, value } },
  ): Promise<EnginesSaved> => {
    const said = await configChange.run({
      input: (raw) => {
        const now = strategyOf.run({ input: raw });
        if (!now || !now.book.offered[key].some((option) => option === value)) {
          return { why: "This choice is unavailable." };
        }

        if ((now.book.current[key] ?? null) !== was) {
          return { why: "This choice changed in another tab. Try again.", changed: true };
        }

        return { next: { ...raw, rotationStrategy: { ...now.saved, [key]: value } } };
      },
    });
    if (said.kind !== "refused") return { kind: "saved" };
    return { kind: "refused", why: said.why, ...("changed" in said ? { changed: true } : {}) };
  },
});
