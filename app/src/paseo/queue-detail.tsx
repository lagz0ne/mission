import { Link } from "@tanstack/react-router";
import { useResource, useRun } from "@tinkered/react";
import type { ComponentProps } from "react";
import ReactMarkdown from "react-markdown";

import { bridge } from "./bridge";
import type { QueueRow } from "./contract";
import { withQueue } from "./queue-links";

// A request is a document, even when it contains a UI fence or a local file link.
function RequestLink({ href, children }: ComponentProps<"a">) {
  const queue = /^\/queue(?:\?request=(hq-[a-z0-9]{1,61}))?$/.exec(href ?? "");
  if (queue) {
    return (
      <Link to="/queue" search={{ request: queue[1] }}>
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
    return (
      <p className="my-2 text-sm text-muted-foreground">
        Request unavailable.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => read.run({ input: { id, version } })}
        >
          Retry
        </button>
      </p>
    );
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
