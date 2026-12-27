import { useData, useRun } from "@tinkered/react";
import { Check, Pin, Search } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { closePicker, models, picker, pinned, searchPicker, unlisted, type Model } from "./tune";

// The model picker, as Paseo's: a dialog over the page (a sheet from the bottom on a phone) that lists the provider's
// models, a search box over them, the model now marked, and each model's thinking options beside it. A tap on a model
// picks it (how hard it thinks: the one now when the model has it, else the model's default); a tap on a thinking
// option picks the model and that option.

const noModels: readonly Model[] = [];
const noPins: readonly string[] = [];

/**
 * The picker for `id` (an agent, or a new agent's form): open while `picker` is for it. `model` and `thinking` are
 * the ones now; `onChoose` takes the model picked and how hard it thinks; `failed` says why the last pick did not
 * take.
 */
export function ModelPicker({
  id,
  model,
  thinking,
  onChoose,
  permission,
  failed,
}: {
  id: string;
  model?: string | null;
  thinking?: string | null;
  onChoose: (model: string, thinking: string | undefined) => void;
  permission?: React.ReactNode;
  failed?: string;
}) {
  const open = useData(picker, (one) => one?.for === id);
  const key = useData(picker, (one) =>
    one?.server ? JSON.stringify([one.server, one.provider]) : (one?.provider ?? ""),
  );
  const query = useData(picker, (one) => one?.query ?? "");
  const all = useData(models, (each) => each[key] ?? noModels);
  const why = useData(unlisted, (each) => each[key]);
  // the harness's pins come first (the models list is in that order already); a line closes them
  const pins = useData(pinned, (each) => each[key] ?? noPins);
  const close = useRun(closePicker);
  const search = useRun(searchPicker);
  const words = query.trim().toLowerCase();
  const shown = all.filter(
    (one) =>
      one.isSelectable !== false &&
      [one.label, one.id].some((name) => name.toLowerCase().includes(words)),
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close.run();
      }}
    >
      <DialogContent
        aria-label="Model"
        className="flex max-h-[80dvh] flex-col gap-0 p-0 max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[env(safe-area-inset-bottom)] sm:max-w-md"
      >
        <DialogTitle className="px-4 pt-4 pb-3">Model</DialogTitle>
        {permission ? <div className="mx-3 mb-2">{permission}</div> : null}
        <label className="mx-3 mb-2 flex h-7 shrink-0 items-center gap-1 rounded-md border bg-card px-2 focus-within:border-ring/50">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search models"
            placeholder="Search models"
            value={query}
            onChange={(event) => search.run({ input: event.currentTarget.value })}
            className="min-w-0 flex-1 bg-transparent placeholder:text-muted-foreground"
          />
        </label>
        <div className="flex min-h-0 flex-col overflow-y-auto overscroll-contain px-2 pb-2">
          {shown.map((one, index) => (
            <Row
              key={one.id}
              one={one}
              now={one.id === model}
              pin={pins.includes(one.id)}
              last={pins.includes(one.id) && !pins.includes(shown[index + 1]?.id ?? "")}
              thinking={thinking}
              onChoose={onChoose}
            />
          ))}
          {all.length && !shown.length ? (
            <p className="px-3 py-4 text-sm text-muted-foreground">No model matches</p>
          ) : null}
        </div>
        {why ? <p className="px-4 pb-3 text-xs text-destructive">Models: {why}</p> : null}
        {failed ? (
          <p className="px-4 pb-3 text-xs text-destructive">Not changed: {failed}</p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** One model: its name (a check when it is the one now), and its thinking options, the one now checked. */
function Row({
  one,
  now,
  pin,
  last,
  thinking,
  onChoose,
}: {
  one: Model;
  now: boolean;
  /** pinned on its harness; the last pin draws a line under it */
  pin: boolean;
  last: boolean;
  thinking?: string | null;
  onChoose: (model: string, thinking: string | undefined) => void;
}) {
  const options = one.thinkingOptions ?? [];
  const ids = options.map((option) => option.id);
  // picked alone, it thinks as now when it can, else as its default, else its first option
  const alone = [
    thinking,
    one.defaultThinkingOptionId,
    options.find((option) => option.isDefault)?.id,
    ids[0],
  ].find((id) => typeof id === "string" && ids.includes(id));

  return (
    <div
      data-model
      data-pinned={pin || undefined}
      className={
        "flex flex-col rounded-md hover:bg-muted/60" +
        (last ? " mb-1 rounded-b-none border-b pb-1" : "")
      }
    >
      <button
        type="button"
        aria-label={one.label}
        aria-current={now}
        className="flex min-h-8 w-full items-center gap-3 rounded-md px-3 text-left text-sm"
        onClick={() => onChoose(one.id, alone ?? undefined)}
      >
        {pin ? (
          <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />
        ) : null}
        <span className="flex-1 truncate">{one.label}</span>
        {now ? <Check className="size-4 shrink-0" /> : null}
      </button>
      {options.length ? (
        <div
          role="radiogroup"
          aria-label={`${one.label} thinking`}
          className="flex flex-wrap gap-1 px-3 pb-2"
        >
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-label={`${one.label} ${option.label}`}
              aria-checked={now && option.id === thinking}
              className="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground aria-checked:border-primary aria-checked:bg-primary aria-checked:text-primary-foreground"
              onClick={() => onChoose(one.id, option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
