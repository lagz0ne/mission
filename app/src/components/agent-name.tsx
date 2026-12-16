import { cn } from "cn";

/**
 * An agent's state, said by its name's colour and weight, not a dot (the human, 12-16: "get loose of dot ... it should
 * be implicit using color and typography"), as Linear's and Vercel's lists: at work, the foreground in medium; waiting
 * on you, the red as text in medium (--signal-text: AA on every row ground, where --signal is not); failed, that red; starting, the foreground; at rest, muted. A reader hears
 * the state after the name; at rest, the plain case, nothing.
 */
const states: Record<string, { tone: string; said: string } | undefined> = {
  attention: { tone: "font-medium text-signal-text", said: "waits on you" },
  running: { tone: "font-medium text-foreground", said: "working" },
  initializing: { tone: "text-foreground", said: "starting" },
  error: { tone: "text-signal-text", said: "failed" },
};

/** The state an agent is in, for its tone: waiting on you comes first. */
const stateOf = (agent: { status: string; attention: boolean }) =>
  agent.attention ? "attention" : agent.status === "" ? "idle" : agent.status;

/** An agent's name in a list (the chats menu, the agents screen), in its state's tone. */
export function AgentName({
  agent,
  className,
}: {
  agent: { title: string; status: string; attention: boolean };
  className?: string;
}) {
  const state = stateOf(agent);
  const known = states[state];
  return (
    <span
      data-agent-state={state}
      className={cn("min-w-0 flex-1 truncate", known?.tone ?? "text-muted-foreground", className)}
    >
      {agent.title || "Untitled"}
      {/* at rest is the plain case: nothing more to hear */}
      {state === "idle" ? null : <span className="sr-only">, {known?.said ?? state}</span>}
    </span>
  );
}
