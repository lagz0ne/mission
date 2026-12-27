import { useData, useResource } from "@tinkered/react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";

import type { EnginesRead } from "./account-contract";
import { enginesDefaults } from "./engines";
import { ChangeEngines } from "./engines-change";
import { permissions } from "./permission-rule";
import { profileList } from "./profiles";

// Engines > Defaults and Rolling, as the mission config file says them; the form under them changes them.

type Read = Extract<EnginesRead, { kind: "read" }>;
type Room = NonNullable<Read["rotation"]>["rooms"][number];

/** What a new lead runs on, and its rolling; a read that failed says why. */
export function DefaultsSection() {
  const got = useData(enginesDefaults);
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

  return (
    <>
      <LeadDefaults got={got} />
      <Rolling rotation={got.rotation} />
      <ChangeEngines got={got} />
    </>
  );
}

/** A new lead's account and model, mode, thinking and context window. */
function LeadDefaults({ got }: { got: Read }) {
  const { profiles, book } = useData(profileList);
  const words = useResource(permissions);

  const family = () =>
    book?.entries.find((e) => e.id === got.lead.provider)?.base ?? got.lead.provider;
  const mode = got.mode === "auto" && family() === "codex" ? "auto-review" : got.mode;
  const account = profiles.find((one) => one.id === got.lead.provider)?.label ?? got.lead.provider;

  return (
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
          <SettingsRow label="Permission">
            <span className="text-sm">{words.label({ id: mode })}</span>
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
  );
}

/** The rolling accounts as the keeper judges them, and where a new lead starts now. */
function Rolling({ rotation }: { rotation: Read["rotation"] }) {
  const { profiles } = useData(profileList);
  const label = (id: string) => profiles.find((one) => one.id === id)?.label ?? id;
  return (
    <SettingsSection
      title="Rolling"
      info="Mission skips refused logins. A fallback of another kind needs a usage reading or a successful check in the last day. When tokens run out, the lead normally moves after its turn. If Mission can’t match its permission on the other account, the lead stays where it is."
    >
      <div data-rolling className="contents">
        {rotation ? (
          <SettingsCard>
            {rotation.rooms.map((room) => (
              <RollRow key={room.id} room={room} label={label(room.id)} />
            ))}
            <SettingsRow label="A new lead starts on" hint={rotation.next.why || undefined}>
              <span data-next className="text-sm">
                {rotation.next.account === null ? "Not known" : label(rotation.next.account)}
              </span>
            </SettingsRow>
            <SettingsRow label="Out at">
              <span className="text-sm">{rotation.switchAt}% used</span>
            </SettingsRow>
            <SettingsRow label="Configured fallbacks">
              <span data-fallback className="text-sm">
                {rotation.fallback.length ? rotation.fallback.map(label).join(", ") : "none"}
              </span>
            </SettingsRow>
          </SettingsCard>
        ) : (
          <p className="px-1 text-xs text-muted-foreground">
            Off: no "rotation" accounts in the mission config file. A lead stays on its account.
          </p>
        )}
      </div>
    </SettingsSection>
  );
}

/** One account to roll to: its room as the keeper judges it, or why it is out and until when. */
function RollRow({ room, label }: { room: Room; label: string }) {
  const back = room.back ? " until " + new Date(room.back).toLocaleString() : "";
  const said = room.out
    ? "out: " + room.why + back
    : room.room === null
      ? "usage unknown"
      : Math.round(room.room) + "% room";
  return (
    <div data-roll={room.id}>
      <SettingsRow label={label}>
        <span className={room.out ? "text-sm text-destructive" : "text-sm"}>{said}</span>
      </SettingsRow>
    </div>
  );
}
