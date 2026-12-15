import { useData, useRun } from "@tinkered/react";
import { Plus } from "lucide-react";

import { Purposes } from "@/chats/purposes";
import { Button } from "@/components/ui/button";

import { agents } from "./chat";
import { loadProviders, providers, start, unprovided } from "./start-agent";

// A new agent from the agents' bar: a form over the list, as Paseo's new agent has it.

const none: readonly string[] = [];

/** Why the providers or the start failed, when one did. */
function Failed({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="text-xs text-destructive">
      {text}
    </p>
  ) : null;
}

/** The folders agents run in now: a new agent picks one, or names another. */
function Folders() {
  const list = useData(agents);
  return (
    <datalist id="paseo-folders">
      {[...new Set(list.map((one) => one.cwd))].map((cwd) => (
        <option key={cwd} value={cwd} />
      ))}
    </datalist>
  );
}

/**
 * The form for a new agent: its provider, its folder, what it should do. In the chats on no mission (`place`), a new
 * chat: what it is for too, and it opens there.
 */
export function NewAgent({ place = "agents" }: { place?: "agents" | "chats" }) {
  const listed = useData(providers) ?? none;
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const begin = useRun(start);
  return (
    <details
      className="relative"
      onToggle={(event) => {
        if (event.currentTarget.open) load.run();
      }}
    >
      <summary
        aria-label={place === "chats" ? "New chat" : "New agent"}
        className="grid size-8 cursor-pointer list-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Plus className="size-4" />
      </summary>
      <form
        className="absolute top-full right-0 z-20 mt-1 flex w-80 flex-col gap-2 rounded-md border bg-popover p-3 text-sm shadow-md"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const [provider = "", cwd = "", prompt = "", purpose = ""] = [
            "provider",
            "cwd",
            "prompt",
            "purpose",
          ].map((name) => String(form.get(name) ?? "").trim());
          const chat = place === "chats" ? { purpose, place } : {};
          begin.run({ input: { provider, cwd, prompt, ...chat } });
        }}
      >
        <select
          name="provider"
          aria-label="Provider"
          className="rounded-sm border bg-transparent px-2 py-1"
        >
          {listed.map((one) => (
            <option key={one} value={one}>
              {one}
            </option>
          ))}
        </select>
        <input
          name="cwd"
          aria-label="Folder"
          placeholder="Folder"
          list="paseo-folders"
          required
          className="rounded-sm border bg-transparent px-2 py-1 font-mono text-xs"
        />
        <Folders />
        {place === "chats" ? (
          <>
            <input
              name="purpose"
              aria-label="Purpose"
              placeholder="Purpose (a word, optional)"
              list="chat-purposes"
              maxLength={40}
              className="rounded-sm border bg-transparent px-2 py-1 font-mono text-xs"
            />
            <Purposes />
          </>
        ) : null}
        <textarea
          name="prompt"
          aria-label="What to do"
          placeholder="What to do"
          rows={3}
          required
          className="resize-none rounded-sm border bg-transparent px-2 py-1"
        />
        <Button type="submit" size="sm" variant="primary" disabled={begin.status === "pending"}>
          Start
        </Button>
        <Failed text={why} />
        <Failed text={begin.data?.kind === "failed" ? begin.data.error : ""} />
      </form>
    </details>
  );
}
