import { useData, useResource, useRun } from "@tinkered/react";
import { RotateCw } from "lucide-react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { Profile } from "./contract";
import { profileList, profilesKit, readProfiles } from "./profiles";

// Settings > Profiles: who each agent provider signs in as (the human, 12-15: "let user managing profiles (as in claude
// and codex etc)"). Each row: its name; built on which provider; whether it runs here; whether its CLI is signed in.

/** The profiles, read as Settings shows them, and again on a tap. */
export function ProfilesSection() {
  const kit = useResource(profilesKit);
  const list = useData(profileList);
  const read = useRun(readProfiles);
  return (
    <SettingsSection
      title="Profiles"
      info="Who each agent provider signs in as. A profile is one of Paseo's providers, or one built on Claude or Codex with a sign-in of its own."
      trailing={
        <Tip label="Read the profiles again">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Read the profiles again"
            disabled={list.state === "loading"}
            onClick={() => read.run({ input: {} })}
          >
            {list.state === "loading" ? <Spinner /> : <RotateCw />}
          </Button>
        </Tip>
      }
    >
      <div ref={kit.shows} data-profiles className="contents">
        {list.state === "failed" ? (
          <p role="alert" className="text-xs text-destructive">
            Could not read the profiles: {list.error}
          </p>
        ) : null}
        {list.profiles.length ? (
          <SettingsCard>
            {list.profiles.map((one) => (
              <ProfileRow key={one.id} profile={one} />
            ))}
          </SettingsCard>
        ) : null}
      </div>
    </SettingsSection>
  );
}

/** One profile: its name; what it is built on, whether it runs here; its sign-in. */
function ProfileRow({ profile }: { profile: Profile }) {
  const hint = [
    profile.custom ? `on ${profile.base}` : "",
    profile.enabled ? "" : "off",
    profile.status === "ready" || !profile.enabled ? "" : profile.status,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div data-profile={profile.id}>
      <SettingsRow label={profile.label} hint={hint || undefined}>
        <SignedIn profile={profile} />
      </SettingsRow>
    </div>
  );
}

/** Whether a profile's CLI is signed in, and how; a dash when Mission cannot tell. */
function SignedIn({ profile }: { profile: Profile }) {
  if (profile.signedIn === "") return <span className="text-xs text-muted-foreground">—</span>;

  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className={`size-2 rounded-full ${profile.signedIn === "yes" ? "bg-leg-done" : "bg-destructive"}`}
      />
      {profile.signedIn === "yes"
        ? `signed in${profile.how ? ` · ${profile.how}` : ""}`
        : "signed out"}
    </span>
  );
}
