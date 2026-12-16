import { useData, useRun } from "@tinkered/react";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { loadProviders, providers, startScratch, unprovided } from "@/paseo/start-agent";

// A new scratch chat from the Scratch head (src/chats/chats-screen.tsx): a provider and what to do. No folder to name:
// the server makes it a new one (src/chats/scratch.server.ts); no purpose to name: it is scratch.

const none: readonly string[] = [];

/** The + on the Scratch head and its form: a provider, what to do, Start. */
export function NewScratch() {
  const listed = useData(providers) ?? none;
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const begin = useRun(startScratch);

  const failed = begin.data?.kind === "failed" ? begin.data.error : why;

  return (
    <details
      className="relative ml-auto"
      onToggle={(event) => {
        if (event.currentTarget.open) load.run();
      }}
    >
      <summary
        aria-label="New scratch chat"
        className="grid size-6 cursor-pointer list-none place-items-center rounded-md hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Plus className="size-3.5" />
      </summary>
      <form
        className="absolute top-full right-0 z-20 mt-1 flex w-72 flex-col gap-2 rounded-md border bg-popover p-3 font-sans text-sm font-normal text-foreground shadow-md"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const [provider = "", prompt = ""] = ["provider", "prompt"].map((name) => String(form.get(name) ?? "").trim());
          begin.run({ input: { provider, prompt } });
        }}
      >
        <p className="text-xs text-muted-foreground">A throwaway folder of its own: what it writes harms nothing.</p>
        <select name="provider" aria-label="Provider" className="rounded-sm border bg-transparent px-2 py-1">
          {listed.map((one) => (
            <option key={one} value={one}>
              {one}
            </option>
          ))}
        </select>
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
        {failed ? (
          <p role="alert" className="text-xs text-destructive">
            {failed}
          </p>
        ) : null}
      </form>
    </details>
  );
}
