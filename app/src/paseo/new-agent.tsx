import { useData, useRun } from "@tinkered/react";
import { ChevronRight, Plus } from "lucide-react";

import { Purposes } from "@/chats/purposes";
import { Button } from "@/components/ui/button";

import { agents } from "./chat";
import { ModelPicker } from "./model-picker";
import { loadProviders, providers, start, unprovided } from "./start-agent";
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
        className="flex items-center gap-2 rounded-sm border px-2 py-1 text-left"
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
 * The form for a new agent: its provider, its folder, what it should do. In the chats on no mission (`place`), a new
 * chat: what it is for too, and it opens there.
 */
export function NewAgent({ place = "agents" }: { place?: "agents" | "chats" }) {
  const listed = useData(providers) ?? none;
  const why = useData(unprovided);
  const load = useRun(loadProviders);
  const begin = useRun(start);
  const undraft = useRun(undraftModel);
  const sheet = `new-${place}`;
  // the model picked goes only with the provider it was picked for
  const drafted = useData(drafts, (all) => all[sheet]?.provider);

  return (
    <details
      className="relative"
      onToggle={(event) => {
        // a form opened again starts on the default model, as its provider starts on the first
        if (event.currentTarget.open) {
          undraft.run({ input: sheet });
          load.run();
        }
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
          const [provider = "", cwd = "", prompt = "", purpose = "", model = "", thinking = ""] = [
            "provider",
            "cwd",
            "prompt",
            "purpose",
            "model",
            "thinking",
          ].map((name) => String(form.get(name) ?? "").trim());
          const chat = place === "chats" ? { purpose, place } : {};

          // the picked model only with the provider it was picked for (no branch: another provider reads nothing)
          const own = { [provider]: { model, thinking } }[String(drafted)];
          begin.run({ input: { provider, cwd, prompt, ...chat, ...own } });
        }}
      >
        <select
          name="provider"
          aria-label="Provider"
          className="rounded-sm border bg-transparent px-2 py-1"
          // a model is the provider's: another provider starts on its own default
          onChange={() => undraft.run({ input: sheet })}
        >
          {listed.map((one) => (
            <option key={one} value={one}>
              {one}
            </option>
          ))}
        </select>
        <ModelField form={sheet} />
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
