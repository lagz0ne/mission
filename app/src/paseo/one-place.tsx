import { useRun } from "@tinkered/react";
import { KeyRound, Plus } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

import type { Account, Snapshot } from "./one-fixtures";
import { plan, type Panel, type Pick } from "./one-missions";

const row =
  "flex w-full min-h-12 cursor-pointer items-center gap-3 px-4 text-left text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2";
const small = "text-xs text-muted-foreground";

function Vendor({ name }: { name: string }) {
  const marks: Record<string, ReactNode> = {
    Claude: (
      <path
        fill="#de8967"
        d="M10 1h2l1 7 4-7 2 1-4 8 8-4 1 2-8 4 7 1v2l-8-1 6 6-2 1-6-6 1 8h-2l-1-8-4 8-2-1 4-8-8 4-1-2 8-4-7-1V9l8 1-6-6 2-1 6 6Z"
      />
    ),
    Codex: (
      <g
        stroke="currentColor"
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M6 20a5.5 5.5 0 0 1-2-10.6A8.2 8.2 0 0 1 20 10a5.4 5.4 0 0 1-2 10Z" />
        <path d="m8 10 3 3-3 3m5 0h3" />
      </g>
    ),
    GitHub: (
      <path
        fill="currentColor"
        d="M12 .7a11.5 11.5 0 0 0-3.6 22.4v-2.8c-3.4.8-4.1-1.5-4.1-1.5-.6-1.4-1.4-1.7-1.4-1.7-1-.7.1-.7.1-.7 1.2.1 1.9 1.2 1.9 1.2 1 1.8 2.7 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.9-.3-5.7-1.4-5.7-6a4.7 4.7 0 0 1 1.3-3.3c-.1-.4-.6-1.7.1-3.4 0 0 1.1-.4 3.6 1.3a13 13 0 0 1 7 0c2.5-1.7 3.6-1.3 3.6-1.3.7 1.7.2 3 .1 3.4a4.7 4.7 0 0 1 1.3 3.3c0 4.6-2.8 5.7-5.7 6 .5.4.9 1.2.9 2.4v3.7A11.5 11.5 0 0 0 12 .7Z"
      />
    ),
    Cloudflare: (
      <>
        <path
          fill="#f48120"
          d="M.3 17a3 3 0 0 1 2-3.5A4 4 0 0 1 7 9.4a6.3 6.3 0 0 1 12.1 1.4l-1.5 4-11 .6 10 .4-1 1.2Z"
        />
        <path fill="#faac54" d="M16.6 17l1.6-1.3 3.5-.3-3.3-.3 1.3-4A5.2 5.2 0 0 1 24 17Z" />
      </>
    ),
  };
  return (
    <span className="size-5 shrink-0" aria-hidden="true">
      {marks[name] ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {marks[name]}
        </svg>
      ) : (
        <KeyRound className="size-5" />
      )}
    </span>
  );
}

function Service({ name }: { name: string }) {
  return (
    <span className="flex items-center gap-3 text-base font-medium">
      <Vendor name={name} />
      {name}
    </span>
  );
}

type Menu = { panel?: Panel; pick: Pick };

function AccountButton({
  account,
  single,
  panel,
  pick,
  destination,
}: Menu & { account: Account; single: boolean; destination?: { source: Account; title: string } }) {
  const id = useId();
  const { name, vendor, issue, left, service } = account;
  const color = () =>
    issue || left === 0 ? "text-signal-text" : left != null && left < 25 ? "text-working" : "";
  const amount = () =>
    issue || (service ?? (left == null ? "Room unknown" : Math.round(left) + "% left"));
  const text = amount();
  const tone = color();
  const label = () => (single ? "pl-8 text-xs " + (tone || "text-muted-foreground") : "text-sm");
  const active = () => !destination && panel?.key === account.key && panel.step !== "closed";
  const open = active();
  const back = (action: "Undo" | "Cancel") => {
    document.getElementById(id + "-toggle")?.focus({ preventScroll: true });
    pick(action, account);
  };
  const title = vendor + ", " + name + ", " + text;
  const attrs = () =>
    destination
      ? {
          "aria-label":
            destination.title +
            " to " +
            title +
            (panel?.removing ? ", then remove the source account" : ""),
          onClick: () => pick(panel?.removing ? "Remove" : "Move", destination.source, account.key),
        }
      : {
          "aria-label": title,
          "aria-expanded": open,
          "aria-controls": id,
          onClick: () => pick(open ? "Close" : "Open", account),
        };
  return (
    <>
      <button
        type="button"
        id={id + "-toggle"}
        {...attrs()}
        className={row + " " + tone + (single ? " py-3" : "")}
      >
        <span className={"flex min-w-0 flex-1 flex-col gap-0.5 " + (single ? "" : "pl-8")}>
          {single && <Service name={vendor} />}
          <span title={name} className={"truncate " + label()}>
            {name}
          </span>
        </span>
        <span className={"shrink-0 tabular-nums " + (tone || "text-muted-foreground")}>{text}</span>
      </button>
      {!destination && (
        <div hidden={!open} id={id}>
          {open && panel && <Actions source={account} panel={panel} pick={pick} back={back} />}
        </div>
      )}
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
  const move = "Move " + count;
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
  if (panel.step === "actions") {
    return (
      <div className={controls}>
        {source.missions > 0 && (
          <Button aria-label={move + " from " + account} onClick={() => pick("Move", source)}>
            {move}
          </Button>
        )}
        <Button aria-label={"Remove " + account} onClick={() => pick("Remove", source)}>
          Remove
        </Button>
      </div>
    );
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
  const question = () => panel.title ?? move + (panel.removing ? " and remove" : " to");
  const title = question();
  const label = move + " from " + account;
  return (
    <div className="mx-3 mb-3 rounded-lg border bg-background text-sm">
      <h3
        tabIndex={-1}
        ref={(node) => {
          node?.focus();
        }}
        className="px-4 py-3 font-medium outline-none"
      >
        {title}
        <span className="sr-only"> · {account}</span>
      </h3>
      <div className="divide-y border-y">
        {panel.choices?.map((target) => (
          <AccountButton
            key={target.key}
            account={target}
            single
            panel={panel}
            pick={pick}
            destination={{ source, title: label }}
          />
        ))}
      </div>
      <div className="p-2">{cancel}</div>
    </div>
  );
}

function Add({ tools, panel, pick }: Menu & { tools: string[] }) {
  const id = useId();
  const open = panel?.key === "" && panel.step !== "closed";
  const back = (action: "Close" | "Undo") => {
    document.getElementById(id + "-toggle")?.focus({ preventScroll: true });
    pick(action);
  };
  const adding = panel?.pending.get("")?.target;
  return (
    <>
      <button
        type="button"
        id={id + "-toggle"}
        aria-expanded={open}
        aria-controls={id}
        className={row}
        onClick={() => pick(open ? "Close" : "Add")}
      >
        <Plus className="size-5" aria-hidden />
        Add
      </button>
      <div id={id} hidden={!open} className="pb-3 text-sm">
        {adding ? (
          <div className="flex items-center justify-between px-4">
            <span role="status">Adding {adding}</span>
            <Button
              ref={(node) => {
                if (open) node?.focus();
              }}
              aria-label={"Undo adding " + adding}
              onClick={() => back("Undo")}
            >
              Undo
            </Button>
          </div>
        ) : (
          <>
            {tools.map((tool) => (
              <button
                key={tool}
                className={row}
                aria-label={"Add " + tool}
                onClick={() => pick("Add", undefined, tool)}
              >
                <Service name={tool} />
              </button>
            ))}
            <Button
              className="ml-4"
              aria-label="Cancel adding an account"
              onClick={() => back("Close")}
            >
              Cancel
            </Button>
          </>
        )}
      </div>
    </>
  );
}

export function OnePlace({ snapshot, selector }: { snapshot: Snapshot; selector?: ReactNode }) {
  const preview = useRun(plan);
  const panel = preview.data;
  const grouped = Map.groupBy(snapshot.accounts, (a) => a.vendor);
  const groups = [...grouped].sort(
    ([, a], [, b]) => Number(Boolean(a[0]?.service)) - Number(Boolean(b[0]?.service)),
  );
  const ordered = groups.map(([vendor, items]) => ({
    vendor,
    items: items.sort((a, b) => (b.left ?? -1) - (a.left ?? -1)),
  }));
  const accounts = ordered.flatMap((g) => g.items);
  const pick: Pick = (action, source, target) =>
    preview.run({ input: { accounts, action, source, target, pending: panel?.pending } });
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 pb-8 sm:px-6 sm:pt-6">
        <div className={"flex min-h-12 flex-wrap items-center justify-between gap-x-2 " + small}>
          Sample. Nothing changes.
          {selector}
        </div>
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
                  single={items.length === 1}
                  panel={panel}
                  pick={pick}
                />
              ))}
            </div>
          ))}
          <Add tools={snapshot.tools} panel={panel} pick={pick} />
        </div>
      </div>
    </div>
  );
}
