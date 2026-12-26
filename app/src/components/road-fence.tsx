import { minuteOf } from "@repo/shared/road-mark.ts";
import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";
import { Flag, TriangleAlert } from "lucide-react";
import { createContext, Fragment, use } from "react";

import { board } from "@/board";
import { AskText } from "@/board/ask-view";
import { LegIcon } from "@/board/road";
import { LinkedText, LinkFrom, ReportTime, typedLinks } from "@/paseo/links";

import { CopyButton } from "./copy";
import type { Crew, Hand, Road, RoadLeg } from "./report-text";

// A lead's report opens with `mission road` in a code fence (the human, 12-14: "given we control the output of
// mission ascii, are we able to magically convert that onto things that'll be renderered correctly on OUR ui"). It is
// read by report-text.ts and drawn here as the brief's road: the state icons say what the legend said. The text stays
// the source, so a terminal and an old chat read it as before; a line of no known form stands as text at its place.
// Depth (12-14): legs under a leg print on a rail (`  │ `) between a fork (`  ├─╮`) and a merge (`  ├─╯`). Drawn as a git
// graph: the trunk runs through the legs' icons, a branch forks off it to a lane of its own and merges back.

const PrintedRoad = createContext({ project: "", slug: "", when: "" });

function LegText({ leg }: { leg: RoadLeg }) {
  const from = use(LinkFrom);
  const cut = /((?:https?|paseo):\/\/\S*|(?<=\]\()\/\S*)…$/i.exec(leg.text)?.[1];
  if (!from || !cut) return <LinkedText printed text={leg.text} />;

  const { when } = use(PrintedRoad);
  const shown = /^(\d\d-\d\d \d\d:\d\d) UTC$/.exec(when)?.[1];
  const sent = Date.parse(use(ReportTime));
  const printed = shown ? minuteOf(shown, sent) : null;
  if (printed === null) return <LinkedText printed text={leg.text} />;
  return <CutLeg leg={leg} prefix={cut} printed={printed} />;
}

// A header gives only the minute. Even a same-state edit later in that minute
// could point to another terminal. Never guess a missing or ambiguous ending.
function CutLeg({ leg, prefix, printed }: { leg: RoadLeg; prefix: string; printed: number }) {
  const { project, slug } = use(PrintedRoad);
  const mission = useData(board.live.missions.of({ project, slug }));
  const links = useResource(typedLinks);
  const found = mission?.legs.find((one) => one.leg === leg.name && one.state === leg.state);
  if (!found?.textAt || !(Date.parse(found.textAt) <= printed)) {
    return <LinkedText printed text={leg.text} />;
  }

  const full = found.text;
  if (!full.startsWith(leg.text.slice(0, -1))) return <LinkedText printed text={leg.text} />;
  const matches = links.pieces(full).filter((one) => one.href.startsWith(prefix));
  return <LinkedText printed text={matches.length === 1 ? full : leg.text} />;
}

/** A line of no known form: as it was said. */
const plain = "text-xs break-words text-muted-foreground";

/** Names longer than this stand on a line of their own on a phone. */
const short = 13;

/** The road: its key and when, the bar and its tally, a line a leg (with what is indented under it). */
export function RoadFence({ road }: { road: Road }) {
  // the names' column is as wide as the longest one: the printer cuts them at 20 signs, a stream's name not at all
  const signs = road.legs.flatMap((one) => [
    one.name.length,
    ...one.steps.map((step) => step.stream.length),
    ...one.kids.flatMap((kid) => [
      kid.name.length + 3,
      ...kid.steps.map((step) => step.stream.length + 3),
    ]),
  ]);
  const longest = Math.min(23, Math.max(short, ...signs));
  const long = longest > short;
  const [project = "", slug = ""] = road.key.split("/");
  return (
    <figure
      data-road-fence
      className="@container my-2 overflow-hidden rounded-sm border bg-card [&_a]:underline [&_a]:underline-offset-2"
      // a sign of the names is 0.6 of their 12px
      ref={(figure) => figure?.style.setProperty("--name", `${longest * 0.45 + 0.15}rem`)}
    >
      <RoadHead road={road} />
      {road.crew ? <RoadCrew crew={road.crew} /> : null}
      {road.notes.map((one) => (
        <div key={one} data-note className="border-t px-3 py-2 text-sm break-words">
          <LinkedText text={one} />
        </div>
      ))}
      <PrintedRoad value={{ project, slug, when: road.when }}>
        <div role="list" className="relative border-t">
          <span
            aria-hidden="true"
            data-trunk
            className={cn(
              "absolute top-4 bottom-4 left-[18.5px] w-px bg-muted-foreground/30",
              // the last icon is beside its name, a line over its text
              long && "@max-md:bottom-9",
            )}
          />
          {road.legs.map((one, at) => (
            <Fragment key={at}>
              <FenceLeg leg={one} long={long} />
              {one.kids.length > 0 ? (
                <div role="group" data-branch className="relative">
                  <FenceRail />
                  {one.kids.map((kid, at) => (
                    <FenceLeg key={at} leg={kid} long={long} kid />
                  ))}
                </div>
              ) : null}
            </Fragment>
          ))}
        </div>
      </PrintedRoad>
      {road.foot.length > 0 ? (
        <div data-foot className="border-t px-3 py-2">
          {road.foot.map((one) => (
            <div key={one} className={plain}>
              <LinkedText text={one} />
            </div>
          ))}
        </div>
      ) : null}
    </figure>
  );
}

/** The road's key and when, then how far: the legs done of all (of the round, in a long run), the bar, the rest of the
 *  tally as said. */
function RoadHead({ road: { key, shown, when, count } }: { road: Road }) {
  return (
    <>
      <figcaption className="flex flex-wrap items-baseline gap-x-2 px-3 pt-2.5 pb-2 font-mono text-xs">
        <span className="font-medium text-foreground">{shown || key}</span>{" "}
        {shown ? <span className="text-muted-foreground">({key}) </span> : null}
        <span className="text-muted-foreground">road · {when}</span>
      </figcaption>
      {count ? (
        <div className="flex flex-col gap-1.5 px-3 pb-2.5 font-mono text-xs text-muted-foreground">
          <span className="flex items-center justify-between gap-2">
            <span>{count.round ? <span data-round>{count.round}</span> : "Progress"}</span>
            <span className="text-foreground tabular-nums">
              {count.done} of {count.all}
            </span>
          </span>
          <Bar done={count.done} all={count.all} />
          {count.said ? <span data-tally>{count.said}</span> : null}
        </div>
      ) : null}
    </>
  );
}

/** The mission's agents: how many doers of how many, each with how it is and where; its reviewer, and when its place is
 *  lost what the lead runs; the ones Mission gave no place, marked, with the commands to adopt or end them; then the
 *  human's chats, and how old the look is. */
function RoadCrew({ crew: { doers, reviewers, torn, strays, ways, said } }: { crew: Crew }) {
  return (
    <div data-crew className="flex flex-col gap-1 border-t px-3 py-2 text-xs text-muted-foreground">
      {doers ? (
        <>
          <div className="flex items-baseline justify-between gap-2 font-mono text-foreground">
            <span className="inline-block first-letter:uppercase">doers</span>
            <span data-doers className="tabular-nums">
              {doers.count} of {doers.all}
            </span>
          </div>
          {doers.who.map((one, at) => (
            <CrewHand key={at} hand={one} />
          ))}
        </>
      ) : null}
      {reviewers.length > 0 ? (
        <div className="mt-1 font-mono text-foreground first:mt-0">
          <span className="inline-block first-letter:uppercase">reviewer</span>
        </div>
      ) : null}
      {reviewers.map((one, at) => (
        <CrewHand key={at} hand={one} />
      ))}
      {torn ? (
        <div data-torn className="break-words text-signal-text">
          {torn}
        </div>
      ) : null}
      {strays.length > 0 ? (
        <div className="mt-1 flex items-center gap-1.5 font-mono font-medium text-signal-text first:mt-0">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="inline-block first-letter:uppercase">not registered</span>
        </div>
      ) : null}
      {strays.map((one, at) => (
        <CrewHand key={at} hand={one} stray />
      ))}
      {ways.map(({ word, command }) => (
        <div key={word} data-way className="flex items-start gap-2">
          <span className="w-16 shrink-0 py-1">{word}</span>
          <code className="min-w-0 flex-1 rounded-sm bg-muted px-1.5 py-1 font-mono text-[11px] break-words text-foreground">
            {command}
          </code>
          <CopyButton
            label={`Copy: ${word}`}
            text={() => command}
            className="min-w-6 cursor-pointer justify-center pointer-coarse:h-11 pointer-coarse:min-w-11"
          />
        </div>
      ))}
      {said.map((one) => (
        <div key={one} className="break-words">
          <LinkedText text={one} />
        </div>
      ))}
    </div>
  );
}

/** One agent: its id, then how it is and where. A host that did not answer, or no place, stands out. */
function CrewHand({ hand: { id, said, lost }, stray }: { hand: Hand; stray?: boolean }) {
  return (
    <div data-hand={id} data-stray={stray ? "" : undefined} className="flex items-baseline gap-2">
      <span className="w-16 shrink-0 font-mono text-foreground">{id}</span>
      <span className={cn("min-w-0 flex-1 break-words", lost && "text-signal-text")}>{said}</span>
    </div>
  );
}

/** How many legs are done, as a bar. */
export function Bar({ done, all }: { done: number; all: number }) {
  return (
    <div
      role="progressbar"
      aria-label="Legs done"
      aria-valuenow={done}
      aria-valuemax={all}
      className="h-1 overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full bg-foreground" style={{ width: `${(done / all) * 100 || 0}%` }} />
    </div>
  );
}

/** A branch's lane: it forks off the trunk, runs beside it under the legs of the branch, and merges back. */
function FenceRail() {
  return (
    <>
      <svg
        aria-hidden="true"
        viewBox="0 0 22 22"
        className="absolute -top-2 left-[18px] size-[22px] overflow-visible text-muted-foreground/30"
      >
        <path
          d="M1 0C1 12 21 8 21 22"
          fill="none"
          stroke="currentColor"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        aria-hidden="true"
        className="absolute top-3.5 bottom-3.5 left-[38.5px] w-px bg-muted-foreground/30"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 22 22"
        className="absolute -bottom-2 left-[18px] size-[22px] overflow-visible text-muted-foreground/30"
      >
        <path
          d="M21 0C21 14 1 10 1 22"
          fill="none"
          stroke="currentColor"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </>
  );
}

/** One leg in one line, as the brief's road: its state, its name, its text; under it its streams and its question. On a
 *  branch it sits on the branch's lane. */
function FenceLeg({ leg, long, kid }: { leg: RoadLeg; long: boolean; kid?: boolean }) {
  const { name, state, proof, now } = leg;
  return (
    <div
      role="listitem"
      data-fence-leg={name}
      data-state={state}
      title={proof}
      className={cn("relative py-1.5 pr-3", kid ? "pl-8" : "pl-3", now && "bg-muted/60")}
    >
      <div className="flex items-baseline gap-2.5">
        <FenceMark state={state} long={long} />
        <FenceSaid leg={leg} long={long} kid={kid} />
      </div>
      <FenceUnder leg={leg} long={long} kid={kid} />
    </div>
  );
}

/** A leg's icon, over the trunk (or its lane): the end's flag, or its state. */
function FenceMark({ state, long }: { state: RoadLeg["state"]; long: boolean }) {
  // beside the name, also where the name has a line of its own
  const at = cn("relative z-10 size-3.5 self-center bg-card", long && "@max-md:self-start");
  return state === "end" ? (
    <Flag aria-hidden="true" className={cn(at, "shrink-0 text-muted-foreground")} />
  ) : (
    <LegIcon state={state} className={cn(at, "rounded-full")} />
  );
}

/** A leg's name and text, then what stands at its end: a parent's tally, what it waits on, and now. The done legs folded
 *  into one line say how many. */
function FenceSaid({ leg, long, kid }: { leg: RoadLeg; long: boolean; kid?: boolean }) {
  const { name, text, tally, waits, now } = leg;
  if (name === "…") {
    return (
      <span title={text} className="font-mono text-xs text-muted-foreground">
        {text.replace(/\s*\(mission road .*\)$/, "")}
      </span>
    );
  }

  return (
    <span
      className={cn("flex min-w-0 flex-1 items-baseline gap-x-2.5", long && "@max-md:flex-wrap")}
    >
      <FenceName
        text={name}
        long={long}
        kid={kid}
        className={cn("text-xs", now ? "font-medium text-foreground" : "text-muted-foreground")}
      />
      <span
        data-said
        className="min-w-0 flex-1 truncate text-sm has-[a]:whitespace-normal has-[a]:wrap-anywhere"
      >
        <LegText leg={leg} />
      </span>
      {tally ? (
        <span
          data-tally-branch
          className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
        >
          {tally}
        </span>
      ) : null}
      {waits ? (
        <span
          data-waits
          className="max-w-[40%] shrink-0 truncate font-mono text-xs text-muted-foreground"
        >
          ⊘ {waits}
        </span>
      ) : null}
      {now ? (
        <span data-now className="shrink-0 font-mono text-xs text-leg-now">
          now
        </span>
      ) : null}
    </span>
  );
}

/** A leg's or a stream's name, in the names' column; on a phone with long names, on a line of its own. */
function FenceName({
  text,
  long,
  kid,
  className,
}: {
  text: string;
  long: boolean;
  kid?: boolean;
  className?: string;
}) {
  return (
    <span
      data-name
      title={text}
      className={cn(
        "shrink-0 truncate font-mono",
        // on a branch the name is 20px narrower, so the text keeps the trunk's column
        kid ? "w-[calc(var(--name)-20px)]" : "w-(--name)",
        long && "@max-md:w-full",
        className,
      )}
    >
      {text}
    </span>
  );
}

/** What is indented under a leg: an ask's question, read as an ask; lines of no known form; what it holds; its open
 *  streams, a line each, and how many more there are. */
function FenceUnder({
  leg: { asked, loose, holds, steps, more },
  long,
  kid,
}: {
  leg: RoadLeg;
  long: boolean;
  kid?: boolean;
}) {
  return (
    <>
      {asked ? (
        // the question, then its pick and each other part a row of its own (src/board/ask-view.tsx)
        <div data-asked className="mt-1 pl-6">
          <AskText text={asked} small />
        </div>
      ) : null}
      {loose.map((one, at) => (
        <div key={at} data-loose className={cn(plain, "mt-0.5 pl-6")}>
          <LinkedText text={one} />
        </div>
      ))}
      {holds ? (
        <span
          data-holds={holds.startsWith("shapes") ? "shapes" : "blocks"}
          className="mt-0.5 block pl-6 font-mono text-[11px] break-words text-muted-foreground"
        >
          {holds}
        </span>
      ) : null}
      {steps.map(({ stream, last, tag }, at) => (
        <span
          key={at}
          data-step
          className={cn(
            "mt-0.5 flex items-baseline gap-x-2.5 pl-6 font-mono text-[11px] text-muted-foreground",
            long && "@max-md:flex-wrap",
          )}
        >
          <FenceName text={stream} long={long} kid={kid} />
          <span className="min-w-0 flex-1 truncate has-[a]:whitespace-normal has-[a]:wrap-anywhere">
            <LinkedText printed text={last} />
          </span>
          <span className="shrink-0">{tag}</span>
        </span>
      ))}
      {more ? (
        <span data-more className="mt-0.5 block pl-6 font-mono text-[11px] text-muted-foreground">
          {more}
        </span>
      ) : null}
    </>
  );
}
