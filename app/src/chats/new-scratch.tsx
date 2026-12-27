import { useController, useData, useRun, useScope } from "@tinkered/react";
import { Plus } from "lucide-react";
import { useId } from "react";

import { CreateDialog } from "@/components/create-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { defaultProvider, readHarnesses } from "@/paseo/harness";
import { ProviderField, StartPermission } from "@/paseo/new-agent";
import {
  loadProviders,
  pickProvider,
  providers,
  scratchForm,
  startScratch,
  unprovided,
} from "@/paseo/start-agent";

// A new scratch chat from the Scratch head (src/chats/chats-screen.tsx): a provider and what to do. No folder to name:
// the server makes it a new one (src/chats/scratch.server.ts); no purpose to name: it is scratch.

const none: readonly string[] = [];

/** The + on the Scratch head and its form: a provider, what to do, Start. */
export function NewScratch() {
  const owner = useId();
  const state = useData(scratchForm);
  const held = useController(scratchForm);
  const scope = useScope();
  const listed = useData(providers) ?? none;
  const refresh = useRun(readHarnesses);
  const first = useRun(defaultProvider);
  const pick = useRun(pickProvider);
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const failed = state.error ?? why;
  const pending = !!state.submitted && state.error === undefined;

  const title = "New scratch chat";
  const sheet = "new-scratch";

  return (
    <Dialog
      open={state.owner === owner}
      onOpenChange={(next) => {
        const current = held.get();
        if (!next) {
          if (current.owner === owner) {
            held.set(current.error === undefined ? { submitted: current.submitted } : {});
          }
          return;
        }

        held.set({ ...current, owner });
        pick.run({
          input: {
            form: sheet,
            provider: current.submitted?.().provider ?? "",
            mode: current.submitted?.().mode,
          },
        });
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
        busy={pending}
        disabled={!listed.length}
        description="Start in a separate temporary folder on Home."
      >
        <form
          id={sheet}
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const current = held.get();
            if ((current.submitted && current.error === undefined) || !listed.length) return;

            const form = new FormData(event.currentTarget);
            const text = (key: string) => {
              const field = form.get(key);
              return typeof field === "string" ? field.trim() : "";
            };
            const input = {
              provider: text("provider"),
              prompt: text("prompt"),
              mode: text("mode"),
              wasMode: text("wasMode"),
            };
            const submitted = () => input;
            held.set({ owner, submitted });
            void scope.run(startScratch, { input }).then(
              (answer) =>
                held.set(answer.kind === "started" ? {} : { ...held.get(), error: answer.error }),
              (error: unknown) => held.set({ ...held.get(), error: String(error) }),
            );
          }}
        >
          <ProviderField form={sheet} />
          <StartPermission form={sheet} />
          <label className="flex flex-col gap-1.5">
            First message
            <textarea
              name="prompt"
              defaultValue={state.submitted?.().prompt}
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
