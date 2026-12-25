import { useData, useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { LoginPlace } from "./account-contract";
import { oldLogins, reloadOld, watchOld } from "./account-reload";
import type { OldPlace } from "./account-reload-contract";
import { RowText } from "./one-row";

/**
 * After an account changed: how many open chats still run on the old login, and one button that reloads those at rest.
 * A chat that works is named, never stopped. Nothing to say: nothing shows.
 */
export function OldLogin({
  places,
  className = "",
}: {
  places: readonly LoginPlace[];
  className?: string;
}) {
  const old = useData(oldLogins, (book) => book.places).filter((one) =>
    // a reload would not bring the login that was set where the server uses another one now
    places.some(
      (place) => place.server === one.server && place.provider === one.provider && !place.other,
    ),
  );
  return (
    <>
      <Follow />
      {old.length ? <Line old={old} className={className} /> : null}
    </>
  );
}

/** Reads the old chats as it shows, then every 5 s while something may still change, one read at a time. */
function Follow() {
  const read = useRun(watchOld);
  const again = useData(oldLogins, (book) => book.again);
  return (
    <span
      hidden
      key={String(again)}
      ref={(node) => {
        if (!node) return;
        if (read.isIdle) read.run({ input: {} });
        if (!again) return;

        const timer = setInterval(() => {
          if (!document.hidden) read.run({ input: {} });
        }, 5000);
        return () => clearInterval(timer);
      }}
    />
  );
}

/** The line, the button for the chats at rest, and each chat the last press did not reload. */
function Line({ old, className }: { old: readonly OldPlace[]; className: string }) {
  const reload = useRun(reloadOld);
  const pending = reload.status === "pending";
  const chats = old.flatMap((one) => one.chats);
  const works = chats.filter((one) => !one.rest).map((one) => one.name);
  const rest = chats.length - works.length;

  const text =
    chats.length === 1 ? "1 open chat still uses" : chats.length + " open chats still use";
  const failed = reload.data?.failed.join(" ");
  return (
    <>
      <div
        data-old-login
        role="status"
        className={"flex min-h-14 items-center gap-3 py-2 text-sm " + className}
      >
        <RowText
          name={text + " the old login"}
          detail={works.length ? "After its turn: " + works.join(", ") : undefined}
        />
        {rest ? (
          <Button
            size="sm"
            variant="plain"
            className="shrink-0 max-lg:h-10"
            disabled={pending}
            onClick={() => {
              const input = old.map(({ server, provider }) => ({ server, provider }));
              reload.run({ input: { places: input } });
            }}
          >
            {pending ? <Spinner /> : null}
            {rest === 1 ? "Reload 1 chat" : "Reload " + rest + " chats"}
          </Button>
        ) : null}
      </div>
      {failed ? (
        <p role="alert" className={"pb-3 text-xs text-destructive " + className}>
          {failed}
        </p>
      ) : null}
    </>
  );
}
