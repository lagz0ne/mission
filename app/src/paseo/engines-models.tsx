import { useData } from "@tinkered/react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";

import { profileList } from "./profiles";

/** Engines > Models: each model once, with the accounts on this server that serve it. */
export function ModelsSection() {
  const { book } = useData(profileList);
  const rows = book?.models ?? [];
  if (!rows.length) return null;

  return (
    <SettingsSection
      title="Models"
      info="Each model once, with the accounts on this server that serve it. A star marks an account whose default it is."
    >
      <SettingsCard>
        {rows.map((row) => (
          <div key={row.id} data-model={row.id}>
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
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
