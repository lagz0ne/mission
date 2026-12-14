import { useData, useRun } from "@tinkered/react";
import { cn } from "cn";

import { paneLimits, panes, setPane } from "@/shell/state";

/**
 * A handle on a pane's edge, wide (the human, 12-14: "a draggable handle to resize panes, keeping each pane's min
 * width"), as VS Code's sashes and react-resizable-panels' handles are: a drag moves the edge, the arrows step it by
 * 16px (with Shift 64px), a double click sets it back; the pane keeps its least width and its most. While it moves the
 * width goes straight to the page (a CSS variable on [data-panes]); when it stops the tab keeps it (setPane). The menu
 * grows to the right, the brief to the left.
 */
export function Splitter({
  pane,
  label,
  className,
}: {
  pane: "menu" | "brief";
  label: string;
  className: string;
}) {
  const widths = useData(panes);
  const set = useRun(setPane);
  const { min, max, base } = paneLimits[pane];
  const grow = pane === "menu" ? 1 : -1;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={widths[pane]}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-splitter={pane}
      className={cn(
        "group/split absolute inset-y-0 z-20 w-2 cursor-col-resize touch-none outline-none",
        className,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;

        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const handle = event.currentTarget;
        const box = handle.parentElement?.getBoundingClientRect();
        if (!box || !handle.hasPointerCapture(event.pointerId)) return;

        const next = grow > 0 ? event.clientX - box.left : box.right - event.clientX;
        const width = Math.min(max, Math.max(min, next));
        handle.closest<HTMLElement>("[data-panes]")?.style.setProperty(`--${pane}-w`, `${width}px`);
      }}
      onLostPointerCapture={(event) => {
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (box) set.run({ input: { pane, width: box.width } });
      }}
      onKeyDown={(event) => {
        const by = { ArrowLeft: -grow, ArrowRight: grow }[event.key] ?? 0;
        const now = event.currentTarget.parentElement?.getBoundingClientRect().width;
        if (!by || !now) return;

        event.preventDefault();
        set.run({ input: { pane, width: now + by * (event.shiftKey ? 64 : 16) } });
      }}
      onDoubleClick={() => set.run({ input: { pane, width: base } })}
    >
      <span className="mx-auto block h-full w-px transition-colors duration-150 group-hover/split:bg-primary/50 group-focus-visible/split:bg-primary group-active/split:bg-primary" />
    </div>
  );
}
