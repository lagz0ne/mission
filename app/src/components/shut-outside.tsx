import type { ComponentProps } from "react";

// A popup made of a details element shuts on a tap or a click outside it, at every width (b-model-touch: the human,
// 12-23, "the modal doesn't go away when things go touched outside"). The tap only shuts it: it presses nothing under
// it. A scroll that starts outside does not shut it (a click comes only from a tap or a press, not a drag).

/**
 * A details that shuts on a click outside it while it is open; the click goes no further. `under`: a selector for a
 * popup over this one (a dialog it opened); while one is on the page, a click outside is that popup's, not this one's.
 */
export function ShutDetails({
  under = "",
  onToggle,
  ...props
}: ComponentProps<"details"> & { under?: string }) {
  return (
    <details
      {...props}
      onToggle={(event) => {
        onToggle?.(event);
        const details = event.currentTarget;
        if (!details.open) return;

        // its own listener ends when it shuts or leaves the page (its toggle event comes later than a quick next tap)
        const press = (click: MouseEvent) => {
          if (!details.open || !details.isConnected) {
            document.removeEventListener("click", press, true);
            return;
          }

          const target = click.target;
          if (!(target instanceof Node) || details.contains(target)) return;
          if (under !== "" && document.querySelector(under)) return;

          details.open = false;
          document.removeEventListener("click", press, true);
          click.preventDefault();
          click.stopPropagation();
        };
        document.addEventListener("click", press, true);
      }}
    />
  );
}
