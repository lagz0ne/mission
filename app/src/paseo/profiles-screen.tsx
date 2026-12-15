import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { LogIn, RotateCw } from "lucide-react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import type { Profile, ProfileAdded } from "./contract";
import { addProfile, profileList, profilesKit, readProfiles, signInProfile } from "./profiles";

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
        <SettingsCard>
          {list.profiles.map((one) => (
            <ProfileRow key={one.id} profile={one} />
          ))}
          <AddProfile />
        </SettingsCard>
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
        <span className="flex items-center gap-2">
          <SignedIn profile={profile} />
          {profile.base === "claude" || profile.base === "codex" ? (
            <SignIn profile={profile} />
          ) : null}
        </span>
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

/** A profile on Claude or Codex by its name: its own folder, so it signs in apart from the others. */
function AddProfile() {
  const add = useRun(addProfile);
  const said = add.data;
  return (
    <form
      aria-label="Add a profile"
      className="flex flex-col gap-2 px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const label = fields.get("label");
        void add
          .runAsync({
            input: {
              label: typeof label === "string" ? label : "",
              base: fields.get("base") === "codex" ? "codex" : "claude",
            },
          })
          .then((done) => done.kind === "added" && form.reset());
      }}
    >
      <div className="flex gap-2 max-sm:flex-col">
        <Input
          name="label"
          required
          aria-label="Profile name"
          placeholder="Name, such as Work"
          autoComplete="off"
          className="sm:flex-[2]"
        />
        <select
          name="base"
          aria-label="Built on"
          defaultValue="claude"
          className="h-8 rounded-md border bg-transparent px-2 text-sm sm:flex-1"
        >
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          className="h-8 self-start max-sm:self-end"
          disabled={add.status === "pending"}
        >
          {add.status === "pending" ? <Spinner /> : null}
          Add profile
        </Button>
      </div>
      <AddSaid said={said} />
    </form>
  );
}

/** What adding said: where the new profile keeps its sign-in, or why it was not added. */
function AddSaid({ said }: { said: ProfileAdded | undefined }) {
  if (said === undefined) return null;

  if (said.kind === "added") {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        Added {said.id}. It keeps its sign-in in {said.folder}.
      </p>
    );
  }

  return (
    <p role="alert" className="text-xs text-destructive">
      {said.kind === "refused" ? said.why : `Could not add it: ${said.error}`}
    </p>
  );
}

/** Signs a Claude or Codex profile in: its CLI's login runs in a terminal of the app, which opens. */
function SignIn({ profile }: { profile: Profile }) {
  const signIn = useRun(signInProfile);
  const navigate = useNavigate();
  const said = signIn.data;
  const why = said?.kind === "refused" ? said.why : said?.kind === "failed" ? said.error : "";
  return (
    <>
      <Tip label={why || `Sign in to ${profile.label}`}>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={`Sign in to ${profile.label}`}
          disabled={signIn.status === "pending"}
          onClick={() =>
            void signIn.runAsync({ input: { id: profile.id } }).then((done) =>
              done.kind === "opened"
                ? navigate({
                    to: "/terminals/$terminal",
                    params: { terminal: done.terminal },
                    search: { space: "" },
                  })
                : undefined,
            )
          }
        >
          {signIn.status === "pending" ? <Spinner /> : <LogIn />}
        </Button>
      </Tip>
      {why ? (
        <span role="alert" className="sr-only">
          {why}
        </span>
      ) : null}
    </>
  );
}
