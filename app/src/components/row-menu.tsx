import { ContextMenu } from "@base-ui/react/context-menu";
import { useRef, type ReactNode } from "react";

export const item =
  "flex min-h-11 cursor-default items-center rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-disabled:text-muted-foreground/70";

/**
 * A row's options on a hold, a right click or Shift+F10 (the human, 12-24: "better to hold and also right click to show
 * options"), as a project's name in the missions menu has them (chats/menu-groups.tsx).
 */
export function RowMenu({
  name,
  opened,
  items,
  children,
}: {
  name: string;
  /** what the options need is read as they show */
  opened?: () => void;
  items: ReactNode;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <ContextMenu.Root
      onOpenChange={(shown) => {
        // the finger that held must not open the row as it lifts
        box.current?.toggleAttribute("data-held", shown);
        if (shown) opened?.();
      }}
    >
      <ContextMenu.Trigger
        render={<div ref={box} />}
        className="data-popup-open:bg-muted/60 pointer-coarse:select-none"
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const at = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: at.left + 16,
              clientY: at.bottom,
            }),
          );
        }}
        onClickCapture={(event) => {
          if (!event.currentTarget.hasAttribute("data-held")) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        {/* the room at the foot is for MenuWait: 56 px and its gap */}
        <ContextMenu.Positioner
          className="z-50 outline-none"
          collisionPadding={{ top: 5, left: 5, right: 5, bottom: 65 }}
        >
          <ContextMenu.Popup
            aria-label={name}
            className="min-w-40 rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 outline-none"
          >
            {items}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** One option of a row's menu. */
export function MenuItem({
  children,
  onClick,
  danger = false,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <ContextMenu.Item
      disabled={disabled}
      className={item + (danger ? " text-destructive" : "")}
      onClick={onClick}
    >
      {children}
    </ContextMenu.Item>
  );
}
