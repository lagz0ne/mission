import type { ComponentProps } from "react";

/**
 * A long run's mark (the human, 12-16: "a better icon than the current, be creative"): an orbit, a ring that goes on
 * round after round, its open end led by a bead, as a body that keeps going. Drawn on lucide's grid (24, stroke 2,
 * round caps, currentColor), so it sits with the other icons. Its words are the caller's: an aria-label and a tip
 * ("Long run") where it stands alone, aria-hidden beside its words.
 */
export function LongRun(props: ComponentProps<"svg">) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon="long-run"
      {...props}
    >
      <path d="M20 12a8 8 0 1 1-3-6.24" />
      <circle cx="19.5" cy="8.5" r="1.5" fill="currentColor" />
    </svg>
  );
}
