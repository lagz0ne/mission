import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { KeyRound, LogIn, RotateCw } from "lucide-react";

import { SettingsCard, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { TopBar } from "@/shell/top-bar";

import { AccountControls } from "./account-controls";
import { AccountUse } from "./account-use";
import { bridge } from "./bridge";
import type { Agent, HostUsage, Profile, ProfileAdded, ProfileTokenSaved } from "./contract";
import { hostViews, watchHost } from "./hosts";
import { GuidedLogin } from "./pairing";
import {
  addProfile,
  profileList,
  profilesKit,
  readProfiles,
  saveToken,
  signInProfile,
} from "./profiles";
import { Usage } from "./usage";

export function AccountsScreen() {
  return (
    <>
      <TopBar>
        <h1 className="flex items-center text-sm font-medium">Accounts</h1>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-2xl">
          <ProfilesSection />
        </div>
      </div>
    </>
  );
}

export function ProfilesSection() {
  const rows = [...useData(bridge.live.agents.where({}))];
  const kit = useResource(profilesKit);
  const list = useData(profileList);
  const read = useRun(readProfiles);

  const inactive = list.profiles.filter(
    (profile) =>
      !profile.custom &&
      (!profile.enabled || profile.status === "unavailable") &&
      profile.signedIn !== "yes" &&
      !rows.some((row) => row.provider === profile.id),
  );
  return (
    <SettingsSection
      title="This server"
      info="Provider availability, CLI sign-in and quota are checked separately. Add a profile for a separate Claude or Codex login."
      trailing={
        <Tip label="Read the profiles again">
          <Button
            size="icon"
            variant="ghost"
            aria-label="Read the profiles again"
            disabled={list.state === "loading"}
            onClick={() => read.run({ input: {} })}
          >
            {list.state === "loading" ? (
              <Spinner role="presentation" aria-hidden="true" />
            ) : (
              <RotateCw />
            )}
          </Button>
        </Tip>
      }
    >
      <div ref={kit.shows} data-profiles className="contents [overflow-wrap:anywhere]">
        {list.state === "loading" ? (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            {list.homePending === false ? "Loading linked accounts…" : "Loading accounts…"}
          </p>
        ) : null}
        {list.state === "failed" ? (
          <p role="alert" className="text-xs text-destructive">
            Could not read the profiles: {list.error}
          </p>
        ) : null}
        <SettingsCard>
          {list.profiles
            .filter((one) => !inactive.includes(one))
            .map((one) => (
              <ProfileRow key={one.id} profile={one} rows={rows} />
            ))}
          <AddProfile />
          {inactive.length ? (
            <details>
              <summary className="cursor-pointer px-3 py-3 text-sm font-medium text-muted-foreground">
                Inactive providers ({inactive.length})
              </summary>
              <div className="divide-y border-t">
                {inactive.map((one) => (
                  <ProfileRow key={one.id} profile={one} rows={rows} />
                ))}
              </div>
            </details>
          ) : null}
        </SettingsCard>
        {list.hosts.map((one) => (
          <HostAccounts key={one.serverId} host={one} />
        ))}
      </div>
    </SettingsSection>
  );
}

/** One profile: its name; what it is built on, whether it runs here; its sign-in. */
function ProfileRow({ profile, rows }: { profile: Profile; rows: readonly Agent[] }) {
  const { book } = useData(profileList);
  const canSign = ["claude", "codex"].includes(profile.base);
  const hint = () =>
    [
      profile.custom ? `on ${profile.base}` : "",
      profile.enabled ? "" : "off",
      profile.status === "ready" || !profile.enabled ? "" : profile.status,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div className="min-w-0 py-3">
      <div
        data-profile={profile.id}
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3"
      >
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">{profile.label}</h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {hint() ? <span>{hint()}</span> : null}
            <SignedIn profile={profile} />
          </div>
        </div>
        {canSign ? <SignIn profile={profile} /> : null}
      </div>
      <Usage id={profile.id} usage={profile.usage} meters />
      <AccountUse provider={profile.id} rows={rows} />
      <AccountControls book={book} id={profile.id} />
      {book && canSign ? <GuidedLogin profile={profile} /> : null}
      <TokenForm profile={profile} />
    </div>
  );
}

/**
 * The accounts of a host the daemon links to, with their usage: a lead that runs there uses these (12-16: the leads
 * and their Claude account are on a linked host, not on Mission's own daemon).
 */
function HostAccounts({ host }: { host: HostUsage }) {
  void useData(watchHost({ server: host.serverId }));
  const view = useData(hostViews, (views) => views[host.serverId]);
  const rows = view?.out ? [] : (view?.agents ?? []);

  const ids = new Set(host.accounts.map((one) => one.id));
  const listed = () => host.book?.entries ?? [];
  const extra = [
    ...new Set([
      ...listed()
        .filter(
          (one) =>
            !ids.has(one.id) && (one.enabled || one.base === "codex" || one.base === "claude"),
        )
        .map((one) => one.id),
      ...rows
        .filter(
          (row) => row.labels["paseo.parent-agent-id"] === undefined && !ids.has(row.provider),
        )
        .map((row) => row.provider),
    ]),
  ];

  return (
    <div data-host-accounts={host.serverId} className="contents">
      <p className="px-1 pt-2 text-xs font-medium text-muted-foreground">Accounts on {host.name}</p>
      <SettingsCard>
        <p className="hidden px-3 py-3 text-xs text-muted-foreground only:block">
          No accounts reported.
        </p>
        {host.note ? <p className="px-3 py-2 text-xs text-destructive">{host.note}</p> : null}
        {view?.out ? <p className="px-3 py-2 text-xs text-destructive">Host offline</p> : null}
        {[
          ...host.accounts,
          ...extra.map((id) => ({ id, plan: "", windows: [], note: "Usage unavailable" })),
        ].map((one) => (
          <div key={one.id} data-host-account={one.id} className="min-w-0 py-3">
            <h3 className="px-3 text-sm font-medium">{one.id}</h3>
            <Usage id={`${host.serverId}/${one.id}`} usage={one} meters />
            <AccountControls book={host.book} id={one.id} remote />
            <AccountUse provider={one.id} server={host.serverId} rows={rows} />
          </div>
        ))}
      </SettingsCard>
    </div>
  );
}

/** Show unknown sign-in only for ready providers. Others already show why they are inactive. */
function SignedIn({ profile }: { profile: Profile }) {
  if (profile.signedIn === "") {
    return profile.enabled && profile.status === "ready" ? <span>Sign-in unknown</span> : null;
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden="true"
        className={`size-2 shrink-0 rounded-full ${profile.signedIn === "yes" ? "bg-leg-done" : "bg-destructive"}`}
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
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
        <Input
          name="label"
          required
          aria-label="Profile name"
          placeholder="Name, such as Work"
          autoComplete="off"
          className="max-sm:col-span-2 max-sm:h-10"
        />
        <select
          name="base"
          aria-label="Built on"
          defaultValue="claude"
          className="h-8 min-w-0 rounded-md border bg-transparent px-2 text-sm max-sm:h-10 max-sm:text-base"
        >
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
        <Button type="submit" variant="primary" disabled={add.status === "pending"}>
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
      <Tip label={`Sign in to ${profile.label}`}>
        <Button
          variant="plain"
          className="max-sm:px-2 max-sm:text-xs"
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
          {signIn.status === "pending" ? <Spinner /> : <LogIn className="max-sm:hidden" />}
          {profile.signedIn === "yes" ? "Sign in again" : "Sign in"}
        </Button>
      </Tip>
      {why ? (
        <span role="alert" className="w-full text-xs text-destructive">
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
    <details data-token={profile.id} className="mt-1 px-3 text-xs">
      <summary
        aria-label={`Long-term token for ${profile.label}`}
        className="cursor-pointer py-1 text-muted-foreground select-none max-sm:py-3 max-sm:text-sm"
      >
        Long-term token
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
          className="max-sm:h-10 sm:flex-1"
        />
        <span className="flex flex-wrap justify-end gap-2">
          {base === "claude" ? <MakeToken profile={profile} /> : null}
          <Button type="submit" variant="primary" disabled={save.status === "pending"}>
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
          variant="ghost"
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
        <span role="alert" className="w-full text-destructive">
          {why}
        </span>
      ) : null}
    </>
  );
}
