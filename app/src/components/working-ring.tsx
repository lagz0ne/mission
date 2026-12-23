import { cn } from "cn";

/**
 * An agent at work: a faint ring, and an arc that turns round it, in the faded primary (the human, 12-13: "the working
 * animation is ugly, use the best animated svg you can find and make it beautiful, that one should use the faded
 * primary color"). Drawn in the manner of svg-spinners' "90-ring-with-bg" (MIT, Utkarsh Verma), the cleanest of the
 * common loaders: the whole mark turns by its transform alone (style.css .working-ring), so the compositor draws it and
 * the page does no layout or paint; a phone set to reduce motion keeps it still.
 */
export function WorkingRing({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn("working-ring size-3.5 shrink-0 text-primary/60", className)}
    >
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="3" opacity="0.3" />
      <path d="M12 3a9 9 0 0 1 9 9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
