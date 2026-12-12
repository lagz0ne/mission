import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import {
  Archive,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  ImagePlus,
  ListEnd,
  SendHorizontal,
  Search,
  Slash,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { lazy, memo, Suspense, type ComponentType } from "react";

import { Markdown } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { TopBar } from "@/shell/top-bar";

import { AgentMenu, Fork, Rewind } from "./agent-menu";
import { bridge } from "./bridge";
import { agents } from "./chat";
import type { Agent, Feature } from "./contract";
import {
  attach,
  feeds,
  follow,
  order,
  pictures,
  say,
  shown,
  stepsOf,
  stop,
  unattach,
  type Block,
  type Line,
  type Picture,
} from "./feed";
import { find, finds, marks, step, toggleFind } from "./find";
import { NewAgent } from "./new-agent";
import { Permits } from "./permits";
import { ImportSession } from "./resume-screen";
import { Heading } from "./screens";
import { loadSlashes, slashes, unslashed, type Command } from "./slash";
import { running, type Of, type Running } from "./state";
import { Compaction, Notice, Switch, Todo, Tool } from "./timeline";
import { feature, loadModels, models, tune, unlisted, type Model } from "./tune";

// The chat loads with its route. A plugin's blocks load the plugin runtime, and only then.
const PluginFrame = lazy(() => import("./runtime").then((m) => ({ default: m.PluginFrame })));

const ComposerPills = lazy(() => import("./pills").then((m) => ({ default: m.ComposerPills })));

const ChatPanels = lazy(() => import("./panels").then((m) => ({ default: m.ChatPanels })));

const dots: Record<string, string> = {
  running: "bg-leg-now",
  error: "bg-destructive",
  initializing: "bg-leg-next",
};

/** An agent's state as a dot: running, needs the human, failed, or at rest. */
function Dot({ agent }: { agent: Agent }) {
  const tone = agent.attention ? "bg-leg-ask" : (dots[agent.status] ?? "bg-muted-foreground/40");
  return <span aria-label={agent.status} className={`size-2 shrink-0 rounded-full ${tone}`} />;
}

/** The daemon's agents, newest first; a row opens its chat. */
export function AgentsScreen() {
  const list = useData(agents);
  const out = useData(bridge.live.reach, (state) => state === "out");
  return (
    <>
      <TopBar
        actions={
          <>
            <Link
              to="/agents/archived"
              aria-label="Archived agents"
              className="grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Archive className="size-4" />
            </Link>
            <ImportSession />
            <NewAgent />
          </>
        }
      >
        <Heading>Agents</Heading>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto">
        {out ? (
          <Alert className="mx-6 mt-4 w-auto max-sm:mx-4">
            <AlertDescription>Paseo is out of reach.</AlertDescription>
          </Alert>
        ) : null}
        <ul className="divide-y">
          {list.map((agent) => (
            <li
              key={agent.id}
              className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto]"
            >
              <Link
                to="/agents/$agent"
                params={{ agent: agent.id }}
                className="flex h-11 items-center gap-3 px-6 hover:bg-muted max-sm:px-4"
              >
                <Dot agent={agent} />
                <span className="min-w-0 flex-1 truncate text-sm">{agent.title || "Untitled"}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{agent.project}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

/** One agent's chat: its name over its lines and the composer. */
export function ChatScreen({ agent }: { agent: string }) {
  const title = useData(agents, (list) => list.find((one) => one.id === agent)?.title ?? "");
  return (
    <>
      <TopBar actions={<ChatActions agent={agent} />}>
        <Heading>
          <Link to="/" className="font-normal text-muted-foreground hover:text-foreground">
            Chats
          </Link>
          <ChevronRight className="size-3.5 text-muted-foreground" />
          <span className="truncate">{title || "Agent"}</span>
        </Heading>
      </TopBar>
      <ChatBody agent={agent} />
    </>
  );
}

/** A chat's actions in its bar: the plugins' panels, when one has any, and the agent's menu. */
export function ChatActions({ agent }: { agent: string }) {
  const workspace = useData(
    agents,
    (list) => list.find((one) => one.id === agent)?.workspaceId ?? "",
  );
  const panels = useData(running, (all) =>
    Object.values(all).some((one) => one.items.some((item) => item.slot === "panel")),
  );
  return (
    <>
      {panels ? (
        <Suspense fallback={null}>
          <ChatPanels agent={agent} workspace={workspace} />
        </Suspense>
      ) : null}
      <FindButton agent={agent} />
      <AgentMenu agent={agent} />
    </>
  );
}

/** A chat's lines, newest at the bottom, and the composer. */
export function ChatBody({ agent }: { agent: string }) {
  // Reading the feed holds it: it follows the agent while this chat shows, and stops when it goes.
  void useData(follow({ agent }));
  const ids = useData(order({ agent }));
  const feed = useData(feeds.of({ agent }));
  return (
    <>
      <FindBar agent={agent} />
      {/* Reversed: the view keeps to the bottom as lines come, with no script. */}
      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-4 max-sm:gap-2.5 max-sm:px-3 max-sm:py-3">
          {feed?.state === "out" ? (
            <Alert>
              <AlertDescription>{feed.error}</AlertDescription>
            </Alert>
          ) : null}
          <Older agent={agent} />
          {ids ? (
            ids
              .split(" ")
              .map((run) =>
                run.includes(",") ? (
                  <Steps key={run.split(",")[0]} agent={agent} ids={run} />
                ) : (
                  <Row key={run} agent={agent} id={run} />
                ),
              )
          ) : feed ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No messages yet</EmptyTitle>
                <EmptyDescription>Write the first one below.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Spinner className="mx-auto" />
          )}
          <Permits agent={agent} />
          <Newest agent={agent} away={feed?.away ?? false} />
        </div>
      </div>
      <Composer agent={agent} />
    </>
  );
}

/** At the top while the daemon has items older than the chat's first line: a tap reads the page before it. */
export function Older({ agent }: { agent: string }) {
  const chat = useData(follow({ agent }));
  const older = useData(feeds.of({ agent }))?.older ?? "none";
  return older === "none" ? null : (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-older
      disabled={older === "reading"}
      className="mx-auto font-mono text-xs text-muted-foreground"
      onClick={() => void chat.then((feed) => feed.back())}
    >
      {older === "reading" ? "Reading…" : "Show older"}
    </Button>
  );
}

/** Find in the chat: opens its bar, or closes it. */
function FindButton({ agent }: { agent: string }) {
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Find in chat"
      onClick={() => {
        mark.clear();
        toggle.run({ input: { agent } });
      }}
    >
      <Search className="size-4" />
    </Button>
  );
}

/** The chat's find bar while open: what to look for, which match of how many, the one before or after, close. */
export function FindBar({ agent }: { agent: string }) {
  const found = useData(finds.of({ agent }));
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  const toggle = useRun(toggleFind);
  const search = useRun(find);
  const move = useRun(step);
  if (!found) return null;

  const count =
    found.state === "searching"
      ? "…"
      : found.state === "failed"
        ? found.error
        : found.hits.length
          ? `${found.at + 1}/${found.hits.length}`
          : found.state === "done"
            ? "No match"
            : "";
  return (
    <form
      data-find
      className="mx-auto flex w-full max-w-3xl items-center gap-1 border-b px-6 py-1.5 max-sm:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get("query");
        const query = typeof value === "string" ? value.trim() : "";
        if (!query) return;
        void search
          .runAsync({ input: { agent, query } })
          .then((answer) => mark.go(chat, answer, query));
      }}
    >
      <input
        name="query"
        aria-label="Find"
        placeholder="Find in chat"
        defaultValue={found.query}
        autoFocus
        className="min-w-0 flex-1 bg-transparent py-1 text-sm outline-none"
      />
      <span data-count className="font-mono text-xs text-muted-foreground">
        {count}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Older match"
        disabled={found.hits.length < 2}
        onClick={() =>
          void move
            .runAsync({ input: { agent, by: -1 } })
            .then((answer) => mark.go(chat, answer, found.query))
        }
      >
        <ChevronUp className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Newer match"
        disabled={found.hits.length < 2}
        onClick={() =>
          void move
            .runAsync({ input: { agent, by: 1 } })
            .then((answer) => mark.go(chat, answer, found.query))
        }
      >
        <ChevronDown className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Close find"
        onClick={() => {
          mark.clear();
          toggle.run({ input: { agent } });
        }}
      >
        <X className="size-4" />
      </Button>
    </form>
  );
}

/** Away at a find's match: back to the newest items, and what came meanwhile. */
export function Newest({ agent, away }: { agent: string; away: boolean }) {
  const chat = useData(follow({ agent }));
  const mark = useResource(marks);
  return away ? (
    <Button
      type="button"
      variant="plain"
      size="sm"
      data-newest
      className="mx-auto text-xs"
      onClick={() => {
        mark.clear();
        void chat.then((feed) => feed.open());
      }}
    >
      Back to newest
    </Button>
  ) : null;
}

/**
 * One line; it draws again only when its own item changes. Off screen, the browser skips it; a line with a menu open
 * (rewind, fork) is drawn whole, since the skip's containment would paint the next line over the menu.
 */
export const Row = memo(function Row({ agent, id }: { agent: string; id: string }) {
  const view = useData(shown({ agent, id }));
  switch (view.kind) {
    case "gone":
      return null;
    case "plain":
      return (
        <div
          data-at={id}
          className="[contain-intrinsic-size:auto_3rem] [content-visibility:auto] has-[details[open]]:[content-visibility:visible]"
        >
          <Plain line={view.line} />
        </div>
      );
    case "plugin":
      return (
        <div
          data-at={id}
          className="group flex flex-col gap-2 [contain-intrinsic-size:auto_6rem] [content-visibility:auto] has-[details[open]]:[content-visibility:visible]"
        >
          {view.blocks.map((block) => (
            <PluginBlock key={block.key} agent={agent} line={view.line} block={block} />
          ))}
          <ForkBar line={view.line} />
        </div>
      );
  }
});

/** A run of the agent's steps as one line: how many, which tools; a tap opens each. Closed, the browser lays out none. */
export const Steps = memo(function Steps({ agent, ids }: { agent: string; ids: string }) {
  const said = useData(stepsOf({ agent, ids }));
  return (
    <details
      data-steps
      className="group [contain-intrinsic-size:auto_1.25rem] [content-visibility:auto]"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 font-mono text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 transition-transform group-open:rotate-90" />
        {said}
      </summary>
      <div className="mt-2 flex flex-col gap-3 border-l pl-3">
        {ids.split(",").map((id) => (
          <Row key={id} agent={agent} id={id} />
        ))}
      </div>
    </details>
  );
});

/** The chat a fork began with, folded: Paseo sends it in the first message, before what the fork does. */
function History({ text }: { text: string }) {
  return text ? (
    <details data-history className="ml-auto max-w-[85%] text-xs text-muted-foreground">
      <summary className="cursor-pointer text-right select-none">
        Forked with the chat so far · {text.split("\n").length} lines
      </summary>
      <pre className="mt-1 max-h-96 overflow-auto font-mono whitespace-pre-wrap">{text}</pre>
    </details>
  ) : null;
}

/** A fork's history at the start of a message, and what follows it. */
const forked = /^<chat-history-summary>\n([^]*)\n<\/chat-history-summary>\n*([^]*)$/;

/** A message from the human; beside it on hover, rewind to before it. A fork's first message folds its history. */
function You({ line }: { line: Line }) {
  const item = line.item;
  if (item.type !== "user_message") return null;

  const [, history = "", said = item.text] = forked.exec(item.text) ?? [];
  return (
    <div className="flex flex-col gap-1">
      <History text={history} />
      <div className="group ml-auto flex w-fit max-w-[85%] items-start gap-1">
        {item.messageId ? (
          <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[details[open]]:opacity-100 max-sm:opacity-100">
            <Rewind agent={line.agent} message={item.messageId} />
          </div>
        ) : null}
        <div className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap">{said}</div>
      </div>
    </div>
  );
}

/** Under the agent's reply, drawn by Mission or by a plugin: fork the chat from here (on hover; always on a phone). */
function ForkBar({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "assistant_message" && item.messageId ? (
    <div className="flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[details[open]]:opacity-100 max-sm:opacity-100">
      <Fork agent={line.agent} message={item.messageId} />
    </div>
  ) : null;
}

/** A `ui` or `app` block: the Generative UI plugin draws it, when it runs in this tab. */
const generative = /^```(?:ui|app)[ \t]*$/m;

/** The agent's reply; under it, fork the chat from here. A Generative UI block with no plugin to draw it says why. */
function Reply({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "assistant_message" ? (
    <div className="group flex flex-col gap-1">
      <Markdown>{item.text}</Markdown>
      {generative.test(item.text) ? (
        <p data-genui-off className="text-xs text-muted-foreground">
          The Generative UI plugin draws the <code>ui</code> blocks here.{" "}
          <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">
            Turn it on in Settings
          </Link>
        </p>
      ) : null}
      <ForkBar line={line} />
    </div>
  ) : null;
}

/** The agent's thinking, folded. */
function Thinking({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "reasoning" ? (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none">Thinking</summary>
      <p className="mt-1 whitespace-pre-wrap">{item.text}</p>
    </details>
  ) : null;
}

/** An error the agent hit. */
function Failure({ line }: { line: Line }) {
  const item = line.item;
  return item.type === "error" ? (
    <p className="flex items-center gap-2 text-sm text-destructive">
      <CircleAlert className="size-4 shrink-0" />
      {item.message}
    </p>
  ) : null;
}

/** A plugin item no plugin draws here: its kind, in small type. */
function Note({ line }: { line: Line }) {
  return <p className="text-xs text-muted-foreground">{line.item.type}</p>;
}

/** Mission's own look for each item type; the type checker asks for one for each type Paseo has. */
const looks: Record<Line["item"]["type"], ComponentType<{ line: Line }>> = {
  user_message: You,
  assistant_message: Reply,
  reasoning: Thinking,
  tool_call: Tool,
  todo: Todo,
  error: Failure,
  notification: Notice,
  compaction: Compaction,
  plugin: Note,
  provider_switch: Switch,
};

/** A line in Mission's own look. */
function Plain({ line }: { line: Line }) {
  const Look = looks[line.item.type];
  return <Look line={line} />;
}

/** A plugin item, drawn by the renderer that names its kind and version and takes its data; else the line itself. */
function PluginBlock({ agent, line, block }: { agent: string; line: Line; block: Block }) {
  const all = useData(running);
  const found = Object.values(all)
    .flatMap((one) => one.items.map((item) => ({ one, item })))
    .find(
      (each): each is { one: Running; item: Of<"renderer"> } =>
        each.item.slot === "renderer" &&
        each.item.kind === block.kind &&
        each.item.version === block.version &&
        each.item.schema.safeParse(block.data).success,
    );
  if (!found) return <Plain line={line} />;
  const { one, item } = found;
  return (
    <Suspense fallback={null}>
      <PluginFrame installation={one.installation}>
        {(host) => (
          <item.Component
            {...host}
            agentId={agent}
            item={{ type: "plugin", kind: block.kind, version: block.version, data: block.data }}
            timestamp={new Date(line.time)}
          />
        )}
      </PluginFrame>
    </Suspense>
  );
}

const none: readonly Picture[] = [];

/** The images on the next message, each with its own way off. */
function Pictures({ agent }: { agent: string }) {
  const shown = useData(pictures, (all) => all[agent] ?? none);
  const drop = useRun(unattach);
  return shown.length ? (
    <div className="flex flex-wrap gap-2">
      {shown.map((one, at) => (
        <div key={at} data-picture className="relative">
          <img
            src={`data:${one.mimeType};base64,${one.data}`}
            alt=""
            className="size-14 rounded-sm border object-cover"
          />
          <button
            type="button"
            aria-label="Remove the image"
            className="absolute -top-1.5 -right-1.5 rounded-full border bg-background p-0.5 text-muted-foreground hover:text-foreground"
            onClick={() => drop.run({ input: { agent, at } })}
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  ) : null;
}

/** An image from a file: the button opens the picker; what is picked goes on the next message. */
function AddPicture({ agent }: { agent: string }) {
  const add = useRun(attach);
  return (
    <>
      <input
        type="file"
        name="images"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          add.run({ input: { agent, files: [...(event.currentTarget.files ?? [])] } });
          event.currentTarget.value = "";
        }}
      />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        aria-label="Add an image"
        onClick={(event) => {
          const field = event.currentTarget.form?.elements.namedItem("images");
          if (field instanceof HTMLInputElement) field.click();
        }}
      >
        <ImagePlus />
      </Button>
    </>
  );
}

/** While the agent works: send after its turn, send now (Paseo stops the turn for it), or stop it. */
function Busy({ agent }: { agent: string }) {
  const busy = useData(agents, (list) =>
    list.some((one) => one.id === agent && one.status === "running"),
  );
  const halt = useRun(stop);
  if (!busy) return null;

  return (
    <>
      {halt.data?.kind === "failed" ? (
        <p className="text-xs text-destructive">Not stopped: {halt.data.error}</p>
      ) : null}
      <Button
        type="submit"
        name="queue"
        size="icon"
        variant="ghost"
        aria-label="Send after this turn"
      >
        <ListEnd />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="plain"
        aria-label="Stop"
        onClick={() => halt.run({ input: { agent } })}
      >
        <Square className="fill-current" />
      </Button>
    </>
  );
}

const nothing: readonly { id: string; label: string }[] = [];

const noModels: readonly Model[] = [];

/** Why a control was not changed, when it was not. */
function Failed({ answer }: { answer: { kind: string; error?: string } | undefined }) {
  return answer?.kind === "failed" ? (
    <p className="text-destructive">Not changed: {answer.error}</p>
  ) : null;
}

/** One control of the agent: its name, then its choices; the value now stays a choice when the list does not have it. */
function Choose({
  row,
  what,
  label,
  value,
  options,
}: {
  row: Agent;
  what: "mode" | "model" | "thinking";
  label: string;
  value: string | null;
  options: readonly { id: string; label: string }[];
}) {
  const set = useRun(tune);
  const known = value === null || options.some((one) => one.id === value);
  return options.length ? (
    <>
      <label className="flex items-center gap-3">
        <span className="w-16 text-muted-foreground">{label}</span>
        <select
          value={value ?? ""}
          onChange={(event) =>
            set.run({
              input: { agent: row.id, provider: row.provider, what, id: event.currentTarget.value },
            })
          }
          className="min-w-0 flex-1 rounded-sm border bg-transparent px-1.5 py-1 font-mono"
        >
          {known ? null : <option value={value}>{value}</option>}
          {options.map((one) => (
            <option key={one.id} value={one.id}>
              {one.label}
            </option>
          ))}
        </select>
      </label>
      <Failed answer={set.data} />
    </>
  ) : null;
}

/** One of the provider's features: a toggle as a box to tick, a choice as a select. */
function Switchable({ row, one }: { row: Agent; one: Feature }) {
  const set = useRun(feature);
  const input = { agent: row.id, provider: row.provider, id: one.id };
  return (
    <>
      <label className="flex items-center gap-3">
        <span className="w-16 truncate text-muted-foreground" title={one.label}>
          {one.label}
        </span>
        {one.type === "toggle" ? (
          <input
            type="checkbox"
            checked={one.value}
            onChange={(event) =>
              set.run({ input: { ...input, value: event.currentTarget.checked } })
            }
          />
        ) : (
          <select
            value={one.value ?? ""}
            onChange={(event) => set.run({ input: { ...input, value: event.currentTarget.value } })}
            className="min-w-0 flex-1 rounded-sm border bg-transparent px-1.5 py-1 font-mono"
          >
            {one.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        )}
      </label>
      <Failed answer={set.data} />
    </>
  );
}

/** The provider's features the agent runs with, each its own control. */
function Features({ row }: { row: Agent }) {
  return (
    <>
      {row.features?.map((one) => (
        <Switchable key={one.id} row={row} one={one} />
      ))}
    </>
  );
}

/** Why the provider listed no models, when it did not. */
function Unlisted({ provider }: { provider: string }) {
  const why = useData(unlisted, (all) => all[provider]);
  return why ? <p className="text-destructive">Models: {why}</p> : null;
}

/** The mode and the model, by name once the models are read. */
function Summary({ row, model }: { row: Agent; model: Model | undefined }) {
  const mode = row.modes?.find((one) => one.id === row.mode)?.label;
  return <>{[mode, model?.label ?? row.model].filter(Boolean).join(" · ")}</>;
}

/**
 * The agent's mode, model and thinking in one line under the box, as Paseo's composer has them. It opens to choose; the
 * provider's models are read the first time it opens.
 */
function Tune({ row }: { row: Agent }) {
  const all = useData(models, (each) => each[row.provider] ?? noModels);
  const load = useRun(loadModels);
  const model = all.find((one) => one.id === row.model);
  return (
    <details
      data-controls
      className="text-xs"
      onToggle={(event) => {
        if (event.currentTarget.open) load.run({ input: { provider: row.provider, cwd: row.cwd } });
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 font-mono text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <SlidersHorizontal className="size-3.5" />
        <Summary row={row} model={model} />
      </summary>
      <div className="mt-2 flex max-w-sm flex-col gap-1.5">
        <Choose
          row={row}
          what="mode"
          label="Mode"
          value={row.mode ?? null}
          options={row.modes ?? nothing}
        />
        <Choose row={row} what="model" label="Model" value={row.model} options={all} />
        <Choose
          row={row}
          what="thinking"
          label="Thinking"
          value={row.thinking ?? null}
          options={model?.thinkingOptions ?? nothing}
        />
        <Features row={row} />
        <Unlisted provider={row.provider} />
      </div>
    </details>
  );
}

const noCommands: readonly Command[] = [];

/** One of the agent's commands: a click puts it in the box, ready for its words. */
function Slashed({ command }: { command: Command }) {
  return (
    <button
      type="button"
      className="flex flex-col items-start rounded-sm px-2 py-1 text-left hover:bg-muted"
      onClick={(event) => {
        const field = event.currentTarget.form?.elements.namedItem("text");
        if (!(field instanceof HTMLTextAreaElement)) return;

        field.value = `/${command.name} `;
        field.focus();
        event.currentTarget.closest("details")?.removeAttribute("open");
      }}
    >
      <span className="font-mono">
        /{command.name} <span className="text-muted-foreground">{command.argumentHint}</span>
      </span>
      <span className="text-muted-foreground">{command.description}</span>
    </button>
  );
}

/**
 * The agent's own slash commands and skills, as its provider lists them: a list over the box that opens from its icon.
 * They are read the first time it opens.
 */
function Slashes({ agent }: { agent: string }) {
  const listed = useData(slashes, (all) => all[agent] ?? noCommands);
  const why = useData(unslashed, (all) => all[agent]);
  const load = useRun(loadSlashes);
  return (
    <details
      className="relative text-xs"
      onToggle={(event) => {
        if (event.currentTarget.open) load.run({ input: { agent } });
      }}
    >
      <summary
        aria-label="Commands"
        className="flex cursor-pointer list-none items-center text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Slash className="size-3.5" />
      </summary>
      <div className="absolute bottom-full left-0 z-20 mb-2 flex max-h-72 w-80 flex-col overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
        {listed.map((command) => (
          <Slashed key={command.name} command={command} />
        ))}
        {why ? <p className="px-2 py-1 text-destructive">Commands: {why}</p> : null}
      </div>
    </details>
  );
}

/** The agent's controls, once the agent is listed. */
function Controls({ agent }: { agent: string }) {
  const row = useData(agents, (list) => list.find((one) => one.id === agent));
  return row ? <Tune row={row} /> : null;
}

/**
 * The message box. Enter sends, Shift+Enter breaks the line, a pasted image goes on the message. A message that starts
 * with a plugin's slash command goes to that plugin, as in Paseo; the commands show under the box.
 */
export function Composer({ agent }: { agent: string }) {
  const send = useRun(say);
  const add = useRun(attach);
  const all = useData(running);
  const pills = Object.values(all).some((one) =>
    one.items.some((item) => item.slot === "pill" && item.agentId === agent),
  );
  const commands = Object.values(all).flatMap((one) =>
    one.items.flatMap((item) => (item.slot === "slash" ? [{ one, item }] : [])),
  );

  return (
    <form
      className="shrink-0 border-t px-6 py-3 max-sm:px-3 max-sm:py-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const value = new FormData(form).get("text");
        const text = typeof value === "string" ? value.trim() : "";
        if (!text) return;

        const submitter =
          event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
        form.reset();
        send.run({ input: { agent, text, queue: submitter?.getAttribute("name") === "queue" } });
      }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-2 max-sm:gap-1.5">
        {send.data?.kind === "failed" ? (
          <p className="text-xs text-destructive">Not sent: {send.data.error}</p>
        ) : null}
        <Pictures agent={agent} />
        <div className="flex items-end gap-2">
          <AddPicture agent={agent} />
          <textarea
            name="text"
            rows={1}
            aria-label="Message"
            placeholder="Message"
            className="field-sizing-content max-h-48 min-h-9 flex-1 resize-none rounded-md border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onKeyDown={(event) => {
              const form = event.currentTarget.form;
              const plain = event.shiftKey || event.nativeEvent.isComposing;
              if (event.key !== "Enter" || plain || !form) return;
              event.preventDefault();

              // Ctrl+Enter (⌘+Enter): after the running turn, as in Paseo
              const later = form.elements.namedItem(event.ctrlKey || event.metaKey ? "queue" : "");
              form.requestSubmit(later instanceof HTMLButtonElement ? later : null);
            }}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (!files.some((file) => file.type.startsWith("image/"))) return;
              event.preventDefault();
              add.run({ input: { agent, files } });
            }}
          />
          <Busy agent={agent} />
          <Button type="submit" size="icon" aria-label="Send" disabled={send.status === "pending"}>
            <SendHorizontal />
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:[scrollbar-width:none]">
          <Slashes agent={agent} />
          <Controls agent={agent} />
          {pills ? (
            <Suspense fallback={null}>
              <ComposerPills agent={agent} />
            </Suspense>
          ) : null}
          {commands.map(({ one, item }) => (
            <button
              key={`${one.plugin}/${item.name}`}
              type="button"
              title={one.installation.i18n.resolve(item.description)}
              className="rounded-sm px-1.5 py-0.5 font-mono text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={(event) => {
                const field = event.currentTarget.form?.elements.namedItem("text");
                if (!(field instanceof HTMLTextAreaElement)) return;
                field.value = `/${item.name} `;
                field.focus();
              }}
            >
              /{item.name}
            </button>
          ))}
        </div>
      </div>
    </form>
  );
}
