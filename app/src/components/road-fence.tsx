import { cn } from "cn";
import { Flag } from "lucide-react";
import { Fragment, isValidElement, type ReactNode } from "react";

import { AskText } from "@/board/ask-view";
import type { LegState } from "@/board/contract";
import { LegIcon } from "@/board/road";
import { CopyBlock } from "@/components/copy";

// A lead's report opens with `mission road` in a code fence (the human, 12-14: "given we control the output of
// mission ascii, are we able to magically convert that onto things that'll be renderered correctly on OUR ui"). Mission
// prints that text itself (server/core/ledger-cmds.ts roadLines), so its lines are known: the key and when, the bar
// and its tally, then a line a leg, its mark in two columns, its name, its text; under a leg, its open streams and an
// ask's question, indented. Drawn as the brief's road: the state icons say what the legend said. Anything else in a
// fence stays code; the text stays the source, so a terminal and an old chat read it as before.
// Depth (12-14): legs under a leg print on a rail (`  │ `) between a fork (`  ├─╮`) and a merge (`  ├─╯`). Drawn as a git
// graph: the trunk runs through the legs' icons, a branch forks off it to a lane of its own and merges back.

/** The first line: `<project>/<slug> · road · <when>`. */
const head = /^(\S+\/\S+) · road · (.+)$/;

/** The second: the bar, how many of how many legs are done, then the rest as said. */
const tally = /^[█░]*\s+(\d+) of (\d+) legs done(?: · (.*))?$/;

/** A leg: its mark (two columns), its name, its text; on a branch, after the rail. */
const leg = /^ {2}(│ )?(✔☺|✔\?|✔ |▶ |○ |\? |◎ ) (\S+)\s+(.*?)\s*$/;

/** A line under a leg: indented, on the trunk or on a branch's rail. */
const below = /^( {6}| {2}│ {3})/;

/** What each mark says: the leg's state, and for a done one what proves it. */
const marks = new Map<string, { state: LegState | "end"; proof?: string }>([
  ["✔ ", { state: "done", proof: "a run passed" }],
  ["✔☺", { state: "done", proof: "the human's word" }],
  ["✔?", { state: "done", proof: "done, no run proves it" }],
  ["▶ ", { state: "now" }],
  ["○ ", { state: "next" }],
  ["? ", { state: "ask" }],
  ["◎ ", { state: "end" }],
]);

/** A reply's code block: a `mission road` (no language named) draws as the road; any other stays code, to copy. */
export function Fence({ children, className }: { children?: ReactNode; className?: string }) {
  const code = isValidElement<{ children?: unknown; className?: string }>(children)
    ? children.props
    : {};
  const text = typeof code.children === "string" && !code.className ? code.children : "";
  return head.test(text.slice(0, text.indexOf("\n"))) ? (
    <RoadFence text={text} />
  ) : (
    // past the block's own top margin (markdown.tsx: 0.5rem)
    <CopyBlock label="Copy code" top="top-3.5">
      <pre className={className}>{children}</pre>
    </CopyBlock>
  );
}

/** The road: its key and when, the bar and its tally, a line a leg (with what is indented under it). */
function RoadFence({ text }: { text: string }) {
  const lines = text.replace(/\n+$/, "").split("\n");

  // a leg's line, and the indented lines under it up to the next line that is not; a leg on a rail goes to the branch
  // of the leg before it
  type One = { line: string; under: string[]; kids: One[] };
  const legs: One[] = [];
  lines.forEach((line, at) => {
    const end = lines.findIndex((one, past) => past > at && !below.test(one));
    const one = { line, under: lines.slice(at + 1, end < 0 ? undefined : end), kids: [] };
    const parent = legs.at(-1);
    if (!leg.test(line)) return;
    if (leg.exec(line)?.[1] && parent) parent.kids.push(one);
    else legs.push(one);
  });
  return (
    <figure data-road-fence className="my-2 overflow-hidden rounded-sm border bg-card">
      <FenceHead first={lines[0]} second={lines[1]} />
      <div role="list" className="relative border-t">
        <span
          aria-hidden="true"
          data-trunk
          className="absolute top-4 bottom-4 left-[18.5px] w-px bg-muted-foreground/30"
        />
        {legs.map((one) => (
          <Fragment key={one.line}>
            <FenceLeg line={one.line} under={one.under} />
            {one.kids.length > 0 ? (
              <div role="group" data-branch className="relative">
                <FenceRail />
                {one.kids.map((kid) => (
                  <FenceLeg key={kid.line} line={kid.line} under={kid.under} kid />
                ))}
              </div>
            ) : null}
          </Fragment>
        ))}
      </div>
    </figure>
  );
}

/** The road's key and when, then how far: the legs done of all, the bar, the rest of the tally as said. */
function FenceHead({ first, second }: { first?: string; second?: string }) {
  const [, key, when] = head.exec(first ?? "") ?? [];
  const [, done, all, rest] = tally.exec(second ?? "") ?? ["", "0", "0", ""];
  const share = (Number(done) / Number(all)) * 100 || 0;
  return (
    <>
      <figcaption className="flex items-baseline gap-2 px-3 pt-2.5 font-mono text-xs">
        <span className="font-medium text-foreground">{key}</span>{" "}
        <span className="text-muted-foreground">road · {when}</span>
      </figcaption>
      <div className="flex flex-col gap-1.5 px-3 pt-2 pb-2.5 font-mono text-xs text-muted-foreground">
        <span className="flex items-center justify-between">
          <span>Progress</span>
          <span className="text-foreground tabular-nums">
            {done} of {all}
          </span>
        </span>
        <div
          role="progressbar"
          aria-label="Legs done"
          aria-valuenow={Number(done)}
          aria-valuemax={Number(all)}
          className="h-1 overflow-hidden rounded-full bg-muted"
        >
          <div className="h-full bg-foreground" style={{ width: `${share}%` }} />
        </div>
        {rest ? <span data-tally>{rest}</span> : null}
      </div>
    </>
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
function FenceLeg({ line, under, kid }: { line: string; under: string[]; kid?: boolean }) {
  const [, , mark = "", name = "", said = ""] = leg.exec(line) ?? [];
  const what = marks.get(mark) ?? { state: "next" };
  const now = said.endsWith("◀ now");
  return (
    <div
      role="listitem"
      data-fence-leg={name}
      data-state={what.state}
      title={what.proof}
      className={cn("relative py-1.5 pr-3", kid ? "pl-8" : "pl-3", now && "bg-muted/60")}
    >
      <div className="flex items-baseline gap-2.5">
        <FenceMark state={what.state} />
        <FenceSaid name={name} said={said} now={now} kid={kid} />
      </div>
      <FenceUnder lines={under} />
    </div>
  );
}

/** A leg's icon, over the trunk (or its lane): the end's flag, or its state. */
function FenceMark({ state }: { state: LegState | "end" }) {
  return state === "end" ? (
    <Flag
      aria-hidden="true"
      className="relative z-10 size-3.5 shrink-0 self-center bg-card text-muted-foreground"
    />
  ) : (
    <LegIcon state={state} className="relative z-10 size-3.5 self-center rounded-full bg-card" />
  );
}

/** A leg's name and text; the done legs folded into one line say how many. A parent's tally (`· 1 of 3`) and what a
 *  leg waits on (`· ⊘ waits on a`) come off the text and stand at its end. */
function FenceSaid({
  name,
  said,
  now,
  kid,
}: {
  name: string;
  said: string;
  now: boolean;
  kid?: boolean;
}) {
  const all = said.replace(/\s*◀ now$/, "").replace(/^◀ /, "");
  const waits = / · ⊘ (waits on .*)$/.exec(all);
  const rest = waits ? all.slice(0, waits.index) : all;

  const tally = / · (\d+ of \d+)$/.exec(rest);
  const text = tally ? rest.slice(0, tally.index) : rest;

  return name === "…" ? (
    <span className="font-mono text-xs text-muted-foreground">
      {text.replace(/\s*\(mission road .*\)$/, "")}
    </span>
  ) : (
    <>
      <span
        className={cn(
          // on a branch the name is 20px narrower, so the text keeps the trunk's column
          kid ? "w-[76px]" : "w-24",
          "shrink-0 truncate font-mono text-xs",
          now ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {name}
      </span>
      <span data-said className="min-w-0 flex-1 truncate text-sm">
        {text}
      </span>
      <FenceEnds tally={tally} waits={waits} now={now} />
    </>
  );
}

/** What stands at the end of a leg's line: a parent's tally, what it waits on, and now. */
function FenceEnds({
  tally,
  waits,
  now,
}: {
  tally: RegExpExecArray | null;
  waits: RegExpExecArray | null;
  now: boolean;
}) {
  return (
    <>
      {tally ? (
        <span
          data-tally-branch
          className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
        >
          {tally[1]}
        </span>
      ) : null}
      {waits ? (
        <span
          data-waits
          className="max-w-[40%] shrink-0 truncate font-mono text-xs text-muted-foreground"
        >
          ⊘ {waits[1]}
        </span>
      ) : null}
      {now ? (
        <span data-now className="shrink-0 font-mono text-xs text-leg-now">
          now
        </span>
      ) : null}
    </>
  );
}

/** What is indented under a leg: its open streams, a line each; what it holds (`blocks:`); the rest (an ask's question)
 *  read as an ask. A branch's rail comes off first. */
function FenceUnder({ lines }: { lines: string[] }) {
  const said = lines.map((one) => one.replace(/^ {2}│/, "").trim());
  const steps = said.filter((one) => one.startsWith("· "));
  const blocks = said.filter((one) => one.startsWith("blocks: "));
  const asked = said
    .filter((one) => one !== "" && !one.startsWith("· ") && !one.startsWith("blocks: "))
    .join(" ");
  return (
    <>
      {asked ? (
        // the question, then its pick and each other part a row of its own (src/board/ask-view.tsx)
        <div data-asked className="mt-1 pl-6">
          <AskText text={asked} small />
        </div>
      ) : null}
      {blocks.map((one) => (
        <span
          key={one}
          data-blocks
          className="mt-0.5 block truncate pl-6 font-mono text-[11px] text-muted-foreground"
        >
          {one}
        </span>
      ))}
      {steps.map((one) => {
        const [, stream = "", last = "", tag = ""] = /^· (\S+)\s+(.*?)\s*\[(.*)\]$/.exec(one) ?? [];
        return (
          <span
            key={one}
            data-step
            className="mt-0.5 flex items-baseline gap-2.5 pl-6 font-mono text-[11px] text-muted-foreground"
          >
            <span className="w-24 shrink-0 truncate">{stream}</span>
            <span className="min-w-0 flex-1 truncate">{last}</span>
            <span className="shrink-0">{tag}</span>
          </span>
        );
      })}
    </>
  );
}
