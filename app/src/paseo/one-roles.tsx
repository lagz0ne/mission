import { data, operation, resource } from "@tinkered/core";
import { useData, useRun, useResource } from "@tinkered/react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { Loading } from "@/shell/loading";

import { bridge } from "./bridge";
import { group, RowText, rowTap, SectionTitle } from "./one-row";
import { Vendor } from "./one-service";
import { readTurns } from "./read-turns";
import {
  startAccounts,
  roleRotation,
  names,
  roleImpact,
  roleOptions,
  type Field,
  type Option,
} from "./role-options";
import type { Patch, Role, RoleBook, RoleRow } from "./roles-contract";

const current = data<RoleBook | null | undefined>({ label: "accounts.roles", initial: undefined });
type Edit = { role: Role; patch: Patch };
const draft = data<Edit | null>({ label: "accounts.roles.draft", initial: null });

const editRole = operation({
  label: "accounts.roles.edit",
  depends: { draft: draft.controller },
  run: ({ draft }, { input }: { input: Edit | null }) => draft.set(input),
});

export const readRoles = operation({
  label: "accounts.roles.read",
  depends: {
    read: bridge.api["roles.read"],
    current: current.controller,
    draft: draft.controller,
    turns: readTurns,
  },
  run: async ({ read, current, draft, turns }, { input }: { input: { opening?: boolean } }) => {
    const turn = turns.start("roles");
    if (input.opening) current.set(undefined);
    const next = await read.run({ input: {} }).catch(() => null);
    if (turn.newest()) {
      draft.set(null);
      current.set(next);
    }
    turn.end();
  },
});

const roleWords = resource({
  label: "accounts.roles.words",
  factory: () => {
    const words: Record<string, string> = {
      claude: "Claude",
      codex: "Codex",
      "auto-review": "Auto review",
    };
    const word = (id: string) =>
      words[id] ||
      id.charAt(0).toUpperCase() +
        id
          .slice(1)
          .replaceAll("-", " ")
          .replace(/([A-Z])/g, " $1")
          .toLowerCase();
    const label = (option: Option) => option.label || word(option.id);
    const shown = (field: Field) =>
      field.mixed
        ? (field.summary ?? "Depends on the account")
        : label(field.options.find((o) => o.id === field.value) ?? { id: field.value }) ||
          "Default";

    const stays = (book: RoleBook, row: RoleRow, keep: RoleRow["keep"]) => {
      const profile = book.profiles.find((p) => p.id === row.provider);
      const who = profile?.label || row.provider;
      const model = profile?.models.find((m) => m.id === row.model);
      const title = label(model ?? { id: row.model }) || "Default";
      return keep?.map((role) => names[role] + " stays on " + who + " · " + title);
    };
    return { label, shown, word, stays };
  },
});

function StartsNote({ book }: { book: RoleBook | null | undefined }) {
  const rotation = useResource(roleRotation);
  const fallback =
    book?.fallback?.length ||
    book?.rows.some((row) => row.role !== "doer" && rotation(book, row.provider).otherTool);
  return (
    <p className="mt-2 px-1 text-xs text-muted-foreground">
      Only new starts use these settings.
      {fallback ? " When tokens run out, another account may start with its own." : ""}
    </p>
  );
}

export function RoleDefaults() {
  const read = useRun(readRoles);
  const book = useData(current);
  const editing = useData(draft);
  return (
    <section
      aria-label="For new work"
      data-roles
      ref={(node) => {
        if (node && read.isIdle) read.run({ input: { opening: true } });
      }}
    >
      <SectionTitle>For new work</SectionTitle>
      {book === undefined ? (
        <Loading />
      ) : (
        <div className={group + " min-h-[calc(10.5rem+4px)]"}>
          {book?.wrong ? (
            <p role="alert" className="border-b p-4 text-sm">
              {book.wrong}
            </p>
          ) : null}
          {book?.rows.map((row) => (
            <RoleLine
              key={row.role}
              book={book}
              row={row}
              patch={editing?.role === row.role ? editing.patch : null}
            />
          ))}
          {book === null ? (
            <p role="alert" className="p-4 text-sm">
              Couldn’t read these settings. Try Read again.
            </p>
          ) : null}
        </div>
      )}
      <StartsNote book={book} />
    </section>
  );
}

type Line = { book: RoleBook; row: RoleRow; patch: Patch | null };

function RoleLine({ book, row, patch }: Line) {
  const { shown, word } = useResource(roleWords);
  const edit = useRun(editRole);
  const fields = useResource(roleOptions)(book, row, {});
  const ids = useResource(startAccounts)(book, row);
  const services = new Set(ids.map((id) => book.profiles.find((p) => p.id === id)?.base ?? id));
  const service = services.size === 1 ? [...services][0] : undefined;

  const words = [shown(fields.model), shown(fields.effort), shown(fields.mode)];
  const detail = words
    .filter((w, i) => w !== "Depends on the account" || words.indexOf(w) === i)
    .join(" · ");
  return (
    <Collapsible open={!!patch}>
      <button
        type="button"
        data-row
        aria-expanded={!!patch}
        className={rowTap}
        onClick={() => edit.run({ input: patch ? null : { role: row.role, patch: {} } })}
      >
        <Vendor name={word(service ?? "")} />
        <RowText name={names[row.role]} detail={detail} />
        <ChevronDown
          aria-hidden
          className={"size-4 shrink-0 text-muted-foreground " + (patch ? "rotate-180" : "")}
        />
      </button>
      <CollapsibleContent inert={!patch}>
        <div className="border-t">
          <RoleEditor row={row} book={book} patch={patch ?? {}} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function RoleEditor({ book, row, patch }: Line & { patch: Patch }) {
  const edit = useRun(editRole);
  const save = useRun(bridge.api["roles.set"]);
  const read = useRun(readRoles);
  const fields = useResource(roleOptions)(book, row, patch);
  const { affected, keep } = useResource(roleImpact)(book, row, patch);
  const kept = useResource(roleWords).stays(book, row, keep);

  const choices = Object.values(fields).some((field) => !field.why);
  const busy = save.isPending || read.isPending;
  const error = save.isError
    ? "Couldn’t save. Try again."
    : save.data?.kind === "refused"
      ? save.data.why
      : "";

  const change = (key: keyof Patch, value: string) => {
    const next = { ...patch, [key]: value };
    if (value === row[key]) delete next[key];
    if (key === "model") delete next.effort;
    edit.run({ input: { role: row.role, patch: next } });
  };
  const submit = () => {
    void save
      .runAsync({ input: { role: row.role, was: row.was, patch } })
      .then((answer) => {
        if (answer.kind === "saved") read.run({ input: {} });
      })
      .catch(() => undefined);
  };
  return (
    <fieldset disabled={busy} className="min-w-0 divide-y text-sm">
      <Choice
        title="Model"
        also={affected.model}
        kept={kept}
        field={fields.model}
        pick={(v) => change("model", v)}
      />
      <Choice
        title="Effort"
        also={affected.effort}
        field={fields.effort}
        pick={(v) => change("effort", v)}
      />
      <Choice
        title="Permission"
        also={affected.mode}
        field={fields.mode}
        pick={(v) => change("mode", v)}
      />
      {error ? (
        <p className="p-3 text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {choices ? (
        <div className="flex justify-end gap-2 px-4 py-2">
          <Button className="h-11 px-4" variant="ghost" onClick={() => edit.run({ input: null })}>
            Cancel
          </Button>
          <Button
            className="h-11 px-4"
            disabled={!Object.keys(patch).length || Object.values(fields).some((f) => !f.valid)}
            onClick={submit}
          >
            Save
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

function Choice({
  title,
  also,
  kept,
  field,
  pick,
}: {
  title: string;
  also?: string;
  kept?: string[];
  field: Field;
  pick: (value: string) => void;
}) {
  const { shown, label } = useResource(roleWords);
  const { value, options, why } = field;
  return (
    <div className="pr-4 pl-12">
      <div className="flex min-h-13 items-center gap-2">
        <span className="text-muted-foreground">{title}</span>
        {why ? (
          <span className="min-w-0 flex-1 text-right wrap-anywhere">
            {shown(field)}
            <small className="block text-xs text-muted-foreground">{why}</small>
          </span>
        ) : (
          <div className="relative min-w-0 flex-1">
            <select
              aria-label={title}
              className="h-12 w-full cursor-pointer appearance-none truncate bg-card pr-6 text-right"
              value={value}
              onChange={(e) => pick(e.target.value)}
            >
              {!options.some((o) => o.id === value) ? (
                <option value={value} disabled>
                  {field.valid ? shown(field) : "Choose " + title.toLowerCase()}
                </option>
              ) : null}
              {options.map((o) => (
                <option value={o.id} key={o.id}>
                  {label(o)}
                </option>
              ))}
            </select>
            <ChevronDown
              aria-hidden
              className="pointer-events-none absolute top-4 right-0 size-4 text-muted-foreground"
            />
          </div>
        )}
      </div>
      {kept?.map((line) => (
        <p key={line} className="pb-2 text-xs text-muted-foreground wrap-anywhere">
          {line}
        </p>
      ))}
      {also ? <p className="pb-2 text-xs text-muted-foreground">Also changes: {also}</p> : null}
    </div>
  );
}
