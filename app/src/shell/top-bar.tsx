import type { ReactNode } from "react";

/** The bar over a screen: its tabs on the left, its icon actions on the right, a hairline below. */
export function TopBar({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex h-11 shrink-0 items-stretch gap-4 border-b bg-card px-6 max-sm:h-10 max-sm:gap-2 max-sm:px-3">
      <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">{children}</div>
      {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
    </header>
  );
}
