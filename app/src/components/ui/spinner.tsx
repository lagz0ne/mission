import { cn } from "cn";

/** Tail Chase in one SVG. The resting angles keep the dots apart with reduced motion. */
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
      <g>
        {[0, 1, 2, 3, 4, 5].map((step) => (
          <circle
            key={step}
            cx="12"
            cy="2.5"
            r="2"
            style={{ transform: `rotate(${step * 60}deg)`, animationDelay: `-${step * 125}ms` }}
          />
        ))}
      </g>
    </svg>
  );
}

export { Spinner };
