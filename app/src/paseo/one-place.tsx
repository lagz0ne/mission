import { ContextMenu } from "@base-ui/react/context-menu";
import { useRun } from "@tinkered/react";
import { CircleDot, Ellipsis, Folder } from "lucide-react";
import { useId, useRef, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";

import { Add, SignInStep } from "./one-add";
import { project, work, type Account, type Snapshot } from "./one-fixtures";
import { plan, strategy, type Panel, type Pick } from "./one-missions";
import { Move } from "./one-move";
import { Service } from "./one-service";
import { Strategy } from "./one-strategy";

const row =
  "flex w-full min-h-12 cursor-pointer items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2";

const small = "text-xs text-muted-foreground";

const item =
  "flex min-h-11 cursor-default items-center rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent";

type Menu = { panel?: Panel; pick: Pick };

type HeldProps = {
  title: string;
  className: string;
  children: ReactNode;
  menu: ReactNode;
  activate?: () => void;
  toggle?: RefObject<HTMLButtonElement | null>;
  controls?: string;
  expanded?: boolean;
  description?: string;
};

function Held({
  title,
  className,
  children,
  menu,
  activate,
  toggle,
  controls,
  expanded,
  description,
}: HeldProps) {
  const own = useRef<HTMLButtonElement>(null);
  const button = toggle ?? own;

  // ProjectName in menu-groups.tsx uses Base UI for touch, scroll cancellation and
  // right-click. Block the following click until a fresh press or key activation.
  const arm = () => button.current?.removeAttribute("data-block-click");
  const options = () => {
    const node = button.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    node.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 16,
        clientY: box.bottom,
      }),
    );
  };

  return (
    <ContextMenu.Root
      onOpenChange={(shown) => {
        if (shown) button.current?.setAttribute("data-block-click", "");
      }}
    >
      <ContextMenu.Trigger render={<div />}>
        <button
          type="button"
          ref={button}
          aria-label={title}
          aria-describedby={description}
          aria-haspopup="menu"
          aria-expanded={expanded}
          aria-controls={controls}
          aria-keyshortcuts="Shift+F10"
          className={row + " select-none [-webkit-touch-callout:none] " + className}
          onPointerDown={arm}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              if (event.repeat) event.preventDefault();
              else arm();
            }
            if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
            event.preventDefault();
            options();
          }}
          onClickCapture={(event) => {
            if (!event.currentTarget.hasAttribute("data-block-click")) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={activate ?? options}
        >
          {children}
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup
            aria-label={title}
            className="min-w-44 rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 outline-none"
          >
            {menu}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function Project({ pick }: { pick: Pick }) {
  return (
    <>
      <h2 className="mt-5 mb-3 text-xl font-semibold tracking-tight">Projects</h2>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {[project, ...work.map((one) => one.name)].map((name, index) => (
          <Held
            key={name}
            title={"Actions for " + name}
            className={index === 0 ? "font-medium text-base" : ""}
            menu={
              <ContextMenu.Item className={item} onClick={() => pick("Inspect", undefined, name)}>
                Move
              </ContextMenu.Item>
            }
          >
            {index === 0 ? (
              <Folder className="size-5" />
            ) : (
              <CircleDot className="size-5 text-muted-foreground" />
            )}
            <span className="flex-1">{name}</span>
            <Ellipsis aria-hidden className="size-5 text-muted-foreground" />
          </Held>
        ))}
      </div>
    </>
  );
}

function Waiting({ account }: { account: Account }) {
  if (account.left !== 0 || account.issue) return null;
  const names = work
    .filter((one) => one.lead === account.key || one.doer === account.key)
    .map((one) => one.name);
  if (!names.length) return null;
  return <span className="block text-signal-text">Waits on you · {names.join(", ")}</span>;
}

function AccountButton({
  ask,
  account,
  single,
  panel,
  pick,
}: Menu & { account: Account; single: boolean; ask: boolean }) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const { name, vendor, issue, left, service, age = 0, missions } = account;
  const state = () => (panel?.key === account.key ? panel.step : "closed");
  const step = state();

  const checking = step === "checking";
  const done = step === "done";
  const open = !["checking", "done", "closed"].includes(step);

  const color = () =>
    issue || left === 0 ? "text-signal-text" : left != null && left < 25 ? "text-working" : "";
  const tone = color();
  const amount = () => service ?? (left == null ? "Not known" : Math.round(left) + "% left");
  const text = amount();
  const ago = () =>
    age < 1
      ? "just now"
      : age < 60
        ? age + " min ago"
        : age < 2880
          ? Math.round(age / 60) + " h ago"
          : Math.round(age / 1440) + " d ago";
  const description = () => vendor + ", " + name + ", " + text + (issue ? ", " + issue : "");
  const title = description();

  const back = (action: "Undo" | "Cancel") => {
    toggle.current?.focus({ preventScroll: true });
    pick(action, account);
  };

  const identity = () => (
    <>
      <span className={"flex min-w-0 flex-1 flex-col gap-0.5 " + (single ? "" : "pl-8")}>
        {single && <Service name={vendor} />}
        <span
          title={name}
          className={
            "truncate " + (single ? "pl-8 text-xs " + (tone || "text-muted-foreground") : "text-sm")
          }
        >
          {name}
        </span>
        <span id={id + "-age"} className={small + (single ? " pl-8" : "")}>
          {ago()}
          {ask && <Waiting account={account} />}
        </span>
        {account.notice && <span className={small}>{account.notice}</span>}
      </span>
    </>
  );
  const content = () => (
    <>
      {identity()}
      <span className="shrink-0 text-right tabular-nums" aria-live="polite">
        {checking ? (
          <span
            ref={(node) => {
              if (!node) return;
              const timer = setTimeout(() => pick("Checked", account), 1500);
              return () => clearTimeout(timer);
            }}
          >
            Checking
          </span>
        ) : (
          <>
            <span className={(age > 60 ? "opacity-60 " : "") + (tone || "text-muted-foreground")}>
              {text}
            </span>
            {issue && <span className="block text-xs">{issue}</span>}
          </>
        )}
      </span>
    </>
  );
  const pending = panel?.pending.has(account.key);
  const menu = () => {
    const move = "Move " + missions + (missions === 1 ? " mission" : " missions");
    return (
      <>
        {pending ? (
          <ContextMenu.Item className={item} onClick={() => back("Undo")}>
            Undo
          </ContextMenu.Item>
        ) : (
          <>
            <ContextMenu.Item className={item} onClick={() => pick("Check", account)}>
              Check now
            </ContextMenu.Item>
            {missions > 0 && (
              <ContextMenu.Item className={item} onClick={() => pick("Move", account)}>
                {move}
              </ContextMenu.Item>
            )}
            {issue && (
              <ContextMenu.Item className={item} onClick={() => pick("Service", account)}>
                Sign in again
              </ContextMenu.Item>
            )}
            <ContextMenu.Separator className="-mx-1 my-1 h-px bg-border" />
            <ContextMenu.Item
              className={item + " text-destructive"}
              onClick={() => pick("Remove", account)}
            >
              Remove
            </ContextMenu.Item>
          </>
        )}
      </>
    );
  };

  const notice = () => (
    <>
      {done && panel && (
        <span
          role="status"
          className={small + " block pl-12 pb-2"}
          ref={(node) => {
            if (!node) return;
            toggle.current?.focus({ preventScroll: true });
            toggle.current?.scrollIntoView({ block: "nearest" });
            toggle.current?.animate(
              [{ background: "var(--accent)" }, { background: "transparent" }],
              3000,
            );

            const hide = setTimeout(() => {
              node.hidden = true;
            }, 4000);
            return () => clearTimeout(hide);
          }}
        >
          {panel.message ?? "Added"}
        </span>
      )}
    </>
  );

  const activate = () => {
    if (open) return () => pick("Close", account);
    if (missions || pending) return () => pick("Move", account);
    return undefined;
  };

  return (
    <>
      <Held
        title={title}
        description={id + "-age"}
        className={tone}
        toggle={toggle}
        expanded={open}
        controls={id}
        activate={activate()}
        menu={menu()}
      >
        {content()}
      </Held>
      {notice()}
      <div hidden={!open} id={id}>
        {open && panel && <Actions source={account} panel={panel} pick={pick} back={back} />}
      </div>
    </>
  );
}

const controls = "flex flex-wrap items-center gap-2 px-4 pb-4 sm:pl-12";

function Actions({
  source,
  panel,
  pick,
  back,
}: {
  source: Account;
  panel: Panel;
  pick: Pick;
  back: (action: "Undo" | "Cancel") => void;
}) {
  const account = source.vendor + ", " + source.name;
  const count = source.missions + (source.missions === 1 ? " mission" : " missions");

  const cancel = (
    <Button
      ref={(node) => {
        if (panel.step === "confirm") node?.focus();
      }}
      aria-label={"Cancel for " + account}
      onClick={() => back("Cancel")}
    >
      Cancel
    </Button>
  );
  if (panel.step === "service" || panel.step === "token" || panel.step === "waiting") {
    return <SignInStep panel={panel} pick={pick} source={source} />;
  }

  const pending = () => {
    const change = panel.pending.get(source.key);
    const status = source.missions ? "Moving " + count : "Removing";
    return (
      <div className={controls + " justify-between text-sm"}>
        <span role="status">
          {status}
          <span className="sr-only"> · {account}</span>
        </span>
        <Button
          ref={(node) => {
            node?.focus();
          }}
          aria-label={
            "Undo " + (change?.action === "Remove" ? "removal of " : "move from ") + account
          }
          onClick={() => back("Undo")}
        >
          Undo
        </Button>
      </div>
    );
  };
  if (panel.step === "pending") return pending();
  if (panel.step === "confirm") {
    return (
      <div className={controls}>
        {cancel}
        <Button
          variant="danger"
          aria-label={"Remove " + account + " everywhere"}
          onClick={() => pick("Confirm", source)}
        >
          Remove
        </Button>
      </div>
    );
  }

  return (
    <div className={controls}>
      <span>{panel.title}</span>
      {cancel}
    </div>
  );
}

export function OnePlace({ snapshot, selector }: { snapshot: Snapshot; selector?: ReactNode }) {
  const preferences = useRun(strategy);
  const preview = useRun(plan);
  const panel = preview.data;
  const updated = new Map(snapshot.accounts.map((one) => [one.key, one]));
  for (const one of panel?.added ?? []) updated.set(one.key, one);

  const grouped = Map.groupBy([...updated.values()], (a) => a.vendor);
  const groups = [...grouped].sort(
    ([, a], [, b]) => Number(Boolean(a[0]?.service)) - Number(Boolean(b[0]?.service)),
  );
  const ordered = groups.map(([vendor, items]) => ({
    vendor,
    items: items.sort((a, b) => (b.left ?? -1) - (a.left ?? -1)),
  }));
  const accounts = ordered.flatMap((g) => g.items);

  const pick: Pick = (action, source, target) =>
    preview.run({
      input: { accounts, action, source, target, pending: panel?.pending, added: panel?.added },
    });
  const moving = panel?.step === "inspect" || panel?.step === "choose";
  const screen = () => {
    if (moving) return <Move panel={panel} accounts={accounts} pick={pick} />;
    return (
      <>
        <h1 className="mt-3 mb-4 text-xl font-semibold tracking-tight">Accounts</h1>
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {ordered.map(({ vendor, items }) => (
            <div key={vendor}>
              {items.length > 1 && (
                <h2 className="px-4 pt-4">
                  <Service name={vendor} />
                </h2>
              )}
              {items.map((account) => (
                <AccountButton
                  key={account.key}
                  account={account}
                  ask={preferences.data?.fallback === "ask" && !panel?.pending.has(account.key)}
                  single={items.length === 1}
                  panel={panel}
                  pick={pick}
                />
              ))}
            </div>
          ))}
          <Add tools={snapshot.tools} panel={panel} pick={pick} />
        </div>
        <Strategy
          row={row}
          value={
            preferences.data ?? {
              fallback: "same-family-first",
              running: "interrupt",
              recover: "stay",
            }
          }
          change={(input) => preferences.run({ input })}
        />
        <Project pick={pick} />
      </>
    );
  };
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 pb-8 sm:px-6 sm:pt-6">
        <div className={"flex min-h-12 flex-wrap items-center justify-between gap-x-2 " + small}>
          Sample. Nothing changes.
          {!moving && selector}
        </div>
        {screen()}
      </div>
    </div>
  );
}
