import { resource } from "@tinkered/core";

import type { HarnessRead } from "./account-contract";

type Mode = { id: string; label?: string; isUnattended?: boolean };
type Choice = { base: string; mode: string };

export const permissions = resource({
  label: "paseo.permissions",
  factory: () => {
    return {
      review(base: string) {
        return base === "codex" ? "auto-review" : base === "claude" ? "auto" : "";
      },
      plan(mode: string) {
        return mode === "read-only" || mode === "plan" || mode.endsWith("#plan");
      },
      planFor(base: string, modes: readonly Mode[], mode: string) {
        const wanted = base === "codex" ? "read-only" : base === "claude" ? "plan" : mode;
        if (modes.some((one) => one.id === wanted)) return wanted;
        if (this.review(base)) return "";
        return modes.find((one) => this.plan(one.id))?.id ?? "";
      },
      equivalent(base: string, modes: readonly Mode[], choice: Choice) {
        const { mode, base: from } = choice;
        if (base === from && !modes.length) return mode;
        if (this.plan(mode)) return this.planFor(base, modes, mode);

        const same = () => {
          if (from === base) return mode;
          if (mode && mode === this.review(from)) return this.review(base);
          // Codex's plain “auto” is not automatic review.
          return ["auto", "auto-review"].includes(mode) ? "" : mode;
        };
        const id = same();
        return modes.some((one) => one.id === id) ? id : "";
      },
      safeDefault(modes: readonly Mode[], id?: string | null) {
        const fallback = modes.find((one) => one.id === id);
        if (!fallback || fallback.isUnattended) return "";
        // Also recognise built-in unattended modes if the optional flag is absent.
        return ["full", "full-access", "allow-all", "bypassPermissions"].includes(fallback.id)
          ? ""
          : fallback.id;
      },
      /** null means no permission field. An empty string requires a choice. */
      resolve(
        base: string,
        modes: readonly Mode[],
        saved?: string,
        choice?: Choice,
        defaultModeId?: string | null,
      ) {
        if (base === "pi" && !modes.length) return null;
        if (choice) return this.equivalent(base, modes, choice);
        if (saved) return saved;

        const auto = this.review(base);
        if (!modes.length || modes.some((one) => one.id === auto && !one.isUnattended)) return auto;
        return this.safeDefault(modes, defaultModeId);
      },
      /** A linked profile can have the same name. These forms create chats on Home. */
      forStart(rows: HarnessRead | { kind: "loading" }, provider: string) {
        const harnesses = rows.kind === "read" ? rows.harnesses : [];
        const harness = harnesses.find((one) =>
          one.servers.some((at) => at.home && at.providers.includes(provider)),
        );
        const read = () =>
          harness?.servers
            .find((at) => at.home)
            ?.permissions?.find((one) => one.provider === provider);
        const entry = read() ?? { modes: [], saved: "", defaultModeId: undefined };
        const base = harness?.id ?? provider;
        const modes = entry.modes;

        return { base, modes, defaultModeId: entry.defaultModeId, saved: entry.saved ?? "" };
      },
      /** Release 37: review follows review. For anything else only a listed read-only mode can cross. */
      transfer(from: string, to: string, mode: string, modes: readonly Mode[]) {
        const matched = this.resolve(to, modes, undefined, { base: from, mode });
        if (matched) return matched;
        const strict = to === "codex" ? "read-only" : "plan";
        return modes.some((o) => o.id === strict) ? strict : "";
      },
      label: ({ id, label }: Mode) =>
        id === "auto-review"
          ? "Auto review"
          : id === "auto" && (!label || label.toLowerCase() === "auto")
            ? "Auto"
            : label || (id === "acceptEdits" ? "Accept edits" : id),
    };
  },
});
