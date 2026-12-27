import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

import { bridge } from "./bridge";
import { RowEnd, serverNames } from "./one-row";
import {
  toolNames,
  type Roll,
  type UpdateBook,
  type UpdateIssue,
  type UpdateItem,
  type UpdatePlace,
} from "./updates";

const stages = {
  inspect: "Installed version",
  lookup: "Release lookup",
  registry: "npm",
  server: "Server",
  providers: "Provider list",
  settings: "Provider settings",
  directory: "Server list",
};

/** One line on Accounts, in order of urgency. A published release is only news. */
const updateWords = resource({
  label: "updates.words",
  depends: { servers: serverNames },
  factory: ({ servers }) => {
    const self = {
      heading: (place: UpdatePlace, book: UpdateBook) => {
        const same = book.places.filter((one) => one.name === place.name);
        if (same.length < 2) return place.name;

        // The check visits this server first, then its links.
        const home = book.places[0]?.id;
        const links = same.map((one) => one.id).filter((id) => id !== home);
        const extra =
          links.length > 1 ? servers.distinct(links)[links.indexOf(place.id)] : undefined;
        return place.name + " · " + servers.side(place.id === home, extra);
      },
      differs: (item: UpdateItem) =>
        item.running && item.installed && item.running !== item.installed,
      headline: (book: UpdateBook, more: boolean) => {
        const items = book.places
          .flatMap((p) => p.items)
          .filter((item) => !item.absent || item.error);
        if (more) {
          if (book.rolls?.some((r) => r.state === "failed")) {
            return { text: "Updates", failed: true, end: "Update failed" };
          }
          // The same release may be available on several servers.
          const releases = new Set(
            items.flatMap(({ name, out }) => {
              if (!out) return [];
              return [name + " " + (out === "New version" ? "update" : out) + " is out"];
            }),
          );
          const end =
            releases.size > 1 ? releases.size + " are out" : releases.values().next().value;
          return { text: "Updates", failed: false, end };
        }

        const before = Date.now() - 2 * 86400000;
        const failed = [book, ...book.places, ...items].some(
          (one) => one.failed !== undefined && one.failed < before,
        );
        if (failed) return { text: "Check failed for over two days", failed };

        const mismatch = items.find(self.differs);
        return { text: mismatch ? mismatch.name + " versions differ" : "", failed };
      },
      facts: (item: UpdateItem) => {
        const disk = item.name === "Paseo client" ? "Bundled " : "Installed ";
        return [item.installed && disk + item.installed, item.running && "Running " + item.running]
          .filter(Boolean)
          .join(" · ");
      },
      failure: ({
        issue,
        error,
      }: {
        issue?: UpdateIssue | undefined;
        error?: string | undefined;
      }) => {
        if (!issue) return error;
        const { stage, reason, elapsedMs } = issue;
        const seconds = Math.round(elapsedMs / 1000);
        const reasons = {
          timeout: seconds > 0 ? "No answer in " + seconds + " s" : "Timed out",
          denied: "Access denied",
          unavailable: "Unavailable",
          failed: "Provider reported an error",
          invalid: "Unreadable reply",
          mismatch: "Different server answered",
          offline: "Offline",
        };
        return stages[stage] + " · " + reasons[reason];
      },
      stamp: (at: number) =>
        new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
    };
    return self;
  },
});

function LastCheck({ item }: { item: UpdateItem }) {
  const { stamp } = useResource(updateWords);
  const at = item.checked ?? item.previousCheck;
  if (!at) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Last checked {stamp(at)}
      {item.previousCheck ? " · previous version" : ""}
    </p>
  );
}

function Release({ item, row }: { item: UpdateItem; row?: Roll | undefined }) {
  const known = row && ["wait", "busy", "updating", "release"].includes(row.state);
  const stated = row && ["failed", "updated"].includes(row.state);
  return (
    <>
      {!known && item.out ? <p>{item.out} is out</p> : null}
      {!stated && item.was && item.was !== item.installed ? (
        <p className="text-xs text-muted-foreground">Was {item.was}</p>
      ) : null}
    </>
  );
}

function Version({
  item,
  stale,
  row,
}: {
  item: UpdateItem;
  stale: boolean;
  row?: Roll | undefined;
}) {
  const { differs, facts, failure } = useResource(updateWords);
  const versions = facts(item);

  return (
    <li className="space-y-1 px-4 py-3 wrap-anywhere">
      <div className="font-medium">{item.name}</div>
      {versions ? <p className="text-muted-foreground">{versions}</p> : null}
      {differs(item) ? <p>Installed and running versions differ</p> : null}
      <Release item={item} row={row} />
      {item.error ? <p className="text-destructive">{failure(item)}</p> : null}
      {stale || item.error ? <LastCheck item={item} /> : null}
    </li>
  );
}

/** One outcome per server. Never describe the checked release as the one installed. */
function RollLine({ row, name }: { row: Roll; name: string }) {
  const { target, installed, previous, at, state } = row;
  const old = previous ? (installed === previous ? " · still " : " · was ") + previous : "";
  const time = at ? " " + new Date(at).toLocaleTimeString([], { timeStyle: "short" }) : "";
  const labels: Record<Roll["state"], string> = {
    preview: "Would update " + name + " when idle",
    wait: target ? target + " is out · waits until it is used here" : "Waiting for a release check",
    idle: "Waiting for a second idle check",
    busy: target + " is tested here · waits for a job on " + name,
    unknown: row.reason ?? "Waiting for a reliable check",
    release: "Cannot confirm which version would install",
    updating: "Updating " + name,
    updated: "Updated" + time + old,
    untested: "Updated" + (installed ? " to " + installed : "") + " · not tested here yet",
    failed:
      ["Update failed", row.reason].filter(Boolean).join(" · ") + old + " · Check now to try again",
    held: "Updates paused",
  };

  return (
    <p
      data-roll=""
      className={
        "text-xs leading-5 wrap-anywhere " +
        (state === "failed" ? "text-destructive" : "text-muted-foreground")
      }
    >
      {toolNames[row.tool]} · {labels[state]}
    </p>
  );
}

function MissingRoll({ book }: { book: UpdateBook }) {
  const stopped = book.rolls?.find((r) => r.state === "failed" || r.state === "untested");
  if (!stopped || book.places.some((p) => p.id === stopped.server)) return null;
  return (
    <section>
      <h3 className="font-semibold">Linked server unavailable</h3>
      <RollLine row={stopped} name="Linked server" />
    </section>
  );
}

function EmptyServer({ place, name }: { place: UpdatePlace; name: string }) {
  const { failure } = useResource(updateWords);
  if (!place.error && place.items.some((i) => i.absent)) return null;
  return (
    <p className="wrap-anywhere">
      {name} · {failure(place) || "Couldn’t read versions"}
    </p>
  );
}

function ServerUpdates({ place, book }: { place: UpdatePlace; book: UpdateBook }) {
  const { heading, failure } = useResource(updateWords);
  const name = heading(place, book);
  const roll = book.rolls?.find((r) => r.server === place.id);
  const stale = !!(book.error || place.error);
  const items = place.items.filter(
    (i) => i.error || (!i.absent && (i.installed || i.running || i.out || i.checked)),
  );
  if (!items.length && !roll) return <EmptyServer place={place} name={name} />;

  return (
    <section className="space-y-2">
      <h3 className="font-semibold wrap-anywhere">{name}</h3>
      {roll ? <RollLine row={roll} name={name} /> : null}
      {place.error ? <p>{failure(place)}</p> : null}
      <ul className="divide-y overflow-hidden rounded-xl border bg-card empty:hidden">
        {items.map((item) => (
          <Version
            key={item.name}
            item={item}
            row={roll && item.name === toolNames[roll.tool] ? roll : undefined}
            stale={stale || (item.checked ?? book.attempt) < book.attempt}
          />
        ))}
      </ul>
    </section>
  );
}

function Check({ book }: { book: UpdateBook }) {
  const { stamp, failure } = useResource(updateWords);
  const check = useRun(bridge.api["updates.check"]);
  const updating = book.rolls?.some((r) => r.state === "updating");
  const label = book.checking && !updating ? "Started" : "Last attempt";
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {book.attempt ? label + " · " + stamp(book.attempt) : "Not checked yet"}
        </span>
        <Button variant="plain" disabled={book.checking} onClick={() => check.run({ input: {} })}>
          {updating ? "Updating…" : book.checking ? "Checking…" : "Check now"}
        </Button>
      </div>
      {book.error ? <p className="text-destructive">{failure(book)}</p> : null}
    </>
  );
}

/** Leave the sheet mounted when a fresh check clears the last issue. */
export function Updates({ more = false }: { more?: boolean }) {
  const book = useData(bridge.live.updates);
  const { headline } = useResource(updateWords);
  const { text: row, failed, end } = headline(book, more);
  const tone = more ? "" : " mb-4 rounded-xl border bg-card" + (failed ? " text-destructive" : "");

  return (
    <Sheet>
      {row ? (
        <SheetTrigger
          data-updates
          className={
            "flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted/60" +
            tone
          }
        >
          <span className="min-w-0 flex-1 truncate font-medium">{row}</span>
          {end ? (
            <RowEnd
              width="max-w-[65%]"
              className={failed ? "truncate text-xs text-destructive!" : "truncate text-xs"}
            >
              {end}
            </RowEnd>
          ) : null}
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </SheetTrigger>
      ) : null}
      <SheetContent
        side="right"
        data-updates-sheet
        className="overflow-y-auto px-4 pb-6 data-[side=right]:w-full data-[side=right]:sm:max-w-none data-[side=right]:lg:w-[30rem]"
      >
        <SheetHeader className="px-0 pb-0">
          <SheetTitle>Updates</SheetTitle>
        </SheetHeader>
        <Check book={book} />
        <MissingRoll book={book} />
        {book.places.map((place) => (
          <ServerUpdates key={place.id} place={place} book={book} />
        ))}
      </SheetContent>
    </Sheet>
  );
}
