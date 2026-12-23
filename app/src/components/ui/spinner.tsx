import { cn } from "cn";

/** Two bars press one dot per beat. Without motion the press stays open. */
function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  const hidden = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return (
    <svg
      data-slot="spinner"
      viewBox="0 0 24 24"
      fill="currentColor"
      role={hidden ? undefined : "status"}
      aria-label={hidden ? undefined : "Loading"}
      className={cn("size-4 shrink-0", className)}
      {...props}
    >
      <rect x="0" y="4" width="12" height="4" rx="2" />
      <rect x="0" y="16" width="12" height="4" rx="2" />
      <g>
        <circle cx="7" cy="12" r="2" />
        <circle cx="14" cy="12" r="2" />
        <circle cx="21" cy="12" r="2" />
      </g>
    </svg>
  );
}

export { Spinner };
