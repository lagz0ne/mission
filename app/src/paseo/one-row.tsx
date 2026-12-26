import { Link } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { ChevronRight, ExternalLink } from "lucide-react";
import type { ReactNode, Ref } from "react";

/** Accounts and Updates use the same names for Paseos on one machine. */
export const serverNames = resource({
  label: "accounts.serverNames",
  factory: () => ({
    side: (local: boolean, qualifier?: string) =>
      local ? "This server" : qualifier ? "Linked server · " + qualifier : "Linked server",
    distinct: (ids: string[]) => {
      let size = 6;
      const suffixes = () => ids.map((id) => id.slice(-size));
      const count = new Set(ids).size;
      while (new Set(suffixes()).size < count) size++;
      return suffixes();
    },
  }),
});

/** Where a row goes: an account's page, a mission's, a harness's, or More. */
export type RowLink =
  | { to: "/accounts/$login"; params: { login: string } }
  | { to: "/accounts/$project/$slug"; params: { project: string; slug: string } }
  | { to: "/harnesses/$id"; params: { id: string } }
  | { to: "/accounts/manage" }
  | { to: "/agents/$agent"; params: { agent: string } }
  | { to: "/hosts/$server/a/$agent"; params: { server: string; agent: string } };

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
  menu = false,
  children,
}: {
  link?: RowLink | undefined;
  mark?: ReactNode;
  /** it has options on a hold, a right click and Shift+F10 (one-read.tsx) */
  menu?: boolean;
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
    <Link
      {...link}
      preload={false}
      draggable={!menu}
      aria-keyshortcuts={menu ? "Shift+F10" : undefined}
      data-row
      className={tap}
    >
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
export function RowEnd({
  children,
  className = "",
  width = "w-24",
}: {
  children: ReactNode;
  className?: string;
  /** the end column's width: the list's reading is narrower on a phone, so an e-mail fits */
  width?: string;
}) {
  return (
    <span
      data-end
      className={width + " shrink-0 text-right text-muted-foreground tabular-nums " + className}
    >
      {children}
    </span>
  );
}

const chevron = "size-4 shrink-0 text-muted-foreground";

/** A row that does something here (a sign-in, a dialog): a button, the whole row its target, with a chevron. */
export function RowButton({
  mark,
  children,
  onClick,
  disabled = false,
}: {
  mark?: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      data-row
      className={tap + " disabled:opacity-50"}
      disabled={disabled}
      onClick={onClick}
    >
      {mark}
      {children}
      <ChevronRight aria-hidden="true" className={chevron} />
    </button>
  );
}

/** A row that opens a page outside Mission, in a tab of its own. */
export function RowAway({
  mark,
  children,
  href,
}: {
  mark?: ReactNode;
  children: ReactNode;
  href: string;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" data-row className={tap}>
      {mark}
      {children}
      <ExternalLink aria-hidden="true" className={chevron} />
    </a>
  );
}

/** A row that opens in place: what exists today for it, under the row, after a tap. */
export function RowOpen({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <details className="group/open">
      <summary
        data-row
        className={tap + " cursor-pointer list-none [&::-webkit-details-marker]:hidden"}
      >
        {head}
        <ChevronRight aria-hidden="true" className={chevron + " group-open/open:rotate-90"} />
      </summary>
      <div className="px-4 pb-3 text-sm">{children}</div>
    </details>
  );
}
