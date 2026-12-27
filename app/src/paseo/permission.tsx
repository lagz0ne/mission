import { useResource } from "@tinkered/react";

import { permissions } from "./permission-rule";

type Mode = { id: string; label?: string };

/** An existing choice stays visible even if the provider stopped offering it. */
export function Permission({
  modes,
  value,
  chosen,
  onPick,
  name,
}: {
  modes: readonly Mode[];
  value: string | null;
  chosen?: string;
  onPick?: (mode: string) => void;
  name?: string;
}) {
  const words = useResource(permissions);
  if (value === null) {
    const note = () =>
      words.plan(chosen ?? "") ? "Plan won’t apply in this tool." : "No permissions in this tool";
    return <p className="text-sm text-muted-foreground">{note()}</p>;
  }
  const missing = () => (modes.length ? "Choose a permission" : "Not reported");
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
            {value ? words.label({ id: value }) : missing()}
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
