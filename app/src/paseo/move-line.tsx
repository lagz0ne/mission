import type { ReactNode } from "react";

export const icon = "size-5 shrink-0 text-muted-foreground";

export const group = "divide-y overflow-hidden rounded-xl border bg-card";

export const heading = "mt-5 mb-2 text-sm font-medium text-muted-foreground";

export function Line({
  mark,
  name,
  detail,
  value,
  tone,
  choose,
  only,
}: {
  mark: ReactNode;
  name: string;
  detail?: string;
  value?: string;
  tone?: string;
  choose?: () => void;
  only?: boolean;
}) {
  const style = "flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm";
  const content = (
    <>
      <span className="size-5 shrink-0" aria-hidden>
        {mark}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium">
          {name}
          {only && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">only here</span>
          )}
        </span>
        {detail && <span className="wrap-anywhere text-xs text-muted-foreground">{detail}</span>}
      </span>
      {value && (
        <span className={"shrink-0 text-right tabular-nums " + (tone ?? "text-muted-foreground")}>
          {value}
        </span>
      )}
    </>
  );
  return choose ? (
    <button
      type="button"
      className={style + " cursor-pointer hover:bg-muted/60 focus-visible:inset-ring-1"}
      onClick={choose}
    >
      {content}
    </button>
  ) : (
    <div className={style}>{content}</div>
  );
}
