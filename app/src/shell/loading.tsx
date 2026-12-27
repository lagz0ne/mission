import { useCallback } from "react";
import { createPortal } from "react-dom";

// Vite reports a failed import first. Let stale.ts own the one automatic reload.
// A fresh error keeps the router from also reloading for each missing file.
export class PageMissing extends Error {}

type Shape = "accounts" | "rows" | "menu" | "chat" | "strategy";

// First matching path, shared by the first HTML and the page during a reload.
export const places = {
  "terminals/[^/]+": "Terminal",
  "workspaces/[^/]+/terminals": "Terminals",
  "workspaces/[^/]+/file": "File",
  "workspaces/[^/]+/files": "Files",
  workspaces: "Workspaces",
  "agents/archived": "Archived agents",
  "agents/[^/]+": "Chat",
  "hosts/[^/]+/a/[^/]+": "Chat",
  agents: "Agents",
  plugins: "Plugin",
  accounts: "Accounts",
  settings: "Settings",
  hosts: "Server",
  terminals: "Terminals",
  chats: "Chats",
  harnesses: "Harnesses",
} as const;

type Place = (typeof places)[keyof typeof places];

function UpdateNote() {
  return (
    <span role="status" data-updating data-loading-note>
      Loading the new version…
    </span>
  );
}

export function Loading({
  label,
  kind = "rows",
  pending,
  updating,
}: {
  label?: string;
  kind?: Shape;
  pending?: boolean;
  updating?: boolean;
}) {
  // A fast first read paints nothing. If the shell or the pending route already waited, keep its outlines.
  const delay = useCallback((box: HTMLDivElement | null) => {
    if (!box) return;
    const pane = box.closest("main");
    const shown =
      pane?.hasAttribute("data-waited") || document.querySelector("[data-splash]:not([hidden])");

    if (!shown) box.style.visibility = "hidden";
    const timer = shown
      ? undefined
      : window.setTimeout(() => box.style.removeProperty("visibility"), 150);
    const parent = box.parentElement;
    return () => {
      clearTimeout(timer);
      if (
        box.style.visibility ||
        !parent ||
        !matchMedia("(prefers-reduced-motion: no-preference)").matches
      ) {
        return;
      }
      queueMicrotask(() => {
        if (parent.isConnected && !parent.querySelector("[data-loading]")) {
          parent.animate([{ opacity: 0.75 }, { opacity: 1 }], {
            duration: 140,
            easing: "ease-out",
          });
        }
      });
    };
  }, []);

  const waited = useCallback((box: HTMLDivElement | null) => {
    const pane = box?.closest("main");
    if (!pane) return;
    pane.setAttribute("data-waited", "");
    return () => {
      requestAnimationFrame(() => pane.removeAttribute("data-waited"));
    };
  }, []);

  return (
    <div data-loading={kind} data-reading={!pending || undefined} ref={pending ? waited : delay}>
      {/* A page transition transforms the pane. Keep the note fixed to the viewport like the splash. */}
      {updating
        ? createPortal(<UpdateNote />, document.body)
        : label && (
            <span role="status" className="sr-only">
              {label}
            </span>
          )}
      {kind === "chat" ? (
        <div aria-hidden className="space-y-5">
          <div className="ml-auto h-10 w-3/5 max-w-64 rounded-lg bg-card/80" />
          <div className="space-y-3 py-3">
            <i className="w-11/12" />
            <i className="w-2/3" />
            <i className="mt-6 w-12 opacity-60" />
          </div>
        </div>
      ) : (
        <Rows kind={kind} />
      )}
    </div>
  );
}

function Rows({ kind }: { kind: Shape }) {
  const accounts = kind === "accounts";
  const rows = kind === "strategy" ? ["w-1/2"] : ["w-1/3", "w-1/2", "w-2/5"];
  return (
    <div aria-hidden className="divide-y overflow-hidden rounded-xl border bg-card">
      {rows.map((width) => (
        <div key={width}>
          {accounts && (
            <div className="flex h-10 items-center gap-3 px-4 pt-2">
              <i className="size-5" />
              <i className="w-16" />
            </div>
          )}
          <div data-loading-row className="flex h-14 items-center gap-3 px-4">
            <i className={accounts ? "size-5 invisible" : "size-5"} />
            <div className="flex-1 space-y-2">
              <i className={width} />
              <i className="h-1.5 w-14 opacity-60" />
            </div>
            <i className="w-12 opacity-70" />
          </div>
          {accounts && (
            <div className="flex h-[calc(3.5rem+1px)] items-center border-t pl-12">
              <i className="w-32 opacity-65" />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function LoadingMissions({
  updating,
  pending = true,
}: {
  updating?: boolean;
  pending?: boolean;
}) {
  const path = globalThis.location?.pathname ?? "";
  const brief = path.startsWith("/m/") && !path.endsWith("/reporter");
  return (
    <div
      data-brief-space={brief ? "" : undefined}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div
        aria-hidden
        className="flex h-10 items-center px-3 sm:h-11 sm:border-b sm:bg-card sm:px-6"
      >
        <div className="h-2.5 w-28 rounded-full bg-foreground/10" />
      </div>
      <div className="mx-auto mt-auto w-full max-w-[30rem] px-3 pb-11 sm:px-6 sm:pb-9 sm:pointer-coarse:pb-11 md:max-w-3xl">
        <Loading label={updating ? undefined : "Loading missions…"} kind="chat" pending={pending} />
      </div>
      <div className="h-[90px] px-2 pt-1 pb-2 sm:h-24 sm:px-6">
        <div
          data-loading-box
          className="grid h-full place-items-center rounded-lg border bg-card/75"
        >
          {updating && <UpdateNote />}
        </div>
      </div>
    </div>
  );
}

export function LoadingPlace({ name, updating }: { name: Place; updating?: boolean }) {
  if (name === "Chat") return <LoadingMissions updating={updating} />;
  if (name === "Terminal" || name === "File") {
    return (
      <div data-loading={name.toLowerCase()} className="flex min-h-0 flex-1 flex-col">
        {updating ? (
          createPortal(<UpdateNote />, document.body)
        ) : (
          <span role="status" className="sr-only">
            Loading {name.toLowerCase()}…
          </span>
        )}
        <div aria-hidden className="flex h-12 items-center border-b px-4 sm:h-11">
          <i className="w-32" />
        </div>
        {name === "Terminal" ? (
          <div aria-hidden className="min-h-0 flex-1 bg-card/60 p-3">
            <div className="h-4 w-2 bg-muted-foreground/20" />
          </div>
        ) : (
          <div aria-hidden className="max-w-3xl space-y-3 overflow-hidden p-4">
            <i className="w-1/3" />
            <i className="w-2/3" />
            <i className="ml-4 w-1/2" />
            <i className="ml-4 w-3/4" />
            <i className="w-1/4" />
          </div>
        )}
      </div>
    );
  }
  return <LoadingList name={name} updating={updating} />;
}

function LoadingList({ name, updating }: { name: Place; updating?: boolean }) {
  const big = name === "Accounts" || name === "Settings" || name === "Server";
  return (
    <div
      className={
        big
          ? "mx-auto w-full max-w-xl overflow-hidden px-4 pt-3 sm:px-6 sm:pt-6"
          : "min-h-0 overflow-hidden sm:h-full sm:w-(--menu-w,20rem) sm:border-r sm:bg-card"
      }
    >
      <h1
        className={
          big
            ? "mb-4 text-xl font-semibold tracking-tight"
            : "flex h-12 items-center border-b px-4 text-sm font-medium max-sm:sr-only md:h-11"
        }
      >
        {name}
      </h1>
      {name === "Settings" && (
        <div aria-hidden className="h-11 pt-2">
          <div className="h-3 w-16 rounded-full bg-foreground/10" />
        </div>
      )}

      <Loading
        label={`Loading ${name.toLowerCase()}…`}
        kind={big ? (name === "Accounts" ? "accounts" : "rows") : "menu"}
        pending
        updating={updating}
      />
    </div>
  );
}
