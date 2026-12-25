import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { SquareTerminal } from "lucide-react";
import { lazy, Suspense, type MouseEvent } from "react";
import { z } from "zod/mini";

import { Button } from "@/components/ui/button";
import { TermName } from "@/terms/term-label";

import { bridge } from "./bridge";
import { agents } from "./chat";
import type { Permit } from "./contract";
import { homes } from "./homes";
import { hostViews } from "./hosts";
import { listKit, terminalList } from "./terminals";

// What an agent waits on the human for, answered here: in its chat. A tool shows what it
// will run, a plan shows the plan, a question shows its choices. The answer goes to the daemon through
// Mission's server; the ask leaves when the daemon says the agent no longer waits on it.

const Markdown = lazy(() => import("@/components/markdown").then((m) => ({ default: m.Markdown })));

/** A question as the agent asks it (Claude's AskUserQuestion; Paseo passes the input on as it came). */
const asking = z.object({
  questions: z.array(
    z.object({
      question: z.string(),
      header: z.optional(z.string()),
      multiSelect: z.optional(z.boolean()),
      options: z.array(z.object({ label: z.string(), description: z.optional(z.string()) })),
    }),
  ),
});

/** A plan to approve, as the agent gives it. */
const planned = z.object({ plan: z.string() });

/** The word for yes when a permission names its own answers none. */
const yes: Record<Permit["kind"], string> = {
  tool: "Allow",
  plan: "Approve",
  question: "Answer",
  mode: "Switch",
  other: "Allow",
};

/** What a permission is called when it has no title of its own and its tool's name says little. */
const called: Partial<Record<Permit["kind"], string>> = { plan: "Plan", question: "Question" };

/** How an answer the agent names looks: its main one, a plain one, or a refusal. */
const looks = { primary: "primary", secondary: "plain", danger: "danger" } as const;

/** A tool call's subject in a few words: the command, the file, the address, or the query. */
export function Subject({ detail }: { detail: object }) {
  const value = ["command", "filePath", "url", "query", "pattern"]
    .map((field): unknown => Reflect.get(detail, field))
    .find((each) => typeof each === "string");
  return <span className="truncate">{typeof value === "string" ? value : ""}</span>;
}

/** What the agent asks, by its kind: the questions with their choices, the plan, or what the tool runs. */
function Body({ permit }: { permit: Permit }) {
  const questions = asking.safeParse(permit.input);
  if (permit.kind === "question" && questions.success) {
    return questions.data.questions.map((one) => (
      <fieldset key={one.question} className="flex flex-col gap-1">
        <legend className="mb-1">{one.question}</legend>
        {one.options.map((option) => (
          <label key={option.label} className="flex items-baseline gap-2">
            <input
              type={one.multiSelect ? "checkbox" : "radio"}
              name={one.question}
              value={option.label}
              className="translate-y-0.5"
            />
            <span>
              {option.label}
              {option.description ? (
                <span className="text-muted-foreground"> · {option.description}</span>
              ) : null}
            </span>
          </label>
        ))}
      </fieldset>
    ));
  }

  const plan = planned.safeParse(permit.input);
  if (permit.kind === "plan" && plan.success) {
    return (
      <Suspense fallback={<p className="whitespace-pre-wrap">{plan.data.plan}</p>}>
        <Markdown>{plan.data.plan}</Markdown>
      </Suspense>
    );
  }

  return permit.detail ? (
    <p className="flex font-mono text-xs text-muted-foreground">
      <Subject detail={permit.detail} />
    </p>
  ) : null;
}

/** What the permission is: its title or tool, and what it says of itself. */
function Head({ permit }: { permit: Permit }) {
  return (
    <p className="flex items-baseline gap-2">
      <span className="size-2 shrink-0 self-center rounded-full bg-leg-ask" />
      <span className="font-medium">{permit.title ?? called[permit.kind] ?? permit.name}</span>
      {permit.description ? (
        <span className="truncate text-muted-foreground">{permit.description}</span>
      ) : null}
    </p>
  );
}

/** What became of an answer: sent, or why not. */
function Outcome({ done }: { done: { kind: "sent" } | { kind: "failed"; error: string } }) {
  return done.kind === "failed" ? (
    <span className="text-xs text-destructive">Not sent: {done.error}</span>
  ) : (
    <span className="font-mono text-xs text-muted-foreground">Sent</span>
  );
}

/** One permission: what it is, what it asks, and its answers. */
function Ask({ agent, permit }: { agent: string; permit: Permit }) {
  const answer = useRun(bridge.api["agent.permit"]);
  // an agent on another host: the answer goes to it
  const server = useData(homes)[agent];
  const named = permit.actions?.length ? permit.actions : null;
  const actions = named ?? [
    { id: "allow", label: yes[permit.kind], behavior: "allow", variant: "primary" } as const,
    { id: "deny", label: "Deny", behavior: "deny", variant: "danger" } as const,
  ];
  const questions = asking.safeParse(permit.input);
  const asked = permit.kind === "question" && questions.success ? questions.data.questions : [];

  // The button pressed names the answer; a question's choices come from the form around it.
  const send = (event: MouseEvent<HTMLButtonElement>) => {
    const action = actions.find((one) => one.id === event.currentTarget.value);
    if (!action) return;

    const form = new FormData(event.currentTarget.form ?? undefined);
    const answers = Object.fromEntries(
      asked.map((one) => [one.question, form.getAll(one.question).join(", ")]),
    );
    const picked = named ? { selectedActionId: action.id } : {};
    answer.run({
      input: {
        agent,
        server,
        request: permit.id,
        answer:
          action.behavior === "deny"
            ? { behavior: "deny", ...picked }
            : {
                behavior: "allow",
                ...picked,
                ...(asked.length ? { updatedInput: { answers } } : {}),
              },
      },
    });
  };

  return (
    <form
      data-permit={permit.id}
      className="flex flex-col gap-2 rounded-md border border-leg-ask/60 px-3 py-2 text-sm"
      onSubmit={(event) => event.preventDefault()}
    >
      <Head permit={permit} />
      <Body permit={permit} />
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => (
          <Button
            key={action.id}
            type="button"
            size="sm"
            value={action.id}
            variant={looks[action.variant ?? "secondary"]}
            disabled={answer.status === "pending"}
            onClick={send}
          >
            {action.label}
          </Button>
        ))}
        {answer.data ? <Outcome done={answer.data} /> : null}
      </div>
    </form>
  );
}

/** The permissions `agent` waits on, oldest first, and the terminal it waits in; nothing when it waits on none. */
export function Permits({ agent }: { agent: string }) {
  const home = useData(homes)[agent];
  const here = useData(agents, (list) => list.find((one) => one.id === agent)?.asks);

  // a far lead or doer: its live row, as the server watches its host (src/paseo/far.ts)
  const farLead = useData(bridge.live.farLeads.of({ id: agent }));
  const farDoer = useData(bridge.live.farDoers.of({ id: agent }));
  const far = [farLead, farDoer].find((one) => one && one.server === home)?.agent.asks;
  // another agent on another host: as that host's watch keeps it (src/paseo/hosts.ts)
  const there = useData(hostViews, (views) =>
    home === undefined ? undefined : views[home]?.agents.find((one) => one.id === agent)?.asks,
  );
  // the agent of its server: another server can have one of the same id
  const asks = home === undefined ? here : (far ?? there);

  return (
    <>
      <TermWait agent={agent} />
      {asks?.length ? (
        <div className="flex flex-col gap-2">
          {asks.map((permit) => (
            <Ask key={permit.id} agent={agent} permit={permit} />
          ))}
        </div>
      ) : null}
    </>
  );
}

/**
 * The terminal `agent` waits on the human in (a lead's `mission term`): it opens there, to type. Its workspace's
 * terminals are read when it shows, for this terminal; when they do not list it, the daemon is asked once about it, and
 * only its "Terminal not found" says it is gone: then it shows nothing. Not read yet (an older list of the workspace
 * does not count), no folder for the workspace, Paseo cannot list them, or the ask fails: the app cannot know, so the
 * link stays.
 */
function TermWait({ agent }: { agent: string }) {
  const here = useData(agents, (list) => list.find((one) => one.id === agent)?.terminal);
  // a far lead or doer (on a linked host): its terminal is on that host, and only that host can say it is gone
  const farLead = useData(bridge.live.farLeads.of({ id: agent }));
  const farDoer = useData(bridge.live.farDoers.of({ id: agent }));
  const home = useData(homes)[agent];
  const far = [farLead, farDoer].find((one) => one && one.server === home);
  if (home === undefined) return here ? <TermWaitAt term={here} /> : null;

  const there = far?.agent.terminal;
  // a far lead's workspace is not this daemon's: its folder is the lead's own
  return there ? <TermWaitAt term={there} server={far?.server} dir={far?.agent.cwd} /> : null;
}

/** A lead's wait in a terminal of this daemon, or with `server` of that host (its folder `dir`). */
function TermWaitAt({
  term,
  server,
  dir,
}: {
  term: { id: string; workspace: string; name: string };
  server?: string;
  dir?: string;
}) {
  const kit = useResource(listKit);
  const spaces = useData(bridge.live.workspaces.where({}));
  const key = `${server === undefined ? "" : `${server} `}${term.workspace} ${term.id}`;
  // gone only once the daemon that has it, asked for this terminal, says it has none
  const gone = useData(terminalList, (list) => list.heard[key] === "gone");
  const folder = dir ?? [...spaces].find((one) => one.id === term.workspace)?.dir ?? "";

  return (
    <div
      ref={kit.list(term.workspace, folder, term.id, server)}
      className={gone ? "hidden" : "contents"}
    >
      {gone ? null : <Wait term={term} server={server} />}
    </div>
  );
}

/** The link to the terminal a lead waits in; a far lead's names its host, so it opens there also after a reload. */
function Wait({
  term,
  server,
}: {
  term: { id: string; workspace: string; name: string };
  server?: string;
}) {
  return (
    <Link
      to="/terminals/$terminal"
      params={{ terminal: term.id }}
      search={{ space: term.workspace, ...(server ? { host: server } : {}) }}
      data-term-wait={term.id}
      className="flex items-center gap-2 border bg-card px-3 py-2 text-sm hover:bg-muted"
    >
      <SquareTerminal className="size-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate">
        Waits for you in a terminal: <TermName id={term.id} />
      </span>
      <span className="font-medium text-primary">Open</span>
    </Link>
  );
}
