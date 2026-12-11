import { CircleCheck, CircleDashed, CircleX } from "lucide-react";
import type { ComponentType } from "react";

import { Markdown } from "@/components/markdown";

import type { Line } from "./feed";
import { Subject } from "./permits";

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

/** Text as a tool gave it: kept as written, scrolled when long. */
function Out({ text }: { text: string }) {
  return text ? (
    <pre className="max-h-72 overflow-auto rounded-sm bg-terminal p-2 font-mono text-xs whitespace-pre-wrap break-words text-terminal-foreground">
      {text}
    </pre>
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

function SubAgent({ detail }: { detail: Detail }) {
  if (detail.type !== "sub_agent") return null;
  return (
    <>
      <Small text={[detail.subAgentType, detail.description].filter(Boolean).join(" · ")} />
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

/** A tool call in one line: its state, its name, its subject. It opens to what the tool did, or its error. */
export function Tool({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "tool_call") return null;

  const Icon = icons[item.status];
  const View = views[item.detail.type];
  return (
    <details>
      <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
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

const tones = { info: "text-muted-foreground", warning: "text-signal", error: "text-destructive" };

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
