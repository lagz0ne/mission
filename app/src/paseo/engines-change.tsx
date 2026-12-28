import { data } from "@tinkered/core";
import { useData, useRun, useController, useResource } from "@tinkered/react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { AccountEntry, EnginesRead, EnginesSaved } from "./account-contract";
import { saveEngines } from "./engines";
import { Permission } from "./permission";
import { permissions } from "./permission-rule";
import { profileList } from "./profiles";

// Engines > Change: one form for what a new lead runs on and its rolling. The choices are what this server's accounts
// offer; the server checks them again before it writes the mission config file.

type Read = Extract<EnginesRead, { kind: "read" }>;

const field = "h-8 min-w-0 rounded-md border bg-transparent px-2 text-sm";

/** The form, folded under the defaults and the rolling. */
export function ChangeEngines({ got }: { got: Read }) {
  const { book } = useData(profileList);
  const save = useRun(saveEngines);
  const entries = (book?.entries ?? []).filter(
    (one) => one.enabled && !got.doerOnly?.includes(one.id),
  );
  if (!entries.length) return null;

  const levels = [
    ...new Set(
      entries.flatMap((one) =>
        one.models.flatMap((model) => model.thinkingOptions?.map((level) => level.id) ?? []),
      ),
    ),
  ];
  return (
    <details data-change className="rounded-md border bg-card">
      <summary className="cursor-pointer px-3 py-2.5 text-sm">Change defaults and rolling</summary>
      <form
        aria-label="Change defaults and rolling"
        className="flex flex-col gap-3 border-t px-3 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const text = (name: string) => {
            const value = fields.get(name);
            return typeof value === "string" ? value : "";
          };

          const lead = text("lead");
          const cut = lead.indexOf("/");
          const accounts = [...fields.keys()]
            .filter((key) => key.startsWith("roll:"))
            .map((key) => ({ id: key.slice(5), at: Number(text(key)) }))
            .filter((one) => one.at > 0)
            .sort((a, b) => a.at - b.at)
            .map((one) => one.id);
          const fallback = [...fields.keys()]
            .filter((key) => key.startsWith("fall:") && !accounts.includes(key.slice(5)))
            .map((key) => key.slice(5));

          void save.runAsync({
            input: {
              lead: { provider: lead.slice(0, cut), model: lead.slice(cut + 1) },
              mode: text("mode"),
              thinking: text("thinking"),
              rotation: accounts.length
                ? { accounts, switchAt: Number(text("switchAt")), fallback }
                : null,
            },
          });
        }}
      >
        {/* a new read remounts the fields only, so they show the file as it is now and the save still says its word */}
        <div key={JSON.stringify(got)} className="flex flex-col gap-3">
          <LeadFields entries={entries} got={got} />
          <div className="grid gap-2">
            <Pick name="thinking" label="Thinking" value={got.thinking} choices={levels} />
          </div>
          <RollFields entries={entries} rotation={got.rotation} />
          <FallbackFields entries={entries} rotation={got.rotation} />
        </div>
        <div className="flex items-center justify-end gap-2">
          <Said said={save.data} />
          <Button type="submit" variant="primary" disabled={save.status === "pending"}>
            {save.status === "pending" ? <Spinner /> : null}
            Save
          </Button>
        </div>
      </form>
    </details>
  );
}

const editing = data<{
  form: string;
  provider: string;
  choice?: { base: string; mode: string };
} | null>({
  label: "engines.permission",
  initial: null,
});

/** Keep the config spelling of automatic review on model-only saves. */
function LeadFields({ entries, got }: { entries: readonly AccountEntry[]; got: Read }) {
  const form = useId();
  const change = useController(editing);
  const draft = useData(editing, (one) => (one?.form === form ? one : null));
  const words = useResource(permissions);
  const of = (id: string) => entries.find((e) => e.id === id);
  const family = (provider: string) => of(provider)?.base ?? provider;
  const provider = draft?.provider ?? got.lead.provider;
  const base = family(provider);
  const current = () => {
    const original = family(got.lead.provider);
    const saved = got.mode === "auto" && original === "codex" ? "auto-review" : got.mode;
    const choice = draft?.choice ?? { base: original, mode: saved };
    return words.resolve(base, of(provider)?.modes ?? [], undefined, choice);
  };
  const selected = current();
  const mode = got.mode === "auto" && selected === "auto-review" ? "auto" : selected;
  const select = (id: string) => change.set({ form, provider: id, choice: draft?.choice });
  const options = () => {
    const modes = of(provider)?.modes ?? [];
    if (family(provider) !== "codex") return modes;
    return modes
      .filter((o) => o.id !== "auto")
      .map((o) =>
        o.id === "auto-review" && mode === "auto" ? { id: "auto", label: "Auto review" } : o,
      );
  };

  return (
    <>
      <LeadField
        entries={entries}
        value={got.lead.provider + "/" + got.lead.model}
        select={select}
      />
      <Permission
        chosen={draft?.choice?.mode}
        name="mode"
        modes={options()}
        value={mode}
        onPick={(mode) =>
          change.set({
            form,
            provider,
            choice: { base, mode: mode === "auto" && base === "codex" ? "auto-review" : mode },
          })
        }
      />
    </>
  );
}

/** Each account's own default and each of its models, as "account/model". */
function LeadField({
  entries,
  value,
  select,
}: {
  entries: readonly AccountEntry[];
  value: string;
  select: (id: string) => void;
}) {
  const offered = entries.some((entry) =>
    [entry.id + "/", ...entry.models.map((model) => entry.id + "/" + model.id)].includes(value),
  );
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      Lead model
      <select
        name="lead"
        className={field}
        defaultValue={value}
        onChange={(e) => select(e.target.value.split("/")[0] ?? "")}
      >
        {offered ? null : <option value={value}>{value}: not offered here now</option>}
        {entries.flatMap((entry) => [
          <option key={entry.id + "/"} value={entry.id + "/"}>
            {entry.label}: its default
          </option>,
          ...entry.models.map((model) => (
            <option key={entry.id + "/" + model.id} value={entry.id + "/" + model.id}>
              {entry.label}: {model.label || model.id}
            </option>
          )),
        ])}
      </select>
    </label>
  );
}

/** A place in the rolling for each account, and the used % at which one is out. */
function RollFields({
  entries,
  rotation,
}: {
  entries: readonly AccountEntry[];
  rotation: Read["rotation"];
}) {
  const order = rotation?.rooms.map((one) => one.id) ?? [];
  // an account of the rolling that is not on here stays in the form: clear its place to take it out
  const rows = [
    ...entries.map((entry) => ({ id: entry.id, label: entry.label })),
    ...order
      .filter((id) => !entries.some((entry) => entry.id === id))
      .map((id) => ({ id, label: id + " (not on here now)" })),
  ];
  return (
    <>
      <fieldset className="flex flex-col gap-1">
        <legend className="text-xs text-muted-foreground">
          Rolling order (1 first; empty: not in the rolling)
        </legend>
        {rows.map((row) => (
          <label key={row.id} className="flex items-center justify-between gap-2 text-sm">
            {row.label}
            <input
              type="number"
              min={1}
              name={"roll:" + row.id}
              aria-label={"Rolling place of " + row.id}
              defaultValue={order.includes(row.id) ? order.indexOf(row.id) + 1 : ""}
              className={field + " w-16"}
            />
          </label>
        ))}
      </fieldset>
      <label className="flex items-center justify-between gap-2 text-sm">
        Out at (% used)
        <input
          type="number"
          min={1}
          max={100}
          required
          name="switchAt"
          defaultValue={rotation?.switchAt ?? 95}
          className={field + " w-16"}
        />
      </label>
    </>
  );
}

/** The accounts a lead goes to when every rolling account is out, in the file's order first. */
function FallbackFields({
  entries,
  rotation,
}: {
  entries: readonly AccountEntry[];
  rotation: Read["rotation"];
}) {
  const fallback = rotation?.fallback ?? [];
  const ids = [...new Set([...fallback, ...entries.map((entry) => entry.id)])];
  const label = (id: string) =>
    entries.find((entry) => entry.id === id)?.label ?? id + " (not on here now)";
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-xs text-muted-foreground">
        Fallback when every rolling account is out (an account in the rolling is skipped)
      </legend>
      {ids.map((id) => (
        <label key={id} className="flex items-center justify-between gap-2 text-sm">
          {label(id)}
          <input
            type="checkbox"
            name={"fall:" + id}
            aria-label={"Fallback " + id}
            defaultChecked={fallback.includes(id)}
          />
        </label>
      ))}
    </fieldset>
  );
}

/** What the last save said. */
function Said({ said }: { said: EnginesSaved | undefined }) {
  if (said?.kind === "refused") {
    return (
      <p role="alert" className="text-xs text-destructive">
        {said.why}
      </p>
    );
  }

  return said?.kind === "saved" ? (
    <p role="status" className="text-xs text-muted-foreground">
      Saved. New leads and the keeper use it from now on.
    </p>
  ) : null;
}

/** A choice of words, with the one the file has now even when no account offers it. */
function Pick({
  name,
  label,
  value,
  choices,
}: {
  name: string;
  label: string;
  value: string;
  choices: string[];
}) {
  const all = choices.includes(value) ? choices : [value, ...choices];
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <select name={name} className={field} defaultValue={value}>
        {all.map((one) => (
          <option key={one} value={one}>
            {one}
          </option>
        ))}
      </select>
    </label>
  );
}
