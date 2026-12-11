import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";

import type { Leg, LegState } from "./contract";

/** The colour of each state, from the theme's leg tokens. */
export const legFill: Record<LegState, string> = {
  done: "bg-leg-done",
  now: "bg-leg-now",
  next: "bg-leg-next",
  ask: "bg-leg-ask",
  cut: "bg-leg-cut",
};

/** The road as a row of stations: one dot per leg, coloured by its state; the now leg is ringed. */
export function Road({ legs }: { legs: readonly Leg[] }) {
  if (legs.length === 0) return <p className="text-xs text-muted-foreground">No road yet</p>;
  return (
    <ol className="flex min-w-0 flex-wrap items-center gap-y-2" aria-label="Road">
      {legs.map((leg, i) => (
        <li key={leg.leg} className="flex items-center">
          {i > 0 ? <span className="h-px w-3 bg-border" aria-hidden="true" /> : null}
          <Tooltip>
            <TooltipTrigger
              render={<span />}
              aria-label={`${leg.leg}: ${leg.state}`}
              data-state={leg.state}
              className={cn(
                "block size-2.5 rounded-full",
                legFill[leg.state],
                leg.state === "cut" && "opacity-50",
                leg.state === "now" && "ring-2 ring-leg-now ring-offset-2 ring-offset-card",
              )}
            />
            <TooltipContent>
              <span className="font-mono">{leg.leg}</span> · {leg.state}
            </TooltipContent>
          </Tooltip>
        </li>
      ))}
    </ol>
  );
}
