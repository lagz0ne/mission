import { useData, useResource, useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { FirstMove } from "./contract";
import {
  askRelease,
  type FirstLines,
  firstLines,
  firstViews,
  moveFirstDoer,
  readFirstDoer,
  releasing,
} from "./first-doer";
import { board } from "./index";

type Key = { project: string; slug: string };

/**
 * The first doer that Mission starts itself (contract v1), over the message box: how far it is, the reason in its own
 * words, and the moves its status allows. Nothing to say: nothing shows. It starts no doer.
 */
export function FirstDoer({ project, slug }: Key) {
  const mission = useData(board.live.missions.of({ project, slug }));
  return mission?.retired ? null : <OpenFirst project={project} slug={slug} />;
}

function OpenFirst({ project, slug }: Key) {
  const seen = useData(firstViews, (all) => all[`${project}/${slug}`]);
  const says = useResource(firstLines);
  const lines = seen ? says(seen) : undefined;
  return (
    <>
      <Follow project={project} slug={slug} every={says.every(seen)} />
      {lines ? (
        <section
          data-first-doer={lines.state}
          aria-label="First doer"
          className="mx-auto w-full max-w-[30rem] px-6 py-2 text-sm max-sm:px-3 md:max-w-3xl"
        >
          <Words lines={lines} />
          <Moves
            // what an older request was answered goes with it
            key={lines.request}
            project={project}
            slug={slug}
            moves={lines.moves}
            request={lines.request}
            revision={lines.revision}
          />
        </section>
      ) : null}
    </>
  );
}

/** How far the first doer is, the reason in its own words, and that this is old when nobody answers. */
function Words({ lines }: { lines: FirstLines }) {
  return (
    <div role="status" className="flex flex-col gap-0.5">
      <p className="flex items-center gap-2 font-medium">
        {lines.waits && !lines.stale ? <Spinner className="shrink-0" /> : null}
        {lines.title}
      </p>
      {lines.text ? (
        <p className="text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {lines.text}
        </p>
      ) : null}
      {lines.stale ? (
        <p className="text-xs text-muted-foreground">
          This is the last that is known. Its server or Mission's controller does not answer.
        </p>
      ) : null}
    </div>
  );
}

/** Reads it as the page shows, then again while something may still change; not in a hidden tab. */
function Follow({ project, slug, every }: Key & { every: number }) {
  const read = useRun(readFirstDoer);
  return (
    <span
      hidden
      key={`${project}/${slug} ${every}`}
      ref={(node) => {
        if (!node) return;
        if (read.isIdle) read.run({ input: { project, slug } });
        if (!every) return;

        const timer = setInterval(() => {
          if (!document.hidden) read.run({ input: { project, slug } });
        }, every);
        return () => clearInterval(timer);
      }}
    />
  );
}

const moveWords: Readonly<Record<FirstMove, string>> = {
  retry: "Retry",
  cancel: "Cancel the start",
  release: "Release",
};

/** The human's moves. Release asks first: the first launch may still make a doer. */
function Moves(props: Key & { moves: readonly FirstMove[]; request: string; revision: number }) {
  const { project, slug, moves, request, revision } = props;
  const go = useRun(moveFirstDoer);
  // for this state of this request only: after any change it asks again
  const mark = `${request} ${revision}`;
  const asks = useData(releasing, (open) => open === mark);
  const ask = useRun(askRelease);
  const busy = go.status === "pending";
  const run = (move: FirstMove) => go.run({ input: { project, slug, move, request, revision } });

  return (
    <>
      {asks ? (
        <div role="alert" className="flex flex-col gap-2 pt-2">
          <p className="text-xs">
            The original doer could still appear. Releasing may create a duplicate if you retry.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              className="max-lg:h-11"
              disabled={busy}
              onClick={() => run("release")}
            >
              Release anyway
            </Button>
            <Button
              size="sm"
              variant="plain"
              className="max-lg:h-11"
              disabled={busy}
              onClick={() => ask.run({ input: "" })}
            >
              Keep waiting
            </Button>
          </div>
        </div>
      ) : moves.length ? (
        <div className="flex flex-wrap gap-2 pt-2">
          {moves.map((move) => (
            <Button
              key={move}
              size="sm"
              variant="plain"
              className="max-lg:h-11"
              disabled={busy}
              onClick={() => (move === "release" ? ask.run({ input: mark }) : run(move))}
            >
              {moveWords[move]}
            </Button>
          ))}
        </div>
      ) : null}
      {go.data ? (
        <p role="alert" className="pt-1 text-xs text-destructive wrap-anywhere">
          {go.data}
        </p>
      ) : null}
    </>
  );
}
