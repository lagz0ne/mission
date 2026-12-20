import { useData } from "@tinkered/react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";

import type { Profile, UsageWindow } from "./contract";
import { enginesDefaults } from "./engines";
import { profileList } from "./profiles";

// Engines > Defaults and Rolling, as the mission config file says them. Read only: the page cannot change them yet.

/** What a new lead runs on: its account and model, mode, thinking and context window. */
export function DefaultsSection() {
  const got = useData(enginesDefaults);
  const { profiles } = useData(profileList);
  if (got.kind === "loading") return null;

  if (got.kind === "failed") {
    return (
      <SettingsSection title="Defaults">
        <p role="alert" className="text-xs text-destructive">
          Could not read the defaults: {got.error}
        </p>
      </SettingsSection>
    );
  }

  const account = profiles.find((one) => one.id === got.lead.provider)?.label ?? got.lead.provider;
  const rotation = got.rotation;
  return (
    <>
      <SettingsSection
        title="Defaults"
        info="What a new lead runs on, from the mission config file (lead, mode, thinking, ctxMax)."
      >
        <div data-defaults className="contents">
          <SettingsCard>
            <SettingsRow label="Lead model" hint={got.lead.provider + "/" + got.lead.model}>
              <span className="text-sm">
                {got.lead.model || "the account's default"} on {account}
              </span>
            </SettingsRow>
            <SettingsRow label="Mode">
              <span className="text-sm">{got.mode}</span>
            </SettingsRow>
            <SettingsRow label="Thinking">
              <span className="text-sm">{got.thinking}</span>
            </SettingsRow>
            <SettingsRow label="Context window">
              <span className="text-sm">{Math.round(got.ctxMax / 1000)}k tokens</span>
            </SettingsRow>
          </SettingsCard>
        </div>
      </SettingsSection>
      <SettingsSection
        title="Rolling"
        info="When a lead's account is out, the lead moves to the next account in this list with room, after its turn."
      >
        <div data-rolling className="contents">
          {rotation ? (
            <SettingsCard>
              {rotation.accounts.map((id, at) => (
                <RollRow
                  key={id}
                  at={at}
                  profile={profiles.find((one) => one.id === id)}
                  id={id}
                  switchAt={rotation.switchAt}
                />
              ))}
              <SettingsRow label="Out at">
                <span className="text-sm">{rotation.switchAt}% used</span>
              </SettingsRow>
            </SettingsCard>
          ) : (
            <p className="px-1 text-xs text-muted-foreground">
              Off: no "rotation" accounts in the mission config file. A lead stays on its account.
            </p>
          )}
        </div>
      </SettingsSection>
    </>
  );
}

/** One account to roll to: its place in the order, and how much of it is used. */
function RollRow({
  at,
  id,
  profile,
  switchAt,
}: {
  at: number;
  id: string;
  profile: Profile | undefined;
  switchAt: number;
}) {
  return (
    <div data-roll={id}>
      <SettingsRow
        label={at + 1 + ". " + (profile?.label ?? id)}
        hint={profile ? undefined : "Not an account on this server"}
      >
        <Room windows={profile?.usage.windows ?? []} switchAt={switchAt} />
      </SettingsRow>
    </div>
  );
}

/** The most used window of an account, and "out" at the rolling's limit. */
function Room({ windows, switchAt }: { windows: readonly UsageWindow[]; switchAt: number }) {
  const used = Math.max(-1, ...windows.map((one) => one.usedPct ?? -1));
  if (used < 0) return <span className="text-sm">usage unknown</span>;

  const out = used >= switchAt;
  return (
    <span className={out ? "text-sm text-destructive" : "text-sm"}>
      {Math.round(used) + "% used" + (out ? " · out" : "")}
    </span>
  );
}
