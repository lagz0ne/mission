import { Link } from "@tanstack/react-router";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import type { ComponentProps } from "react";
import ReactMarkdown from "react-markdown";

import { bridge } from "./bridge";
import type { QueueRow } from "./contract";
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
        if (!button.isConnected || !button.closest("details")?.open) return;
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

/** Mounted only while expanded, keyed by request and version so a late reply stays with its row. */
export function QueueDetail({ row }: { row: QueueRow }) {
  const plugins = useResource(withQueue);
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

  if (read.data?.kind !== "read") {
    return <RetryDetail row={row} retry={() => read.run({ input: { id, version } })} />;
  }
  if (!read.data.description.trim()) return null;

  return (
    <div className="my-2 min-w-0 max-w-full text-sm leading-relaxed [overflow-wrap:anywhere] [&_a]:underline [&_code]:font-mono [&_code]:text-xs [&_li]:ml-4 [&_ol]:list-decimal [&_p]:my-1.5 [&_pre]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-sm [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:whitespace-pre [&_td]:border [&_td]:p-1 [&_th]:border [&_th]:p-1 [&_ul]:list-disc">
      <ReactMarkdown
        skipHtml
        disallowedElements={["img", "input"]}
        remarkPlugins={plugins}
        components={components}
      >
        {read.data.description}
      </ReactMarkdown>
    </div>
  );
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
