import { cn } from "cn";
import { CircleAlert } from "lucide-react";

/**
 * An agent's state, said by its name's colour and weight, not a dot (the human, 12-16: "get loose of dot ... it should
 * be implicit using color and typography"), as Linear's and Vercel's lists: at work, the foreground in semibold; waiting
 * on you, the red as text in medium (--signal-text: AA on every row ground, where --signal is not); failed, that red with a small alert mark (in dark --destructive is --signal, so colour alone would not part them); starting, as at work (as a lead starting in the missions menu); at rest, muted. A reader hears
 * the state after the name; at rest, the plain case, nothing.
 */
const states: Record<string, { tone: string; said: string } | undefined> = {
  attention: { tone: "font-medium text-signal-text", said: "waits on you" },
  running: { tone: "font-semibold text-foreground", said: "working" },
  initializing: { tone: "font-semibold text-foreground", said: "starting" },
  error: { tone: "text-signal-text", said: "failed" },
};

/** What a name says of its agent: its title and its state. */
type Named = { title: string; status: string; attention: boolean; asks?: readonly unknown[] };

/** An agent's name in a list (the chats menu, the agents screen), in its state's tone. */
export function AgentName({ agent, className }: { agent: Named; className?: string }) {
  // waiting on you comes first in its tone. A permission it waits on counts by itself: Paseo sets its attention for a
  // turn that ended or failed, not for a permission
  const waits = () => agent.attention || (!!agent.asks?.length && agent.status !== "closed");
  const stateOf = () => (waits() ? "attention" : agent.status || "idle");
  const state = stateOf();
  const known = states[state];
  return (
    <span
      data-agent-state={state}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-1",
        known?.tone ?? "text-muted-foreground",
        className,
      )}
    >
      <span className="truncate">{agent.title || "Untitled"}</span>
      {/* failed has a mark that is not colour: in dark it is the same red as an ask */}
      {state === "error" ? <CircleAlert aria-hidden className="size-3 shrink-0" /> : null}
      {/* at rest is the plain case: nothing more to hear */}
      {state === "idle" ? null : <span className="sr-only">, {known?.said ?? state}</span>}
    </span>
  );
}
