import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useData, useRun } from "@tinkered/react";
import { Plus } from "lucide-react";
import { useRef } from "react";

import { CreateDialog } from "@/components/create-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { defaultProvider, readHarnesses } from "@/paseo/harness";
import { ProviderField } from "@/paseo/new-agent";
import {
  loadProviders,
  pickProvider,
  providers,
  startScratch,
  unprovided,
} from "@/paseo/start-agent";

// A new scratch chat from the Scratch head (src/chats/chats-screen.tsx): a provider and what to do. No folder to name:
// the server makes it a new one (src/chats/scratch.server.ts); no purpose to name: it is scratch.

const none: readonly string[] = [];

/** The + on the Scratch head and its form: a provider, what to do, Start. */
export function NewScratch() {
  const actions = useRef<DialogPrimitive.Root.Actions | null>(null);
  const starting = useRef(false);
  const listed = useData(providers) ?? none;
  const refresh = useRun(readHarnesses);
  const first = useRun(defaultProvider);
  const pick = useRun(pickProvider);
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

        pick.run({ input: { form: sheet, provider: "" } });
        // once the providers are read, the form's provider is set: the first in use
        void load.runAsync().then(() => first.run({ input: { form: sheet } }));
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
            if (starting.current || !listed.length) return;
            // Navigation can detach the dialog ref before the start resolves. Keep this form's handle.
            const dialog = actions.current;
            starting.current = true;

            const form = new FormData(event.currentTarget);
            const [provider = "", prompt = ""] = ["provider", "prompt"].map((name) =>
              String(form.get(name) ?? "").trim(),
            );
            void begin
              .runAsync({ input: { provider, prompt } })
              .then((answer) => {
                if (answer.kind === "started") dialog?.close();
              })
              .finally(() => {
                starting.current = false;
              });
          }}
        >
          <ProviderField form={sheet} />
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
