// How long a sub-agent has run, as the list over the composer and the card under its call show it.

/** How long a running sub-agent has run, written straight to the text once a second: no render. */
export function Elapsed({ since }: { since: string }) {
  const start = Date.parse(since);
  if (Number.isNaN(start)) return null;
  return (
    <span
      data-elapsed
      className="shrink-0 tabular-nums"
      ref={(node) => {
        if (!node) return;
        const tick = () => {
          if (document.hidden) return;
          const seconds = Math.max(0, Math.round((Date.now() - start) / 1000));
          node.textContent =
            seconds >= 3600
              ? `${Math.floor(seconds / 3600)}h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`
              : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
        };
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
      }}
    />
  );
}
