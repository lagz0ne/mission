import { useData, useResource, useRun } from "@tinkered/react";
import { Activity, ChevronLeft, ChevronRight, CircleAlert, RotateCw, Rocket } from "lucide-react";
import type { ReactNode } from "react";

import { AddSetting } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";

import {
  accountsKit,
  filterLogins,
  loginBook,
  loginFixes,
  type LoginFix,
  loginFilter,
  openLogin,
  openRolling,
  pickLogin,
  probeLogin,
  readLogins,
  rollingOpen,
  useInRolling,
} from "./account-book";
import type { Login, LoginBook, LoginPlace, LoginStatus } from "./account-contract";
import { DefaultsForm, RemoteLogin } from "./account-controls";
import { enginesDefaults, readEngines } from "./engines";
import { DefaultsSection } from "./engines-defaults";
import { harnessRows, readHarnesses } from "./harness";
import { natures } from "./harnesses";
import { GuidedLogin } from "./pairing";
import { profileList, readProfiles } from "./profiles";
import { AddProfile, SignIn, TokenFields } from "./sign-in";

// Engines > Accounts (docs/research/horrible-account/ux.md 5.0 and 5.8): each login once, however many servers it is
// on, with one status word, its room, when it resets and its servers. "Needs you" sits on top with each fix in its
// row. At 1024 px and up the list and the open login sit side by side; on a phone the list shows, then the login on a
// page of its own, with its main action at the bottom.

const section = "flex flex-col gap-2";
const why = "text-xs text-muted-foreground";
const card = "divide-y rounded-md border bg-card";

const words: Record<LoginStatus, string> = {
  ready: "Ready",
  low: "Low",
  out: "Out",
  signedout: "Signed out",
  notchecked: "Not checked",
  off: "Off",
};

const tones: Record<LoginStatus, string> = {
  ready: "text-foreground",
  low: "text-working",
  out: "text-muted-foreground",
  signedout: "text-signal-text",
  notchecked: "text-muted-foreground",
  off: "text-muted-foreground",
};

const kinds: Record<Login["kind"], string> = {
  subscription: "Subscription",
  token: "Token",
  apikey: "API key",
};

/** Paseo's own names for the harnesses a read has not named yet. */
const known: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

/** The tab: it reads the logins once it shows. */
export function AccountsSection() {
  const kit = useResource(accountsKit);
  return (
    <div ref={kit.shows} data-accounts-tab className="contents">
      <AccountsRead />
    </div>
  );
}

/** Loading, a read that failed, or the logins. */
function AccountsRead() {
  const got = useData(loginBook);
  switch (got.kind) {
    case "loading":
      return (
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-1">
          <p role="status" className="text-xs text-muted-foreground">
            Loading accounts…
          </p>
          <ReadAgain />
        </div>
      );
    case "failed":
      return (
        <div className="mx-auto flex max-w-2xl items-center gap-2 px-1">
          <p role="alert" className="text-xs text-destructive">
            Could not read the accounts: {got.error}
          </p>
          <ReadAgain />
        </div>
      );
    case "read":
      return <Accounts book={got} />;
  }
}

/** Reads the logins, the profiles, the defaults and the harnesses again. */
function ReadAgain() {
  const logins = useRun(readLogins);
  const profiles = useRun(readProfiles);
  const engines = useRun(readEngines);
  const harnesses = useRun(readHarnesses);

  const busy = logins.status === "pending";
  return (
    <Button
      size="icon-compact"
      variant="ghost"
      aria-label="Read the accounts again"
      disabled={busy}
      onClick={() => {
        logins.run({ input: {} });
        profiles.run({ input: {} });
        engines.run({ input: {} });
        harnesses.run({ input: {} });
      }}
    >
      {busy ? <Spinner role="presentation" aria-hidden="true" /> : <RotateCw />}
    </Button>
  );
}

/** The list, and the login open (on a desktop, the first shown when none is picked). */
function Accounts({ book }: { book: LoginBook }) {
  const open = useData(openLogin);
  const filter = useData(loginFilter);

  const shown = book.logins.filter(
    (one) =>
      filter === "all" ||
      filter === "h:" + one.harness ||
      one.places.some((place) => filter === "s:" + place.server),
  );
  const picked = book.logins.find((one) => one.key === open);
  const current = picked ?? shown[0];

  return (
    <div
      data-accounts
      className="mx-auto grid w-full max-w-6xl items-start gap-6 lg:grid-cols-[26rem_minmax(0,1fr)]"
    >
      <div className={"flex min-w-0 flex-col gap-4" + (picked ? " max-lg:hidden" : "")}>
        <div className="flex items-center justify-between gap-2 px-1">
          <h2 className="text-sm font-medium">
            {book.logins.length} account{book.logins.length === 1 ? "" : "s"}
          </h2>
          <ReadAgain />
        </div>
        <NeedsYou logins={book.logins} />
        <RollingLine logins={book.logins} />
        <Filters book={book} />
        <LoginList logins={shown} current={current?.key} />
        {book.servers
          .filter((one) => one.note)
          .map((one) => (
            <p
              key={one.server}
              data-server-note={one.server}
              className="px-1 text-xs text-destructive"
            >
              {one.name}: {one.note}. Its logins do not show.
            </p>
          ))}
        {book.note ? (
          <p className="px-1 text-xs text-muted-foreground">
            The logins seen could not be kept: {book.note}
          </p>
        ) : null}
        <div className="rounded-md border bg-card">
          <AddSetting kind="profile">
            <AddProfile />
          </AddSetting>
        </div>
      </div>
      {current ? (
        <div className={"min-w-0" + (picked ? "" : " max-lg:hidden")}>
          <LoginDetail key={current.key} login={current} />
        </div>
      ) : (
        <p className="px-1 text-sm text-muted-foreground max-lg:hidden">No account shows here.</p>
      )}
      <RollingSheet />
    </div>
  );
}

/** The logins that need the human: signed out, not checked, or a failed probe; each with its fix. */
function NeedsYou({ logins }: { logins: readonly Login[] }) {
  const pick = useRun(pickLogin);
  const fixes = useData(loginFixes);
  const needs = fixes.flatMap(({ key, fix }) => {
    const login = logins.find((one) => one.key === key);
    return login ? [{ login, fix }] : [];
  });
  if (!needs.length) return null;

  return (
    <section data-needs-you className={section}>
      <h2 className="flex items-center gap-1.5 px-1 text-sm font-medium text-signal-text">
        <CircleAlert aria-hidden="true" className="size-4" />
        Needs you · {needs.length}
      </h2>
      <div className={card}>
        {needs.map(({ login, fix }) => (
          <div
            key={login.key}
            data-needs={login.key}
            className="flex min-h-14 items-center gap-3 px-3 py-2"
          >
            <button
              type="button"
              onClick={() => pick.run({ input: { key: login.key } })}
              className="flex min-w-0 flex-1 flex-col text-left"
            >
              <span className="truncate text-sm font-medium">
                <HarnessName id={login.harness} first /> · {login.name}
              </span>
              <span
                className={
                  "text-xs " +
                  (fix.kind === "probe" && !login.room.failed
                    ? "text-muted-foreground"
                    : "text-signal-text")
                }
              >
                {fix.why}
              </span>
            </button>
            {fix.kind === "probe" ? (
              <ProbeButton login={login} place={fix.place} label="Probe now" />
            ) : (
              <Button
                size="sm"
                variant="primary"
                data-fix={fix.kind}
                onClick={() => pick.run({ input: { key: login.key } })}
              >
                {fix.label}
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Where new leads go, in one line; it opens the rolling and the new-lead defaults. */
function RollingLine({ logins }: { logins: readonly Login[] }) {
  const got = useData(enginesDefaults);
  const sheet = useRun(openRolling);
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const profiles = useData(profileList, (list) => list.profiles);
  if (got.kind === "loading") return null;

  // a profile id on this server, by the name of its login (else its profile label, else the id itself)
  const name = (id: string) =>
    logins.find((login) => login.places.some((one) => one.server === home && one.provider === id))
      ?.name ??
    profiles.find((one) => one.id === id)?.label ??
    id;
  const said =
    got.kind === "failed" ? (
      <span className="text-destructive">Could not read the defaults: {got.error}</span>
    ) : (
      <>
        New leads go to{" "}
        <b className="font-medium">{name(got.rotation?.next.account ?? got.lead.provider)}</b>
        <span className="text-muted-foreground">
          {" "}
          · {got.rotation ? "rolling " + got.rotation.rooms.length : "rolling off"}
        </span>
      </>
    );
  return (
    <button
      type="button"
      data-rolling-line
      onClick={() => sheet.run({ input: { open: true } })}
      className="flex min-h-12 w-full items-center gap-3 rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-accent/60"
    >
      <Rocket aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">{said}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** The rolling and what a new lead runs on: a side sheet on a desktop, the whole screen on a phone. */
function RollingSheet() {
  const open = useData(rollingOpen);
  const sheet = useRun(openRolling);
  return (
    <Sheet open={open} onOpenChange={(next) => sheet.run({ input: { open: next } })}>
      <SheetContent
        side="right"
        data-rolling-sheet
        className="overflow-y-auto px-4 pb-6 data-[side=right]:w-full data-[side=right]:sm:max-w-none data-[side=right]:lg:w-[30rem]"
      >
        <SheetHeader className="px-0">
          <SheetTitle>New leads and rolling</SheetTitle>
        </SheetHeader>
        <div className="flex flex-col gap-4">
          <DefaultsSection />
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** One chip row: all, each harness, each server. */
function Filters({ book }: { book: LoginBook }) {
  const filter = useData(loginFilter);
  const set = useRun(filterLogins);
  const rows = useData(harnessRows);
  const harnesses = [...new Set(book.logins.map((one) => one.harness))];
  const label = (id: string) =>
    (rows.kind === "read" ? rows.harnesses.find((one) => one.id === id)?.label : undefined) ??
    known[id] ??
    id;

  const chips = [
    { id: "all", text: "All" },
    ...harnesses.map((id) => ({ id: "h:" + id, text: label(id) })),
    ...book.servers.map((one) => ({ id: "s:" + one.server, text: one.name })),
  ];
  return (
    <div
      role="group"
      aria-label="Show"
      className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] max-lg:-mx-4 max-lg:px-4"
    >
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          data-filter={chip.id}
          aria-pressed={filter === chip.id}
          onClick={() => set.run({ input: { filter: chip.id } })}
          className="h-8 shrink-0 rounded-full border bg-card px-3 text-sm text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
        >
          {chip.text}
        </button>
      ))}
    </div>
  );
}

/** The logins shown, by harness. */
function LoginList({ logins, current }: { logins: readonly Login[]; current: string | undefined }) {
  const harnesses = [...new Set(logins.map((one) => one.harness))];
  if (!logins.length) {
    return <p className="px-1 text-sm text-muted-foreground">No account here.</p>;
  }

  return (
    <>
      {harnesses.map((harness) => {
        const rows = logins.filter((one) => one.harness === harness);
        return (
          <section key={harness} data-harness-group={harness} className={section}>
            <h2 className="flex items-baseline gap-2 px-1 text-sm font-medium">
              <HarnessName id={harness} />
              <span className={why}>
                {rows.length} account{rows.length === 1 ? "" : "s"}
              </span>
            </h2>
            <div className={card}>
              {rows.map((login) => (
                <LoginRow key={login.key} login={login} current={login.key === current} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** A login's place in the rolling (1 first), by its profile on this server; nothing when it is not in it. */
function RollingTag({ login }: { login: Login }) {
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const got = useData(enginesDefaults);

  const ids = got.kind === "read" ? (got.rotation?.rooms.map((one) => one.id) ?? []) : [];
  const place = login.places.find((one) => one.server === home);
  const at = place ? ids.indexOf(place.provider) + 1 : 0;
  return at ? <Tag>rolling {at}</Tag> : null;
}

/** One login: name, kind, rolling place, status and room; its servers, reset and work; the room bar as its edge. */
function LoginRow({ login, current }: { login: Login; current: boolean }) {
  const pick = useRun(pickLogin);
  const { left } = login.room;
  return (
    <button
      type="button"
      data-login={login.key}
      aria-current={current}
      onClick={() => pick.run({ input: { key: login.key } })}
      className={
        "relative flex min-h-14 w-full flex-col gap-1 px-3 pt-2.5 pb-4 text-left hover:bg-accent/60 aria-current:bg-accent" +
        (login.status === "off" ? " opacity-60" : "")
      }
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-medium">{login.name}</span>
        <Tag>{kinds[login.kind]}</Tag>
        <RollingTag login={login} />
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
          <Word status={login.status} />
          {left === null || login.status === "signedout" ? null : (
            <span className="tabular-nums text-muted-foreground">{Math.round(left)} %</span>
          )}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground lg:hidden"
        />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {login.places.map((place) => (
          <ServerChip key={place.server + "/" + place.provider} place={place} />
        ))}
        <Reset at={login.room.resetsAt} />
        <span>
          <WorkWords places={login.places} />
        </span>
      </span>
      <RoomBar login={login} className="absolute inset-x-3 bottom-1.5 h-[3px]" />
    </button>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-sm bg-muted px-1.5 text-[11px] leading-4 font-medium text-muted-foreground">
      {children}
    </span>
  );
}

/** A login's one word, in its tone. */
function Word({ status }: { status: LoginStatus }) {
  return (
    <span data-status={status} className={"font-medium " + tones[status]}>
      {words[status]}
    </span>
  );
}

/** A server a login is on: dashed when it is signed out or off there. */
function ServerChip({ place }: { place: LoginPlace }) {
  const bad = place.signedIn === false || !place.enabled;
  return (
    <span
      data-server-chip={place.server}
      className={"rounded-sm border px-1.5 text-[11px] leading-4" + (bad ? " border-dashed" : "")}
    >
      {place.serverName}
    </span>
  );
}

/** The room left, as a bar: amber when low, grey when out; dashed and empty when not known. */
function RoomBar({ login, className }: { login: Login; className: string }) {
  const { left } = login.room;
  const fill =
    login.status === "low"
      ? "bg-working"
      : login.status === "out"
        ? "bg-muted-foreground"
        : "bg-foreground";
  return (
    <span
      data-room-bar={left === null ? "" : Math.round(left)}
      aria-hidden="true"
      className={
        "block overflow-hidden rounded-full " +
        (left === null ? "border-t border-dashed border-border " : "bg-muted ") +
        className
      }
    >
      {left === null ? null : (
        <span
          className={"block h-full " + fill}
          style={{ width: Math.max(0, Math.min(100, left)) + "%" }}
        />
      )}
    </span>
  );
}

/** The name of a harness, as Engines > Harnesses reads it: whole, its first word, or its first letter. */
function HarnessName({ id, first, letter }: { id: string; first?: boolean; letter?: boolean }) {
  const label = useData(harnessRows, (rows) =>
    rows.kind === "read" ? rows.harnesses.find((one) => one.id === id)?.label : undefined,
  );
  const name = label ?? known[id] ?? id;
  return <>{letter ? name.slice(0, 1).toUpperCase() : first ? name.split(" ")[0] : name}</>;
}

/** "resets 15:00" today, else with its day; nothing when not said. */
function Reset({ at, lead = "" }: { at: string; lead?: string }) {
  const when = Date.parse(at);
  if (Number.isNaN(when)) return null;

  const date = new Date(when);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day =
    date.toDateString() === new Date().toDateString()
      ? ""
      : date.toLocaleDateString([], { weekday: "short" }) + " ";
  return <span>{lead + "resets " + day + time}</span>;
}

/** How long ago: "just now", "12 min ago", "3 h ago", "2 d ago"; nothing when not said. */
function Ago({ at }: { at: string }) {
  const when = Date.parse(at);
  if (Number.isNaN(when)) return null;

  const minutes = Math.max(0, Math.round((Date.now() - when) / 60_000));
  const said =
    minutes < 1
      ? "just now"
      : minutes < 60
        ? minutes + " min ago"
        : minutes < 48 * 60
          ? Math.round(minutes / 60) + " h ago"
          : Math.round(minutes / 1440) + " d ago";
  return <>{said}</>;
}

/** "N leads · M chats" on its servers, or "no work". */
function WorkWords({ places }: { places: readonly LoginPlace[] }) {
  const leads = places.reduce((sum, one) => sum + one.leads, 0);
  const chats = places.reduce((sum, one) => sum + one.chats, 0);
  const parts = [
    leads ? leads + " lead" + (leads === 1 ? "" : "s") : "",
    chats ? chats + " chat" + (chats === 1 ? "" : "s") : "",
  ].filter(Boolean);
  return <>{parts.length ? parts.join(" · ") : "no work"}</>;
}

/** Probes a token login now; a refusal says why. */
function ProbeButton({
  login,
  place,
  label,
  wide,
}: {
  login: Login;
  place: LoginPlace;
  label: string;
  wide?: boolean;
}) {
  const probe = useRun(probeLogin);
  const said = probe.data;
  return (
    <span className={"flex flex-col gap-1" + (wide ? " w-full" : " items-end")}>
      <Button
        size={wide ? "default" : "sm"}
        variant={wide ? "primary" : "plain"}
        className={wide ? "h-11 w-full text-base" : undefined}
        aria-label={label + ": " + login.name}
        data-probe
        disabled={probe.status === "pending"}
        onClick={() =>
          probe.run({ input: { key: login.key, server: place.server, provider: place.provider } })
        }
      >
        {probe.status === "pending" ? <Spinner /> : <Activity />}
        {label}
      </Button>
      {said?.kind === "refused" ? (
        <span role="alert" data-probe-refused className="text-xs text-destructive">
          {said.why}
        </span>
      ) : null}
    </span>
  );
}

/** One login: its room, its servers, its work and its settings. */
function LoginDetail({ login }: { login: Login }) {
  const pick = useRun(pickLogin);
  const fix = useData(loginFixes, (all) => all.find((one) => one.key === login.key)?.fix);
  return (
    <div data-login-detail={login.key} className="flex flex-col gap-6">
      <button
        type="button"
        onClick={() => pick.run({ input: { key: null } })}
        className="sticky top-0 z-10 flex min-h-11 items-center gap-1 border-b bg-background text-sm lg:hidden"
      >
        <ChevronLeft aria-hidden="true" className="size-4" />
        Accounts
      </button>
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-base font-medium"
        >
          <HarnessName id={login.harness} letter />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 className="truncate text-lg font-medium">{login.name}</h2>
          <span className="text-sm text-muted-foreground">
            <HarnessName id={login.harness} /> · {kinds[login.kind]}
          </span>
          <span className="mt-1 text-sm">
            <Word status={login.status} />
          </span>
        </div>
      </div>
      <Room login={login} />
      <Servers login={login} />
      <Work login={login} />
      <Settings login={login} />
      {fix ? <MainAction login={login} fix={fix} /> : null}
    </div>
  );
}

/** The room card: left %, its bar, its reset, where it was read and when; a token's probe. */
function Room({ login }: { login: Login }) {
  const { left, failed } = login.room;
  const place = login.places.find((one) => one.enabled) ?? login.places[0];
  return (
    <section data-room className={section}>
      <h3 className="text-sm font-medium">Room</h3>
      <div className="flex flex-col gap-3 rounded-md border bg-card p-3">
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-4 gap-y-3 max-sm:grid-cols-[minmax(0,1fr)_auto]">
          <span className="flex flex-col">
            <span data-room-left className="text-2xl font-medium tabular-nums">
              {left === null ? "—" : Math.round(left) + " %"}
            </span>
            <span className={why}>{left === null ? "room not known" : "room left"}</span>
          </span>
          <span className="flex min-w-0 flex-col gap-1 max-sm:col-span-2 max-sm:row-start-2">
            <RoomBar login={login} className="h-1.5" />
            <RoomRead login={login} />
          </span>
          {login.kind === "token" && place ? (
            <ProbeButton login={login} place={place} label="Probe now" />
          ) : null}
        </div>
        {failed ? (
          <p data-probe-failed className="text-xs text-signal-text">
            Probe failed <Ago at={failed.at} />: {failed.why}
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** Where the room was read and when, and when it resets; or why it is not known. */
function RoomRead({ login }: { login: Login }) {
  const { source, at, resetsAt } = login.room;
  const none =
    login.kind === "token"
      ? "Not probed yet. A probe sends one tiny request and reads how full the plan is."
      : "Its usage does not read.";
  return (
    <span data-room-read className={why}>
      {source === "none" ? (
        none
      ) : (
        <>
          {source} · <Ago at={at} />
        </>
      )}
      <Reset at={resetsAt} lead=" · " />
    </span>
  );
}

/** Each server the login is on: signed in or not, its work; a signed-out one offers its sign-in. */
function Servers({ login }: { login: Login }) {
  return (
    <section data-servers className={section}>
      <h3 className="text-sm font-medium">Servers</h3>
      <p className={why}>Where this login is signed in. Each server runs its own work.</p>
      <div className={card}>
        {login.places.map((place) => (
          <div
            key={place.server + "/" + place.provider}
            data-place={place.server}
            className="flex flex-col gap-2 px-3 py-2.5"
          >
            <div className="flex min-h-8 items-center justify-between gap-3">
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium">{place.serverName}</span>
                <span className={why}>
                  {place.signedIn === null
                    ? "sign-in not known"
                    : place.signedIn
                      ? "signed in"
                      : "signed out"}
                  {place.enabled ? "" : " · off"} · <WorkWords places={[place]} />
                </span>
              </span>
            </div>
            {place.signedIn === false ? <PlaceSignIn login={login} place={place} /> : null}
          </div>
        ))}
      </div>
      {login.kind === "token" ? <p className={why}>A token runs on one server.</p> : null}
    </section>
  );
}

/** The sign-in of one signed-out place: a new token or the login here, the login in a terminal on a linked server. */
function PlaceSignIn({ login, place }: { login: Login; place: LoginPlace }) {
  const home = useData(profileList, (list) => list.book?.server ?? "");
  return place.server === home ? (
    <HomeSignIn login={login} place={place} />
  ) : (
    <div data-fix-for={place.server} className="flex flex-col gap-2 text-xs">
      <RemoteLogin server={place.server} id={place.provider} />
    </div>
  );
}

/** On this server: a token or a key is pasted again; a subscription signs in in a terminal, or by the guided login. */
function HomeSignIn({ login, place }: { login: Login; place: LoginPlace }) {
  const list = useData(profileList);
  const profile = list.profiles.find((one) => one.id === place.provider);
  if (!profile) {
    return <p className={why}>Read the accounts again to sign it in here.</p>;
  }

  const base = profile.base === "claude" || profile.base === "codex" ? profile.base : null;
  if (login.kind !== "subscription" && profile.custom && base) {
    return (
      <div data-fix-for={place.server} data-token={profile.id} className="text-xs">
        <TokenFields profile={profile} base={base} />
      </div>
    );
  }

  return (
    <div data-fix-for={place.server} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SignIn profile={profile} />
      </div>
      {list.book ? <GuidedLogin profile={profile} /> : null}
    </div>
  );
}

/** The leads on it on all its servers: the first 3, then the rest in a fold. */
function Work({ login }: { login: Login }) {
  const list = useData(profileList);
  const books = [list.book, ...list.hosts.map((host) => host.book)];
  const leads = login.places.flatMap((place) =>
    (
      books
        .find((book) => book?.server === place.server)
        ?.entries.find((one) => one.id === place.provider)?.leads ?? []
    ).map((lead) => ({ ...lead, where: place.serverName })),
  );

  const many = login.places.length > 1;
  const row = (lead: (typeof leads)[number]) => (
    <div
      key={lead.where + "/" + lead.id}
      data-lead
      className="flex min-h-10 items-center gap-2 px-3 text-sm"
    >
      <span className="min-w-0 flex-1 truncate">{lead.name}</span>
      {many ? <span className={why}>on {lead.where}</span> : null}
    </div>
  );
  return (
    <section data-work className={section}>
      <h3 className="flex items-baseline justify-between gap-2 text-sm font-medium">
        Work on it{" "}
        <span className={why}>
          <WorkWords places={login.places} />
        </span>
      </h3>
      {leads.length ? (
        <div className={card}>
          {leads.slice(0, 3).map(row)}
          {leads.length > 3 ? (
            <details data-all-work className="group/work">
              <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-3 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 group-open/work:rotate-90" />
                All {leads.length}
              </summary>
              <div className="divide-y border-t">{leads.slice(3).map(row)}</div>
            </details>
          ) : null}
        </div>
      ) : (
        <p className={why}>No lead runs on it.</p>
      )}
    </section>
  );
}

/** Use for (the rolling), Defaults (model and thinking) and How it works (read only). */
function Settings({ login }: { login: Login }) {
  const list = useData(profileList);
  const books = [list.book, ...list.hosts.map((host) => host.book)];
  const many = login.places.length > 1;

  // the nature row of its harness and kind (ux.md section 4)
  const rows = natures[login.harness] ?? [];
  const row =
    rows.find((one) => one[0] === kinds[login.kind]) ?? rows.find((one) => one[0] === "Any");
  const nature = row
    ? [row[1], row[2], row[3], row[4]]
    : ["Unknown: check when the first account is added", "Unknown", "Unknown", "Unknown"];
  return (
    <section data-settings className={section}>
      <h3 className="text-sm font-medium">Settings</h3>
      <div className={card}>
        <div className="flex flex-col gap-2 px-3 py-3">
          <span className="text-sm font-medium">Use for</span>
          <UseFor login={login} />
        </div>
        <div data-defaults-of={login.key} className="flex flex-col gap-3 px-3 py-3">
          <span className="text-sm font-medium">Defaults</span>
          {login.places.map((place) => {
            const book = books.find((one) => one?.server === place.server);
            const entry = book?.entries.find((one) => one.id === place.provider);
            if (!book || !entry) return null;
            return (
              <div
                key={place.server + "/" + place.provider}
                className="flex flex-col gap-1 text-xs"
              >
                {many ? <span className="text-muted-foreground">On {place.serverName}</span> : null}
                <DefaultsForm
                  book={book}
                  entry={entry}
                  key={JSON.stringify([entry.model, entry.thinkingOptionId])}
                />
              </div>
            );
          })}
        </div>
        <div data-how className="flex flex-col gap-1 px-3 py-3 text-sm">
          <span className="font-medium">How it works</span>
          {(["Signs in", "Usage", "Servers", "Ends"] as const).map((head, index) => (
            <span key={head}>
              <span className="text-muted-foreground">{head}:</span> {nature[index]}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

/** In the rolling or not, by its profile on this server. */
function UseFor({ login }: { login: Login }) {
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const got = useData(enginesDefaults);
  const place = login.places.find((one) => one.server === home);
  if (!place) {
    return <p className={why}>The rolling uses this server's accounts; this one is not on it.</p>;
  }
  if (got.kind !== "read") return <p className={why}>The defaults are not read.</p>;

  const rolling = (got.rotation?.rooms.map((one) => one.id) ?? []).indexOf(place.provider) + 1;
  return <RollingSwitch provider={place.provider} rolling={rolling} />;
}

/** Its place in the rolling (0: not in it), and a button that puts it in (last) or takes it out. */
function RollingSwitch({ provider, rolling }: { provider: string; rolling: number }) {
  const use = useRun(useInRolling);
  const said = use.data;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-3">
        <span data-use-for className="text-sm text-muted-foreground">
          {rolling ? "In rolling, place " + rolling : "Not in rolling"}
        </span>
        <Button
          size="sm"
          variant="plain"
          disabled={use.status === "pending"}
          onClick={() => use.run({ input: { provider, on: !rolling } })}
        >
          {use.status === "pending" ? <Spinner /> : null}
          {rolling ? "Take out of rolling" : "Put in rolling"}
        </Button>
      </div>
      {said?.kind === "refused" ? (
        <p role="alert" className="text-xs text-destructive">
          {said.why}
        </p>
      ) : null}
    </div>
  );
}

/** On a phone, the fix as one full-width button at the bottom: a probe runs; a sign-in or a token scrolls to its form. */
function MainAction({ login, fix }: { login: Login; fix: LoginFix }) {
  return (
    <div data-main-action className="sticky bottom-0 z-10 bg-background py-3 lg:hidden">
      {fix.kind === "probe" ? (
        <ProbeButton login={login} place={fix.place} label={fix.label} wide />
      ) : (
        <Button
          variant="primary"
          className="h-11 w-full text-base"
          onClick={(event) => {
            const box = event.currentTarget
              .closest("[data-login-detail]")
              ?.querySelector(`[data-fix-for='${fix.place.server}']`);
            if (!(box instanceof HTMLElement)) return;
            box.scrollIntoView({ block: "center" });
            box.querySelector<HTMLElement>("input, button")?.focus();
          }}
        >
          {fix.label}
        </Button>
      )}
    </div>
  );
}
