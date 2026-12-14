import { useData } from "@tinkered/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { WorkingRing } from "@/components/working-ring";

import { agents } from "./chat";
import { helpersOf } from "./feed";

// What an agent's turn is doing, as Paseo shows it, in Mission's look (the human, 12-13: "The one next to the send
// button in the original design is the current context metric dialog, not the spinner. The spinner, background,
// subagents are on top of chat area, use beautiful animation"). Over the box: a ring that turns while it works,
// how long the turn has run, its jobs in the background and its sub-agents. In the box: how full its context is, a
// ring; a tap shows the provider's own figures.

/**
 * Over the message box while the agent works: the turning ring, the turn's time, its jobs and its sub-agents. It floats
 * over the foot of the chat from a place of no height (its gap in the column taken back), so a turn that starts or ends
 * moves neither the chat nor the box, and its counts change no one's width.
 */
export function Working({ agent }: { agent: string }) {
  const since = useData(agents, (list) => {
    const one = list.find((each) => each.id === agent);
    return one?.status === "running" ? (one.turnSince ?? "") : null;
  });
  // read while the chat shows, as before: reading the count follows the lead's sub-agents
  const helpers = useData(helpersOf({ agent }));
  return (
    <div className="relative -mb-1.5 h-0">
      {since === null ? null : <Strip agent={agent} since={since} helpers={helpers} />}
    </div>
  );
}

/** The strip itself, while a turn runs. */
function Strip({ agent, since, helpers }: { agent: string; since: string; helpers: number }) {
  const background = useData(
    agents,
    (list) => list.find((one) => one.id === agent)?.background ?? 0,
  );
  const start = Date.parse(since);
  return (
    <div
      data-working
      role="status"
      className="absolute bottom-0 left-0 flex items-center gap-2 rounded-full bg-background/90 px-3 pb-0.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
    >
      <WorkingRing />
      <span className="text-foreground">Working</span>
      {Number.isNaN(start) ? null : (
        <span
          className="tabular-nums"
          // the turn's time, written straight to the text once a second: no render, nothing while the tab hides
          ref={(node) => {
            if (!node) return;
            // drawn at once, then each second
            const tick = () => {
              if (document.hidden) return;
              const seconds = Math.max(0, Math.round((Date.now() - start) / 1000));
              const [big, small] =
                seconds >= 3600
                  ? [
                      `${Math.floor(seconds / 3600)}h`,
                      `${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`,
                    ]
                  : [`${Math.floor(seconds / 60)}m`, `${String(seconds % 60).padStart(2, "0")}s`];
              node.textContent = `${big} ${small}`;
            };
            tick();
            const timer = setInterval(tick, 1000);
            return () => clearInterval(timer);
          }}
        />
      )}
      {background ? <span>· {background} in the background</span> : null}
      {helpers ? (
        <span>
          · {helpers} sub-agent{helpers === 1 ? "" : "s"}
        </span>
      ) : null}
    </div>
  );
}

/** How full the agent's context is: a ring beside the send button; a tap shows it in tokens, and the provider's figures. */
export function ContextRing({ agent }: { agent: string }) {
  const context = useData(agents, (list) => list.find((one) => one.id === agent)?.context ?? null);
  const metrics = useData(agents, (list) => list.find((one) => one.id === agent)?.metrics ?? []);
  if (!context) return null;

  const share = Math.min(1, context.used / context.max);
  const percent = Math.round(share * 100);
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Context ${percent}% full`}
        className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted"
      >
        <svg viewBox="0 0 20 20" className="size-5 -rotate-90" aria-hidden>
          <circle cx="10" cy="10" r="8" fill="none" strokeWidth="2" className="stroke-border" />
          <circle
            cx="10"
            cy="10"
            r="8"
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${Math.max(percent, 1)} 100`}
            className={
              percent >= 90
                ? "stroke-signal"
                : percent >= 70
                  ? "stroke-foreground"
                  : "stroke-muted-foreground"
            }
          />
        </svg>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-64 gap-2 p-3 text-xs">
        <p className="flex items-baseline justify-between">
          <span className="text-muted-foreground">Context</span>
          <span className="tabular-nums">
            {[context.used, context.max]
              .map((tokens) =>
                tokens >= 1_000_000
                  ? `${Math.round(tokens / 100_000) / 10}M`
                  : `${Math.round(tokens / 1000)}k`,
              )
              .join(" of ")}{" "}
            · {percent}%
          </span>
        </p>
        <div aria-hidden className="h-1 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full origin-left rounded-full bg-foreground"
            style={{ transform: `scaleX(${share})` }}
          />
        </div>
        {metrics.map((one) => (
          <p key={one.label} className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">{one.label}</span>
            <span className={one.tone === "danger" ? "text-signal tabular-nums" : "tabular-nums"}>
              {one.value}
            </span>
          </p>
        ))}
      </PopoverContent>
    </Popover>
  );
}
