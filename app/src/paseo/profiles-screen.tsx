import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ChevronRight, KeyRound, LogIn, RotateCw } from "lucide-react";
import type { ReactNode } from "react";

import { AddSetting, SettingsCard, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PlaceTitle } from "@/shell/top-bar";

import type { AccountBook, AccountEntry } from "./account-contract";
import { AccountControls } from "./account-controls";
import { AccountUse } from "./account-use";
import { bridge } from "./bridge";
import type {
  AccountCheck,
  AccountUsage,
  Agent,
  HostUsage,
  Profile,
  ProfileAdded,
  ProfileTokenSaved,
} from "./contract";
import { readEngines } from "./engines";
import { DefaultsSection } from "./engines-defaults";
import { readHarnesses } from "./harness";
import { HarnessesSection } from "./harnesses";
import { hostViews, watchHost } from "./hosts";
import { GuidedLogin } from "./pairing";
import {
  openAccounts,
  toggleAccount,
  addProfile,
  profileList,
  profilesKit,
  readProfiles,
  saveToken,
  signInProfile,
} from "./profiles";
import { Usage, UsageEdge, UsageTag } from "./usage";

const panel = "min-h-0 flex-1 overflow-auto px-4 py-2 sm:px-6";
const column = "mx-auto flex max-w-2xl flex-col gap-4";

export function EnginesScreen() {
  return (
    <>
      <PlaceTitle>
        <h1 className="flex items-center text-sm font-medium">Engines</h1>
      </PlaceTitle>
      {/* A phone shows one part at a time (the human, 12-20: one long page was impractical there). */}
      <Tabs defaultValue="accounts" className="min-h-0 flex-1 gap-0">
        <div className="border-b px-4 py-2 sm:px-6">
          <TabsList className="mx-auto w-full max-w-2xl group-data-horizontal/tabs:h-10">
            <TabsTrigger value="accounts">Accounts</TabsTrigger>
            <TabsTrigger value="harnesses">Harnesses</TabsTrigger>
            <TabsTrigger value="defaults">Defaults</TabsTrigger>
          </TabsList>
        </div>
        {/* each tab scrolls on its own: a tap on Models after a long Accounts opens at its top */}
        <TabsContent value="accounts" keepMounted className={panel}>
          <div className={column}>
            <ProfilesSection />
          </div>
        </TabsContent>
        {/* the harnesses lay list and detail side by side at 1024 px and up, so they take the width */}
        <TabsContent value="harnesses" keepMounted className={panel}>
          <HarnessesSection />
        </TabsContent>
        <TabsContent value="defaults" keepMounted className={panel}>
          <div className={column}>
            <DefaultsSection />
          </div>
        </TabsContent>
      </Tabs>
    </>
  );
}

export function ProfilesSection() {
  const rows = [...useData(bridge.live.agents.where({}))];
  const kit = useResource(profilesKit);
  const list = useData(profileList);
  const read = useRun(readProfiles);
  // the rolling is judged from the same usage: it is read again with the accounts
  const engines = useRun(readEngines);
  const harnesses = useRun(readHarnesses);

  return (
    <SettingsSection
      title="Accounts"
      trailing={
        <Tip label="Read the profiles again">
          <Button
            size="icon-compact"
            variant="ghost"
            aria-label="Read the profiles again"
            disabled={list.state === "loading"}
            onClick={() => {
              read.run({ input: {} });
              engines.run({ input: {} });
              harnesses.run({ input: {} });
            }}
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
        <AccountGroups rows={rows} />
      </div>
    </SettingsSection>
  );
}

/** One account on one machine: what the row inside its account shows. */
type Place = {
  id: string;
  server?: string;
  name: string;
  profile?: Profile;
  usage: AccountUsage;
  book?: AccountBook;
  rows: readonly Agent[];
  idle: boolean;
};

/**
 * Engines > Accounts (the human, 12-20): grouped by account, not by machine. An account is its name (the profile id,
 * as rolling names it): the same name on this server and on linked hosts is one row, its machines inside. A machine's
 * provider turned off, or one it cannot run and no chat uses, is idle; an account idle everywhere waits in the closed
 * fold at the end, where it can be turned on again.
 */
function AccountGroups({ rows }: { rows: readonly Agent[] }) {
  const list = useData(profileList);
  const views = useData(hostViews);
  const home: Place[] = list.profiles.map((profile) => ({
    id: profile.id,
    name: "This server",
    profile,
    usage: profile.usage,
    book: list.book,
    rows,
    idle:
      !profile.enabled ||
      (!profile.custom &&
        profile.status === "unavailable" &&
        profile.signedIn !== "yes" &&
        !rows.some(
          (row) => row.provider === profile.id && row.labels["paseo.parent-agent-id"] === undefined,
        )),
  }));
  const far: Place[] = list.hosts.flatMap((host) => {
    const view = views[host.serverId];
    const there = view?.out ? [] : (view?.agents ?? []);
    const ran = (id: string) =>
      there.some((row) => row.provider === id && row.labels["paseo.parent-agent-id"] === undefined);

    const entries = host.book?.entries ?? [];
    const unread = { plan: "", windows: [], note: host.note ? "" : "Usage unavailable" };
    // what the host lists, and a provider only its chats name (its usage and list may have failed)
    // an account the controller checks there (a heartbeat: the host has it, and reads no usage of it); only when the
    // host's list did not read: a list that read and has it not says it is gone (an old check does not bring it back)
    const checkedIds = () => (host.book ? [] : Object.keys(host.checks ?? {}));
    const ids = [
      ...new Set([
        ...host.accounts.map((one) => one.id),
        ...entries.map((one) => one.id),
        ...checkedIds(),
        ...there
          .filter((row) => row.labels["paseo.parent-agent-id"] === undefined)
          .map((row) => row.provider),
      ]),
    ];
    // an account the host reads no usage of still shows its last check
    const usageAt = (id: string) => {
      const found = host.accounts.find((one) => one.id === id) ?? unread;
      // a list that read and has it not: the account is gone; its old check is no news
      const listed = !host.book || entries.some((one) => one.id === id);
      return { ...found, check: listed ? host.checks?.[id] : undefined };
    };
    return ids.map((id) => {
      const entry = entries.find((one) => one.id === id);
      return {
        id,
        server: host.serverId,
        name: host.name,
        usage: usageAt(id),
        book: host.book,
        rows: there,
        // a provider the host did not list (no book): idle unless a chat there uses it, or it is checked
        idle: entry
          ? !entry.enabled || (entry.status === "unavailable" && !ran(id))
          : !ran(id) && !checkedIds().includes(id),
      };
    });
  });
  const byId = new Map<string, Place[]>();
  for (const place of [...home, ...far]) byId.set(place.id, [...(byId.get(place.id) ?? []), place]);
  const groups = [...byId.values()];
  const idle = groups.filter((places) => places.every((place) => place.idle));

  return (
    <>
      <SettingsCard>
        {groups
          .filter((places) => !idle.includes(places))
          .map((places) => (
            <AccountGroup key={places[0]?.id} places={places} />
          ))}
        <AddSetting kind="profile">
          <AddProfile />
        </AddSetting>
        {idle.length ? (
          <details data-inactive>
            <summary className="cursor-pointer px-3 py-2.5 text-sm text-muted-foreground">
              Off or unavailable ({idle.length})
            </summary>
            <div className="divide-y border-t">
              {idle.map((places) => (
                <AccountGroup key={places[0]?.id} places={places} />
              ))}
            </div>
          </details>
        ) : null}
      </SettingsCard>
      {list.hosts.map((host) => (
        <HostNote key={host.serverId} host={host} />
      ))}
    </>
  );
}

/**
 * A linked host that did not say its usage, or is offline, says it once under the list. It keeps the host's chats in
 * view too: who uses each account there.
 */
function HostNote({ host }: { host: HostUsage }) {
  void useData(watchHost({ server: host.serverId }));
  const view = useData(hostViews, (views) => views[host.serverId]);
  const said = host.note || (view?.out ? "Host offline" : "");
  if (!said) return null;
  return (
    <p data-host-note={host.serverId} className="px-1 text-xs text-destructive">
      {host.name}: {said}
    </p>
  );
}

/**
 * One account: one machine shows its row as it is, with the machine's name; on more than one, a line with the fullest
 * usage of them folds its machines (each with its own sign-in and controls). The machine rows keep their place in the
 * tree either way: a linked host that loads late does not close a form open on this server's row (it starts open).
 */
function AccountGroup({ places }: { places: readonly Place[] }) {
  const [first] = places;
  const open = useData(openAccounts, (all) => all.includes(first?.id ?? ""));
  const toggle = useRun(toggleAccount);
  if (!first) return null;

  const many = places.length > 1;
  return (
    <div data-account={first.id}>
      {many ? (
        <GroupLine
          places={places}
          open={open}
          toggle={() => toggle.run({ input: { id: first.id } })}
        />
      ) : null}
      <div hidden={many && !open} className={many ? "divide-y border-t bg-muted/30" : undefined}>
        {places.map((place) => (
          <PlaceRow
            key={place.server ?? "home"}
            place={place}
            title={many ? place.name : undefined}
            where={many ? undefined : place.name}
          />
        ))}
      </div>
    </div>
  );
}

/** The line of an account on more machines: its name, where it is, all their chats, the fullest usage. */
function GroupLine({
  places,
  open,
  toggle,
}: {
  places: readonly Place[];
  open: boolean;
  toggle: () => void;
}) {
  // the line shows the fullest known window; with none, a real error (a rate limit), then a plan, then the tag
  const unread = ["Usage unavailable", "unavailable", ""];
  const fullest = (place: Place) =>
    Math.max(
      place.usage.plan ? -2 : -4,
      unread.includes(place.usage.note) ? -4 : -1.5,
      ...place.usage.windows.flatMap((one) => (one.usedPct === null ? [] : [one.usedPct])),
    );
  const best = [...places].sort((a, b) => fullest(b) - fullest(a))[0];
  if (!best) return null;

  // the check the line shows: a failed one first (the newest), else the newest known one
  const known = places.flatMap((place) =>
    place.usage.check && place.usage.check.ok !== null ? [place.usage.check] : [],
  );
  const sorted = [...known].sort((a, b) => b.at - a.at);
  const check = sorted.find((one) => !one.ok) ?? sorted[0];

  const id = best.id;
  const label =
    places
      .flatMap((place) => [
        place.profile?.label,
        ...(place.book?.entries.filter((one) => one.id === id).map((one) => one.label) ?? []),
      ])
      .find(Boolean) ?? id;
  const used = places.flatMap((place) =>
    place.rows.filter(
      (row) => row.provider === id && row.labels["paseo.parent-agent-id"] === undefined,
    ),
  );

  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={toggle}
      className="group/account-group relative flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/60 focus-visible:outline-ring"
    >
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-foreground">{label}</span>
            <UsageTag id={"all/" + id} usage={best.usage} />
            <CheckTag check={check} />
            <span data-account-places className="text-xs text-muted-foreground">
              {places.map((place) => place.name).join(" · ")}
            </span>
          </span>
          <Assignments rows={used} />
        </span>
        <Usage id={"all/" + id} usage={best.usage} meters />
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground group-aria-expanded/account-group:rotate-90"
      />
      <UsageEdge usage={best.usage} />
    </button>
  );
}

/**
 * An account's last check, short (eng-probe; the human, 12-20: the probe for accounts; "just show the compact tag"):
 * "checked 09:41" when it could be used then, "check failed" with its words when not; nothing while it is not known.
 */
function CheckTag({ check }: { check?: AccountCheck }) {
  if (!check || check.ok === null) return null;

  // today: the time; an older check: its day, so an old word does not look new
  const day = new Date(check.at);
  const when =
    day.toDateString() === new Date().toDateString()
      ? day.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : day.toLocaleDateString([], { month: "short", day: "numeric" });
  const how = check.by === "heartbeat" ? "a heartbeat chat" : "its usage read";
  if (check.ok) {
    return (
      <Tip label={`Checked by ${how} at ${when}`}>
        <span data-check="ok" className="text-xs text-muted-foreground">
          checked {when}
        </span>
      </Tip>
    );
  }

  return (
    <Tip label={`${check.why} (${how}, ${when})`}>
      <span data-check="failed" className="text-xs font-medium text-destructive">
        check failed
      </span>
    </Tip>
  );
}

/** A failed check's words, in the row itself: a phone or a keyboard has no hover for the tag's tip. */
function CheckWhy({ check, note }: { check?: AccountCheck; note: string }) {
  // a usage read's failure that the usage line already says: not twice (it hides "unavailable": that one shows here)
  const said =
    !["Usage unavailable", "unavailable"].includes(note) && note.includes(check?.why ?? "");
  if (check?.ok !== false || !check.why || said) return null;
  return (
    <span data-check-why className="mt-0.5 block text-xs break-words text-destructive">
      {check.why}
    </span>
  );
}

/** One account on one machine, as its own row: its sign-in, usage and controls. */
function PlaceRow({ place, title, where }: { place: Place; title?: string; where?: string }) {
  return (
    <AccountRow
      id={place.id}
      profile={place.profile}
      usage={place.usage}
      book={place.book}
      server={place.server}
      rows={place.rows}
      title={title}
      where={where}
    />
  );
}

type Account = {
  id: string;
  profile?: Profile;
  usage: AccountUsage;
  book?: AccountBook;
  server?: string;
  rows: readonly Agent[];
  /** inside an account of more machines: the machine's name in place of the account's */
  title?: string;
  /** an account on one machine: which one, beside its name */
  where?: string;
};

function Assignments({ rows }: { rows: readonly Agent[] }) {
  const missions = rows.filter((row) => row.labels.role === "lead").length;
  const chats = rows.length - missions;
  if (!rows.length) return null;
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {[
        missions && missions + " mission" + (missions === 1 ? "" : "s"),
        chats && chats + " chat" + (chats === 1 ? "" : "s"),
      ]
        .filter(Boolean)
        .join(" · ")}
    </span>
  );
}

function ProviderState({ account }: { account: Profile | AccountEntry }) {
  const { id, label, base, enabled, status } = account;
  const showBase = base !== id && !label.toLowerCase().includes(base.toLowerCase());
  return (
    <>
      {showBase ? <span>on {base}</span> : null}
      {!enabled ? <span>off</span> : status !== "ready" ? <span>{status}</span> : null}
      {"signedIn" in account ? <SignedIn profile={account} /> : null}
    </>
  );
}

function Identity({ name, account }: { name: string; account?: Profile | AccountEntry }) {
  return (
    <span
      data-identity
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
    >
      <span className="text-sm font-medium text-foreground">{name}</span>
      {account ? <ProviderState account={account} /> : null}
    </span>
  );
}

function LoginOptions({ profile, guided }: { profile: Profile; guided: boolean }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-3">
        <SignIn profile={profile} />
      </div>
      {guided ? <GuidedLogin profile={profile} /> : null}
      <TokenForm profile={profile} />
    </>
  );
}

function AccountDetails({
  id,
  name,
  server,
  rows,
  login,
  book,
  entry,
}: Pick<Account, "id" | "rows" | "server" | "book"> & {
  name: string;
  login?: Profile;
  entry?: AccountEntry;
}) {
  return (
    <div className="grid min-w-0 gap-2 border-t bg-muted/25 py-2">
      {name.toLowerCase() !== id.toLowerCase() ? (
        <p className="px-3 font-mono text-xs text-muted-foreground">{id}</p>
      ) : null}
      <AccountUse rows={rows} id={id} server={server} />
      {login ? <LoginOptions profile={login} guided={Boolean(book)} /> : null}
      {book && entry ? (
        <AccountControls book={book} entry={entry} remote={Boolean(server)} />
      ) : null}
    </div>
  );
}

/** The ID is scoped to a server, even when two servers have the same display name. */
function AccountRow({ id, profile, usage, book, server, rows, title, where }: Account) {
  const entry = book?.entries.find((one) => one.id === id);
  const account = profile ?? entry;
  const name = account?.label || id;
  const login = ["claude", "codex"].includes(profile?.base ?? "") ? profile : undefined;
  const matches = rows.filter(
    (row) => row.provider === id && row.labels["paseo.parent-agent-id"] === undefined,
  );
  const key = [server, id].filter(Boolean).join("/");
  const expandable = [login, entry, matches.length].some(Boolean);

  return (
    <AccountFold
      id={id}
      remote={Boolean(server)}
      expandable={expandable}
      summary={
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <RowName name={name} title={title} where={where} account={account} />
              <UsageTag id={key} usage={usage} />
              <CheckTag check={usage.check} />
            </span>
            <Assignments rows={matches} />
          </span>
          <Usage id={key} usage={usage} meters />
          <CheckWhy check={usage.check} note={usage.note} />
        </span>
      }
      edge={<UsageEdge usage={usage} />}
    >
      <AccountDetails
        id={id}
        name={name}
        server={server}
        rows={matches}
        login={login}
        book={book}
        entry={entry}
      />
    </AccountFold>
  );
}

/** Never offer a disclosure when the provider has no actions or destinations. */
function AccountFold({
  id,
  remote,
  expandable,
  summary,
  edge,
  children,
}: {
  id: string;
  remote: boolean;
  expandable: boolean;
  summary: ReactNode;
  edge: ReactNode;
  children: ReactNode;
}) {
  const row = "relative flex min-h-11 items-center gap-2 px-3 py-2";
  const attributes = remote ? { "data-host-account": id } : { "data-profile": id };
  if (!expandable) {
    return (
      <div {...attributes} className={row}>
        {summary}
        {edge}
      </div>
    );
  }
  return (
    <details {...attributes} className="group/account">
      <summary
        className={
          row +
          " cursor-pointer list-none hover:bg-accent/60 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
        }
      >
        {summary}
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground group-open/account:rotate-90"
        />
        {edge}
      </summary>
      {children}
    </details>
  );
}

/** A row's name: the machine's inside an account of more machines; an account on one machine says which, after it. */
function RowName({
  name,
  title,
  where,
  account,
}: {
  name: string;
  title?: string;
  where?: string;
  account?: Profile | AccountEntry;
}) {
  return (
    <>
      <Identity name={title ?? name} account={account} />
      {where ? <span className="text-xs text-muted-foreground">{where}</span> : null}
    </>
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
        ? `signed in${profile.how ? ` · ${profile.how.replaceAll("_", " ")}` : ""}`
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
          className="max-sm:col-span-2"
        />
        <select
          name="base"
          aria-label="Built on"
          defaultValue="claude"
          className="min-w-0 border bg-transparent"
        >
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
        <Button type="submit" variant="primary" disabled={add.status === "pending"}>
          {add.status === "pending" ? <Spinner /> : null}
          Create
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
          className="sm:flex-1"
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
