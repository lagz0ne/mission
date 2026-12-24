import { Popover as BasePopover } from "@base-ui/react/popover";
import { useData, useRun } from "@tinkered/react";
import { Activity, Bot, Cog, History, SquareTerminal } from "lucide-react";
import { useId } from "react";

import { chatChip } from "@/components/chat-chip";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { bridge } from "./bridge";
import { Elapsed } from "./elapsed";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { jobList, staleJobs, stopJob, type Job } from "./jobs";
import { openSubagent, subagentHistory, subagentList, type Subagent } from "./subagents";

const dots: Record<Subagent["status"], string> = {
  running: "bg-leg-now",
  completed: "bg-muted-foreground/40",
  failed: "bg-destructive",
  canceled: "bg-muted-foreground/40",
};

/** A job's kind, as an icon. */
const icons: Record<Job["kind"], typeof Activity> = {
  shell: SquareTerminal,
  monitor: Activity,
  other: Cog,
};

const words: Record<Subagent["status"], string> = {
  running: "running",
  completed: "done",
  failed: "failed",
  canceled: "canceled",
};

/** Each running helper opens its card or side panel directly. Only opening history builds old rows. */
export function SubagentList({ agent }: { agent: string }) {
  const server = useData(homes, (routes) =>
    Object.hasOwn(routes, agent) ? routes[agent] : undefined,
  );
  return server ? (
    <FarWork key={server} agent={agent} server={server} />
  ) : (
    <WorkRows agent={agent} stale={false} />
  );
}

function FarWork({ agent, server }: { agent: string; server: string }) {
  const lead = useData(bridge.live.farLeads.of({ id: agent }));
  const doer = useData(bridge.live.farDoers.of({ id: agent }));
  const row = [lead, doer].find((one) => one?.server === server);

  const failedRead = useData(staleJobs.of({ agent }))?.server === server;
  const down = useData(bridge.live.reach) === "out";
  const away = useData(bridge.live.farReach, (hosts) =>
    Object.values(hosts).some((one) => one.server === server && one.reach === "out"),
  );

  const lost = useData(hostViews, (views) => views[server]?.out);
  const stale = down || away || (row?.stale ?? lost) || failedRead;
  return <WorkRows agent={agent} stale={Boolean(stale)} />;
}

function WorkRows({ agent, stale }: { agent: string; stale: boolean }) {
  const { shown, done, failed } = useData(subagentList({ agent }));
  const work = useData(jobList({ agent }));

  if (!shown.length && !done && !work.length && !stale) return null;

  return (
    <div data-subagents key={agent} className="flex shrink-0 items-center gap-1">
      {stale ? (
        <span data-work-stale role="status" className="text-xs text-muted-foreground">
          Stale · last known work
        </span>
      ) : null}
      {shown.length ? <Rows agent={agent} shown={shown} /> : null}
      {work.map((job, index) => (
        <JobChip key={job.id} job={job} number={work.length > 1 ? index + 1 : undefined} />
      ))}
      {done ? <Past agent={agent} done={done} failed={failed} /> : null}
    </div>
  );
}

/** The portal keeps long lists clear of the scrolling strip. Remember which chat owns the trigger. */
function Past({ agent, done, failed }: { agent: string; done: number; failed: number }) {
  const trigger = useId();
  return (
    <Popover>
      <PopoverTrigger data-subagent-history id={trigger} className={chatChip}>
        <History aria-hidden className="size-3.5" />
        History ({done}){failed ? <span className="text-destructive">{failed} failed</span> : null}
      </PopoverTrigger>
      <PopoverContent side="top" className="max-w-[calc(100vw-1rem)] p-1 text-xs">
        <HistoryRows agent={agent} trigger={trigger} />
      </PopoverContent>
    </Popover>
  );
}

function HistoryRows({ agent, trigger }: { agent: string; trigger: string }) {
  const shown = useData(subagentHistory({ agent }));
  return <Rows agent={agent} shown={shown} trigger={trigger} />;
}

function Rows({
  agent,
  shown,
  trigger,
}: {
  agent: string;
  shown: readonly Subagent[];
  trigger?: string;
}) {
  const open = useRun(openSubagent);
  const Action = trigger ? BasePopover.Close : "button";
  return (
    <ul
      aria-label={trigger ? "Sub-agent history" : "Running sub-agents"}
      className={
        trigger
          ? "flex max-h-[min(50dvh,var(--available-height))] flex-col overflow-y-auto"
          : "flex gap-1"
      }
    >
      {shown.map((one) => (
        <li key={one.id}>
          <Action
            type="button"
            data-entry={one.id}
            className={
              trigger
                ? "work-row flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left focus-visible:outline-2 focus-visible:outline-ring"
                : chatChip
            }
            onClick={(event) => {
              const origin = trigger ? document.getElementById(trigger) : event.currentTarget;
              const card = one.callId
                ? origin
                    ?.closest(":has([data-scroller])")
                    ?.querySelector(`[data-scroller] [data-subagent="${CSS.escape(one.callId)}"]`)
                : null;
              if (!(card instanceof HTMLElement)) {
                open.run({ input: { agent, id: one.id } });
                return;
              }

              // a card shut to its one line opens, so its Open can take the keys
              card.setAttribute("open", "");
              // a jump, as Find's is: a smooth scroll passes rows never drawn, which grow as it goes, and lands far off
              // (b-jump-shift)
              card.scrollIntoView({ block: "center" });
              // the keys go on from the card; the scroll is done already
              card.querySelector("button")?.focus({ preventScroll: true });
              // one light per card: a tap again starts it again (its timer is the card's own animation)
              card
                .getAnimations()
                .find((each) => each.id === "flash")
                ?.cancel();
              card.setAttribute("data-flash", "");
              void card.animate([], { duration: 1500, id: "flash" }).finished.then(
                () => card.removeAttribute("data-flash"),
                () => undefined,
              );
            }}
          >
            {trigger ? (
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${dots[one.status]}`} />
            ) : (
              <Bot aria-hidden className="size-3.5 shrink-0 text-leg-now" />
            )}
            <span
              className={
                trigger
                  ? "min-w-0 flex-1 truncate text-foreground"
                  : "max-w-48 truncate text-foreground"
              }
            >
              {one.title || one.description || "Sub-agent"}
            </span>
            {one.status === "running" && !Number.isNaN(Date.parse(one.createdAt)) ? (
              <>
                <span className="sr-only">running</span>
                <Elapsed since={one.createdAt} />
              </>
            ) : (
              <span className="shrink-0">{words[one.status]}</span>
            )}
          </Action>
        </li>
      ))}
    </ul>
  );
}

const kinds = { shell: "Shell task", monitor: "Monitor", other: "Background task" };

/** A command is detail, never the name on a chip or its accessible label. */
function JobChip({ job, number }: { job: Job; number?: number }) {
  const Icon = icons[job.kind];
  const description = job.item.description?.trim();
  const displayName = () => {
    if (description && description !== job.item.command?.trim()) return description;
    return kinds[job.kind] + (number ? " " + number : "");
  };

  const name = displayName();
  const label = description || job.item.command || name;
  return (
    <Popover>
      <PopoverTrigger data-job={job.id} data-kind={job.kind} className={chatChip}>
        <Icon aria-label={job.kind} className="size-3.5 shrink-0" />
        <span className="max-w-48 truncate text-foreground">{name}</span>
        <Elapsed since={job.item.startedAt} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        data-job-detail={job.id}
        className="max-h-[min(50dvh,var(--available-height))] max-w-[calc(100vw-1rem)] overflow-y-auto text-xs"
      >
        <p className="font-medium wrap-anywhere">{name}</p>
        {job.item.command ? (
          <pre className="whitespace-pre-wrap wrap-anywhere">{job.item.command}</pre>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Elapsed since={job.item.startedAt} />
          {job.item.canStop && job.item.stopToken ? <StopJob job={job} label={label} /> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Stop, as Paseo's: it asks first; a stop that fails says why under the row. */
function StopJob({ job, label }: { job: Job; label: string }) {
  const stop = useRun(stopJob);
  const out = stop.data;
  let failed = stop.error instanceof Error ? stop.error.message : "";
  switch (out?.kind) {
    case undefined:
    case "stopped":
    case "unstoppable":
      break;
    case "failed":
      failed = out.error;
  }

  return (
    <>
      <AlertDialog>
        <AlertDialogTrigger
          render={
            <Button
              size="xs"
              variant="ghost"
              aria-label={`Stop ${label}`}
              disabled={stop.isPending}
            />
          }
        >
          Stop
        </AlertDialogTrigger>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Stop this job?</AlertDialogTitle>
            <AlertDialogDescription className="break-all">{label}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogCancel
              variant="danger"
              onClick={() => stop.run({ input: { agent: job.agent, id: job.id } })}
            >
              Stop
            </AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {failed ? (
        <p data-jobs-error role="status" className="basis-full truncate pb-1 text-destructive">
          Could not stop: {failed}
        </p>
      ) : null}
    </>
  );
}
