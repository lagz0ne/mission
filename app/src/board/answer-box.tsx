import { data, operation } from "@tinkered/core";
import { useData, useRun, useResource } from "@tinkered/react";
import { cn } from "cn";
import { Check, SendHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { z } from "zod/mini";

import { Button } from "@/components/ui/button";

import { answerAndKeep, keptAnswers } from "./answer-kept";
import { answerSays, unsent } from "./answered";
import { AnswerSaid, AskText } from "./ask-view";
import { answerMax } from "./contract";
import { board } from "./index";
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

/**
 * The answers typed and not taken yet, by ask (its mission, leg and when it was asked, joined by new lines): every place that shows
 * the ask (over the box, Blockers in the brief) shows the same draft, so a switch or a move loses no word; a new
 * question on the same leg starts empty.
 */
const answerDrafts = data<Readonly<Record<string, string>>>({
  label: "board.answerDrafts",
  initial: {},
});

/** The asks whose answer is on its way, by the same key: every box of the ask waits, so none sends it twice. */
const answerSending = data<readonly string[]>({ label: "board.answerSending", initial: [] });

/** Keeps what is typed for an ask (none: no draft). */
const draftAnswer = operation({
  label: "board.answer.draft",
  input: z.object({ key: z.string(), text: z.string() }),
  depends: { drafts: answerDrafts.controller },
  run: ({ drafts }, { input }) => {
    drafts.update((all) => {
      const rest = Object.fromEntries(Object.entries(all).filter(([key]) => key !== input.key));
      return input.text ? { ...rest, [input.key]: input.text } : rest;
    });
    return input.text;
  },
});

/** Sends an answer (answerAndKeep); its draft goes once the answer is taken, and stays when the send fails. */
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
    sending: answerSending.controller,
  },
  run: async ({ send, drafts, sending }, { input }) => {
    const { typed, ...answer } = input;
    const key = [input.project, input.slug, input.leg, input.since].join("\n");
    sending.update((all) => [...all, key]);
    const done = await send
      .run({ input: answer })
      .finally(() => sending.update((all) => all.filter((one) => one !== key)));
    if (done.kind !== "noted" && done.kind !== "sent") return done;

    drafts.update((all) =>
      all[key] === typed
        ? Object.fromEntries(Object.entries(all).filter(([one]) => one !== key))
        : all,
    );
    return done;
  },
});

/**
 * The answer, then the box: Enter sends, Shift+Enter breaks the line. The answer goes on the leg, then to the lead
 * (`agent`) when one runs; with none, the next lead finds it there. Once on the leg it stays in sight, labelled, under
 * the question. Answered (answerSays) says it waits on the lead; the box stays, so the human can answer again.
 */
type AnswerProps = { ask: AskOf; agent: string; children?: ReactNode; onSent?: () => void };

export function Answer(props: AnswerProps) {
  const { project, slug, leg, since } = props.ask;
  // a run of its own for each ask: a caller keys its line by the leg's name alone, so another mission's leg of that
  // name, or the leg asked again (a new since), would show the last answer and its outcome under the new question
  return <AnswerTo key={[project, slug, leg, since].join("\n")} {...props} />;
}

/** Answer's body, for one ask: the run it sends, what it kept, and the box. */
function AnswerTo({ ask, agent, children, onSent }: AnswerProps) {
  const says = useResource(answerSays);
  const open = useData(unsent);
  const done = says.shown(ask, open);
  const keyOf = useResource(askKey);
  // what the last send came to when it failed, from whichever box it went
  const [failed] = open.flatMap((one) => (one.key === keyOf(ask) && one.failed) || []);
  const { answered: _at, ...to } = ask;
  const send = useRun(answerFromDraft);
  const type = useRun(draftAnswer);
  // what is typed for this ask, kept by ask: the same in each place that shows it
  const key = [ask.project, ask.slug, ask.leg, ask.since].join("\n");
  const draft = useData(answerDrafts, (all) => all[key] ?? "");
  // on its way from any box of this ask: this one waits too
  const sending = useData(answerSending, (all) => all.includes(key));
  // the last text the leg kept for this ask: a refused resend leaves it, a newer kept one takes its place
  const kept = useData(keptAnswers.of(to))?.text ?? "";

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
      <AnswerBox
        leg={ask.leg}
        draft={draft}
        onType={(text) => type.run({ input: { key, text } })}
        placeholder={placeholder()}
        pending={sending || send.status === "pending"}
        done={failed ?? send.data}
        onSend={(typed, form) => {
          void send
            .runAsync({ input: { ...to, text: typed.trim(), agent, typed } })
            .then((result) => {
              if (
                (result.kind === "sent" || result.kind === "noted") &&
                form.isConnected &&
                !form.closest("[hidden]")
              ) {
                onSent?.();
              }
            });
        }}
      />
    </>
  );
}

/** The box to answer in, its send button and what came of the last answer. */
function AnswerBox(props: {
  leg: string;
  /** what is typed, kept by ask (answerDrafts) */
  draft: string;
  onType: (text: string) => void;
  placeholder: string;
  pending: boolean;
  done: Done | undefined;
  /** sends the draft as typed (the answer is it, trimmed) */
  onSend: (typed: string, form: HTMLFormElement) => void;
}) {
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        // the field's own text (the draft, as typed), kept as the draft until the answer is taken (answerFromDraft)
        const value = new FormData(event.currentTarget).get("text");
        const typed = typeof value === "string" ? value : "";
        // one send at a time: Enter again while it runs sends nothing twice
        if (!typed.trim() || props.pending) return;

        props.onType(typed);
        props.onSend(typed, event.currentTarget);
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
        className="field-sizing-content max-h-48 min-h-9 flex-1 resize-none rounded-md border bg-transparent px-3 py-2 text-sm"
        onKeyDown={(event) => {
          // on a phone, Enter is a new line; the send button sends
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          if (matchMedia("(pointer: coarse)").matches) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <Button type="submit" size="icon" aria-label="Send" disabled={props.pending}>
        <SendHorizontal />
      </Button>
      {props.done ? <Outcome done={props.done} /> : null}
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
