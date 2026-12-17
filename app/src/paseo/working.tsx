import { useData, useRun } from "@tinkered/react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { WorkingRing } from "@/components/working-ring";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { Agent } from "./contract";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { SubagentList } from "./subagent-list";
import { RingAccounts } from "./usage";

// What an agent's turn is doing, as Paseo shows it, in Mission's look (the human, 12-13: "The one next to the send
// button in the original design is the current context metric dialog, not the spinner. The spinner, background,
// subagents are on top of chat area, use beautiful animation"). Over the box, one line of facets (12-14: "structure the
// working bars line to include more facade"): a ring that turns while it works, how long the turn has run, its jobs in
// the background, and its sub-agents, a tap that opens their list over the chat. In the box: how full its context is,
// a ring; a tap shows the provider's own figures.

/**
 * Over the message box, one line: while the agent works the turning ring, the turn's time and its jobs; then its
 * sub-agents, while it works and after. It floats over the foot of the chat from a place of no height (its gap in the
 * column taken back), so a turn that starts or ends, jobs that come or go, or a list that opens, move neither the chat
 * nor the box. Over a mission's ask bar (chats/mission-chat.tsx AskBar), the bar keeps room under its asks (its pb-6)
 * whether this line is drawn or not, so there too the line coming or going moves nothing (b-jobs-shift). With nothing
 * to say, the line is not drawn. Its height (subagent-list.tsx's h-6) and the composer's pt-1 set how much room it needs.
 */
export function Working({ agent }: { agent: string }) {
  const since = useData(agents, (list) => {
    const one = list.find((each) => each.id === agent);
    return one?.status === "running" ? (one.turnSince ?? "") : null;
  });
  return (
    <div className="relative -mb-1.5 h-0">
      <div
        data-work-line
        // a band as wide as the chat's column, solid: the chat's text scrolls under it and never shows through or
        // beside it (b-foot-line, sweep runs 22-23); a backing moves nothing as the line comes and goes, where room
        // kept for it in the chat would move the chat, and would not help once the chat is scrolled up
        className="absolute right-0 bottom-0 left-0 flex items-center gap-2.5 bg-background px-3 pb-0.5 text-xs text-muted-foreground tabular-nums empty:hidden"
      >
        {/* one line always: the sub-agents' words give way first (subagent-list.tsx) */}
        {since === null ? null : <Strip since={since} />}
        <SubagentList agent={agent} />
      </div>
    </div>
  );
}

/** The line's facets while a turn runs: the ring, Working, the turn's time. Its jobs are counted once, by the list
 *  beside it (subagent-list.tsx, p-jobs). */
function Strip({ since }: { since: string }) {
  const start = Date.parse(since);
  return (
    <div data-working role="status" className="flex items-center gap-2 whitespace-nowrap">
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
    </div>
  );
}

/** How full the agent's context is: a ring beside the send button; a tap shows it in tokens, and the provider's figures. */
export function ContextRing({ agent }: { agent: string }) {
  const local = useData(agents, (list) => list.find((one) => one.id === agent));
  const far = useData(bridge.live.farLeads.of({ id: agent }));
  const server =
    useData(homes, (list) => (Object.hasOwn(list, agent) ? list[agent] : undefined)) ?? far?.server;

  const remote = useData(hostViews, (views) =>
    server ? views[server]?.agents.find((one) => one.id === agent) : undefined,
  );
  const row = server ? (far?.server === server ? far.agent : remote) : local;
  if (!row) return null;

  return (
    <AccountRing key={JSON.stringify([server, agent, row.provider])} row={row} server={server} />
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
