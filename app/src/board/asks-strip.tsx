import type { Ask } from "./contract";

/** What waits on the human: each leg in state ask, in the signal red. Nothing shows when none waits. */
export function AsksStrip({ asks }: { asks: readonly Ask[] }) {
  if (asks.length === 0) return null;
  return (
    <section aria-label="Asks" className="rounded-md border border-signal/40 bg-signal/10 px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-signal">
        <span className="size-2 rounded-full bg-signal" aria-hidden="true" />
        Waits on you ({asks.length})
      </h2>
      <ul className="mt-2 space-y-1">
        {asks.map((ask) => (
          <li key={`${ask.project}/${ask.slug}/${ask.leg}`} className="flex gap-2 text-sm">
            <span className="shrink-0 font-mono text-xs leading-5 text-signal">
              {ask.project}/{ask.slug} · {ask.leg}
            </span>
            <span className="line-clamp-1 text-foreground/90">{ask.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
