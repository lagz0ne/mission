import type { MouseEvent, ReactNode } from "react";

/** A portal needs its own capture point because it lives outside the chat block. */
export function GenuiLinks({
  children,
  className = "contents",
}: {
  children: ReactNode;
  className?: string;
}) {
  // GenUI's web File wraps a Pressable in a display:contents link. The button
  // stops bubbling, so route the click through the link's own file callback
  // before React Native Web consumes it. A direct link click passes through.
  const fileClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const link = target.closest('[role="button"]')?.parentElement;
    if (!(link instanceof HTMLAnchorElement) || link.style.display !== "contents") return;
    if (!event.currentTarget.contains(link)) return;

    event.preventDefault();
    event.stopPropagation();
    link.click();
  };

  return (
    <div className={className} onClickCapture={fileClick}>
      {children}
    </div>
  );
}
