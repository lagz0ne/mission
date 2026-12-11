import type { LegState } from "./contract";

/** The colour of each state, from the theme's leg tokens. */
export const legFill: Record<LegState, string> = {
  done: "bg-leg-done",
  now: "bg-leg-now",
  next: "bg-leg-next",
  ask: "bg-leg-ask",
  cut: "bg-leg-cut",
};
