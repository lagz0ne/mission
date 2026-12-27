import { Link, useParams } from "@tanstack/react-router";
import { operation } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Clock,
  GripVertical,
  Pin,
  PinOff,
  Star,
  X,
} from "lucide-react";

import { PlacePanes, placeRow } from "@/chats/place-panes";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Loading } from "@/shell/loading";

import type { Harness, HarnessSaved, HarnessServer } from "./account-contract";
import { overviewBook } from "./account-logins";
import { harnessError, harnessRows, turned } from "./harness";
import { permissions } from "./permission-rule";
import { saveHarness } from "./profiles";
import { serverNames } from "./server-names";

// Engines > Harnesses (docs/research/horrible-account/ux.md 5.7): the harnesses with an account, each with its pins,
// its auto compact and how its accounts work; the rest fold away, off on every server. At 1024 px and up the list
// and the open harness sit side by side; on a phone the list shows, then the harness on a page of its own.

const field = "h-9 w-full min-w-0 rounded-md border bg-transparent px-2 text-sm";
// the mission page's sections (src/chats/mission-chat.tsx): a small grey head, rows between two lines
const section = "flex flex-col pt-5";
const sub = "px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4";
const pad = "px-6 max-sm:px-4";

/** A group's name in the menu: as the chats menu's project head (src/chats/chats-screen.tsx). */
const head =
  "flex h-8 items-center gap-2 border-b bg-primary/5 px-4 pt-1 font-mono text-xs font-medium text-primary shadow-[inset_2px_0_0_var(--color-primary)] select-none";

const why = "text-xs text-muted-foreground";

/**
 * The place, as Mission's other places (src/chats/place-panes.tsx): the harnesses as a menu, the one in the address
 * (/harnesses/$id) beside it; on a phone the menu is the page and the harness opens as its own.
 */
export function HarnessesSection() {
  const id = useParams({ strict: false }).id;
  return (
    <PlacePanes title="Harnesses" action={null} list={<HarnessesRead />}>
      {id ? <HarnessPage key={id} id={id} /> : null}
    </PlacePanes>
  );
}

/** Loading, a read that failed, or the harnesses. */
function HarnessesRead() {
  const got = useData(harnessRows);
  const open = useParams({ strict: false }).id;
  switch (got.kind) {
    case "loading":
      return open ? null : <Loading kind="menu" label="Loading harnesses…" />;
    case "failed":
      return (
        <p role="alert" className="px-4 py-3 text-xs text-destructive">
          Could not read the harnesses: {got.error}
        </p>
      );
    case "read":
      return (
        <div data-harnesses className="min-h-0 flex-1 overflow-y-auto">
          <ReadFailed />
          {/* what the last turn on or off said: here, unless the harness it was for is open beside it */}
          <Turned harnesses={got.harnesses} not={open} />
          <HarnessList
            used={got.harnesses.filter((one) => one.inUse)}
            unused={got.harnesses.filter((one) => !one.inUse)}
          />
          {got.offline.map((one) => (
            <p
              key={one.server}
              data-harness-offline={one.server}
              className="px-4 py-2 text-xs text-destructive"
            >
              {one.name}: offline. Its settings wait until it is back.
            </p>
          ))}
        </div>
      );
  }
}

/** A read again that failed, beside the last good one the page still shows. */
function ReadFailed() {
  const error = useData(harnessError);
  return error ? (
    <p role="alert" data-read-failed className="px-4 py-2 text-xs text-destructive">
      Could not read the harnesses again: {error}. These are from the last read.
    </p>
  ) : null;
}

/** The harness in the address; one not (or not yet) read says so. */
function HarnessPage({ id }: { id: string }) {
  const got = useData(harnessRows);
  if (got.kind === "loading") return <Loading label="Loading harnesses…" />;
  const found = got.kind === "read" ? got.harnesses.find((one) => one.id === id) : undefined;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {found && got.kind === "read" ? (
        <HarnessDetail harness={found} offline={got.offline} />
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Harnesses</EmptyTitle>
            <EmptyDescription>
              {got.kind === "read"
                ? "No harness shows here."
                : "Could not read the harnesses: " + got.error}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}

/** The first letter of a harness, in a square: its mark in the list and the detail. */
function Glyph({ harness, large }: { harness: Harness; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={
        "flex shrink-0 items-center justify-center rounded-md border bg-muted font-medium " +
        (large ? "size-10 text-base" : "size-8 text-sm")
      }
    >
      {harness.label.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** When a harness compacts, in a few words. */
function CompactWords({ harness }: { harness: Harness }) {
  const { window, pct, off } = harness.compact;
  const words = !harness.compacts
    ? "Compacts by its own settings"
    : off
      ? "Compacts: off"
      : window === null && pct === null
        ? "Compacts at Claude Code's own default"
        : `Compacts at ${pct ?? "its own"} % of ${window === null ? "its window" : Math.round(window / 1000) + "k"}`;
  return <span className="text-xs text-muted-foreground">{words}</span>;
}

/** Count the logins Accounts groups together, keeping each place in the detail below. */
function AccountCount({ harness }: { harness: Harness }) {
  const book = useData(overviewBook);
  const owners = new Map<string, string>();
  if (book.kind === "read") {
    for (const login of book.logins) {
      if (login.harness !== harness.id) continue;
      for (const place of login.places) owners.set(place.server + "/" + place.provider, login.key);
    }
  }
  const accounts = new Set(
    harness.servers.flatMap((at) =>
      at.accounts.map((one) => owners.get(at.server + "/" + one.id) ?? one.id),
    ),
  );
  return (
    <>
      {accounts.size} account{accounts.size === 1 ? "" : "s"}
    </>
  );
}

/** The harnesses in use, one row each; the rest in a closed fold, off on every server. */
function HarnessList({ used, unused }: { used: readonly Harness[]; unused: readonly Harness[] }) {
  return (
    <>
      <section>
        <h3 className={head}>
          In use
          <span className="ml-auto truncate font-sans font-normal text-muted-foreground">
            once it has an account
          </span>
        </h3>
        <ul>
          {used.map((harness) => {
            const unknown = harness.servers.flatMap((at) => at.unknown).length;
            return (
              <li key={harness.id} className={placeRow}>
                <Link
                  to="/harnesses/$id"
                  params={{ id: harness.id }}
                  data-harness={harness.id}
                  className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-sm"
                >
                  <Glyph harness={harness} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{harness.label}</span>
                    <span className="text-xs text-muted-foreground">
                      <AccountCount harness={harness} />
                      {unknown ? ` · ${unknown} login${unknown === 1 ? "" : "s"} not checked` : ""}
                      {harness.pins.length > 0 &&
                        ` · ${harness.pins.length} model${harness.pins.length === 1 ? "" : "s"} pinned`}
                    </span>
                    <CompactWords harness={harness} />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
        {used.length ? null : (
          <p className="border-b px-4 py-3 text-sm text-muted-foreground">
            No harness has an account yet. Add one in Accounts.
          </p>
        )}
      </section>
      {unused.length ? <Unused unused={unused} /> : null}
    </>
  );
}

/** The harnesses with no account: each off on every server, or a button to turn it off where it is still on. */
function Unused({ unused }: { unused: readonly Harness[] }) {
  const save = useRun(saveHarness);
  return (
    <details data-unused className="group/unused border-b">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm text-muted-foreground hover:bg-muted/60 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-4 group-open/unused:rotate-90" />
        Not used ({unused.length}) · off on every server
      </summary>
      <p className={"px-4 pb-2 " + why}>
        They do not show in model pickers or new chats. Adding an account turns one on.
      </p>
      <div className="divide-y border-t">
        {unused.map((harness) => {
          const on = harness.servers.filter((at) => at.on);
          return (
            <div
              key={harness.id}
              data-unused-harness={harness.id}
              className="flex min-h-12 items-center gap-3 px-4 py-2"
            >
              <Glyph harness={harness} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm">{harness.label}</span>
                <span className="text-xs text-muted-foreground">
                  {on.length
                    ? "Still on: " + on.map((at) => at.name).join(", ")
                    : "Off on every server"}
                </span>
              </span>
              <Button
                size="sm"
                variant="plain"
                disabled={save.status === "pending"}
                onClick={() =>
                  save.run({ input: { kind: "on", harness: harness.id, on: on.length === 0 } })
                }
              >
                {on.length ? "Turn off" : "Turn on"}
              </Button>
            </div>
          );
        })}
      </div>
    </details>
  );
}

/** One harness: its pins, its auto compact, how its accounts work, and the accounts on it. */
function HarnessDetail({
  harness,
  offline,
}: {
  harness: Harness;
  offline: readonly { server: string; name: string }[];
}) {
  const accounts = harness.servers.flatMap((at) =>
    at.accounts.map((one) => ({ ...one, server: at.server, where: at.name })),
  );
  // a login a read cannot check (a linked server's CLI): it shows, and stops a turn off until checked
  const unknown = harness.servers.flatMap((at) =>
    at.unknown.map((one) => ({
      ...one,
      server: at.server,
      where: at.name + " · login not checked",
    })),
  );
  const servers = harness.servers.filter((at) => at.accounts.length).length;
  return (
    <div data-harness-detail={harness.id} className="mx-auto flex w-full max-w-2xl flex-col pb-6">
      <div className="flex items-center gap-3 px-6 pt-5 max-sm:px-4">
        <Glyph harness={harness} large />
        <div className="flex min-w-0 flex-col">
          <h2 className="text-base font-medium">{harness.label}</h2>
          <span className="text-xs text-muted-foreground">
            <AccountCount harness={harness} /> on {servers} server
            {servers === 1 ? "" : "s"}
          </span>
        </div>
      </div>
      <Turned harnesses={[harness]} only={harness.id} />
      <ServerSettings harness={harness} offline={offline} />
      <AutoCompact harness={harness} offline={offline} />
      <Nature harness={harness} />
      <section className={section}>
        <h3 className={sub}>Accounts on it</h3>
        <div className="divide-y border-y bg-card">
          {[...accounts, ...unknown].map((one) => (
            <div
              key={one.server + "/" + one.id}
              className={"flex min-h-11 items-center justify-between gap-2 text-sm " + pad}
            >
              <span>{one.label}</span>
              <span className="text-xs text-muted-foreground">{one.where}</span>
            </div>
          ))}
          {accounts.length + unknown.length ? null : (
            <p className={"py-3 text-sm text-muted-foreground " + pad}>No account.</p>
          )}
        </div>
        {accounts.length === 0 && unknown.length ? <CheckOff harness={harness} /> : null}
      </section>
    </div>
  );
}

/**
 * A harness with no account Mission is sure of, only logins a read could not check: Turn off asks each server to
 * check them first, and it is refused when one holds a login or cannot be checked.
 */
function CheckOff({ harness }: { harness: Harness }) {
  const save = useRun(saveHarness);
  return (
    <div data-check-off className={"flex flex-col gap-2 pt-2 " + pad}>
      <div className="flex items-center justify-between gap-2">
        <p className={why}>No login is sure. Turn off checks each one first.</p>
        <Button
          size="sm"
          variant="plain"
          disabled={save.status === "pending"}
          onClick={() => save.run({ input: { kind: "on", harness: harness.id, on: false } })}
        >
          Turn off
        </Button>
      </div>
    </div>
  );
}

/** What the last turn on or off said on each server, with the harness it was for: it stays when that harness moves. */
function Turned({
  harnesses,
  only,
  not,
}: {
  harnesses: readonly Harness[];
  /** shown only when it was for this harness (its detail) */
  only?: string;
  /** not shown when it was for this harness (the menu, with that harness open) */
  not?: string;
}) {
  const last = useData(turned);
  if (!last || (only !== undefined && last.harness !== only) || last.harness === not) return null;

  const label = harnesses.find((one) => one.id === last.harness)?.label ?? last.harness;
  return (
    <div data-turned className="flex flex-col gap-1 border-b px-4 py-2">
      <span className="text-xs font-medium">{label}</span>
      <Said said={last.said} what="Turned" />
    </div>
  );
}

/** A pin sets a fallback model across profiles. It must never set their permissions. */
function PinPermission({ harness }: { harness: Harness }) {
  const words = useResource(permissions);
  const choices = harness.servers.flatMap((one) => one.permissions ?? []);
  const distinct = new Set(
    choices.map(({ modes, saved, defaultModeId }) => {
      const id = words.resolve(harness.id, modes, saved, undefined, defaultModeId);
      if (id === null) return "No permissions in this tool";
      if (!id) return "Choose a permission";
      return words.label(modes.find((mode) => mode.id === id) ?? { id });
    }),
  );

  const [only] = distinct;
  if (!only || distinct.has("")) return null;
  return (
    <p className={sub}>
      Permission · {distinct.size === 1 ? only : "Varies by account"}. Set in account Defaults.
    </p>
  );
}

const pickServer = operation({
  label: "harness.server.pick",
  run: (_, { input }: { input: string }) => input,
});

function ServerSettings({
  harness,
  offline,
}: {
  harness: Harness;
  offline: readonly { server: string; name: string }[];
}) {
  const pick = useRun(pickServer);
  const names = useResource(serverNames);
  const servers = harness.servers;
  const home = servers.find((at) => at.home)?.server ?? "";
  const id = pick.data ?? servers[0]?.server;

  return (
    <>
      <label className={"flex items-center gap-4 pt-4 text-sm " + pad}>
        Server
        <select
          className={field + " h-11 flex-1"}
          aria-label="Server"
          value={id}
          onChange={(e) => pick.run({ input: e.currentTarget.value })}
        >
          {servers.map((at) => (
            <option key={at.server} value={at.server} disabled={at.stale}>
              {names.label({ home, servers }, at.server, at.name)}
              {at.stale ? " · offline" : ""}
            </option>
          ))}
          {servers.length > 1 && <option value="">All servers with accounts · models only</option>}
        </select>
      </label>
      <OnServer key={id} id={id} harness={harness} offline={offline} />
    </>
  );
}

function OnServer({
  id,
  harness,
  offline,
}: {
  id?: string;
  harness: Harness;
  offline: readonly { server: string; name: string }[];
}) {
  if (id === "") return <MyModels harness={harness} offline={offline} />;
  const selected = harness.servers.find((at) => at.server === id);
  if (!selected || selected.stale) {
    return <p className={sub}>Server unavailable. Refresh to try again.</p>;
  }
  const here = {
    ...harness,
    pins: selected.pins,
    models: selected.models ?? harness.models,
    servers: [selected],
  };
  return (
    <>
      <MyModels harness={here} server={selected.server} offline={offline} />
      {selected.start && (
        <StartArguments
          key={JSON.stringify(selected.start.values)}
          server={selected.server}
          start={selected.start}
        />
      )}
    </>
  );
}

function Limit({
  name,
  label,
  value,
  step,
}: {
  name: string;
  label: string;
  value?: string;
  step: string;
}) {
  const saved = value && value !== "varies" ? value : "";
  return (
    <label className="grid grid-cols-2 items-center gap-2">
      {label}
      <input
        className={field + " min-h-11!"}
        type="number"
        name={name}
        step={step}
        min={step}
        max={step === "1" ? "99999" : "99999.99"}
        inputMode={step === "1" ? "numeric" : "decimal"}
        defaultValue={saved}
        required={!!saved}
        placeholder={value === "varies" ? "Varies" : "Not set"}
      />
    </label>
  );
}

const editStart = operation({
  label: "harness.start.edit",
  run: (_, { input }: { input: Record<string, string> }) => input,
});

function StartArguments({
  server,
  start,
}: {
  server: string;
  start: NonNullable<HarnessServer["start"]>;
}) {
  const save = useRun(saveHarness);
  const { values } = start;
  const display = values["thinking-display"];

  const draft = useRun(editStart);
  const changed = !!Object.keys(draft.data ?? {}).length;
  return (
    <section data-start className={section}>
      <h3 className={sub}>Start arguments</h3>
      <form
        className={"flex flex-col gap-2 border-y bg-card py-3 text-sm " + pad}
        onInput={(event) => {
          const entries: Record<string, string> = {};
          for (const [name, value] of new FormData(event.currentTarget)) {
            if (typeof value === "string" && value && value !== values[name]) {
              entries[name] = value;
            }
          }
          draft.run({ input: entries });
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.data && changed) {
            save.run({ input: { kind: "args", harness: "claude", server, extraArgs: draft.data } });
          }
        }}
      >
        <fieldset disabled={save.status === "pending"} className="flex min-w-0 flex-col gap-2">
          <label className="grid grid-cols-2 items-center gap-2">
            Thinking summary
            <select
              className={field + " min-h-11!"}
              name="thinking-display"
              defaultValue={display === "varies" ? "" : (display ?? "")}
            >
              <option value="" disabled>
                {display === "varies" ? "Varies" : "Default"}
              </option>
              <option value="summarized">Show</option>
              <option value="omitted">Hide</option>
            </select>
          </label>
          <Limit name="max-turns" label="Turn limit" value={values["max-turns"]} step="1" />
          <Limit
            name="max-budget-usd"
            label="Budget (USD)"
            value={values["max-budget-usd"]}
            step="0.01"
          />
        </fieldset>
        <p className={why}>
          New sessions only. You can change a limit later, but can’t clear it here.
        </p>
        {start.hidden && <p className={why}>Other arguments stay private and unchanged.</p>}
        <div className="flex items-center justify-between gap-2">
          <Said said={save.data} what="Saved" />
          <Button
            type="submit"
            className="ml-auto min-h-11! min-w-20"
            variant="primary"
            disabled={!changed || save.status === "pending"}
          >
            Save
          </Button>
        </div>
      </form>
    </section>
  );
}

/** My models: the pins in order, the first the default; drag or the arrows order them. The rest fold below. */
function MyModels({
  harness,
  offline,
  server,
}: {
  server?: string;
  harness: Harness;
  offline: readonly { server: string; name: string }[];
}) {
  const save = useRun(saveHarness);
  const pins = harness.pins;
  const name = (id: string) => harness.models.find((one) => one.id === id)?.label ?? id;
  const rest = harness.models.filter((one) => !pins.includes(one.id));
  const busy = save.status === "pending";
  // the pins in a new order: `id` moved to `at`
  const moved = (id: string, at: number) => {
    const rest = pins.filter((one) => one !== id);
    return [...rest.slice(0, at), id, ...rest.slice(at)];
  };
  const write = (next: string[]) =>
    save.run({ input: { kind: "pins", harness: harness.id, server, pins: next } });

  return (
    <section data-my-models className={section}>
      <div className={"flex items-center gap-2 " + sub}>
        <h3>My models</h3>
        {busy ? <Spinner /> : null}
      </div>
      <p className={sub}>Pins come first. The star sets the default.</p>
      <PinPermission harness={harness} />
      <div className="divide-y border-y bg-card" onDragOver={(event) => event.preventDefault()}>
        {pins.map((id, index) => (
          <div
            key={id}
            data-pin={id}
            // the next order starts from the pins as saved: no drag while a save runs, as the buttons
            draggable={!busy}
            onDragStart={(event) => event.dataTransfer.setData("text/plain", id)}
            onDrop={(event) => {
              event.preventDefault();
              const from = event.dataTransfer.getData("text/plain");
              if (!busy && pins.includes(from) && from !== id) write(moved(from, index));
            }}
            className="flex min-h-11 items-center gap-2 px-5 max-sm:px-3"
          >
            <GripVertical
              aria-hidden="true"
              className="size-4 shrink-0 cursor-grab text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate text-sm">
              {name(id)}
              {index === 0 ? (
                <span className="ml-2 rounded border px-1.5 py-0.5 text-xs text-muted-foreground">
                  default
                </span>
              ) : null}
            </span>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={"Make " + name(id) + " the default"}
              aria-pressed={index === 0}
              disabled={busy || index === 0}
              onClick={() => write(moved(id, 0))}
            >
              <Star className={index === 0 ? "fill-current" : undefined} />
            </Button>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={"Move " + name(id) + " up"}
              disabled={busy || index === 0}
              onClick={() => write(moved(id, index - 1))}
            >
              <ArrowUp />
            </Button>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={"Move " + name(id) + " down"}
              disabled={busy || index === pins.length - 1}
              onClick={() => write(moved(id, index + 1))}
            >
              <ArrowDown />
            </Button>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={"Unpin " + name(id)}
              disabled={busy}
              onClick={() => write(pins.filter((one) => one !== id))}
            >
              <PinOff />
            </Button>
          </div>
        ))}
        {pins.length ? null : (
          <p className={"py-3 text-sm text-muted-foreground " + pad}>
            No model pinned: pickers list every model.
          </p>
        )}
      </div>
      <details data-all-models className="group/all border-b bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-6 max-sm:px-4 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="size-4 group-open/all:rotate-90" />
          All models ({rest.length} more)
        </summary>
        <div className="divide-y border-t">
          {rest.map((one) => (
            <div
              key={one.id}
              data-unpinned={one.id}
              className={"flex min-h-11 items-center gap-2 " + pad}
            >
              <span className="min-w-0 flex-1 truncate text-sm">{one.label}</span>
              <Button
                size="icon-compact"
                variant="ghost"
                aria-label={"Pin " + one.label}
                disabled={busy}
                onClick={() => write([...pins, one.id])}
              >
                <Pin />
              </Button>
            </div>
          ))}
        </div>
      </details>
      <div className={"pt-2 " + pad}>
        {save.data ? (
          <Said said={save.data} what="Pinned" />
        ) : (
          <ServerChips
            servers={harness.servers
              // a stale row is an earlier read's: its server shows once, as waiting offline
              .filter((at) => !at.stale && at.accounts.length + at.unknown.length)
              .map((at) => ({
                server: at.server,
                name: at.name,
                same: JSON.stringify(at.pins) === JSON.stringify(pins),
              }))}
            offline={offline}
            differs="pins differ"
            kind="pins"
          />
        )}
      </div>
    </section>
  );
}

/** Auto compact: on or off, the window and the %, once for every account on every server; each server's state. */
function AutoCompact({
  harness,
  offline,
}: {
  harness: Harness;
  offline: readonly { server: string; name: string }[];
}) {
  const save = useRun(saveHarness);
  if (!harness.compacts) {
    return (
      <section className={section}>
        <h3 className={sub}>Auto compact</h3>
        <p className={sub}>
          {harness.label} compacts by its own settings. Mission sets Claude Code's only.
        </p>
      </section>
    );
  }

  const saving = save.status === "pending";
  const { compact } = harness;
  const same = (at: Harness["servers"][number]) =>
    JSON.stringify(at.compact) === JSON.stringify(compact);
  return (
    <section data-auto-compact className={section}>
      <h3 className={sub}>Auto compact</h3>
      <p className={sub}>
        When a session compacts. One setting for every {harness.label} account, on every server.
      </p>
      <form
        aria-label={"Auto compact of " + harness.id}
        className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-3 border-y bg-card px-6 py-3 max-sm:px-4 sm:grid-cols-[8rem_10rem_1fr]"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          save.run({
            input: {
              kind: "compact",
              harness: harness.id,
              off: fields.get("on") !== "on",
              // an empty field keeps Claude Code's own value
              window: fields.get("window") ? Number(fields.get("window")) * 1000 : null,
              pct: fields.get("pct") ? Number(fields.get("pct")) : null,
            },
          });
        }}
      >
        <span className="text-sm text-muted-foreground">Compact</span>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input
            name="on"
            disabled={saving}
            type="checkbox"
            defaultChecked={!compact.off}
            className="size-4"
          />
          On: it compacts by itself
        </label>
        <CompactFields harness={harness} saving={saving} />
        <div className="col-span-full">
          {save.data ? (
            <Said said={save.data} what="Set" />
          ) : (
            <ServerChips
              servers={harness.servers
                .filter((at) => !at.stale)
                .map((at) => ({
                  server: at.server,
                  name: at.name,
                  same: same(at),
                }))}
              offline={offline}
              differs="differs"
              kind="compact"
            />
          )}
        </div>
        <div className="col-span-full">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? <Spinner /> : null}
            Save for all servers
          </Button>
        </div>
      </form>
    </section>
  );
}

/** The window and the % of the compact form; an empty one keeps Claude Code's own. */
function CompactFields({ harness, saving }: { harness: Harness; saving: boolean }) {
  const { compact } = harness;
  const biggest = Math.max(0, ...harness.models.map((one) => one.max ?? 0));
  const window = compact.window ?? biggest;
  return (
    <>
      <label htmlFor={"window-" + harness.id} className="text-sm text-muted-foreground">
        Window
      </label>
      <span className="flex items-center gap-2">
        <input
          id={"window-" + harness.id}
          disabled={saving}
          name="window"
          type="number"
          min={10}
          max={10000}
          defaultValue={compact.window ? Math.round(compact.window / 1000) : ""}
          placeholder={biggest ? `${Math.round(biggest / 1000)}: its own` : "its own"}
          className={field}
        />
        <span className="text-xs text-muted-foreground">k</span>
      </span>
      <span className="text-xs text-muted-foreground max-sm:col-span-2">
        the window a session counts
      </span>
      <label htmlFor={"pct-" + harness.id} className="text-sm text-muted-foreground">
        At
      </label>
      <span className="flex items-center gap-2">
        <input
          id={"pct-" + harness.id}
          disabled={saving}
          name="pct"
          type="number"
          min={1}
          max={100}
          defaultValue={compact.pct ?? ""}
          placeholder="its own"
          className={field}
        />
        <span className="text-xs text-muted-foreground">%</span>
      </span>
      <span className="text-xs text-muted-foreground max-sm:col-span-2">
        {compact.pct && window
          ? `now: compacts at ${Math.round((window * compact.pct) / 100_000)}k tokens`
          : ""}
      </span>
    </>
  );
}

/** Each server's state for a setting: the same as the harness, different, or offline (it waits). */
function ServerChips({
  servers,
  offline,
  differs,
  kind,
}: {
  servers: readonly { server: string; name: string; same: boolean }[];
  offline: readonly { server: string; name: string }[];
  differs: string;
  kind: "pins" | "compact";
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {servers.map((at) => (
        <span
          key={at.server}
          data-server-state={kind + "/" + at.server}
          className={
            "flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs" +
            (at.same ? "" : " text-destructive")
          }
        >
          {at.same ? (
            <Check aria-hidden="true" className="size-3" />
          ) : (
            <X aria-hidden="true" className="size-3" />
          )}
          {at.name}: {at.same ? "set" : differs}
        </span>
      ))}
      {offline.map((one) => (
        <span
          key={one.server}
          className="flex items-center gap-1 rounded border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground"
        >
          <Clock aria-hidden="true" className="size-3" />
          {one.name}: waiting: offline
        </span>
      ))}
    </div>
  );
}

/** How each kind of account signs in and reports room (ux.md section 4), by harness. */
export const natures: Record<
  string,
  readonly (readonly [string, string, string, string, string])[]
> = {
  claude: [
    [
      "Subscription",
      "Browser login on each server",
      "Read by Claude: 5 h and week",
      "Many: one plan, one room",
      "Renews by itself",
    ],
    [
      "Token",
      "claude setup-token, pasted once",
      "Not shown: a probe reads it",
      "One only",
      "About 1 year",
    ],
    ["API key", "Console key, pasted", "Spend, no limit windows", "Many", "When revoked"],
  ],
  codex: [
    [
      "Subscription",
      "ChatGPT login with a device code",
      "Read by Codex: 5 h and week",
      "Many: one plan, one room",
      "Renews by itself",
    ],
    ["API key", "OpenAI key, pasted", "Spend", "Many", "When revoked"],
  ],
  muse: [["Any", "muse login, or META_API_KEY", "Read by Muse", "Many", "Renews / when revoked"]],
};

/** How its accounts work: read only. */
function Nature({ harness }: { harness: Harness }) {
  const rows = natures[harness.id] ?? [
    ["Any", "Unknown: check when the first account is added", "Unknown", "Unknown", "Unknown"],
  ];
  return (
    <section data-nature className={section}>
      <h3 className={sub}>How its accounts work</h3>
      <p className={sub}>Each kind signs in and reports room in its own way.</p>
      {/* a phone stacks each kind: the kind, then a line for each part, as the mockup has it */}
      <div data-nature-stack className="divide-y border-y bg-card sm:hidden">
        {rows.map((row) => (
          <div key={row[0]} className="flex flex-col gap-0.5 px-4 py-2 text-sm">
            <span className="font-medium">{row[0]}</span>
            {["Signs in", "Usage", "Servers", "Ends"].map((head, index) => (
              <span key={head}>
                <span className="text-muted-foreground">{head}:</span> {row[index + 1]}
              </span>
            ))}
          </div>
        ))}
      </div>
      <div className="overflow-x-auto border-y bg-card max-sm:hidden">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              {["Kind", "Signs in", "Usage", "Servers", "Ends"].map((head) => (
                <th key={head} className="px-6 py-2 font-normal">
                  {head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={row[0]} className="border-t">
                {row.map((cell, index) => (
                  <td
                    key={index}
                    className={"px-6 py-2 align-top" + (index === 0 ? " font-medium" : "")}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** What a change did: each server set, failed (with why) or offline; or why it was refused. */
function Said({ said, what }: { said: HarnessSaved | undefined; what: string }) {
  switch (said?.kind) {
    case undefined:
      return null;
    case "refused":
      return (
        <p role="alert" className="text-xs text-destructive">
          {said.why}
        </p>
      );
    case "saved":
      return (
        <ul
          role="status"
          aria-label={what + " on each server"}
          className="flex flex-wrap gap-1.5 text-xs"
        >
          {said.servers.map((one) => (
            <li
              key={one.server}
              data-said={one.state}
              className={
                "rounded border px-1.5 py-0.5 " +
                (one.state === "failed"
                  ? "text-destructive"
                  : one.state === "offline"
                    ? "border-dashed text-muted-foreground"
                    : "")
              }
            >
              {one.name}:{" "}
              {one.state === "set"
                ? "set"
                : one.state === "offline"
                  ? "waits: offline"
                  : "failed, " + one.why}
            </li>
          ))}
        </ul>
      );
  }
}
