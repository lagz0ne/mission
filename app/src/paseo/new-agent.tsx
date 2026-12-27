import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { ChevronRight, Plus } from "lucide-react";
import { useRef } from "react";

import { Purposes } from "@/chats/purposes";
import { CreateDialog } from "@/components/create-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";

import { agents } from "./chat";
import { defaultProvider, harnessRows, readHarnesses } from "./harness";
import { ModelPicker } from "./model-picker";
import { Permission, permissions } from "./permission";
import {
  loadProviders,
  pickedPermissions,
  pickedProvider,
  pickProvider,
  providers,
  start,
  unprovided,
} from "./start-agent";
import { draftModel, drafts, models, openPicker, undraftModel } from "./tune";

// A new agent from the agents' bar: a form over the list, as Paseo's new agent has it. Its Model field opens the
// model picker (model-picker.tsx); a model not picked leaves the provider's default.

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

/** The form and its picker share one choice. A profile permission goes before the tool default. */
export function StartPermission({ form, inside = false }: { form: string; inside?: boolean }) {
  const provider = useData(pickedProvider, (all) => all[form] ?? "");
  const settings = useResource(permissions).forStart(useData(harnessRows), provider);
  const { modes, initial } = settings;
  const picked = useData(pickedPermissions, (all) => all[form]);
  const choose = useController(pickedPermissions);

  const current = () => (picked?.provider === provider ? picked.mode : settings.saved || initial);
  return (
    <>
      {!inside ? <input type="hidden" name="wasMode" value={settings.saved} /> : null}
      <Permission
        name={inside ? undefined : "mode"}
        modes={modes}
        value={current()}
        onPick={(mode) => choose.set({ ...choose.get(), [form]: { provider, mode } })}
      />
    </>
  );
}

/** The form's model: a field that opens the model picker for the provider picked, and the model it gave. */
function ModelField({ form }: { form: string }) {
  const draft = useData(drafts, (all) => all[form]);
  const open = useRun(openPicker);
  const pick = useRun(draftModel);

  return (
    <>
      <button
        type="button"
        aria-label="Model"
        data-field=""
        className="flex items-center gap-2 border bg-transparent text-left hover:bg-muted"
        onClick={(event) => {
          const fields = new FormData(event.currentTarget.form ?? undefined);
          const [provider = "", cwd = ""] = ["provider", "cwd"].map((name) => {
            const value = fields.get(name);
            return typeof value === "string" ? value.trim() : "";
          });

          // no provider yet (the list still loads): no models to list
          if (provider) open.run({ input: { for: form, provider, cwd } });
        }}
      >
        <Picked form={form} />
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
      </button>
      <input type="hidden" name="model" value={draft?.model ?? ""} />
      <input type="hidden" name="thinking" value={draft?.thinking ?? ""} />
      <ModelPicker
        id={form}
        permission={<StartPermission form={form} inside />}
        model={draft?.model}
        thinking={draft?.thinking}
        onChoose={(model, thinking) => pick.run({ input: { for: form, model, thinking } })}
      />
    </>
  );
}

/** The model the form picked, by name with how hard it thinks; none: the provider's default. */
function Picked({ form }: { form: string }) {
  const draft = useData(drafts, (all) => all[form]);
  const model = useData(models, (all) =>
    draft ? (all[draft.provider] ?? []).find((one) => one.id === draft.model) : undefined,
  );
  const thinking = model?.thinkingOptions?.find((one) => one.id === draft?.thinking)?.label;

  return (
    <span className="flex-1 truncate">
      {draft ? [model?.label ?? draft.model, thinking].filter(Boolean).join(" ") : "Default model"}
    </span>
  );
}

/**
 * The provider field of every new-agent form (new agent, new chat, scratch): the one place for the rule. It shows the
 * providers the daemon lists, less those on a harness not in use here (none left out while the harnesses are not
 * read). Its value is the choice in state (`pickedProvider`: the default once the form opens, then the human's), never
 * the browser's: a choice whose harness leaves use stays chosen, shown not available now, and the field is invalid, so
 * the form does not start.
 */
export function ProviderField({ form }: { form: string }) {
  const all = useData(providers) ?? none;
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
  const picked = useData(pickedProvider, (all) => all[form] ?? "");
  const drafted = useData(drafts, (all) => all[form]?.provider ?? "");
  const pick = useRun(pickProvider);
  const undraft = useRun(undraftModel);

  const rows = useData(harnessRows);
  const words = useResource(permissions);
  const current = useData(pickedPermissions, (all) => all[form]);
  const carry = (provider: string) => {
    const next = words.forStart(rows, provider);
    const was = words.forStart(rows, picked);
    const chosen = current?.mode ?? was.saved;
    if (!chosen || next.saved) return undefined;
    return words.transfer(was.base, next.base, chosen, next.modes);
  };

  const usable = all.filter((one) => !unused.includes(one));
  const shown = all.filter((one) => usable.includes(one) || one === picked || one === drafted);
  // the field's own check, set as it shows: a provider not in use now, or none chosen, stops the start
  const check = (select: HTMLSelectElement | null) => {
    const why = !picked
      ? "Choose a provider."
      : picked + " is not available now: choose another provider.";
    select?.setCustomValidity(usable.includes(picked) ? "" : why);
  };

  return (
    <label className="flex flex-col gap-1.5">
      Provider
      <select
        name="provider"
        aria-label="Provider"
        ref={check}
        value={picked}
        // a model is the provider's: another provider starts on its own default
        onChange={(event) => {
          const provider = event.currentTarget.value;
          pick.run({ input: { form, provider, mode: carry(provider) } });
          undraft.run({ input: form });
        }}
      >
        {picked ? null : (
          <option value="" disabled>
            Choose a provider
          </option>
        )}
        {shown.map((one) => (
          <option key={one} value={one} disabled={!usable.includes(one)}>
            {usable.includes(one) ? one : one + " (not available now)"}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The form for a new agent: its provider, its folder, what it should do. In the chats on no mission (`place`), a new
 * chat: what it is for too, and it opens there.
 */
export function NewAgent({ place = "agents" }: { place?: "agents" | "chats" }) {
  const actions = useRef<DialogPrimitive.Root.Actions | null>(null);
  const starting = useRef(false);
  const sheet = `new-${place}`;
  const listed = useData(providers) ?? none;
  const refresh = useRun(readHarnesses);
  const first = useRun(defaultProvider);
  const pick = useRun(pickProvider);
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const begin = useRun(start);
  const undraft = useRun(undraftModel);
  // the model picked goes only with the provider it was picked for
  const drafted = useData(drafts, (all) => all[sheet]?.provider);

  const title = place === "chats" ? "New chat" : "New agent";
  return (
    <Dialog
      actionsRef={actions}
      onOpenChange={(next) => {
        if (!next) return;
        if (begin.status !== "pending") begin.reset();

        undraft.run({ input: sheet });
        pick.run({ input: { form: sheet, provider: "" } });
        // the providers and the harnesses: two reads, each its own; the list is made from both as it shows. Once the
        // providers are read, the form's provider is set: the first in use
        void load.runAsync().then(() => first.run({ input: { form: sheet } }));
        refresh.run({ input: {} });
      }}
    >
      <NewTrigger chat={place === "chats"} title={title} />
      <CreateDialog
        title={title}
        form={sheet}
        action="Start"
        busy={begin.status === "pending"}
        disabled={!listed.length}
        description="Choose a provider and a working folder on Home."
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
            const [
              provider = "",
              cwd = "",
              prompt = "",
              purpose = "",
              model,
              thinking,
              mode,
              wasMode,
            ] = [
              "provider",
              "cwd",
              "prompt",
              "purpose",
              "model",
              "thinking",
              "mode",
              "wasMode",
            ].map((name) => {
              const field = form.get(name);
              return typeof field === "string" ? field.trim() : "";
            });
            const chat = place === "chats" ? { purpose, place } : {};

            // the picked model only with the provider it was picked for (no branch: another provider reads nothing)
            const own = { [provider]: { model, thinking } }[String(drafted)];
            void begin
              .runAsync({ input: { provider, cwd, prompt, mode, wasMode, ...chat, ...own } })
              .then((answer) => {
                if (answer.kind === "started") dialog?.close();
              })
              .finally(() => {
                starting.current = false;
              });
          }}
        >
          <ProviderField form={sheet} />
          <div className="flex min-w-0 flex-col gap-1.5">
            Model
            <ModelField form={sheet} />
          </div>
          <StartPermission form={sheet} />
          <label className="flex flex-col gap-1.5">
            Working folder
            <input
              name="cwd"
              aria-label="Folder"
              placeholder="/path/to/project"
              autoCapitalize="none"
              spellCheck={false}
              list="paseo-folders"
              required
              className="rounded-md border bg-background px-3 font-mono text-sm"
            />
          </label>
          <Folders />
          {place === "chats" ? (
            <>
              <label className="flex flex-col gap-1.5">
                Purpose (optional)
                <input
                  name="purpose"
                  aria-label="Purpose"
                  placeholder="e.g. research"
                  list="chat-purposes"
                  maxLength={40}
                  className="rounded-md border bg-background px-3 font-mono text-sm"
                />
              </label>
              <Purposes />
            </>
          ) : null}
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

          <Failed text={why} />
          <Failed text={begin.data?.kind === "failed" ? begin.data.error : ""} />
        </form>
      </CreateDialog>
    </Dialog>
  );
}

function NewTrigger({ chat, title }: { chat: boolean; title: string }) {
  return (
    <DialogTrigger
      render={
        <Button
          variant="ghost"
          size={chat ? "icon-sm" : "icon"}
          className={chat ? "max-sm:h-11 max-sm:w-full" : undefined}
          title={title}
          aria-label={title}
        />
      }
    >
      <Plus />
      {chat ? <span className="sm:hidden">New chat</span> : null}
    </DialogTrigger>
  );
}
