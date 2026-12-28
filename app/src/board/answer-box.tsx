import { data, operation } from "@tinkered/core";
import { useData, useRun, useResource } from "@tinkered/react";
import { cn } from "cn";
import { Check, SendHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { z } from "zod/mini";

import { tap } from "@/components/tap";
import { Button } from "@/components/ui/button";

import { answerAndKeep, keptAnswers } from "./answer-kept";
import { answerDrafts, answerSays, unsent } from "./answered";
import { AnswerSaid } from "./ask-view";
import { answerMax } from "./contract";
import { askKey } from "./list";
import { LegIcon } from "./road";

// The box an ask is answered in, where its mission's chat and brief show it (the human, 12-25, took the Asks screen off:
// "remove the screen, keep the numbers on the projects"). An answer goes on its leg, as `mission note` would, and to the
// mission's lead, as `mission send` would.

/** What an answer came to: on the leg, sent too, or why not. */
type Done =
  | { kind: "noted" }
  | { kind: "sent" }
  | { kind: "refused"; why: string }
  | { kind: "failed"; error: string };

/** What became of an answer, in a word or the reason it did not go. */
function Outcome({ done }: { done: Done }) {
  const text =
    done.kind === "refused"
      ? done.why
      : done.kind === "failed"
        ? `On the leg; not sent: ${done.error}`
        : { noted: "On the leg, for its next lead", sent: "Sent" }[done.kind];
  return (
    <span
      className={cn(
        "self-center font-mono text-xs text-muted-foreground",
        (done.kind === "refused" || done.kind === "failed") && "font-sans text-destructive",
      )}
    >
      {text}
    </span>
  );
}

/** An ask an answer goes to: its mission, its leg, and when the leg was asked. */
type AskKey = { project: string; slug: string; leg: string; since: string };

/** An ask as its leg says it: its key, and when its answer came (the server's answered; none when none). */
export type AskOf = AskKey & { answered?: string };

/** The asks whose answer is on its way, by the same key: every box of the ask waits, so none sends it twice. */
const answerSending = data<readonly string[]>({ label: "board.answerSending", initial: [] });

/** Keeps what is typed for an ask (none: no draft). */
const draftAnswer = operation({
  label: "board.answer.draft",
  input: z.object({ key: z.string(), text: z.string() }),
  depends: { drafts: answerDrafts.controller },
  run: ({ drafts }, { input }) => {
    drafts.update((all) => ({ ...all, [input.key]: input.text }));
    return input.text;
  },
});

/** Clear only the text submitted. A retry of an older answer leaves a new draft alone. */
const answerFromDraft = operation({
  label: "board.answer.fromDraft",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    leg: z.string(),
    since: z.string(),
    text: z.string(),
    agent: z.string(),
    /** the draft as it was sent: one typed on while the send ran is newer, and stays */
    typed: z.string(),
  }),
  depends: {
    send: answerAndKeep,
    drafts: answerDrafts.controller,
    keyOf: askKey,
    sending: answerSending.controller,
  },
  run: async ({ send, drafts, sending, keyOf }, { input }) => {
    const { typed, ...answer } = input;
    const key = keyOf(input);
    if (sending.get().includes(key)) return;

    sending.update((all) => [...all, key]);
    if (drafts.get()[key] === typed) {
      drafts.update((all) =>
        Object.fromEntries(Object.entries(all).filter(([one]) => one !== key)),
      );
    }
    try {
      return await send.run({ input: answer });
    } finally {
      sending.update((all) => all.filter((one) => one !== key));
    }
  },
});

/**
 * The answer, then the box: Enter sends, Shift+Enter breaks the line. The answer goes on the leg, then to the lead
 * (`agent`) when one runs; with none, the next lead finds it there. Once on the leg it stays in sight, labelled, under
 * the question. Answered (answerSays) says it waits on the lead; a linked pin becomes read-only. Ordinary asks keep their box.
 */
type AnswerProps = {
  pinned?: boolean;
  ask: AskOf;
  agent: string;
  children?: ReactNode;
  onSent?: () => void;
};

export function Answer(props: AnswerProps) {
  const { project, slug, leg, since } = props.ask;
  // a run of its own for each ask: a caller keys its line by the leg's name alone, so another mission's leg of that
  // name, or the leg asked again (a new since), would show the last answer and its outcome under the new question
  return <AnswerTo key={[project, slug, leg, since].join("\n")} {...props} />;
}

/** Answer's body, for one ask: the run it sends, what it kept, and the box. */
function AnswerTo({ pinned, ask, agent, children, onSent }: AnswerProps) {
  const says = useResource(answerSays);
  const open = useData(unsent);
  const done = says.shown(ask, open);
  const keyOf = useResource(askKey);
  // what the last send came to when it failed, from whichever box it went
  const held = open.find((one) => one.key === keyOf(ask));

  const { answered: _at, ...to } = ask;
  const send = useRun(answerFromDraft);
  const type = useRun(draftAnswer);
  // what is typed for this ask, kept by ask: the same in each place that shows it
  const key = keyOf(ask);
  const deliveryState = () => {
    const done = send.data;
    if (held?.failed) {
      return { retry: held.text, done: held.failed, restored: held.text };
    }
    return {
      retry: undefined,
      done: done?.kind === "sent" || done?.kind === "noted" ? done : undefined,
      restored: "",
    };
  };

  const { retry, done: result, restored } = deliveryState();
  const draft = useData(answerDrafts, (all) => all[key] ?? restored);
  const submit = (typed: string) => {
    send.run({ input: { ...to, text: typed.trim(), agent, typed } });
    onSent?.();
  };
  // on its way from any box of this ask: this one waits too
  const sending = useData(answerSending, (all) => all.includes(key));
  // the last text the leg kept for this ask: a refused resend leaves it, a newer kept one takes its place
  const kept = useData(keptAnswers.of(to))?.text ?? "";

  const readOnly = () => pinned && done && !retry;
  const placeholder = () =>
    done ? "Answer again" : agent ? "Answer" : "Answer, for its next lead";
  const history = (
    <>
      <AnswerSaid text={kept} />
      {done ? (
        <p data-answered className="text-xs text-muted-foreground">
          Answered, waits on the lead
        </p>
      ) : null}
    </>
  );
  return (
    <>
      {children ? (
        <div
          data-question-scroll
          className="flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain px-6 py-3 max-sm:px-3"
        >
          {children}
          {history}
        </div>
      ) : (
        history
      )}
      {readOnly() ? null : (
        <AnswerBox
          leg={ask.leg}
          draft={draft}
          onType={(text) => type.run({ input: { key, text } })}
          placeholder={placeholder()}
          pending={sending || send.status === "pending"}
          done={result}
          retry={retry}
          onSend={submit}
        />
      )}
    </>
  );
}

/** The box to answer in, its send button and what came of the last answer. */
export function AnswerBox(props: {
  leg: string;
  /** what is typed, kept by ask (answerDrafts) */
  draft: string;
  onType: (text: string) => void;
  placeholder: string;
  pending: boolean;
  done: Done | undefined;
  /** sends the draft as typed (the answer is it, trimmed) */
  retry?: string;
  onSend: (typed: string) => void;
}) {
  const press = useResource(tap);
  return (
    <form
      className="flex min-w-0 flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        // Read the field itself, including the last keystroke before submit.
        const value = new FormData(event.currentTarget).get("text");
        const typed = typeof value === "string" ? value : "";
        // one send at a time: Enter again while it runs sends nothing twice
        if (!typed.trim() || props.pending) return;

        props.onSend(typed);
      }}
    >
      <textarea
        name="text"
        rows={1}
        maxLength={answerMax}
        aria-label={`Answer ${props.leg}`}
        placeholder={props.placeholder}
        value={props.draft}
        onChange={(event) => props.onType(event.currentTarget.value)}
        className="field-sizing-content max-h-[min(12rem,25dvh)] min-h-9 min-w-0 flex-1 resize-none rounded-md border bg-transparent px-3 py-2 text-sm"
        onKeyDown={(event) => {
          // on a phone, Enter is a new line; the send button sends
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          if (matchMedia("(pointer: coarse)").matches) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <Button
        ref={press}
        type="submit"
        size="icon"
        aria-label="Send"
        disabled={props.pending}
        // the box keeps the focus until the answer goes, so a phone's keyboard does not move the button
        onMouseDown={(event) => event.preventDefault()}
      >
        <SendHorizontal />
      </Button>
      {props.retry && props.done ? (
        <div
          role="alert"
          className="flex max-h-28 w-full flex-col items-start gap-1 overflow-y-auto text-sm [overflow-wrap:anywhere]"
        >
          {props.draft.trim() !== props.retry ? <p>Not sent: {props.retry}</p> : null}
          <div className="flex w-full items-center justify-between gap-2">
            <Outcome done={props.done} />
            <Button
              ref={press}
              type="button"
              size="sm"
              variant="plain"
              disabled={props.pending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => props.retry && props.onSend(props.retry)}
            >
              Try again
            </Button>
          </div>
        </div>
      ) : props.done ? (
        <Outcome done={props.done} />
      ) : null}
    </form>
  );
}

/**
 * An ask's leg on its row: red with the ask's mark while it waits on the human; answered, a quiet check and a muted name
 * (red means it waits on the human, b-answered). Asked again, it is red again. `quiet`: a retired mission's, which waits
 * for its next lead: its own mark, not in red.
 */
export function AskLeg(props: {
  name: string;
  done: boolean;
  quiet?: boolean;
  className: string;
  icon: string;
}) {
  return (
    <span
      data-ask-leg={props.done ? "answered" : "open"}
      className={cn(
        "flex min-w-0 items-center font-mono",
        props.done || props.quiet ? "text-muted-foreground" : "text-signal-text",
        props.className,
      )}
    >
      {props.done ? (
        <Check aria-hidden="true" className={cn("shrink-0", props.icon)} />
      ) : (
        <LegIcon
          state="ask"
          className={cn(
            props.icon,
            props.quiet && "[--hue:var(--muted-foreground)] [--tint:transparent]",
          )}
        />
      )}
      <span className="min-w-0 truncate">{props.name}</span>
    </span>
  );
}

/** "Answered" at the right end of an ask's row, while it shows as answered (answerSays); else nothing. */
export function AnsweredMark({ ask }: { ask: AskOf }) {
  const says = useResource(answerSays);
  return says.shown(ask, useData(unsent)) ? (
    <span data-answered-mark className="text-xs text-foreground">
      Answered
    </span>
  ) : null;
}
