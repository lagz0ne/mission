import { cn } from "cn";
import { Flag } from "lucide-react";
import { isValidElement, type ReactNode } from "react";

import { LegIcon } from "@/board/road";
import type { LegState } from "@/board/contract";

// A lead's report opens with `mission road` in a code fence (the human, 12-14: "given we control the output of
// mission ascii, are we able to magically convert that onto things that'll be renderered correctly on OUR ui"). Mission
// prints that text itself (server/core/ledger-cmds.ts roadLines), so its lines are known: the key and when, the bar
// and its tally, then a line a leg, its mark in two columns, its name, its text; under a leg, its open streams and an
// ask's question, indented. Drawn as the brief's road: the state icons say what the legend said. Anything else in a
// fence stays code; the text stays the source, so a terminal and an old chat read it as before.

/** The first line: `<project>/<slug> · road · <when>`. */
const head = /^(\S+\/\S+) · road · (.+)$/;

/** The second: the bar, how many of how many legs are done, then the rest as said. */
const tally = /^[█░]*\s+(\d+) of (\d+) legs done(?: · (.*))?$/;

/** A leg: its mark (two columns), its name, its text. */
const leg = /^ {2}(✔☺|✔\?|✔ |▶ |○ |\? |◎ ) (\S+)\s+(.*?)\s*$/;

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

/** A reply's code block: a `mission road` (no language named) draws as the road; any other stays code. */
export function Fence({ children, className }: { children?: ReactNode; className?: string }) {
  const code = isValidElement<{ children?: unknown; className?: string }>(children) ? children.props : {};
  const text = typeof code.children === "string" && !code.className ? code.children : "";
  return head.test(text.slice(0, text.indexOf("\n"))) ? (
    <RoadFence text={text} />
  ) : (
    <pre className={className}>{children}</pre>
  );
}

/** The road: its key and when, the bar and its tally, a line a leg (with what is indented under it). */
function RoadFence({ text }: { text: string }) {
  const lines = text.replace(/\n+$/, "").split("\n");

  // a leg's line, and the indented lines under it up to the next line that is not
  const legs = lines.flatMap((line, at) => {
    const end = lines.findIndex((one, past) => past > at && !one.startsWith("      "));
    return leg.test(line) ? [{ line, under: lines.slice(at + 1, end < 0 ? undefined : end) }] : [];
  });
  return (
    <figure data-road-fence className="my-2 overflow-hidden rounded-sm border bg-card">
      <FenceHead first={lines[0]} second={lines[1]} />
      <div role="list" className="border-t">
        {legs.map((one) => (
          <FenceLeg key={one.line} line={one.line} under={one.under} />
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

/** One leg in one line, as the brief's road: its state, its name, its text; under it its streams and its question. */
function FenceLeg({ line, under }: { line: string; under: string[] }) {
  const [, mark = "", name = "", said = ""] = leg.exec(line) ?? [];
  const what = marks.get(mark) ?? { state: "next" };
  const now = said.endsWith("◀ now");
  return (
    <div
      role="listitem"
      data-fence-leg={name}
      data-state={what.state}
      title={what.proof}
      className={cn("px-3 py-1.5", now && "bg-muted/60")}
    >
      <div className="flex items-baseline gap-2.5">
        {what.state === "end" ? (
          <Flag aria-hidden="true" className="size-3.5 shrink-0 self-center text-muted-foreground" />
        ) : (
          <LegIcon state={what.state} className="size-3.5 self-center" />
        )}
        <FenceSaid name={name} said={said} now={now} />
      </div>
      <FenceUnder lines={under} />
    </div>
  );
}

/** A leg's name and text; the done legs folded into one line say how many. */
function FenceSaid({ name, said, now }: { name: string; said: string; now: boolean }) {
  const text = said.replace(/\s*◀ now$/, "").replace(/^◀ /, "");
  return name === "…" ? (
    <span className="font-mono text-xs text-muted-foreground">{text.replace(/\s*\(mission road .*\)$/, "")}</span>
  ) : (
    <>
      <span
        className={cn(
          "w-24 shrink-0 truncate font-mono text-xs",
          now ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {name}
      </span>
      <span data-said className="min-w-0 flex-1 truncate text-sm">
        {text}
      </span>
      {now ? (
        <span data-now className="shrink-0 font-mono text-xs text-leg-now">
          now
        </span>
      ) : null}
    </>
  );
}

/** What is indented under a leg: its open streams, a line each; the rest (an ask's question) as one text. */
function FenceUnder({ lines }: { lines: string[] }) {
  const steps = lines.map((one) => one.trim()).filter((one) => one.startsWith("· "));
  const asked = lines
    .map((one) => one.trim())
    .filter((one) => one !== "" && !one.startsWith("· "))
    .join(" ");
  return (
    <>
      {asked ? (
        <span data-asked className="mt-1 block pl-6 text-sm">
          {asked}
        </span>
      ) : null}
      {steps.map((one) => {
        const [, stream = "", last = "", tag = ""] = /^· (\S+)\s+(.*?)\s*\[(.*)\]$/.exec(one) ?? [];
        return (
          <span key={one} data-step className="mt-0.5 flex items-baseline gap-2.5 pl-6 font-mono text-[11px] text-muted-foreground">
            <span className="w-24 shrink-0 truncate">{stream}</span>
            <span className="min-w-0 flex-1 truncate">{last}</span>
            <span className="shrink-0">{tag}</span>
          </span>
        );
      })}
    </>
  );
}
