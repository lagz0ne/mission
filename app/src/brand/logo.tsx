import { cn } from "cn";

/**
 * The Mission logo: the mark (app/brand/mark.svg, the road drawn as an M and the red dot where it
 * comes back to the human) and the word. The ink is currentColor; the dot is the theme's --signal.
 */
export function Logo({ className, word = true }: { className?: string; word?: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-2 text-foreground", className)}>
      <svg viewBox="0 0 32 32" className="size-6 shrink-0" aria-hidden="true">
        <polyline
          points="6.5,25.5 6.5,7.5 16,18.5 25.5,7.5 25.5,17.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="4.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="25.5" cy="25" r="3.3" fill="var(--signal)" />
      </svg>
      {word ? <span className="font-display text-[1.45rem] leading-none font-semibold tracking-[-0.015em]">mission</span> : null}
    </span>
  );
}
