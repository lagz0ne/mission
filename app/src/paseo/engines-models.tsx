import { useData } from "@tinkered/react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";

import type { ModelRow } from "./account-contract";
import { profileList } from "./profiles";

/** Engines > Models: each model once, with the accounts that serve it; this server first, then each linked host. */
export function ModelsSection() {
  const { book, hosts } = useData(profileList);
  const groups = [
    { id: "home", name: "This server", models: book?.models ?? [] },
    ...hosts.map((one) => ({ id: one.serverId, name: one.name, models: one.book?.models ?? [] })),
  ].filter((group) => group.models.length);
  if (!groups.length) return null;

  return (
    <SettingsSection
      title="Models"
      info="Each model once, with the accounts that serve it. A star marks an account whose default it is."
    >
      {groups.map((group) => (
        <div key={group.id} data-models={group.id} className="flex flex-col gap-1">
          {groups.length > 1 ? (
            <h3 className="px-1 pt-1 text-xs text-muted-foreground">{group.name}</h3>
          ) : null}
          <SettingsCard>
            {group.models.map((row) => (
              <Model key={row.id} row={row} />
            ))}
          </SettingsCard>
        </div>
      ))}
    </SettingsSection>
  );
}

/** One model: its name, and a chip for each account that serves it. */
function Model({ row }: { row: ModelRow }) {
  return (
    <div data-model={row.id}>
      <SettingsRow label={row.label} hint={row.label === row.id ? undefined : row.id}>
        <span className="flex flex-wrap justify-end gap-1">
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
      </SettingsRow>
    </div>
  );
}
