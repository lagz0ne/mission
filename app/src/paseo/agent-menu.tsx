import { useData, useRun } from "@tinkered/react";
import { Ellipsis, GitFork, History } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { agents } from "./chat";
import { archive, fork, rename, rewind } from "./manage";

// The agent's menu on its chat's bar: a new name, and archive. It opens over the chat.

/** Why an action failed, when it did. */
export function Failed({ answer }: { answer: { kind: string; error?: string } | undefined }) {
  return answer?.kind === "failed" ? (
    <p role="alert" className="text-xs text-destructive">
      {answer.error}
    </p>
  ) : null;
}

const modes = [
  { mode: "conversation", label: "Conversation" },
  { mode: "files", label: "Files" },
  { mode: "both", label: "Both" },
] as const;

/**
 * Rewind to before the human's message: it opens to say what goes back, the conversation, the files, or both. A
 * popover that keeps inside the screen (Base UI's collision avoidance): on a phone the button sits far left of a long
 * message, and a menu hung from it went off the edge (the human, 12-13: "the dialog is misplaced on mobile view").
 */
export function Rewind({ agent, message }: { agent: string; message: string }) {
  const back = useRun(rewind);
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Rewind to before this message"
        className="grid size-6 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground"
      >
        <History className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 gap-1 p-2 text-xs">
        <p className="text-muted-foreground">Rewind to before this message:</p>
        <div className="flex gap-1">
          {modes.map(({ mode, label }) => (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant="plain"
              onClick={() => back.run({ input: { agent, message, mode } })}
            >
              {label}
            </Button>
          ))}
        </div>
        <Failed answer={back.data} />
      </PopoverContent>
    </Popover>
  );
}

/** Fork the chat after the agent's reply: a new agent gets the chat up to here, then what to do. */
export function Fork({ agent, message }: { agent: string; message: string }) {
  const forked = useRun(fork);
  return (
    <details className="relative">
      <summary
        aria-label="Fork from here"
        className="grid size-6 cursor-pointer list-none place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <GitFork className="size-3.5" />
      </summary>
      <form
        className="absolute top-full left-0 z-20 mt-1 flex w-72 flex-col gap-2 rounded-md border bg-popover p-2 text-xs shadow-md"
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get("prompt");
          const prompt = typeof value === "string" ? value.trim() : "";
          if (prompt) forked.run({ input: { agent, message, prompt } });
        }}
      >
        <p className="text-muted-foreground">A new agent gets the chat up to here, then:</p>
        <textarea
          name="prompt"
          aria-label="What the fork does"
          rows={3}
          required
          className="resize-none rounded-sm border bg-transparent px-2 py-1 text-sm"
        />
        <Button type="submit" size="sm" variant="primary" disabled={forked.status === "pending"}>
          Fork
        </Button>
        <Failed answer={forked.data} />
      </form>
    </details>
  );
}

/** The agent's menu: its name to change, then archive. */
export function AgentMenu({ agent }: { agent: string }) {
  const title = useData(agents, (list) => list.find((one) => one.id === agent)?.title ?? "");
  const named = useRun(rename);
  const archived = useRun(archive);
  return (
    <details className="relative">
      <summary
        aria-label="Agent"
        className="grid size-8 cursor-pointer list-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Ellipsis className="size-4" />
      </summary>
      <div className="absolute top-full right-0 z-20 mt-1 flex w-72 flex-col gap-2 rounded-md border bg-popover p-2 shadow-md">
        <form
          key={title}
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("name");
            const name = typeof value === "string" ? value.trim() : "";
            if (name && name !== title) named.run({ input: { agent, name } });
          }}
        >
          <input
            name="name"
            aria-label="Name"
            defaultValue={title}
            className="min-w-0 flex-1 rounded-sm border bg-transparent px-2 py-1 text-sm"
          />
          <Button type="submit" size="sm" variant="plain">
            Rename
          </Button>
        </form>
        <Failed answer={named.data} />
        <Button
          type="button"
          size="sm"
          variant="danger"
          onClick={() => archived.run({ input: { agent } })}
        >
          Archive
        </Button>
        <Failed answer={archived.data} />
      </div>
    </details>
  );
}
