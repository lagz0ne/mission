import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { KeyRound, LogIn, RotateCw } from "lucide-react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import type { AccountUsage, HostUsage, Profile, ProfileAdded, ProfileTokenSaved } from "./contract";
import {
  addProfile,
  profileList,
  profilesKit,
  readProfiles,
  saveToken,
  signInProfile,
} from "./profiles";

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
        {list.hosts.map((one) => (
          <HostAccounts key={one.serverId} host={one} />
        ))}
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
    <>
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
      <Usage id={profile.id} usage={profile.usage} />
      <TokenForm profile={profile} />
    </>
  );
}

/**
 * How much of its plan an account has used, as the daemon reports it: each window, how full, and when it resets (in
 * this device's time); a full one in red. Or why Mission cannot say. Nothing when the daemon reports nothing.
 */
function Usage({ id, usage }: { id: string; usage: AccountUsage }) {
  const { plan, windows, note } = usage;
  if (windows.length === 0 && !note && !plan) return null;

  return (
    <p
      data-usage={id}
      className="flex flex-wrap gap-x-3 gap-y-1 px-3 pb-2 text-xs text-muted-foreground"
    >
      {plan ? <span>{plan}</span> : null}
      {windows.map((window) => (
        <span
          key={window.id}
          data-window={window.id}
          className={(window.usedPct ?? 0) >= 100 ? "text-destructive" : undefined}
        >
          {window.label} {window.usedPct === null ? "—" : `${Math.round(window.usedPct)}%`}
          {window.resetsAt && Number.isFinite(Date.parse(window.resetsAt))
            ? ` · resets ${new Date(window.resetsAt).toLocaleString([], {
                weekday: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}`
            : ""}
        </span>
      ))}
      {note ? <span className="text-destructive">{note}</span> : null}
    </p>
  );
}

/**
 * The accounts of a host the daemon links to, with their usage: a lead that runs there uses these (12-16: the leads
 * and their Claude account are on a linked host, not on Mission's own daemon).
 */
function HostAccounts({ host }: { host: HostUsage }) {
  return (
    <div data-host-accounts={host.serverId} className="contents">
      <p className="px-1 pt-2 text-xs font-medium text-muted-foreground">Accounts on {host.name}</p>
      <SettingsCard>
        {host.note ? <p className="px-3 py-2 text-xs text-destructive">{host.note}</p> : null}
        {host.accounts.map((one) => (
          <div key={one.id} data-host-account={one.id}>
            <SettingsRow label={one.id} />
            <Usage id={`${host.serverId}/${one.id}`} usage={one} />
          </div>
        ))}
      </SettingsCard>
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

/** A long-term token for a profile of its own on Claude or Codex: kept in its folder, never in Paseo's config. */
function TokenForm({ profile }: { profile: Profile }) {
  if (!profile.custom || (profile.base !== "claude" && profile.base !== "codex")) return null;

  return (
    <details data-token={profile.id} className="px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground select-none">
        Long-term token for {profile.label}
      </summary>
      <TokenFields profile={profile} base={profile.base} />
    </details>
  );
}

/** What each CLI's token is, and what one looks like. */
const tokenWords = {
  claude: {
    hint: "A long-term token from claude setup-token. Paste it here; it stays in this profile's folder.",
    holder: "sk-ant-oat01-…",
  },
  codex: {
    hint: "An OpenAI API key. Paste it here; Codex keeps it in this profile's folder.",
    holder: "sk-…",
  },
} as const;

/** The token's field: saved on submit, then cleared from the page; Claude's can be made in a terminal first. */
function TokenFields({ profile, base }: { profile: Profile; base: "claude" | "codex" }) {
  const save = useRun(saveToken);
  return (
    <form
      aria-label={`Token for ${profile.label}`}
      className="flex flex-col gap-2 pt-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const token = new FormData(form).get("token");
        void save
          .runAsync({ input: { id: profile.id, token: typeof token === "string" ? token : "" } })
          .then((done) => done.kind === "saved" && form.reset());
      }}
    >
      <p className="text-muted-foreground">{tokenWords[base].hint}</p>
      <div className="flex gap-2 max-sm:flex-col">
        <Input
          name="token"
          type="password"
          required
          aria-label="Token"
          placeholder={tokenWords[base].holder}
          autoComplete="off"
          spellCheck={false}
          className="sm:flex-1"
        />
        <span className="flex gap-2 self-start max-sm:self-end">
          {base === "claude" ? <MakeToken profile={profile} /> : null}
          <Button
            type="submit"
            size="sm"
            variant="primary"
            className="h-8"
            disabled={save.status === "pending"}
          >
            {save.status === "pending" ? <Spinner /> : null}
            Save token
          </Button>
        </span>
      </div>
      <TokenSaid said={save.data} />
    </form>
  );
}

/** What saving said: kept, or why not. */
function TokenSaid({ said }: { said: ProfileTokenSaved | undefined }) {
  if (said === undefined) return null;

  if (said.kind === "saved") {
    return (
      <p role="status" className="text-muted-foreground">
        Saved. It stays in this profile's folder.
      </p>
    );
  }

  return (
    <p role="alert" className="text-destructive">
      {said.kind === "refused" ? said.why : `Could not save it: ${said.error}`}
    </p>
  );
}

/** Makes a Claude token: claude setup-token runs in a terminal of the app, with the profile's folder, and opens. */
function MakeToken({ profile }: { profile: Profile }) {
  const make = useRun(signInProfile);
  const navigate = useNavigate();
  const said = make.data;
  const why = said?.kind === "refused" ? said.why : said?.kind === "failed" ? said.error : "";
  return (
    <>
      <Tip label={why || "Runs claude setup-token in a terminal"}>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8"
          aria-label={`Make a token for ${profile.label}`}
          disabled={make.status === "pending"}
          onClick={() =>
            void make.runAsync({ input: { id: profile.id, how: "token" } }).then((done) =>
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
          {make.status === "pending" ? <Spinner /> : <KeyRound />}
          Make one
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
