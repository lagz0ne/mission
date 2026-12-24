import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactNode, Ref } from "react";

/** Where a row goes: an account's page, a mission's, a harness's, or More. */
export type RowLink =
  | { to: "/accounts/$login"; params: { login: string } }
  | { to: "/accounts/$project/$slug"; params: { project: string; slug: string } }
  | { to: "/harnesses/$id"; params: { id: string } }
  | { to: "/accounts/manage" };

const box = "flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left text-sm";
const tap =
  box +
  " outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary";

/**
 * One row of Accounts, for an account, a mission and a part of a mission: the whole row is the target, 56 px at
 * least. A row with a link ends in a chevron; one with none keeps the chevron's room, so the ends line up.
 */
export function Row({
  link,
  mark,
  children,
}: {
  link?: RowLink | undefined;
  mark?: ReactNode;
  children: ReactNode;
}) {
  const body = (
    <>
      {mark}
      {children}
      {link ? (
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      ) : (
        <span aria-hidden="true" className="w-4 shrink-0" />
      )}
    </>
  );
  return link ? (
    <Link {...link} preload={false} data-row className={tap}>
      {body}
    </Link>
  ) : (
    <div data-row className={box}>
      {body}
    </div>
  );
}

/** A row's name, with its muted second line. */
export function RowText({
  name,
  detail,
  detailRef,
}: {
  name: ReactNode;
  detail?: ReactNode;
  detailRef?: Ref<HTMLSpanElement>;
}) {
  return (
    <span className="min-w-0 flex-1 wrap-anywhere">
      {name}
      {(detail !== undefined || detailRef) && (
        <span ref={detailRef} className="block text-xs text-muted-foreground">
          {detail}
        </span>
      )}
    </span>
  );
}

/** A row's end: one column, right aligned, the same width in every row. */
export function RowEnd({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <span
      data-end
      className={"w-24 shrink-0 text-right text-muted-foreground tabular-nums " + className}
    >
      {children}
    </span>
  );
}
