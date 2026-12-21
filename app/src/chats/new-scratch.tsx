import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useData, useRun } from "@tinkered/react";
import { Plus } from "lucide-react";
import { useRef } from "react";

import { CreateDialog } from "@/components/create-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { harnessRows, readHarnesses } from "@/paseo/harness";
import { loadProviders, providers, startScratch, unprovided } from "@/paseo/start-agent";

// A new scratch chat from the Scratch head (src/chats/chats-screen.tsx): a provider and what to do. No folder to name:
// the server makes it a new one (src/chats/scratch.server.ts); no purpose to name: it is scratch.

const none: readonly string[] = [];

/** The + on the Scratch head and its form: a provider, what to do, Start. */
export function NewScratch() {
  const actions = useRef<DialogPrimitive.Root.Actions | null>(null);
  const all = useData(providers) ?? none;
  // the providers on a harness not in use here (none while the harnesses are not read): they leave the list
  const unused = useData(
    harnessRows,
    (said) =>
      said.kind === "read"
        ? said.harnesses
            .filter((one) => !one.inUse)
            .flatMap((one) => one.servers.filter((at) => at.home))
            .flatMap((at) => at.providers)
        : none,
    (a, b) => a.join("\n") === b.join("\n"),
  );
  const listed = all.filter((one) => !unused.includes(one));
  const refresh = useRun(readHarnesses);
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const begin = useRun(startScratch);

  const failed = begin.data?.kind === "failed" ? begin.data.error : why;

  const title = "New scratch chat";
  const sheet = "new-scratch";
  return (
    <Dialog
      actionsRef={actions}
      onOpenChange={(next) => {
        if (!next) return;
        if (begin.status !== "pending") begin.reset();

        load.run();
        refresh.run({ input: {} });
      }}
    >
      <DialogTrigger
        render={<Button variant="ghost" size="icon" className="ml-auto" aria-label={title} />}
      >
        <Plus />
      </DialogTrigger>
      <CreateDialog
        title={title}
        form={sheet}
        action="Start"
        busy={begin.status === "pending"}
        disabled={!listed.length}
        description="Start in a separate temporary folder on Home."
      >
        <form
          id={sheet}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (begin.status === "pending" || !listed.length) return;
            const form = new FormData(event.currentTarget);
            const [provider = "", prompt = ""] = ["provider", "prompt"].map((name) =>
              String(form.get(name) ?? "").trim(),
            );
            void begin.runAsync({ input: { provider, prompt } }).then((answer) => {
              if (answer.kind === "started") actions.current?.close();
            });
          }}
        >
          <label className="flex flex-col gap-1.5">
            Provider
            <select name="provider" aria-label="Provider">
              {listed.map((one) => (
                <option key={one} value={one}>
                  {one}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1.5">
            First message
            <textarea
              name="prompt"
              aria-label="What to do"
              placeholder="What should the agent do?"
              rows={4}
              required
              className="rounded-md border bg-background px-3 py-2"
            />
          </label>

          {failed ? (
            <p role="alert" className="text-xs text-destructive">
              {failed}
            </p>
          ) : null}
        </form>
      </CreateDialog>
    </Dialog>
  );
}
