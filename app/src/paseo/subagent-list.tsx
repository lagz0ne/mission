import { useData, useRun } from "@tinkered/react";

import { openSubagent, subagentList, type Subagent } from "./subagents";

// Over the composer: this lead's sub-agents in a few short rows, each a link to its card in the chat (design C, the
// human's pick on 12-14). Running ones first, with how long they have run; then the latest done ones.

const dots: Record<Subagent["status"], string> = {
  running: "bg-leg-now",
  completed: "bg-muted-foreground/40",
  failed: "bg-destructive",
  canceled: "bg-muted-foreground/40",
};

const words: Record<Subagent["status"], string> = {
  running: "",
  completed: "done",
  failed: "failed",
  canceled: "canceled",
};

/** How long a running sub-agent has run, written straight to the text once a second: no render. */
function Elapsed({ since }: { since: string }) {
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

/**
 * The list of the lead's sub-agents over the composer; none, no list. A tap scrolls the chat to the sub-agent's card and
 * lights it a moment; a card the chat has not loaded (or none, for a sub-agent's own one): the side panel opens.
 */
export function SubagentList({ agent }: { agent: string }) {
  const { shown, more } = useData(subagentList({ agent }));
  const open = useRun(openSubagent);
  if (!shown.length) return null;

  return (
    <div
      data-subagents
      className="mx-auto w-full max-w-[30rem] shrink-0 px-6 pt-1 max-sm:px-2 md:max-w-3xl"
    >
      {/* capped: a phone keeps its chat; more rows scroll */}
      <ul
        aria-label="Sub-agents"
        className="flex max-h-[min(7.5rem,20dvh)] flex-col overflow-y-auto px-3"
      >
        {shown.map((one) => (
          <li key={one.id}>
            <button
              type="button"
              data-entry={one.id}
              className="flex h-6 w-full cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
              onClick={(event) => {
                const card = one.callId
                  ? event.currentTarget
                      .closest("[data-subagents]")
                      ?.parentElement?.querySelector(
                        `[data-scroller] [data-subagent="${CSS.escape(one.callId)}"]`,
                      )
                  : null;
                if (!(card instanceof HTMLElement)) {
                  open.run({ input: { agent, id: one.id } });
                  return;
                }

                const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
                card.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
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
              <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${dots[one.status]}`} />
              <span className="min-w-0 flex-1 truncate text-foreground">
                {one.title || one.description || "Sub-agent"}
              </span>
              {one.status === "running" ? (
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
      {more ? <p className="px-3 text-xs text-muted-foreground">+{more} more</p> : null}
    </div>
  );
}