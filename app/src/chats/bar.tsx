import { cn } from "cn";

import type { Leg } from "@/board/contract";
import { legFill } from "@/board/road";

/** How far a road is: the legs done over the legs not cut, as a thin bar. */
export function Bar({ legs, className }: { legs: readonly Leg[]; className?: string }) {
  const total = legs.filter((leg) => leg.state !== "cut").length;
  const done = legs.filter((leg) => leg.state === "done").length;
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-label={`${done} of ${total} legs done`}
      className={cn("block h-1 overflow-hidden rounded-full bg-muted", className)}
    >
      <span
        className={cn("block h-full", legFill.done)}
        style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
      />
    </span>
  );
}
