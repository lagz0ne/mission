import { useData, useRun } from "@tinkered/react";
import { Activity, ChevronRight, Cog, SquareTerminal } from "lucide-react";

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

import { Elapsed } from "./elapsed";
import { jobList, stopJob, type Job } from "./jobs";
import { openSubagent, subagentList, type Subagent } from "./subagents";

// A facet of the working line over the composer (working.tsx): this lead's sub-agents in words ("2 sub-agents running ·
// 1 done"); a tap opens a few short rows over the chat, each a link to its card (design C, the human's pick on 12-14;
// 12-14 again: "Subagent should not showing too much space, only show when expand"; and "The subagents areas is always
// under the working bar"). Running ones first, with how long they have run; then the latest done ones. Below them, as
// Paseo's app lists them, the agent's jobs in the background: a shell or a monitor, how long it has run, and Stop.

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

/**
 * The lead's sub-agents as a facet of the working line; none, nothing. Its rows open over the chat and take no room. A
 * tap scrolls the chat to the sub-agent's card and lights it a moment; a card the chat has not loaded (or none, for a
 * sub-agent's own one): the side panel opens. A tap, Escape or a press outside shuts the rows.
 */
export function SubagentList({ agent }: { agent: string }) {
  const { shown, more, running, done } = useData(subagentList({ agent }));
  const open = useRun(openSubagent);
  const work = useData(jobList({ agent }));
  if (!shown.length && !work.length) return null;

  return (
    // shut until the human opens it; the browser keeps it open or shut as rows change
    <details
      data-subagents
      // an open list shuts when a press lands outside it, as a popover does
      ref={(node) => {
        if (!node) return;
        const press = (event: PointerEvent) => {
          // a press in a job's Stop dialog (drawn outside the list) keeps it open
          if (
            node.open &&
            event.target instanceof Element &&
            !node.contains(event.target) &&
            !event.target.closest("[data-slot^=alert-dialog]")
          ) {
            node.open = false;
          }
        };
        document.addEventListener("pointerdown", press);
        return () => document.removeEventListener("pointerdown", press);
      }}
      className="group/subagents min-w-0"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        // Escape in a job's Stop dialog shuts the dialog, not the list
        if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;

        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      {/* after the turn's facets its chevron parts them; a narrow line cuts its words short, never wraps */}
      {/* h-6 is the working line's height: the chat column's pb-6 (chat-screen.tsx) and the ask bar's pb-6
          (chats/mission-chat.tsx AskBar) keep room for it */}
      <summary className="work-row focus-visible:outline-2 focus-visible:outline-ring flex h-6 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap [&::-webkit-details-marker]:hidden min-w-0">
        <ChevronRight
          data-chevron
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open/subagents:rotate-90 motion-reduce:transition-none"
        />
        <Words running={running} done={done} jobs={work.length} />
      </summary>
      {/* over the chat from the line, so it moves nothing; capped: a phone keeps its chat; more rows scroll */}
      <div className="absolute bottom-full left-0 mb-1.5 w-72 max-w-[calc(100vw-1rem)] rounded-xl border bg-card p-1 shadow-sm transition-[opacity,translate] duration-150 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
        {shown.length ? (
          <ul
            aria-label="Sub-agents"
            className="flex max-h-[min(7.5rem,20dvh)] flex-col overflow-y-auto"
            // a row tapped: the rows shut, after the row has done its work
            onClick={(event) => {
              if (!(event.target instanceof Element) || !event.target.closest("button")) {
                return;
              }

              event.currentTarget.closest("details")?.removeAttribute("open");
            }}
          >
            {shown.map((one) => (
              <li key={one.id}>
                <button
                  type="button"
                  data-entry={one.id}
                  className="work-row focus-visible:outline-2 focus-visible:outline-ring flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left"
                  onClick={(event) => {
                    // the chat this line serves: the nearest place round it that holds a scroller
                    const card = one.callId
                      ? event.currentTarget
                          .closest(":has([data-scroller])")
                          ?.querySelector(
                            `[data-scroller] [data-subagent="${CSS.escape(one.callId)}"]`,
                          )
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
                  <span
                    aria-hidden
                    className={`size-1.5 shrink-0 rounded-full ${dots[one.status]}`}
                  />
                  <span className="min-w-0 flex-1 truncate text-foreground">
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
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {more ? <p className="px-2 py-1">+{more} more</p> : null}
        <Jobs work={work} />
      </div>
    </details>
  );
}

/** The list's one line: how many sub-agents run and are done, and how many jobs. */
function Words({ running, done, jobs }: { running: number; done: number; jobs: number }) {
  return (
    <span className="truncate">
      {[
        running ? `${running} sub-agent${running === 1 ? "" : "s"} running` : "",
        done ? (running ? `${done} done` : `${done} sub-agent${done === 1 ? "" : "s"} done`) : "",
        jobs ? `${jobs} job${jobs === 1 ? "" : "s"}` : "",
      ]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

/** The agent's jobs, below its sub-agents; none, nothing. */
function Jobs({ work }: { work: readonly Job[] }) {
  if (!work.length) return null;
  return (
    <>
      <p className="px-2 pt-1 pb-0.5 font-medium">Jobs</p>
      <ul aria-label="Jobs" className="flex max-h-[min(7.5rem,20dvh)] flex-col overflow-y-auto">
        {work.map((one) => (
          <JobRow key={one.id} job={one} />
        ))}
      </ul>
    </>
  );
}

/** A job of the agent: its kind, its words (else its command), how long it has run, and Stop where it can stop. */
function JobRow({ job }: { job: Job }) {
  const Icon = icons[job.kind];
  const label = job.item.description || job.item.command || "Job";
  return (
    <li
      data-job={job.id}
      data-kind={job.kind}
      className="flex min-h-7 flex-wrap items-center gap-x-2 rounded-md px-2 hover:bg-accent has-[:focus-visible]:bg-accent"
    >
      <Icon aria-label={job.kind} className="size-3.5 shrink-0" />
      <span
        className={`min-w-0 flex-1 truncate text-foreground ${job.item.description ? "" : "font-mono"}`}
      >
        {label}
      </span>
      <Elapsed since={job.item.startedAt} />
      {job.item.canStop && job.item.stopToken ? <StopJob job={job} label={label} /> : null}
    </li>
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
