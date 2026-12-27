import { resource } from "@tinkered/core";
import { useResource } from "@tinkered/react";

import type { HarnessRead } from "./account-contract";

type Mode = { id: string; label?: string };

export const permissions = resource({
  label: "paseo.permissions",
  factory: () => {
    return {
      first: (base: string, modes: readonly Mode[]) =>
        base === "codex" ? "auto-review" : base === "claude" ? "auto" : (modes[0]?.id ?? ""),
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
        const entry = read();
        const base = harness?.id ?? provider;
        const modes = entry?.modes ?? [];

        return { base, modes, initial: this.first(base, modes), saved: entry?.saved ?? "" };
      },
      /** Release 37: review follows review. For anything else only a listed read-only mode can cross. */
      transfer(from: string, to: string, mode: string, modes: readonly Mode[]) {
        if (from === to) return mode;
        if (!["claude", "codex"].includes(to)) return this.first(to, modes);
        const automatic = mode === this.first(from, []);
        const review = this.first(to, []);
        const strict = to === "codex" ? "read-only" : "plan";

        if (automatic && modes.some((o) => o.id === review)) return review;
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

/** An existing choice stays visible even if the provider stopped offering it. */
export function Permission({
  modes,
  value,
  onPick,
  name,
}: {
  modes: readonly Mode[];
  value: string;
  onPick?: (mode: string) => void;
  name?: string;
}) {
  const words = useResource(permissions);
  const known = modes.some((one) => one.id === value);
  return (
    <label className="flex min-w-0 items-center justify-between gap-3 text-sm">
      Permission
      <select
        aria-label="Permission"
        name={name}
        className="h-10 min-w-0 max-w-[65%] truncate rounded-md border bg-card px-2"
        required={!!name}
        disabled={!name && !modes.length}
        value={onPick ? value : undefined}
        defaultValue={onPick ? undefined : value}
        onChange={onPick ? (event) => onPick(event.currentTarget.value) : undefined}
      >
        {!known ? (
          <option value={value} disabled={!value}>
            {value
              ? words.label({ id: value })
              : modes.length
                ? "Choose a permission"
                : "Not reported"}
          </option>
        ) : null}
        {modes.map((one) => (
          <option key={one.id} value={one.id}>
            {words.label(one)}
          </option>
        ))}
      </select>
    </label>
  );
}
