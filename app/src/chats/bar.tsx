import { cn } from "cn";

import type { Leg } from "@/board/contract";
import { legFill } from "@/board/road";

/**
 * How far a road is: the legs done over the legs not cut, as a thin bar. `count`: the number on it, centred on a
 * see-through backing (the human, 12-16: "the progress number to be on top of the progress bar with a transparent
 * backpanel so it'll be readable all the time"), over the filled part and the empty one alike, light and dark.
 */
export function Bar({
  legs,
  count = false,
  className,
}: {
  legs: readonly Leg[];
  count?: boolean;
  className?: string;
}) {
  const total = legs.filter((leg) => leg.state !== "cut").length;
  const done = legs.filter((leg) => leg.state === "done").length;
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={done}
      aria-label={`${done} of ${total} legs done`}
      className={cn("relative flex items-center justify-center", className)}
    >
      <span data-track className="block h-1 w-full overflow-hidden rounded-full bg-muted">
        <span
          className={cn("block h-full", legFill.done)}
          style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
        />
      </span>
      {count ? (
        <span
          aria-hidden="true"
          data-count
          className="absolute rounded-sm bg-card/75 px-1.5 font-mono text-xs leading-5 text-foreground tabular-nums backdrop-blur-sm"
        >
          {done} of {total}
        </span>
      ) : null}
    </span>
  );
}
