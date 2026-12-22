import { Link } from "@tanstack/react-router";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import ReactMarkdown from "react-markdown";

import { Fact } from "@/components/fact";

import { bridge } from "./bridge";
import type { QueueNote, QueuePage, QueueRow } from "./contract";
import { queueHref, typedLinks } from "./links";
import { queue, queueEdit, refreshQueue } from "./queue";
import { withQueue } from "./queue-links";

// A request is a document, even when it contains a UI fence or a local file link.
function RequestLink({ href, children }: ComponentProps<"a">) {
  const normalize = useResource(queueHref);
  const path = href?.startsWith(location.origin + "/queue")
    ? href.slice(location.origin.length)
    : href;
  const queue = /^\/queue(?:\?request=(hq-[a-z0-9]{1,61})(&older=true)?)?$/.exec(
    normalize(path ?? ""),
  );
  if (queue) {
    return (
      <Link to="/queue" search={{ request: queue[1], older: queue[2] ? true : undefined }}>
        {children}
      </Link>
    );
  }

  return href && /^https?:\/\//i.test(href) ? (
    <a href={href} rel="noreferrer noopener" target="_blank">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

function RequestTable({ children }: ComponentProps<"table">) {
  return (
    <div className="max-w-full overflow-x-auto">
      <table>{children}</table>
    </div>
  );
}

const components = { a: RequestLink, table: RequestTable };

/** A changed version mounts a new detail reader. Retry this one only if it is still current. */
function RetryDetail({ row, retry }: { row: QueueRow; retry: () => void }) {
  const list = useController(queue);
  const loading = useData(queue, (value) => value.loading);
  const busy = useData(queueEdit, (value) => value.busy);
  const refresh = useRun(refreshQueue);
  const check = (button: HTMLButtonElement) => {
    void refresh
      .runAsync({ input: {} })
      .then(() => {
        if (!button.isConnected) return;
        const latest = list.get();
        if (latest.failed || latest.loading) return;

        if (latest.rows.some((one) => one.id === row.id && one.version === row.version)) retry();
      })
      .catch(() => undefined);
  };

  return (
    <p className="my-2 text-sm text-muted-foreground">
      Request unavailable. The queue may have changed.{" "}
      <button
        type="button"
        className="underline disabled:opacity-50"
        disabled={loading || busy || refresh.isPending}
        onClick={(event) => check(event.currentTarget)}
      >
        Retry
      </button>
    </p>
  );
}

const prose =
  "min-w-0 max-w-full text-sm leading-relaxed [overflow-wrap:anywhere] [&_a]:underline [&_code]:font-mono [&_code]:text-xs [&_h1]:mt-3 [&_h1]:font-semibold [&_h2]:mt-3 [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:font-medium [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:whitespace-pre [&_td]:border [&_td]:p-1 [&_th]:border [&_th]:p-1 [&_ul]:list-disc";

/** A request's text or a note in its thread, as Markdown: no HTML, no pictures, its links kept inside the app. */
export function RequestText({ text }: { text: string }) {
  const plugins = useResource(withQueue);
  return (
    <div className={prose}>
      <ReactMarkdown
        skipHtml
        disallowedElements={["img", "input"]}
        remarkPlugins={plugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

type Page = QueuePage;

/** The agent that blocked a request, on the Hub's host: a tap opens its chat; with no host known, its short id. */
function BlockedBy({ agent, server }: { agent: string; server: string }) {
  if (!server) {
    return (
      <span data-runner={agent} className="font-mono">
        agent {agent.slice(0, 7)}
      </span>
    );
  }
  return (
    <Link
      to="/hosts/$server/a/$agent"
      params={{ server, agent }}
      data-runner={agent}
      className="font-mono underline underline-offset-2"
    >
      Open agent {agent.slice(0, 7)}
    </Link>
  );
}

/** Who runs a request: the agent that blocked it, the one that took it back, or not known (the Hub keeps no runner). */
function Runner({ page, row }: { page: Page; row: QueueRow }) {
  // the agent a note says took the request back when the human unblocked it: its short id
  const resumedBy = () => {
    // only the Hub's own line counts: anyone can write a note that reads like one
    const last = page.comments.findLast(
      (note) => note.author === "hub" && note.text.startsWith("unblocked"),
    );
    return /resumed by the agent that blocked it, ([0-9a-f]{7})/.exec(last?.text ?? "")?.[1] ?? "";
  };

  if (page.blockedBy) return <BlockedBy agent={page.blockedBy} server={page.server} />;
  const resumed = row.status === "in_progress" ? resumedBy() : "";
  if (resumed) return <span className="font-mono">agent {resumed}</span>;
  return <span className="text-muted-foreground">not recorded by the Hub</span>;
}

const waits = {
  blocked: "You",
  open: "A Hub worker to take it",
  in_progress: "The runner",
  closed: "Nothing: done",
} as const;

/** A fact with nothing to say shows nothing. */
function Maybe({ label, value }: { label: string; value: string }) {
  return value ? <Fact label={label}>{value}</Fact> : null;
}

/** A fact that is a time, shown when there is one. */
function MaybeWhen({ label, at }: { label: string; at: string }) {
  return at ? (
    <Fact label={label}>
      <When at={at} />
    </Fact>
  ) : null;
}

/** The leads and workers that wrote on a request besides who filed it. */
function Joined({ who }: { who: string[] }) {
  if (!who.length) return null;
  return (
    <Fact label="Joined by">
      <span className="flex flex-wrap gap-1">
        {who.map((one) => (
          <span key={one} className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            {one}
          </span>
        ))}
      </span>
    </Fact>
  );
}

/** Who is on a request: who filed it, who joined it by a note, what it waits on, who runs it. */
function People({ page, row }: { page: Page; row: QueueRow }) {
  const kinds = page.labels.filter((label) => label.startsWith("kind:"));
  // the workers and the Hub write as "hub"; a lead writes as m-<slug>: the rest joined the request by a note
  const own = new Set(["", "hub", row.from, page.filedBy]);
  const joined = [...new Set(page.comments.map((note) => note.author))].filter(
    (who) => !own.has(who),
  );
  const live = row.status === "in_progress" || row.status === "blocked";
  return (
    <dl data-request-people className="grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
      <Fact label="Filed by">{page.filedBy || row.from}</Fact>
      <Fact label="Waits on">{waits[row.status]}</Fact>
      {live ? (
        <Fact label="Runner">
          <Runner page={page} row={row} />
        </Fact>
      ) : null}
      <Joined who={joined} />
      <Maybe label="Kind" value={kinds.map((label) => label.slice(5)).join(", ")} />
      <MaybeWhen label="Started" at={page.startedAt} />
      <MaybeWhen label="Held until" at={row.status === "in_progress" ? page.leaseUntil : ""} />
      <Maybe label="Closed" value={row.status === "closed" ? page.closeReason : ""} />
    </dl>
  );
}

/** A time as the reader's clock says it, short. */
function When({ at }: { at: string }) {
  const time = Date.parse(at);
  const shown = Number.isNaN(time)
    ? at
    : new Date(time).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
  return (
    <time dateTime={at} className="font-mono tabular-nums">
      {shown}
    </time>
  );
}

const blockMark = "BLOCKED on the human: ";

/** How a note looks: a block on the human in the signal tone, the Hub's own lines quiet, a lead's in the primary. */
const marks = {
  block: { line: "border-signal-text/60", dot: "bg-signal-text", text: "text-signal-text" },
  hub: { line: "border-border", dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
  note: { line: "border-border", dot: "bg-primary", text: "" },
} as const;

/** One note of the thread: who wrote it, when, its text as Markdown. */
function Note({ note }: { note: QueueNote }) {
  const kindOf = (): keyof typeof marks => {
    if (note.author === "hub" && note.text.startsWith(blockMark)) return "block";
    return note.author === "hub" ? "hub" : "note";
  };
  const kind = kindOf();
  const mark = marks[kind];
  return (
    <li data-request-note className={cn("relative border-l pb-4 pl-4 last:pb-0", mark.line)}>
      <span
        aria-hidden
        className={cn("absolute top-1.5 -left-[4.5px] size-2 rounded-full", mark.dot)}
      />
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-mono text-foreground">{note.author || "unknown"}</span>
        {kind === "block" ? <span className="text-signal-text">blocked on you</span> : null}
        <span className="ml-auto">
          <When at={note.at} />
        </span>
      </p>
      <div className={cn("mt-1", mark.text)}>
        <RequestText text={kind === "block" ? note.text.slice(blockMark.length) : note.text} />
      </div>
    </li>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h2>
      {children}
    </section>
  );
}

function Thread({ notes }: { notes: QueueNote[] }) {
  if (!notes.length) return null;
  return (
    <Section title={"Thread · " + notes.length}>
      <ol aria-label="Thread">
        {notes.map((note, at) => (
          <Note key={at} note={note} />
        ))}
      </ol>
    </Section>
  );
}

function Files({ files }: { files: Page["attachments"] }) {
  if (!files.length) return null;
  return (
    <Section title="Files">
      <ul className="space-y-1 text-xs">
        {files.map((one) => (
          <li key={one.name + one.at} className="flex gap-2 font-mono">
            <span className="truncate">{one.name}</span>
            <span className="text-muted-foreground">{Math.ceil(one.size / 1024)} KB</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** A read page: who is on it, its text, its thread, its files. */
function PageBody({ page, row }: { page: Page; row: QueueRow }) {
  return (
    <div className="space-y-6">
      <People page={page} row={row} />
      {page.description.trim() ? (
        <Section title="Request">
          <RequestText text={page.description} />
        </Section>
      ) : null}
      <Thread notes={page.comments} />
      <Files files={page.attachments} />
    </div>
  );
}

/**
 * A request's page, read once for its version (a new version mounts a new page): who is on it, its text, its thread,
 * its files. Until it reads, the row's own facts show.
 */
export function QueueDetail({ row }: { row: QueueRow }) {
  const read = useRun(bridge.api["queue.detail"]);
  const { id, version } = row;
  if (!version) return null;

  if (read.isIdle || read.isPending) {
    return (
      <p
        className="my-2 text-sm text-muted-foreground"
        ref={(node) => {
          if (node && read.isIdle) read.run({ input: { id, version } });
        }}
      >
        Loading request…
      </p>
    );
  }

  const page = read.data;
  switch (page?.kind) {
    case undefined:
    case "failed":
      return <RetryDetail row={row} retry={() => read.run({ input: { id, version } })} />;
    case "read":
      return <PageBody page={page} row={row} />;
  }
}

// A blocking instruction can contain literal placeholders such as <otp>.
export function QueueInstruction({ text }: { text: string }) {
  const parts = useResource(typedLinks).pieces(text);
  return (
    <p className="mt-2 whitespace-pre-wrap text-signal-text [&_a]:underline">
      {parts.map(({ text, href }, at) =>
        href ? (
          <RequestLink key={at} href={href}>
            {text}
          </RequestLink>
        ) : (
          text
        ),
      )}
    </p>
  );
}
