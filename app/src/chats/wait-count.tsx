import { cn } from "cn";

import { numberBox } from "@/components/number-box";

/** How many wait on the human in a list, in the red, as an agent's name that waits (AgentName); none: nothing. */
export function WaitCount({ n }: { n: number }) {
  return n === 0 ? null : (
    <span
      data-wait-count
      className="inline-flex shrink-0 items-center gap-1 font-sans text-xs font-normal text-signal-text"
    >
      <span className={cn(numberBox, "h-3.5 min-w-3.5 px-[3px] text-[10px]")}>{n}</span>
      waiting
    </span>
  );
}
