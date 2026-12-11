import { cn } from "cn";
import type { ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

import type { Mission } from "./contract";
import { Station } from "./mission-row";

// A row's road on hover: every leg by name. It loads after the start, with the tooltip's code.

/** The road's `children` (its stations), and on hover every leg of `mission` by name. */
export function RoadPeek({
  mission,
  label,
  children,
}: {
  mission: Mission;
  label: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        aria-label={label}
        className="flex h-full items-center gap-1.5 overflow-hidden"
      >
        {children}
      </TooltipTrigger>
      <TooltipContent align="start" className="max-h-96 overflow-y-auto p-2">
        <ol className="flex flex-col gap-1">
          {mission.legs.map((leg) => (
            <li key={leg.leg} className="flex items-center gap-2.5 font-mono text-xs">
              <Station leg={leg} />
              <span
                className={cn(
                  leg.state === "next" || leg.state === "cut" ? "text-muted-foreground" : "",
                )}
              >
                {leg.leg}
              </span>
            </li>
          ))}
        </ol>
      </TooltipContent>
    </Tooltip>
  );
}
