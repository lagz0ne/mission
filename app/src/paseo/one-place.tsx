import { useRun } from "@tinkered/react";
import { ChevronDown, KeyRound, Plus } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import type { Account, Snapshot } from "./one-fixtures";
import { plan } from "./one-missions";

const row =
  "flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 text-sm hover:bg-muted/60 [&::-webkit-details-marker]:hidden";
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
    <span className="size-5 shrink-0" role="img" aria-label={name} title={name}>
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

function Actions({ account, accounts }: { account: Account; accounts: Account[] }) {
  const preview = useRun(plan);
  const result = preview.data;
  const missions = [...new Set(account.work.map((job) => job.mission).filter(Boolean))];
  const confirm = () => {
    if (result?.action === "Move") return "Confirm move";
    return missions.length ? "Move and remove" : "Confirm removal";
  };
  const submitTone = () => (result?.action === "Move" ? ("primary" as const) : ("danger" as const));
  const choose = (action: "Move" | "Remove" | "Sign in again", target?: string) =>
    preview.run({ input: { accounts, source: account, action, target } });
  return (
    <div className="space-y-3 px-4 pb-4 text-sm sm:pl-12">
      {missions.length ? (
        <ul className="space-y-1">
          {missions.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      ) : (
        <p className={small}>No missions</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!missions.length} onClick={() => choose("Move")}>
          Move missions
        </Button>
        <Button onClick={() => choose("Remove")}>Remove</Button>
        {account.signIn && <Button onClick={() => choose("Sign in again")}>Sign in again</Button>}
      </div>
      {result && (
        <div className="space-y-2 border-t pt-3">
          {result.message ? (
            <p role="status">{result.message}</p>
          ) : (
            <form
              key={result.action}
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const target = new FormData(event.currentTarget).get("target");
                choose(result.action, typeof target === "string" ? target : "");
              }}
            >
              {missions.length ? (
                <label className="min-w-0 flex-1 max-sm:basis-full">
                  <span className={small}>Move all missions to</span>
                  <select
                    className="mt-1 block h-10 w-full rounded-md border bg-background px-2 sm:h-8"
                    name="target"
                    required
                  >
                    {result.destinations.map((a) => (
                      <option value={a.key} key={a.key}>
                        {a.vendor}, {a.name}
                        {a.left != null ? ", " + Math.round(a.left) + "% left" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span className="mr-auto self-center">Remove {account.name} everywhere?</span>
              )}
              <Button type="submit" variant={submitTone()}>
                {confirm()}
              </Button>
            </form>
          )}
          {result.busy && result.action !== "Sign in again" && (
            <p className={small}>Running missions move after their turn.</p>
          )}
        </div>
      )}
    </div>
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

function AccountRow({
  account,
  accounts,
  single,
}: {
  account: Account;
  accounts: Account[];
  single: boolean;
}) {
  const { left, issue, service } = account;
  const color = () =>
    issue || left === 0 ? "text-signal-text" : left != null && left < 25 ? "text-working" : "";
  const tone = color();
  const amount = () =>
    issue || (service ?? (left == null ? "Room unknown" : Math.round(left) + "% left"));
  const label = () => (single ? "pl-8 text-xs " + (tone || "text-muted-foreground") : "text-sm");
  return (
    <details name="account" className="group">
      <summary className={row + " " + tone + (single ? " py-3" : " min-h-12")}>
        <span className={"flex min-w-0 flex-1 flex-col gap-0.5 " + (single ? "" : "pl-8")}>
          {single && <Service name={account.vendor} />}
          <span title={account.name} className={"truncate " + label()}>
            {account.name}
          </span>
        </span>
        <span className={"shrink-0 tabular-nums " + (tone || "text-muted-foreground")}>
          {amount()}
        </span>
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-open:rotate-180"
        />
      </summary>
      <Actions account={account} accounts={accounts} />
    </details>
  );
}

export function OnePlace({ snapshot, selector }: { snapshot: Snapshot; selector?: ReactNode }) {
  const grouped = Map.groupBy(snapshot.accounts, (a) => a.vendor);
  const groups = [...grouped].sort(
    ([, a], [, b]) => Number(Boolean(a[0]?.service)) - Number(Boolean(b[0]?.service)),
  );
  const ordered = groups.map(([vendor, items]) => ({
    vendor,
    items: items.sort((a, b) => (b.left ?? -1) - (a.left ?? -1)),
  }));
  const accounts = ordered.flatMap((g) => g.items);
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 pb-8 sm:px-6 sm:pt-6">
        <div className={"flex h-12 items-center justify-between gap-2 " + small}>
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
                <AccountRow
                  key={account.key}
                  account={account}
                  accounts={accounts}
                  single={items.length === 1}
                />
              ))}
            </div>
          ))}
          <details name="account">
            <summary className={row}>
              <Plus className="size-5" aria-hidden />
              Add
            </summary>
            <div className="space-y-2 px-4 pb-4">
              <select
                className="h-10 w-full rounded-md border bg-background px-2 text-sm"
                aria-label="Vendor"
              >
                {snapshot.tools.map((tool) => (
                  <option key={tool}>{tool}</option>
                ))}
              </select>
              <p className={small}>Sign-in is off in this sample.</p>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
