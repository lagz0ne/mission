import { useResource } from "@tinkered/react";
import { cn } from "cn";
import { Fragment } from "react";

import { LinkedText } from "@/paseo/links";

import { askText } from "./ask-text";

// An ask as the human reads it, wherever it shows (the asks, a brief, the bar over a lead's chat, a road in a reply):
// the question, then each labelled part a row of its own with the pick marked, then the answer once there is one.

/** The rows of labelled parts: a label in small mono, its text beside it. */
const rows = "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm";

/** A row's label: the pick's in the signal colour, the rest muted. */
const labelLook = "pt-0.5 font-mono text-xs leading-5";

/**
 * An ask, to skim: the question in full weight, its context muted, then each labelled part (the pick, the options,
 * the reason, the cost) a row of its own, the pick marked (src/board/ask-text.ts). `small`: a size down, as in a brief.
 */
export function AskText({ text, small = false }: { text: string; small?: boolean }) {
  const read = useResource(askText).parts(text);
  return (
    <div data-ask-text className="flex flex-col gap-2.5 [&_a]:underline [&_a]:underline-offset-2">
      <p className={cn("break-words", small ? "text-sm leading-5" : "text-[15px] leading-6")}>
        {read.said.map((one, i) => (
          <Fragment key={i}>
            {i > 0 ? " " : null}
            <span className={one.asked ? "font-medium" : "text-muted-foreground"}>
              <LinkedText text={one.text} />
            </span>
          </Fragment>
        ))}
      </p>
      {read.parts.length > 0 ? (
        <dl className={rows}>
          {read.parts.map((one, i) => (
            <Fragment key={i}>
              <dt
                data-pick={one.pick ? "" : undefined}
                className={cn(labelLook, one.pick ? "text-signal-text" : "text-muted-foreground")}
              >
                {one.label}
              </dt>
              <dd className={cn("break-words", !one.pick && "text-muted-foreground")}>
                <LinkedText text={one.text} />
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

/** The human's answer under its ask, labelled as the ask's parts are; nothing before there is one. */
export function AnswerSaid({ text }: { text: string }) {
  return text ? (
    <dl data-answer-said className={rows}>
      <dt className={cn(labelLook, "text-muted-foreground")}>Answer</dt>
      <dd className="break-words whitespace-pre-wrap [&_a]:underline [&_a]:underline-offset-2">
        <LinkedText text={text} />
      </dd>
    </dl>
  ) : null;
}
