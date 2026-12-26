import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

import { bridge } from "./bridge";
import { RowEnd, serverNames } from "./one-row";
import type { UpdateBook, UpdateItem, UpdatePlace } from "./updates";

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
        const items = book.places.flatMap((p) => p.items).filter((item) => !item.absent);
        if (more) {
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
      stamp: (at: number) =>
        new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }),
    };
    return self;
  },
});

function Version({ item, stale }: { item: UpdateItem; stale: boolean }) {
  const { differs, stamp, facts } = useResource(updateWords);
  const versions = facts(item);
  const last = stale || item.error;

  return (
    <li className="space-y-1 px-4 py-3 wrap-anywhere">
      <div className="font-medium">{item.name}</div>
      {versions ? <p className="text-muted-foreground">{versions}</p> : null}
      {differs(item) ? <p>Installed and running versions differ</p> : null}
      {item.out ? <p>{item.out} is out</p> : null}
      {item.error ? <p className="text-destructive">{item.error}</p> : null}
      {item.checked && last ? (
        <p className="text-xs text-muted-foreground">Last known {stamp(item.checked)}</p>
      ) : null}
    </li>
  );
}

function ServerUpdates({ place, book }: { place: UpdatePlace; book: UpdateBook }) {
  const { heading } = useResource(updateWords);
  const name = heading(place, book);
  const stale = !!(book.error || place.error);
  const items = place.items.filter(
    (i) => !i.absent && (i.installed || i.running || i.out || i.checked || i.error),
  );
  if (!items.length) {
    if (!place.error && place.items.some((i) => i.absent)) return null;
    return (
      <p className="wrap-anywhere">
        {name} · {place.error || "Couldn’t read versions"}
      </p>
    );
  }

  return (
    <section className="space-y-2">
      <h3 className="font-semibold wrap-anywhere">{name}</h3>
      {place.error ? <p>{place.error}</p> : null}
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {items.map((item) => (
          <Version
            key={item.name}
            item={item}
            stale={stale || (item.checked ?? book.attempt) < book.attempt}
          />
        ))}
      </ul>
    </section>
  );
}

function Check({ book }: { book: UpdateBook }) {
  const { stamp } = useResource(updateWords);
  const check = useRun(bridge.api["updates.check"]);
  const label = book.checking ? "Started" : "Last check";
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {book.attempt ? label + " · " + stamp(book.attempt) : "Not checked yet"}
        </span>
        <Button variant="plain" disabled={book.checking} onClick={() => check.run({ input: {} })}>
          {book.checking ? "Checking…" : "Check now"}
        </Button>
      </div>
      {book.error ? <p className="text-destructive">{book.error}</p> : null}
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
            <RowEnd width="max-w-[65%]" className="truncate text-xs">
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
        {book.places.map((place) => (
          <ServerUpdates key={place.id} place={place} book={book} />
        ))}
      </SheetContent>
    </Sheet>
  );
}
