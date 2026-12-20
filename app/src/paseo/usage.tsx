import type { AccountUsage, UsageWindow } from "./contract";

/**
 * How much of its plan an account has used, as the daemon reports it: each window, how full, and when it resets (in
 * this device's time); a full one in red. Or why Mission cannot say. Nothing when the daemon reports nothing.
 */
export function Usage({
  id,
  usage,
  meters = false,
}: {
  id: string;
  usage: AccountUsage;
  meters?: boolean;
}) {
  const { plan, windows, note } = usage;
  if (![windows.length, note, plan].some(Boolean)) return null;
  if (meters) return <UsageLine id={id} usage={usage} />;

  const style = meters
    ? {
        body: "mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground [&>[data-window]]:min-w-0 [&>[data-window]]:flex-[1_1_13rem]",
        plan: "w-fit max-w-full rounded bg-muted px-1.5 py-0.5 font-medium text-foreground",
        note: note === "Usage unavailable" ? "text-muted-foreground" : "text-destructive",
      }
    : {
        body: "flex flex-wrap gap-x-3 gap-y-1 px-3 pb-2 text-xs text-muted-foreground",
        plan: undefined,
        note: "text-destructive",
      };
  return (
    <span data-usage={id} className={style.body}>
      {plan ? <span className={style.plan}>{plan}</span> : null}
      {windows.map((window) => (
        <WindowUsage key={window.id} item={window} meter={meters} />
      ))}
      {note ? <span className={style.note}>{note}</span> : null}
    </span>
  );
}

const chip = "w-fit max-w-full rounded bg-muted px-1.5 py-0.5 font-medium text-foreground";

/**
 * Engines (the human, 12-20): one short line; how full shows on the row's border (UsageEdge). An account with no usage
 * read (a long-term token, a host that does not say) is one tag, not a sentence.
 */
function UsageLine({ id, usage }: { id: string; usage: AccountUsage }) {
  const { plan, windows, note } = usage;
  const unread = note === "Usage unavailable" || note === "unavailable";
  // no usage read at all: the tag beside the name says it (UsageTag), no line here
  if (unread && !plan && !windows.length) return null;
  return (
    <span
      data-usage={id}
      className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums"
    >
      {plan ? <span className={chip}>{plan}</span> : null}
      {windows.map((window) => (
        <WindowLine key={window.id} item={window} />
      ))}
      {note && !unread ? <span className="text-destructive">{note}</span> : null}
    </span>
  );
}

/** An account with no usage read (a long-term token, a host that does not say): one tag beside its name. */
export function UsageTag({ id, usage }: { id: string; usage: AccountUsage }) {
  const { plan, windows, note } = usage;
  // the host's word ("Usage unavailable") or the daemon's status ("unavailable"); a real error stays a red line
  if (!["Usage unavailable", "unavailable"].includes(note) || plan || windows.length) return null;
  return (
    <span data-usage={id} className={chip + " text-xs"}>
      no usage
    </span>
  );
}

/** One window in a few words; its reset only when it is full (then it is what matters). */
function WindowLine({ item }: { item: UsageWindow }) {
  const { label, usedPct, resetsAt } = item;
  const full = (usedPct ?? 0) >= 100;
  const reset = Number.isFinite(Date.parse(resetsAt))
    ? new Date(resetsAt).toLocaleString([], {
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  return (
    <span data-window={item.id} className={full ? "text-destructive" : undefined}>
      {label} {usedPct === null ? "—" : Math.round(usedPct) + "%"}
      {full && reset ? " resets " + reset : ""}
    </span>
  );
}

/** The row's bottom border, filled as far as its fullest window: every account row reads the same way. */
export function UsageEdge({ usage }: { usage: AccountUsage }) {
  const used = usage.windows.flatMap((window) => (window.usedPct === null ? [] : [window.usedPct]));
  if (!used.length) return null;
  const most = Math.max(...used);
  return (
    <span
      aria-hidden="true"
      data-usage-edge={Math.round(most)}
      className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-muted"
    >
      <span
        className={"block h-full " + (most >= 100 ? "bg-destructive" : "bg-primary")}
        style={{ width: `${Math.max(0, Math.min(100, most))}%` }}
      />
    </span>
  );
}

/** Limits stay compact in the chat ring. Account Settings has room for the relative usage. */
function WindowUsage({ item, meter }: { item: UsageWindow; meter: boolean }) {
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
      {meter ? (
        <UsageMeter item={item} reset={reset} percent={percent} />
      ) : (
        `${label} ${percent}${reset ? " · resets " + reset : ""}`
      )}
    </span>
  );
}

function UsageMeter({
  item,
  reset,
  percent,
}: {
  item: UsageWindow;
  reset: string;
  percent: string;
}) {
  const { label, usedPct } = item;
  const full = usedPct !== null && usedPct >= 100;
  return (
    <>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 tabular-nums">
        <span className="font-medium text-foreground">
          {label} <span className={full ? "text-destructive" : undefined}>{percent}</span>
        </span>
        {reset ? <span> resets {reset}</span> : null}
      </span>
      {usedPct !== null ? (
        <span aria-hidden="true" className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
          <span
            className={
              full ? "block h-full bg-destructive" : "block h-full rounded-full bg-primary"
            }
            style={{ width: `${Math.max(0, Math.min(100, usedPct))}%` }}
          />
        </span>
      ) : null}
    </>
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
