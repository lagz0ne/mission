import { useData, useRun } from "@tinkered/react";
import { ChevronRight, CircleCheck, CircleDashed, CircleX } from "lucide-react";
import { memo, type ComponentType } from "react";

import { CopyBlock } from "@/components/copy";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { Elapsed } from "./elapsed";
import type { Line } from "./feed";
import { LinkFolder, LinkFrom } from "./links";
import { Subject } from "./permits";
import { openSubagent, subagentOf, subagents, subagentViews, type Subagent } from "./subagents";

// The agent's work in the chat, each kind in its own look: a tool call in one line that opens to what
// it did, the todo list, and the daemon's notes.

/** A tool call, as the timeline gives it. */
type Call = Extract<Line["item"], { type: "tool_call" }>;

/** What a tool call did, by its kind. */
type Detail = Call["detail"];

const icons = {
  running: CircleDashed,
  completed: CircleCheck,
  failed: CircleX,
  canceled: CircleX,
};

/** Text as a tool gave it: kept as written, scrolled when long, to copy whole (what a command printed, a file). */
function Out({ text }: { text: string }) {
  return text ? (
    <CopyBlock label="Copy output">
      <pre className="max-h-72 overflow-auto rounded-sm bg-terminal p-2 font-mono text-xs whitespace-pre-wrap break-words text-terminal-foreground">
        {text}
      </pre>
    </CopyBlock>
  ) : null;
}

/** A diff: what went in, in its colour, and what came out. */
function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-sm border p-2 font-mono text-xs">
      {text.split("\n").map((row, at) => (
        <span
          key={at}
          className={
            row.startsWith("+")
              ? "block bg-diff-add"
              : row.startsWith("-")
                ? "block bg-diff-remove"
                : "block"
          }
        >
          {row || " "}
        </span>
      ))}
    </pre>
  );
}

/** A note in small type, as a tool sums itself up. */
function Small({ text }: { text: string }) {
  return text ? <p className="font-mono text-xs text-muted-foreground">{text}</p> : null;
}

function Shell({ detail }: { detail: Detail }) {
  if (detail.type !== "shell") return null;
  const failed = detail.exitCode ? `exit ${detail.exitCode}` : "";
  return (
    <>
      <Out text={detail.output ?? ""} />
      <Small text={failed} />
    </>
  );
}

function Read({ detail }: { detail: Detail }) {
  return detail.type === "read" ? <Out text={detail.content ?? ""} /> : null;
}

function Edit({ detail }: { detail: Detail }) {
  if (detail.type !== "edit") return null;
  // no unified diff: what went out, then what came in
  const diff =
    detail.unifiedDiff ??
    [
      ...(detail.oldString ?? "").split("\n").map((row) => `-${row}`),
      ...(detail.newString ?? "").split("\n").map((row) => `+${row}`),
    ].join("\n");
  return diff ? <Diff text={diff} /> : null;
}

function Write({ detail }: { detail: Detail }) {
  return detail.type === "write" ? <Out text={detail.content ?? ""} /> : null;
}

function Search({ detail }: { detail: Detail }) {
  if (detail.type !== "search") return null;
  return (
    <>
      <Counts detail={detail} />
      {detail.webResults?.map((result) => (
        <a
          key={result.url}
          href={result.url}
          target="_blank"
          rel="noreferrer"
          className="text-xs underline"
        >
          {result.title}
        </a>
      ))}
      <Out text={detail.content ?? detail.filePaths?.join("\n") ?? ""} />
    </>
  );
}

/** What a search found, counted. */
function Counts({ detail }: { detail: Detail }) {
  if (detail.type !== "search") return null;
  const counts = [
    detail.numFiles === undefined ? "" : `${detail.numFiles} files`,
    detail.numMatches === undefined ? "" : `${detail.numMatches} matches`,
    detail.truncated ? "cut short" : "",
  ];
  return <Small text={counts.filter(Boolean).join(" · ")} />;
}

function Fetch({ detail }: { detail: Detail }) {
  if (detail.type !== "fetch") return null;
  return (
    <>
      <Small text={[detail.code, detail.codeText, detail.prompt].filter(Boolean).join(" · ")} />
      <Out text={detail.result ?? ""} />
    </>
  );
}

function Worktree({ detail }: { detail: Detail }) {
  if (detail.type !== "worktree_setup") return null;
  return (
    <>
      <Small text={`${detail.branchName} · ${detail.worktreePath}`} />
      {detail.commands.map((step) => (
        <Small key={step.index} text={`${step.status === "failed" ? "✗" : "·"} ${step.command}`} />
      ))}
      <Out text={detail.log} />
    </>
  );
}

/** What a sub-agent did, as its call tells it; who it is shows on its card, under the call. */
function SubAgent({ detail }: { detail: Detail }) {
  if (detail.type !== "sub_agent") return null;
  return (
    <>
      {detail.actions?.map((step) => (
        <Small key={step.index} text={`${step.toolName} ${step.summary ?? ""}`} />
      ))}
      <Out text={detail.log ?? ""} />
    </>
  );
}

function Text({ detail }: { detail: Detail }) {
  return detail.type === "plain_text" ? <Out text={detail.text ?? ""} /> : null;
}

function Plan({ detail }: { detail: Detail }) {
  return detail.type === "plan" ? <Markdown>{detail.text}</Markdown> : null;
}

function Unknown({ detail }: { detail: Detail }) {
  if (detail.type !== "unknown") return null;
  return <Out text={JSON.stringify({ input: detail.input, output: detail.output }, null, 2)} />;
}

/** Each kind of tool detail in its look; the type checker asks for one for each kind Paseo has. */
const views: Record<Detail["type"], ComponentType<{ detail: Detail }>> = {
  shell: Shell,
  read: Read,
  edit: Edit,
  write: Write,
  search: Search,
  fetch: Fetch,
  worktree_setup: Worktree,
  sub_agent: SubAgent,
  plain_text: Text,
  plan: Plan,
  unknown: Unknown,
};

/** A sub-agent's state in a word, and its icon's look. */
const said = { running: "running", completed: "done", failed: "failed", canceled: "canceled" };
const subagentIcons = { ...icons, running: Spinner };

/** What a sub-agent call tells of its sub-agent. */
type Sub = Extract<Detail, { type: "sub_agent" }>;

/**
 * A line of a sub-agent's own timeline: what it was asked, its words, a tool call. A line a read kept as it was draws
 * nothing again.
 */
const Said = memo(function Said({ line }: { line: Line }) {
  const item = line.item;
  // a sub-agent's own Agent call has no card yet: the store is the lead's
  if (item.type === "tool_call") return <CallLine line={line} />;
  if (item.type === "user_message") return <Out text={item.text} />;
  return item.type === "assistant_message" ? (
    <div className="text-sm">
      <Markdown>{item.text}</Markdown>
    </div>
  ) : null;
});

/** A sub-agent's own timeline, as its side panel shows it: oldest first, live while the panel shows. */
export function SubagentTimeline({ agent, id }: { agent: string; id: string }) {
  const view = useData(subagentViews.of({ agent, id }));
  // its own folder (a worktree) when the daemon says it: a file it names starts there
  const folder = useData(subagents.of({ agent, id }))?.cwd ?? "";
  if (!view) return null;
  switch (view.state) {
    case "reading":
      return <Small text="Reading its timeline…" />;
    case "failed":
      return <p className="text-xs text-destructive">{view.error}</p>;
    case "read":
      // a link in it opens as in its lead's chat (links.tsx), a file from the sub-agent's own folder
      return view.lines.length ? (
        <LinkFrom value={agent}>
          <LinkFolder value={folder}>
            <div className="flex flex-col gap-3">
              {view.lines.map((one) => (
                <Said key={one.id} line={one} />
              ))}
            </div>
          </LinkFolder>
        </LinkFrom>
      ) : (
        <Small text="Nothing in its timeline yet" />
      );
  }
}

/** Opens the side panel on the sub-agent's own timeline; a sub-agent with no id has none to read. */
function Opener({ agent, id }: { agent: string; id: string }) {
  const open = useRun(openSubagent);
  if (!id) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="-ml-2"
      disabled={open.status === "pending"}
      onClick={() => open.run({ input: { agent, id } })}
    >
      Open
    </Button>
  );
}

/**
 * The card's one line: its state, live from the daemon, its title (cut short), how long it runs or how it ended. A tap
 * opens the rest.
 */
function Head({ call, found, sub }: Omit<Props, "agent">) {
  const status = found ? found.status : call.status;
  const Icon = subagentIcons[status];
  return (
    <summary className="work-row focus-visible:outline-2 focus-visible:outline-ring flex cursor-pointer list-none items-center gap-2 text-muted-foreground [&::-webkit-details-marker]:hidden">
      <Icon
        aria-hidden
        data-status={status}
        className="size-3.5 shrink-0 data-[status=failed]:text-destructive"
      />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
        {found?.title || sub?.description || call.name}
      </span>
      <Took status={status} since={found?.createdAt ?? ""} />
      <ChevronRight
        data-chevron
        aria-hidden
        className="size-3.5 shrink-0 transition-transform group-open/subagent:rotate-90 motion-reduce:transition-none"
      />
    </summary>
  );
}

/** How long it runs (said "running" to a screen reader), or how it ended; a start that does not read: the word. */
function Took({ status, since }: { status: Subagent["status"]; since: string }) {
  return status === "running" && !Number.isNaN(Date.parse(since)) ? (
    <>
      <span className="sr-only">running</span>
      <Elapsed since={since} />
    </>
  ) : (
    <span className="shrink-0">{said[status]}</span>
  );
}

/** What the sub-agent was asked, and where it works. */
function About({ found, sub }: Pick<Props, "found" | "sub">) {
  return (
    <>
      <Small
        text={[sub?.subAgentType, sub?.description ?? found?.description]
          .filter(Boolean)
          .join(" · ")}
      />
      <Small text={[found?.subtitle, found?.cwd].filter(Boolean).join(" · ")} />
    </>
  );
}

type Props = { agent: string; call: Call; found: Subagent | null; sub: Sub | null };

/**
 * The card of a sub-agent: one line until a tap opens it (the human, 12-14: "Subagent should not showing too much space,
 * only show when expand"); open, what it was asked, where it works, and Open for its timeline in the side panel.
 */
function Card({ agent, call, found, sub }: Props) {
  const id = found ? found.id : (sub?.childSessionId ?? "");
  return (
    <details
      data-subagent={call.callId}
      // the list over the composer opens it and lights it a moment when it scrolls here (data-flash)
      className="group/subagent mt-1.5 ml-5.5 scroll-my-6 rounded-md border px-3 py-1.5 text-xs transition-shadow duration-300 data-flash:ring-2 data-flash:ring-ring motion-reduce:transition-none"
    >
      <Head call={call} found={found} sub={sub} />
      <div className="mt-1.5 flex flex-col gap-1">
        <About found={found} sub={sub} />
        <div className="flex">
          <Opener agent={agent} id={id} />
        </div>
      </div>
    </details>
  );
}

/**
 * The sub-agent an Agent call launched, in a card under the call (the human, 12-14: "Subagents dont seem to show up on
 * chat view"). `data-subagent` is the call's id, for the list over the composer to link to. A call that launched none
 * has no card.
 */
function Launched({ line, call }: { line: Line; call: Call }) {
  const id = useData(subagentOf({ agent: line.agent, call: call.callId }));
  const found = useData(subagents.of({ agent: line.agent, id })) ?? null;
  const sub = call.detail.type === "sub_agent" ? call.detail : null;
  if (!found && !sub) return null;
  return <Card agent={line.agent} call={call} found={found} sub={sub} />;
}

/** A tool call in one line: its state, its name, its subject. It opens to what the tool did, or its error. */
function CallLine({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "tool_call") return null;

  const Icon = icons[item.status];
  const View = views[item.detail.type];
  return (
    <details>
      <summary className="work-row focus-visible:outline-2 focus-visible:outline-ring flex cursor-pointer list-none items-center gap-2 font-mono text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
        <Icon className="size-3.5 shrink-0" />
        <span className="text-foreground">{item.name}</span>
        <Subject detail={item.detail} />
      </summary>
      <div className="mt-1.5 flex flex-col gap-1.5 pl-5.5">
        <View detail={item.detail} />
        {item.status === "failed" ? <Small text={String(item.error)} /> : null}
      </div>
    </details>
  );
}

/** A tool call of the chat; one that launched a sub-agent has the sub-agent's card under it. */
export function Tool({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "tool_call") return null;

  return (
    <div>
      <CallLine line={line} />
      <Launched line={line} call={item} />
    </div>
  );
}

/** The agent's todo list: what it does now in full, what is done struck through. */
export function Todo({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "todo" ? (
    <ul className="text-xs text-muted-foreground">
      {item.items.map((todo) => (
        <li
          key={todo.id ?? todo.text}
          className={
            todo.completed
              ? "line-through"
              : todo.status === "in_progress"
                ? "text-foreground"
                : undefined
          }
        >
          {todo.status === "in_progress" ? (todo.activeForm ?? todo.text) : todo.text}
        </li>
      ))}
    </ul>
  ) : null;
}

const tones = { info: "text-muted-foreground", warning: "text-signal-text", error: "text-destructive" };

/** A notice from the daemon, in the colour of its level. */
export function Notice({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "notification" ? (
    <p className={`text-xs ${tones[item.level]}`}>{item.message}</p>
  ) : null;
}

/** The agent's context, compacted: while it runs, then how much there was. */
export function Compaction({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "compaction") return null;

  const before = item.preTokens ? ` from ${Math.round(item.preTokens / 1000)}k tokens` : "";
  return (
    <p className="text-xs text-muted-foreground">
      {item.status === "loading" ? "Compacting the context…" : `Context compacted${before}`}
    </p>
  );
}

/** The agent moved to another provider or model, with what it carried over. */
export function Switch({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "provider_switch") return null;

  const to = [item.toProvider, item.toModel].filter(Boolean).join(" · ");
  const from = [item.fromProvider, item.fromModel].filter(Boolean).join(" · ");
  return (
    <p className="text-xs text-muted-foreground">
      Now on {to}, from {from}; {item.context.includedItems} items carried
    </p>
  );
}
