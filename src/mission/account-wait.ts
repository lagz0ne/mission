import { operation, type Operation } from "@tinkered/core";

/** The controller writes a snapshot keyed by project/slug. Ignore missing, stale or damaged entries. */
export const accountWait = operation({
  label: "account.wait",
  run: (_, { input, clock }: Operation.Ctx<{ raw: string | null; key: string }>): string => {
    if (!input.raw) return "";
    let until: unknown;
    try { until = JSON.parse(input.raw)?.[input.key]; } catch { return ""; }
    if (until === "unknown") return "All accounts are out. Reset time unknown. Check account sign-in.";
    if (typeof until !== "number" || until <= clock.currentTimeMillis() || !Number.isFinite(new Date(until).getTime())) return "";
    return `All accounts are out. Waiting until ${new Date(until).toISOString().slice(0, 16).replace("T", " ")} UTC.`;
  },
});
