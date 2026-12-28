import { topOf } from "@repo/shared/answers.ts";
import { useNavigate } from "@tanstack/react-router";
import { data } from "@tinkered/core";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, MessageCircleQuestionMark, PinOff } from "lucide-react";
import { useCallback, useId, type ReactNode } from "react";

import { board } from "@/board";
import type { Question } from "@/board/contract";
import { Age } from "@/board/mission-row";
import { pinsShown } from "@/board/pins";
import {
  messages,
  movedQuestions,
  placeAwake,
  questionsShown,
  readMessage,
  undoQuestions,
  unpinQuestions,
} from "@/board/questions";
import { chatCard, chatChip } from "@/components/chat-chip";
import { Button } from "@/components/ui/button";
import { CardText } from "@/paseo/chat-screen";
import { follow } from "@/paseo/feed";
import { landing, marks } from "@/paseo/find";
import { Working, type Work } from "@/paseo/working";

import { panelShown, PinChip, PinPanel, PinUndo, QuestionSheet, showPanel } from "./pin-bar";

// The human's own questions over the message box (the human, 12-28: "if user ask a question and other messages coming
// in, make sure those questions and answered are pinned", then "answered question should be moved to unpinned"): the
// open ones are pinned, in a chip of their own beside the agents' pins. One that gets its answer leaves the pins with
// it, for Unpinned, in the same panel; there it stays to read.

/** Whose questions: the chat's key at the server, and the agent whose chat shows under them. */
export type Asked = { chat: string; agent: string };

/** `panel`: its id in the strip; `lead`: the chat that has one panel open at a time (pin-bar.tsx). */
type Bar = Asked & { panel: string; lead: string };

/** An answer the human did not open yet: not red, which says that a chat waits on them. */
function Fresh() {
  return (
    <span data-fresh className="size-1.5 shrink-0 rounded-full bg-foreground">
      <span className="sr-only">New answer</span>
    </span>
  );
}

/** The open questions, as a chip; with none open, the way to Unpinned: plain words, not a pin. */
export function QuestionChip({ chat, panel, lead }: Bar) {
  const { pinned, unpinned, fresh } = useData(questionsShown({ chat }));
  const open = useData(panelShown({ lead }));
  const show = useRun(showPanel);
  const many = pinned.length || unpinned.length;
  if (!many) return null;

  return (
    <button
      type="button"
      id={panel + "-chip"}
      data-question-chip={pinned.length ? "pinned" : "unpinned"}
      aria-expanded={open === panel}
      aria-controls={panel}
      onClick={() => show.run({ input: { id: open === panel ? "" : panel, lead } })}
      className={cn(
        chatChip,
        "aria-expanded:bg-muted",
        !pinned.length && "border-transparent bg-transparent text-muted-foreground",
      )}
    >
      {pinned.length ? (
        <>
          <MessageCircleQuestionMark aria-hidden className="size-3.5 shrink-0" />
          <span className="text-foreground">Your questions</span>
        </>
      ) : (
        "Unpinned"
      )}
      <span data-question-count className="tabular-nums">
        {many}
      </span>
      {fresh ? <Fresh /> : null}
    </button>
  );
}

/** What the human moved by hand last, while Undo brings it back; or why it did not move. */
export function QuestionUndo({ chat }: { chat: string }) {
  const moved = useData(movedQuestions.of({ chat }));
  const back = useRun(undoQuestions);
  if (!moved) return null;

  const many = moved.ids.length > 1 ? `${moved.ids.length} ` : "";
  return (
    <div data-question-undo role="status" className={cn(chatCard, "gap-1.5")}>
      {moved.state === "kept" ? (
        <span className="text-destructive">Not moved: {moved.why}</span>
      ) : (
        <>
          {many}
          {many ? "unpinned" : "Unpinned"}
          <button
            type="button"
            className="cursor-pointer font-medium text-foreground underline underline-offset-2"
            onClick={() => back.run({ input: { chat } })}
          >
            Undo
          </button>
        </>
      )}
    </div>
  );
}

type Place = NonNullable<Question["answer"]>;

/**
 * A message at its place, read from the chat as it shows, so only of an agent that is awake (placeAwake). `question`: the
 * human's words, as they were typed.
 */
function Message({ place, question = false }: { place: Place; question?: boolean }) {
  const { agent, server, epoch, seq } = place;
  const key = `${server} ${agent} ${epoch} ${seq}`;
  const read = useRun(readMessage);
  const message = useData(messages.of({ key }));
  const again = () => read.run({ input: { key, agent, server, epoch, seq } });

  const shown = useCallback(
    (node: HTMLElement | null) => {
      if (node) read.run({ input: { key, agent, server, epoch, seq } });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each place
    [key],
  );
  return (
    <div ref={shown}>
      {message?.state === "read" ? (
        <Said place={place} text={topOf(message.text).text} question={question} />
      ) : (
        <Unread state={message?.state} again={again} />
      )}
    </div>
  );
}

function Said({ place, text, question }: { place: Place; text: string; question: boolean }) {
  if (question) return <p className="break-words whitespace-pre-wrap">{text}</p>;
  // an answer as the chat draws it, cards too
  const id = `question:${place.server} ${place.agent} ${place.epoch} ${place.seq}`;
  return <CardText agent={place.agent} id={id} time={place.at} text={text} />;
}

/** Why a message does not show. */
function Unread({ state, again }: { state?: string; again: () => void }) {
  if (state === "gone") return <p>This message is not in the chat any more.</p>;
  if (state !== "failed") return <p>Reading…</p>;
  return (
    <p role="alert">
      The chat could not be read.{" "}
      <button
        type="button"
        className="cursor-pointer font-medium underline underline-offset-2"
        onClick={again}
      >
        Try again
      </button>
    </p>
  );
}

/**
 * Goes to a message in the chat: here, or in the chat of the agent that had it (a lead before this one). It can be tapped
 * once the message was found there; one of an agent that sleeps is not looked for, so only the chat's epoch is checked.
 */
function GoTo({
  place,
  agent,
  lead,
  onGo,
  children,
}: {
  place: Place;
  agent: string;
  lead: string;
  onGo?: () => void;
  children: ReactNode;
}) {
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  const there = useController(landing);
  const show = useRun(showPanel);
  const navigate = useNavigate();
  const { agent: its, server, epoch, seq } = place;
  const key = `${server} ${its} ${epoch} ${seq}`;
  const read = useRun(readMessage);
  const look = () => read.run({ input: { key, agent: its, server, epoch, seq } });
  const awake = useData(placeAwake({ agent: its, server }));
  const state = useData(messages.of({ key }))?.state;
  const shown = useCallback(
    (node: HTMLElement | null) => {
      if (node && awake) look();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each place
    [key, awake],
  );
  // a message that is gone has no place to go to
  if (state === "gone") return null;

  return (
    <Button
      type="button"
      variant="plain"
      size="sm"
      ref={shown}
      className="max-sm:h-9"
      disabled={awake && state !== "read" && state !== "failed"}
      onClick={() => {
        // it could not be read: once more, and then it can be gone to
        if (awake && state === "failed") return look();

        onGo?.();
        show.run({ input: { id: "", lead } });
        if (its === agent) return mark.go(chat, { kind: "found", seq, epoch }, "", agent);

        there.set({ agent: its, seq, epoch });
        if (server) {
          void navigate({ to: "/hosts/$server/a/$agent", params: { server, agent: its } });
        } else {
          void navigate({ to: "/agents/$agent", params: { agent: its } });
        }
      }}
    >
      {children}
    </Button>
  );
}

/** Its answer, or why there is none. */
function Answer({ question, agent, lead }: { question: Question; agent: string; lead: string }) {
  const { answer, missed, pinned } = question;
  if (answer) {
    return (
      <div data-question-answer className="flex flex-col gap-2 text-sm">
        <Message place={answer} />
      </div>
    );
  }
  // one in Unpinned waits for nothing: only a mark that names it alone still brings its answer
  if (!missed) {
    return (
      <p className="text-sm text-muted-foreground">
        {pinned ? "No answer yet" : "No matched answer"}
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
      No matched answer
      <GoTo place={missed} agent={agent} lead={lead}>
        See the reply after it
      </GoTo>
    </p>
  );
}

/** A question open: all its words, its answer, and what to do with it. */
function Open({ question, chat, agent, lead }: Asked & { question: Question; lead: string }) {
  const see = useRun(board.pins["question.seen"]);
  const { answer, missed, fresh, id } = question;
  const { agent: its, server } = answer ?? missed ?? question;
  const awake = useData(placeAwake({ agent: its, server }));
  // its answer is not new any more
  const onSeen = () => {
    if (fresh && answer) see.run({ input: { chat, id, agent: answer.agent, seq: answer.seq } });
  };
  const Shows = awake ? Told : Asleep;

  return (
    <div data-question-open className="flex flex-col gap-2.5 pt-1 pb-3">
      <Shows question={question} agent={agent} lead={lead} onSeen={onSeen}>
        {question.pinned ? <Unpin chat={chat} id={id} /> : null}
      </Shows>
    </div>
  );
}

type Opened = {
  question: Question;
  agent: string;
  lead: string;
  onSeen: () => void;
  children: ReactNode;
};

/** The words of a question and its answer, from the chat. An answer that shows is not new any more. */
function Told({ question, agent, lead, onSeen, children }: Opened) {
  const { answer, fresh, id } = question;
  const own = useData(placeAwake({ agent: question.agent, server: question.server }));
  const shown = useCallback(
    (node: HTMLElement | null) => {
      if (node) onSeen();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each new answer
    [id, fresh, answer?.agent, answer?.seq],
  );

  return (
    <>
      {question.cut && own ? (
        <div data-question-text className="text-sm">
          <Message place={question} question />
        </div>
      ) : null}
      <Answer question={question} agent={agent} lead={lead} />
      <div ref={shown} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <GoTo place={question} agent={agent} lead={lead}>
          Question in chat
        </GoTo>
        {answer ? (
          <GoTo place={answer} agent={agent} lead={lead}>
            Answer in chat
          </GoTo>
        ) : null}
        {children}
      </div>
    </>
  );
}

/** The same when the agent sleeps: its row has the words that are kept, and nothing is read until the human goes there. */
function Asleep({ question, agent, lead, onSeen, children }: Opened) {
  const { answer, missed, pinned } = question;
  const none = missed || !pinned ? "No matched answer" : "No answer yet";
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {answer ? "It has an answer. That agent is closed." : `${none}. That agent is closed.`}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <GoTo place={answer ?? missed ?? question} agent={agent} lead={lead} onGo={onSeen}>
          Read it in the chat
        </GoTo>
        {children}
      </div>
    </>
  );
}

function Unpin({ chat, id }: { chat: string; id: string }) {
  const off = useRun(unpinQuestions);
  return (
    <Button
      type="button"
      variant="plain"
      size="sm"
      className="ml-auto max-sm:h-9"
      onClick={() => off.run({ input: { chat, ids: [id] } })}
    >
      <PinOff />
      Unpin
    </Button>
  );
}

/** The question open in each panel; none chosen: the newest one that stands, or the only one there is; "": none. */
const openQuestion = data<Readonly<Record<string, string>>>({
  label: "chat.openQuestion",
  initial: {},
});

function Rows({
  questions,
  label,
  at,
  ...bar
}: Bar & { questions: readonly Question[]; label: string; at: string }) {
  const choose = useController(openQuestion);
  const { panel } = bar;
  return (
    <ol aria-label={label} className="divide-y">
      {questions.map((one) => (
        <li key={one.id} data-question-row={one.id}>
          <button
            type="button"
            aria-expanded={one.id === at}
            onClick={() =>
              choose.update((all) => ({ ...all, [panel]: one.id === at ? "" : one.id }))
            }
            className="group/question flex min-h-9 w-full cursor-pointer items-center gap-2 text-left text-sm"
          >
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground group-aria-expanded/question:rotate-90"
            />
            <span className="min-w-0 flex-1 truncate group-aria-expanded/question:py-2 group-aria-expanded/question:font-medium group-aria-expanded/question:break-words group-aria-expanded/question:whitespace-normal">
              {one.text}
              {one.cut ? "…" : ""}
            </span>
            {one.fresh ? <Fresh /> : null}
            <Age at={one.at} />
          </button>
          {one.id === at ? <Open {...bar} question={one} /> : null}
        </li>
      ))}
    </ol>
  );
}

type Listed = Bar & { questions: readonly Question[]; at: string };

/** The open questions; more than one leave with one tap. */
function Standing({ questions, ...bar }: Listed) {
  const off = useRun(unpinQuestions);
  const ids = questions.map((one) => one.id);
  if (ids.length === 0) return null;

  return (
    <>
      <Rows {...bar} label="Your questions" questions={questions} />
      {ids.length > 1 ? (
        <Button
          type="button"
          variant="plain"
          size="sm"
          className="mt-1 max-sm:h-9"
          onClick={() => off.run({ input: { chat: bar.chat, ids } })}
        >
          <PinOff />
          Unpin all
        </Button>
      ) : null}
    </>
  );
}

/** The pairs, and what the human took off. */
function Unpinned({ questions, under, ...bar }: Listed & { under: boolean }) {
  if (questions.length === 0) return null;

  return (
    <>
      <h3
        className={cn("text-xs font-medium text-muted-foreground", under && "mt-3 border-t pt-3")}
      >
        Unpinned
      </h3>
      <Rows {...bar} label="Unpinned" questions={questions} />
    </>
  );
}

/** The panel of the questions. */
export function QuestionPanel(bar: Bar) {
  const { pinned, unpinned } = useData(questionsShown({ chat: bar.chat }));
  const shown = useData(panelShown({ lead: bar.lead })) === bar.panel;
  const some = pinned.length + unpinned.length > 0;
  return (
    <div
      id={bar.panel}
      data-question-panel
      hidden={!shown || !some}
      className="min-h-0 overflow-y-auto overscroll-contain px-6 py-3 max-sm:px-3"
    >
      {shown ? <Lists {...bar} pinned={pinned} unpinned={unpinned} /> : null}
    </div>
  );
}

/** The open ones, then Unpinned. */
function Lists({
  pinned,
  unpinned,
  ...bar
}: Bar & { pinned: readonly Question[]; unpinned: readonly Question[] }) {
  const chosen = useData(openQuestion, (all) => all[bar.panel]);

  // the one the human chose while it is there ("": none); else the newest that stands, or the only one there is
  const all = [...pinned, ...unpinned];
  const known = chosen === "" || all.some((one) => one.id === chosen);
  const first = pinned.length > 0 || all.length === 1 ? all[0]?.id : "";
  const at = (known ? chosen : first) ?? "";
  return (
    <>
      <Standing {...bar} questions={pinned} at={at} />
      <Unpinned {...bar} questions={unpinned} at={at} under={pinned.length > 0} />
    </>
  );
}

/** The strip over the box of a chat with questions and nothing else: a doer's, full screen on a phone. */
export function QuestionDock({ chat, agent, work }: Asked & { work: Work }) {
  const panel = useId();
  const { pinned, unpinned } = useData(questionsShown({ chat }));
  const active = useData(panelShown({ lead: agent }));
  const bar = { chat, agent, panel, lead: agent };
  return (
    <div data-over-box className="min-w-0 shrink-0">
      <QuestionSheet
        active={active === panel && pinned.length + unpinned.length > 0 ? panel : ""}
        lead={agent}
        rail={
          <Working {...work}>
            <QuestionChip {...bar} />
            <QuestionUndo chat={chat} />
          </Working>
        }
      >
        <QuestionPanel {...bar} />
      </QuestionSheet>
    </div>
  );
}

/** The strip over the box of a chat with pins and no asks: a project's chat. */
export function PinDock({
  project,
  slug,
  lead,
  work,
}: {
  project: string;
  slug: string;
  lead: string;
  work: Work;
}) {
  const { pins } = useData(pinsShown({ project, slug }));
  const chat = `${project}/${slug}`;
  const { pinned, unpinned } = useData(questionsShown({ chat }));
  const panel = useId();
  const active = useData(panelShown({ lead }));
  const asked = { chat, agent: lead, lead, panel: `${panel}questions` };
  const shown =
    (active === panel && pins.length > 0) ||
    (active === asked.panel && pinned.length + unpinned.length > 0);

  return (
    <div data-over-box className="min-w-0 shrink-0">
      <QuestionSheet
        active={shown ? active : ""}
        lead={lead}
        rail={
          <Working {...work}>
            <PinChip project={project} slug={slug} pins={pins} panel={panel} lead={lead} />
            <PinUndo project={project} slug={slug} />
            <QuestionChip {...asked} />
            <QuestionUndo chat={chat} />
          </Working>
        }
      >
        <PinPanel project={project} slug={slug} pins={pins} panel={panel} lead={lead} />
        <QuestionPanel {...asked} />
      </QuestionSheet>
    </div>
  );
}
