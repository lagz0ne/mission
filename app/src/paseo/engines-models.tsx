import { useData } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { SettingsCard, SettingsSection } from "@/components/settings";

import type { ModelRow } from "./account-contract";
import { profileList } from "./profiles";

/** Engines > Models: each model once, with the accounts that serve it; this server first, then each linked host. */
export function ModelsSection() {
  const { book, hosts, state, error } = useData(profileList);
  const groups = [
    { id: "home", name: "This server", models: book?.models ?? [] },
    ...hosts.map((one) => ({ id: one.serverId, name: one.name, models: one.book?.models ?? [] })),
  ].filter((group) => group.models.length);
  if (!groups.length) {
    // a list that did not come back is not an empty one: the server drops a failed model read
    const listed = Boolean(book) || hosts.some((one) => one.book);
    return <NoModels state={listed || state !== "done" ? state : "missing"} error={error} />;
  }

  return (
    <SettingsSection
      title="Models"
      info="Each model once, with the accounts that serve it. A star marks an account whose default it is."
    >
      {groups.map((group, index) => (
        // each host folds: four hosts of 25 models made a phone scroll 15 screens
        <details key={group.id} data-models={group.id} open={index === 0} className="group/models">
          <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1 font-medium">
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 transition-transform group-open/models:rotate-90"
              />
              {group.name}
            </span>
            <span className="tabular-nums">
              {group.models.length} model{group.models.length === 1 ? "" : "s"}
            </span>
          </summary>
          <SettingsCard>
            {group.models.map((row) => (
              <Model key={row.id} row={row} />
            ))}
          </SettingsCard>
        </details>
      ))}
    </SettingsSection>
  );
}

/** The Models tab with nothing to list says why: still reading, a read that failed, or no account lists its models. */
function NoModels({ state, error }: { state: string; error: string }) {
  const said =
    state === "loading"
      ? "Loading models…"
      : state === "failed"
        ? "Could not read the models: " + error
        : state === "missing"
          ? "The model list did not come back. Refresh to try again."
          : "No account here lists its models.";
  return (
    <SettingsSection title="Models">
      <p
        data-models-none
        role={state === "failed" ? "alert" : "status"}
        className={
          "px-1 text-xs " + (state === "failed" ? "text-destructive" : "text-muted-foreground")
        }
      >
        {said}
      </p>
    </SettingsSection>
  );
}

/** One model: its name and id on one line, a chip for each account that serves it below. */
function Model({ row }: { row: ModelRow }) {
  return (
    <div data-model={row.id} className="flex flex-col gap-1 px-3 py-2">
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="text-sm">{row.label}</span>
        {row.label === row.id ? null : (
          <span className="truncate text-xs text-muted-foreground">{row.id}</span>
        )}
      </div>
      <span className="flex flex-wrap gap-1">
        {row.accounts.map((one) => (
          <span
            key={one.id}
            data-model-account={one.id}
            title={one.ready ? undefined : "Not ready"}
            className={
              "rounded border px-1.5 py-0.5 text-xs " +
              (one.ready ? "text-foreground" : "text-muted-foreground line-through")
            }
          >
            {one.main ? "★ " : ""}
            {one.label}
          </span>
        ))}
      </span>
    </div>
  );
}
