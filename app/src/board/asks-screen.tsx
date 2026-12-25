import { Link } from "@tanstack/react-router";
import { data, operation } from "@tinkered/core";
import { useData, useRun, useResource } from "@tinkered/react";
import { cn } from "cn";
import { Check, SendHorizontal } from "lucide-react";
import { memo } from "react";
import { z } from "zod/mini";

import { Button } from "@/components/ui/button";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { leadOf } from "@/paseo/lead-of";
import { Permits } from "@/paseo/permits";
import { TopBar } from "@/shell/top-bar";

import { answerAndKeep, keptAnswers } from "./answer-kept";
import { answerSays, unsent } from "./answered";
import { AnswerSaid, AskText } from "./ask-view";
import { answerMax, type Leg } from "./contract";
import { board } from "./index";
import { askKey, order, waitsOf } from "./list";
import { Age } from "./mission-row";
import { LegIcon } from "./road";

// Asks: what waits on the human, one block per ask leg. An answer goes on its leg, as `mission note`
// would, and to the mission's lead, as `mission send` would; then it leaves. One that was not sent stays, with why.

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
 * the ask (over the box, Blockers in the brief, Asks) shows the same draft, so a switch or a move loses no word; a new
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
export function Answer(props: { ask: AskOf; agent: string }) {
  const { project, slug, leg, since } = props.ask;
  // a run of its own for each ask: a caller keys its line by the leg's name alone, so another mission's leg of that
  // name, or the leg asked again (a new since), would show the last answer and its outcome under the new question
  return <AnswerTo key={[project, slug, leg, since].join("\n")} {...props} />;
}

/** Answer's body, for one ask: the run it sends, what it kept, and the box. */
function AnswerTo({ ask, agent }: { ask: AskOf; agent: string }) {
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

  return (
    <>
      <AnswerSaid text={kept} />
      {done ? (
        <p data-answered className="text-xs text-muted-foreground">
          Answered, waits on the lead
        </p>
      ) : null}
      <AnswerBox
        leg={ask.leg}
        draft={draft}
        onType={(text) => type.run({ input: { key, text } })}
        placeholder={done ? "Answer again" : agent ? "Answer" : "Answer, for its next lead"}
        pending={sending || send.status === "pending"}
        done={failed ?? send.data}
        onSend={(typed) => send.run({ input: { ...to, text: typed.trim(), agent, typed } })}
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
  onSend: (typed: string) => void;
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

/** One ask: its mission and leg, how long it waits, the question in full, and the answer box. */
function Ask({
  project,
  slug,
  leg,
  lead,
}: {
  project: string;
  slug: string;
  leg: Leg;
  lead: string;
}) {
  const ask = { project, slug, leg: leg.leg, since: leg.since, answered: leg.answered };
  return (
    <li
      data-ask={`${project}/${slug} ${leg.leg}`}
      className="flex flex-col gap-2 border-b px-6 py-3 max-sm:px-4"
    >
      <span className="flex items-center gap-3 text-sm">
        <Link
          to="/m/$project/$slug"
          params={{ project, slug }}
          className="truncate hover:underline"
        >
          <span className="text-muted-foreground">{project}/</span>
          <span className="font-medium">{slug}</span>
        </Link>
        <AskLeg name={leg.leg} done={false} className="gap-1.5 text-xs" icon="size-4" />
        <span className="ml-auto flex shrink-0 items-baseline">
          <Age at={leg.since} />
        </span>
      </span>
      <AskText text={leg.text} />
      <Answer ask={ask} agent={lead} />
    </li>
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

/** A mission's asks that wait on the human, in road order. It reads its own mission, so it draws again only when that changes. */
const MissionAsks = memo(function MissionAsks({
  project,
  slug,
}: {
  project: string;
  slug: string;
}) {
  const mission = useData(board.live.missions.of({ project, slug }));
  // its lead in Paseo: the agent labelled as this mission's lead, the newest one, awake or asleep; here, else on a
  // linked host (its answer goes there, through homes)
  const leads = useResource(leadOf);
  const farLeads = useData(bridge.live.farLeads.where({}));
  const reach = useData(bridge.live.reach);
  const pick = useData(
    agents,
    (list) => leads.of({ project, slug, agents: list, far: farLeads, reach }),
    leads.same,
  );
  const lead = pick.kind === "one" ? pick.lead.agent.id : "";
  const waits = useResource(waitsOf);
  const open = useData(unsent);

  return (mission ? waits(mission, open) : []).map((leg) => (
    <Ask key={leg.leg} project={project} slug={slug} leg={leg} lead={lead} />
  ));
});

/** An agent that waits on a permission: its name, to its chat, and each permission with its answers. */
const AgentAsks = memo(function AgentAsks({ agent }: { agent: string }) {
  const here = useData(agents, (list) => list.find((one) => one.id === agent)?.title ?? "");
  // a far lead or doer: its chat is through its host
  const farLead = useData(bridge.live.farLeads.of({ id: agent }));
  const farDoer = useData(bridge.live.farDoers.of({ id: agent }));
  const far = farLead ?? farDoer;

  const title = here || far?.agent.title || agent;
  const link = "truncate text-sm font-medium hover:underline";
  return (
    <li data-agent-ask={agent} className="flex flex-col gap-2 border-b px-6 py-3 max-sm:px-4">
      {far ? (
        <Link to="/hosts/$server/a/$agent" params={{ server: far.server, agent }} className={link}>
          {title}
        </Link>
      ) : (
        <Link to="/agents/$agent" params={{ agent }} className={link}>
          {title}
        </Link>
      )}
      <Permits agent={agent} />
    </li>
  );
});

/** The agents that wait on a permission, the newest first; nothing when none waits. */
function Permissions() {
  const here = useData(agents, (list) =>
    list
      .filter((one) => one.asks?.length)
      .map((one) => one.id)
      .join(" "),
  );

  // the far leads and doers that wait, as their hosts' watches keep them
  const farDoers = useData(bridge.live.farDoers.where({}));
  const far = [...useData(bridge.live.farLeads.where({})), ...farDoers]
    .filter((one) => one.agent.asks?.length)
    .map((one) => one.agent.id)
    .join(" ");
  const waiting = [here, far].filter(Boolean).join(" ");
  return waiting ? (
    <ul aria-label="Permissions">
      {waiting.split(" ").map((agent) => (
        <AgentAsks key={agent} agent={agent} />
      ))}
    </ul>
  ) : null;
}

/** Every ask: the agents that wait on a permission, then every road that waits, the newest ledger first. */
export function AsksScreen() {
  const lines = useData(order({ project: "all" }));
  const [state = "loading", , ...rows] = lines.split("\n");
  const waiting = rows.flatMap((line) => {
    const [band = "", project = "", slug = ""] = line.split(" ");
    return band === "asks" ? [{ project, slug }] : [];
  });

  return (
    <>
      <TopBar>
        <span className="flex items-center border-b border-foreground text-sm font-medium">
          Asks
        </span>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Permissions />
        {state === "fault" ? (
          <p className="px-6 py-3 text-sm text-destructive max-sm:px-4">
            The ledgers did not load.
          </p>
        ) : state === "loading" ? (
          <p aria-busy="true" className="px-6 py-3 text-sm text-muted-foreground max-sm:px-4">
            Loading…
          </p>
        ) : waiting.length === 0 ? (
          <p className="px-6 py-3 text-sm text-muted-foreground max-sm:px-4">
            No road waits on you.
          </p>
        ) : (
          <ul aria-label="Asks">
            {waiting.map((one) => (
              <MissionAsks
                key={`${one.project}/${one.slug}`}
                project={one.project}
                slug={one.slug}
              />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
