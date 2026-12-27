import { Link } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useResource } from "@tinkered/react";
import { ArrowLeft, ChevronRight, ExternalLink } from "lucide-react";
import { useCallback, type ReactNode, type Ref } from "react";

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

export const group = "divide-y overflow-hidden rounded-xl border bg-card";
export const title = "text-xl font-semibold tracking-tight";

export const link =
  "-my-2 -ml-2 grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground";

/** Back and the back arrow share a position only within this app session. */
const listPositions = resource({
  label: "accounts.listPositions",
  factory: () => ({ accounts: { top: 0 }, settings: { top: 0 }, more: { top: 0 } }),
});

export function Column({
  children,
  keep,
}: {
  children: ReactNode;
  keep?: "accounts" | "settings" | "more";
}) {
  const scroll = useResource(listPositions);
  // Restore only when entering the list. A new reading can render before the
  // browser reports a scroll, while the saved position is still the old one.
  const enter = useCallback(
    (box: HTMLDivElement | null) => {
      if (!box) return;
      const heading = box.querySelector("h1");
      if (heading && !heading.hasAttribute("tabindex") && !document.hidden) {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
      }
      if (!keep) return;
      const listAt = scroll[keep];

      // while it loads it is too short to reach that place: it goes on as it grows, until the human scrolls
      let short = true;
      const put = () => {
        if (!short) return;
        box.scrollTop = listAt.top;
        short = box.scrollTop < listAt.top - 1;
      };
      put();
      const grows = new ResizeObserver(put);
      for (const part of box.children) grows.observe(part);

      const gone = new AbortController();
      const heard = { passive: true, signal: gone.signal };
      for (const act of ["wheel", "touchmove", "pointerdown", "keydown"]) {
        box.addEventListener(act, () => (short = false), heard);
      }
      box.addEventListener(
        "scroll",
        () => {
          if (!short) listAt.top = box.scrollTop;
        },
        heard,
      );

      return () => {
        gone.abort();
        grows.disconnect();
      };
    },
    [keep, scroll],
  );

  // The long Accounts list must not increase the flex frame's minimum height.
  // Other pages can stand outside a flex frame and need their content height.
  const size = keep === "accounts" ? " contain-size" : "";
  return (
    <div className={"min-h-0 min-w-0 flex-1 overflow-y-auto" + size} ref={enter}>
      <div className="mx-auto w-full max-w-xl px-4 pt-3 pb-8 sm:px-6 sm:pt-6">{children}</div>
    </div>
  );
}

export function PageTitle({
  name,
  back,
  children,
}: {
  name: ReactNode;
  back?: "/settings" | "/accounts";
  children?: ReactNode;
}) {
  return (
    <header className="mb-4 flex items-center gap-1">
      {back ? (
        <Link
          to={back}
          aria-label={back === "/settings" ? "Back to settings" : "Back to accounts"}
          className={link}
        >
          <ArrowLeft className="size-5" />
        </Link>
      ) : null}
      <h1 className={title + " min-w-0 flex-1 wrap-anywhere"}>{name}</h1>
      {children}
    </header>
  );
}

export function SectionTitle({
  children,
  trailing,
}: {
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div className="mt-5 mb-3 flex items-center gap-2">
      <h2 className={title + " min-w-0 flex-1 wrap-anywhere"}>{children}</h2>
      {trailing}
    </div>
  );
}

/** Where a row goes: an account's page, a mission's, a harness's, or More. */
export type RowLink =
  | { to: "/hosts/$server"; params: { server: string }; search?: { registration: string } }
  | {
      to: "/workspaces/$space/files";
      params: { space: string };
      search: { path: string; host: string };
    }
  | { to: "/workspaces" | "/chats" | "/terminals" }
  | { to: "/settings/plugins/$plugin/$screen"; params: { plugin: string; screen: string } }
  | { to: "/accounts/$login"; params: { login: string } }
  | { to: "/accounts/$project/$slug"; params: { project: string; slug: string } }
  | { to: "/harnesses/$id"; params: { id: string } }
  | { to: "/accounts/manage" }
  | { to: "/agents/$agent"; params: { agent: string } }
  | { to: "/hosts/$server/a/$agent"; params: { server: string; agent: string } };

export const rowBox = "flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left text-sm";

export const rowTap =
  rowBox +
  " outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary";

/**
 * One row of Accounts, for an account, a mission and a part of a mission: the whole row is the target, 56 px at
 * least. A row with a link ends in a chevron; one with none keeps the chevron's room, so the ends line up.
 */
export function Row({
  link,
  mark,
  menu = false,
  description,
  label,
  children,
}: {
  link?: RowLink | undefined;
  mark?: ReactNode;
  /** it has options on a hold, a right click and Shift+F10 (one-read.tsx) */
  menu?: boolean;
  description?: string;
  label?: string;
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
      preload={link.to === "/hosts/$server" ? "intent" : false}
      aria-label={label}
      aria-describedby={description}
      draggable={!menu}
      aria-keyshortcuts={menu ? "Shift+F10" : undefined}
      data-row
      className={rowTap}
    >
      {body}
    </Link>
  ) : (
    <div data-row className={rowBox}>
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
      className={rowTap + " disabled:opacity-50"}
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
    <a href={href} target="_blank" rel="noreferrer noopener" data-row className={rowTap}>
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
        className={rowTap + " cursor-pointer list-none [&::-webkit-details-marker]:hidden"}
      >
        {head}
        <ChevronRight aria-hidden="true" className={chevron + " group-open/open:rotate-90"} />
      </summary>
      <div className="px-4 pb-3 text-sm">{children}</div>
    </details>
  );
}
