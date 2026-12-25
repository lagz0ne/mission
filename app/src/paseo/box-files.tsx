import { useData, useRun } from "@tinkered/react";
import { LoaderCircle, Paperclip, TriangleAlert, X } from "lucide-react";

import { Button } from "@/components/ui/button";

import { dropFile, messageFiles, upload, type MessageFile } from "./send-files";

const icons = { going: LoaderCircle, ready: Paperclip, failed: TriangleAlert };

/** The files on the next message, over the box: each one's name, size and how far it is, and its own way off. */
export function BoxFiles({ agent }: { agent: string }) {
  const all = useData(messageFiles.where({ agent }));
  const shown = all.filter((one) => !one.message).toSorted((a, b) => a.at - b.at);
  return shown.length ? (
    <ul className="flex flex-wrap gap-2 px-2">
      {shown.map((one) => (
        <BoxFile key={one.id} one={one} />
      ))}
    </ul>
  ) : null;
}

/** A size in the unit a human reads it in, as a phone's file list has it. */
const units = ["B", "KB", "MB", "GB"];

function BoxFile({ one }: { one: MessageFile }) {
  const drop = useRun(dropFile);
  const retry = useRun(upload);
  const Icon = icons[one.stand];
  const step = Math.min(3, Math.floor(Math.log(Math.max(1, one.size)) / Math.log(1024)));
  const size = `${Number((one.size / 1024 ** step).toPrecision(3))} ${units[step]}`;
  const said = { going: `${size} · Going up…`, ready: size, failed: one.why }[one.stand];
  const key = { agent: one.agent, id: one.id };

  return (
    <li
      data-box-file={one.stand}
      className="flex min-h-11 max-w-full items-center gap-2 rounded-lg border bg-card pl-2.5 text-xs text-muted-foreground"
    >
      <Icon
        className={`size-4 shrink-0 ${one.stand === "going" ? "animate-spin motion-reduce:animate-none" : ""} ${one.stand === "failed" ? "text-destructive" : ""}`}
        aria-hidden
      />
      <div className="min-w-0 py-1">
        <p className="max-w-56 truncate text-foreground" title={one.name}>
          {one.name}
        </p>
        <p
          role="status"
          title={one.reason || undefined}
          className={one.stand === "failed" ? "text-destructive" : ""}
        >
          {said}
        </p>
      </div>
      {one.stand === "failed" && one.again ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="max-sm:h-11 pointer-coarse:h-11"
          onClick={() => retry.run({ input: { ...key, server: one.server } })}
        >
          Try again
        </Button>
      ) : null}
      <button
        type="button"
        aria-label={`Take ${one.name} off`}
        className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg hover:text-foreground max-sm:size-11 pointer-coarse:size-11"
        onClick={() => drop.run({ input: key })}
      >
        <X className="size-4" aria-hidden />
      </button>
    </li>
  );
}
