import type { ReactNode } from "react";

/**
 * One fact of a group (a `<dl>` laid out inline, as Vercel's and Linear's detail lines): a small muted label, its value
 * in the foreground, side by side on one line.
 */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1 text-foreground">{children}</dd>
    </div>
  );
}
