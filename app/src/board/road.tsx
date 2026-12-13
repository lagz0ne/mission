import { cn } from "cn";
import type { ReactNode } from "react";

import type { LegState } from "./contract";

/** The colour of each state, from the theme's leg tokens. */
export const legFill: Record<LegState, string> = {
  done: "bg-leg-done",
  now: "bg-leg-now",
  next: "bg-leg-next",
  ask: "bg-leg-ask",
  cut: "bg-leg-cut",
};

/** What each state shows in its ring, on a 16 grid: a tick, a dot, nothing, a question, a dash. */
const glyphs: Record<LegState, ReactNode> = {
  done: <path d="M4.6 8.4 7 10.8l4.4-5.2" />,
  now: <circle cx="8" cy="8" r="2.4" className="fill-current stroke-0" />,
  next: null,
  ask: (
    <>
      <path d="M5.2 5.7a2.8 2.8 0 1 1 3.9 2.6c-.7.3-1.1.8-1.1 1.5v.3" />
      <circle cx="8" cy="12.9" r=".4" />
    </>
  ),
  cut: <path d="M5 8h6" />,
};

/**
 * A leg's state as an outline icon (style.css, .leg-icon): a hairline ring and a glyph, so each reads at a glance.
 * `bare` leaves the glyph out, for the road's stations.
 */
export function LegIcon({
  state,
  bare,
  className,
}: {
  state: LegState;
  bare?: boolean;
  className?: string;
}) {
  return (
    <span aria-hidden="true" data-leg-icon={state} className={cn("leg-icon", className)}>
      {bare ? null : <svg viewBox="0 0 16 16">{glyphs[state]}</svg>}
    </span>
  );
}
