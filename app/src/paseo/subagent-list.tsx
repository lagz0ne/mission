import { useData, useRun } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { Elapsed } from "./elapsed";
import { openSubagent, subagentList, type Subagent } from "./subagents";

// A facet of the working line over the composer (working.tsx): this lead's sub-agents in words ("2 sub-agents running ·
// 1 done"); a tap opens a few short rows over the chat, each a link to its card (design C, the human's pick on 12-14;
// 12-14 again: "Subagent should not showing too much space, only show when expand"; and "The subagents areas is always
// under the working bar"). Running ones first, with how long they have run; then the latest done ones.

const dots: Record<Subagent["status"], string> = {
  running: "bg-leg-now",
  completed: "bg-muted-foreground/40",
  failed: "bg-destructive",
  canceled: "bg-muted-foreground/40",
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
  if (!shown.length) return null;

  return (
    // shut until the human opens it; the browser keeps it open or shut as rows change
    <details
      data-subagents
      // an open list shuts when a press lands outside it, as a popover does
      ref={(node) => {
        if (!node) return;
        const press = (event: PointerEvent) => {
          if (node.open && event.target instanceof Node && !node.contains(event.target)) {
            node.open = false;
          }
        };
        document.addEventListener("pointerdown", press);
        return () => document.removeEventListener("pointerdown", press);
      }}
      className="group/subagents min-w-0"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;

        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}
    >
      {/* after the turn's facets its chevron parts them; a narrow line cuts its words short, never wraps */}
      {/* h-6 is the working line's height: the chat column's pb-6 (chat-screen.tsx) and the ask bar's pb-6
          (chats/mission-chat.tsx AskBar) keep room for it */}
      <summary className="flex h-6 cursor-pointer list-none items-center gap-1.5 rounded-sm whitespace-nowrap hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden min-w-0">
        <ChevronRight
          data-chevron
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open/subagents:rotate-90 motion-reduce:transition-none"
        />
        <span className="truncate">
          {[
            running ? `${running} sub-agent${running === 1 ? "" : "s"} running` : "",
            done
              ? running
                ? `${done} done`
                : `${done} sub-agent${done === 1 ? "" : "s"} done`
              : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </summary>
      {/* over the chat from the line, so it moves nothing; capped: a phone keeps its chat; more rows scroll */}
      <div className="absolute bottom-full left-0 mb-1.5 w-72 max-w-[calc(100vw-1rem)] rounded-xl border bg-card p-1 shadow-sm transition-[opacity,translate] duration-150 ease-out starting:translate-y-1 starting:opacity-0 motion-reduce:transition-none">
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
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-muted hover:text-foreground"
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
        {more ? <p className="px-2 py-1">+{more} more</p> : null}
      </div>
    </details>
  );
}
