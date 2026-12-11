import { cn } from "cn";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";

import type { Mission } from "./contract";
import { legFill, Road } from "./road";

/** One mission as a flight strip: the edge, its name, its road, the now leg's text, its last ledger time. */
export function MissionStrip({ mission }: { mission: Mission }) {
  const now = mission.legs.find((l) => l.state === "now");
  const done = mission.legs.filter((l) => l.state === "done").length;
  const live = mission.legs.filter((l) => l.state !== "cut").length;
  return (
    <Card
      size="sm"
      className="relative gap-2 rounded-md pl-2"
      data-mission={`${mission.project}/${mission.slug}`}
    >
      {/* the 4px left edge, in the colour of the current state */}
      <span
        className={cn("absolute inset-y-0 left-0 w-1", legFill[mission.state])}
        aria-hidden="true"
      />
      <div className="flex items-baseline justify-between gap-3 px-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="truncate text-lg leading-tight font-semibold">{mission.slug}</h3>
          <span className="font-mono text-xs text-muted-foreground">{mission.project}</span>
        </div>
        <Badge
          variant={mission.state === "ask" ? "destructive" : "outline"}
          className={cn(mission.state === "ask" && "text-signal")}
        >
          {mission.state}
        </Badge>
      </div>
      <div className="flex items-center gap-3 px-3">
        <Road legs={mission.legs} />
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {done}/{live}
        </span>
      </div>
      <p className="line-clamp-2 px-3 text-sm text-muted-foreground">
        {now ? (
          <>
            <span className="font-mono text-xs text-leg-now">{now.leg}</span> {now.text}
          </>
        ) : (
          "No leg is now"
        )}
      </p>
      <p className="px-3 font-mono text-xs text-muted-foreground">
        last {mission.last === "" ? "-" : mission.last.replace("T", " ").replace(/:\d\dZ$/, "Z")}
      </p>
    </Card>
  );
}
