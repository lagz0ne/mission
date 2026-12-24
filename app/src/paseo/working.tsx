import { useRun } from "@tinkered/react";
import type { ReactNode } from "react";

import { chatCard } from "@/components/chat-chip";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { WorkingPacman } from "@/components/working-pacman";

import { bridge } from "./bridge";
import type { Agent } from "./contract";
import { SubagentList } from "./subagent-list";
import { RingAccounts } from "./usage";

export type Work = { agent: string; since: string | null };

/**
 * One band over the composer for every chat. It uses the chat column's bottom padding so jobs
 * arriving or ending do not move a reader. An open answer follows the band in normal flow.
 * `start` comes first, before the turn's timer (a doer's way back to its lead).
 */
export function Working({
  agent,
  since,
  start,
  children,
}: Work & { start?: ReactNode; children?: ReactNode }) {
  return (
    <div
      data-work-line
      data-chat-items
      className="relative mx-auto -mt-10 flex h-10 w-full max-w-[30rem] shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain bg-background px-3 text-xs text-muted-foreground tabular-nums not-has-[:is(button,a,[data-working],[data-work-stale])]:hidden sm:-mt-8 sm:h-8 sm:pointer-coarse:-mt-10 sm:pointer-coarse:h-10 sm:px-6 md:max-w-3xl"
    >
      {start}
      {since === null ? null : <Strip since={since} />}
      {children}
      <SubagentList agent={agent} />
    </div>
  );
}

/** The timer updates only its own text while the tab is visible. */
function Strip({ since }: { since: string }) {
  const start = Date.parse(since);
  return (
    <div data-working role="status" className={chatCard}>
      <WorkingPacman />
      <span className="sr-only">Working</span>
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
    </div>
  );
}

/** How full the agent's context is: a ring beside the send button; a tap shows it in tokens, and the provider's figures. */
export function ContextRing({ row, server }: { row: Agent; server?: string }) {
  return (
    <AccountRing key={JSON.stringify([server, row.id, row.provider])} row={row} server={server} />
  );
}

function AccountRing({ row, server }: { row: Agent; server?: string }) {
  const { context, metrics = [], provider } = row;
  const read = useRun(bridge.api["profiles.usage"]);
  const accounts = read.data?.kind === "read" ? read.data.byId : undefined;

  const share = context ? Math.min(1, context.used / context.max) : 0;
  const percent = Math.round(share * 100);

  return (
    <Popover
      onOpenChange={(open) => {
        if (open) read.run({ input: { server } });
      }}
    >
      <RingButton context={context} provider={provider} percent={percent} />
      <PopoverContent
        align="end"
        side="top"
        className="max-h-[min(70dvh,var(--available-height))] w-72 max-w-[90vw] gap-2 overflow-y-auto p-3 text-xs"
      >
        {context ? (
          <>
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
          </>
        ) : (
          <p className="text-muted-foreground">Context unavailable</p>
        )}
        {metrics.map((one) => (
          <p key={one.label} className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">{one.label}</span>
            <span
              className={one.tone === "danger" ? "text-signal-text tabular-nums" : "tabular-nums"}
            >
              {one.value}
            </span>
          </p>
        ))}
        <RingAccounts provider={provider} pending={read.status === "pending"} accounts={accounts} />
      </PopoverContent>
    </Popover>
  );
}

function RingButton({
  context,
  provider,
  percent,
}: {
  context: Agent["context"];
  provider: string;
  percent: number;
}) {
  return (
    <PopoverTrigger
      aria-label={context ? `Context ${percent}% full` : "Account usage"}
      title={`Current profile · ${provider}`}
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
          strokeDasharray={context ? `${Math.max(percent, 1)} 100` : "3 7"}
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
  );
}
