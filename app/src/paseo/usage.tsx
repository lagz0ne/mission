import type { AccountUsage, UsageWindow } from "./contract";

/**
 * How much of its plan an account has used, as the daemon reports it: each window, how full, and when it resets (in
 * this device's time). Or why Mission cannot say. Nothing when the daemon reports nothing.
 */
function Usage({ id, usage }: { id: string; usage: AccountUsage }) {
  const { plan, windows, note } = usage;
  if (![windows.length, note, plan].some(Boolean)) return null;
  return (
    <span
      data-usage={id}
      className="flex flex-wrap gap-x-3 gap-y-1 px-3 pb-2 text-xs text-muted-foreground"
    >
      {plan ? <span>{plan}</span> : null}
      {windows.map((window) => (
        <WindowUsage key={window.id} item={window} />
      ))}
      {note ? <span className="text-destructive">{note}</span> : null}
    </span>
  );
}

/** One window, compact for the chat ring: how full, and when it resets; a full one in red. */
function WindowUsage({ item }: { item: UsageWindow }) {
  const { label, usedPct, resetsAt } = item;
  const reset = Number.isFinite(Date.parse(resetsAt))
    ? new Date(resetsAt).toLocaleString([], {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  const full = (usedPct ?? 0) >= 100;
  const percent = usedPct === null ? "—" : `${Math.round(usedPct)}%`;
  return (
    <span data-window={item.id} className={full ? "text-destructive" : undefined}>
      {`${label} ${percent}${reset ? " · resets " + reset : ""}`}
    </span>
  );
}

export function RingAccounts({
  provider,
  accounts,
  pending,
}: {
  provider: string;
  accounts?: Record<string, AccountUsage>;
  pending: boolean;
}) {
  const visible = pending ? undefined : accounts;
  const others = Object.keys(visible ?? {}).filter((id) => id !== provider);
  const ids = [provider, ...others];
  const used = ids.map((id) => (visible && Object.hasOwn(visible, id) ? visible[id] : undefined));

  const full = used.filter((one) => one?.windows.some((w) => (w.usedPct ?? 0) >= 100)).length;

  // A missing window can still block the account. Only count a complete report as below limit.
  const below = used.filter(
    (one) =>
      one &&
      !one.note &&
      one.windows.length > 0 &&
      one.windows.every((w) => w.usedPct !== null && w.usedPct < 100),
  ).length;
  const unknown = ids.length - full - below;

  return (
    <section data-ring-accounts="" className="space-y-2 border-t pt-2">
      <div className="flex items-center justify-between gap-2">
        <strong>Accounts</strong>
        {visible ? (
          <span className="text-muted-foreground">
            {below} below limit · {full} at limit · {unknown} unknown
          </span>
        ) : null}
      </div>
      {pending ? <p>Reading usage…</p> : !visible ? <p>Usage unavailable</p> : null}
      {ids.map((id, i) => {
        const usage = used[i];
        const missing = !usage?.windows.length && !usage?.note;

        return (
          <div key={id} className="rounded-lg bg-muted/50">
            <p className="flex items-center justify-between gap-2 px-3 py-1.5 font-medium">
              <span className="truncate">{id}</span>
              {id === provider ? <span className="text-primary">Current</span> : null}
            </p>
            {usage ? <Usage id={id} usage={usage} /> : null}
            {visible && missing ? (
              <p className="px-3 pb-2 text-muted-foreground">No limits reported</p>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
