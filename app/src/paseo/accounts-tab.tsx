import { Link, useParams } from "@tanstack/react-router";
import { operation, resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { Activity, Ellipsis, ChevronRight, CircleAlert, RotateCw, Rocket } from "lucide-react";
import type { ReactNode } from "react";

import { PlacePanes, placeRow } from "@/chats/place-panes";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Loading } from "@/shell/loading";

import { AddAccountButton, AddAccountDialog } from "./account-add-dialog";
import {
  accountsKit,
  openPlace,
  placeOpen,
  type PlaceAction,
  openRolling,
  probeLogin,
  rollingOpen,
  rollingWords,
  useInRolling,
} from "./account-book";
import {
  type AccountBook,
  type AccountEntry,
  type EnginesRead,
  type Login,
  type LoginBook,
  type LoginPlace,
  type LoginStatus,
  UNPAID,
} from "./account-contract";
import { Availability, DefaultsForm, RemoteLogin } from "./account-controls";
import { actLogins, loginBook, loginFixes, type LoginFix } from "./account-logins";
import { MoveWorkButton, MoveWorkDialog } from "./account-move-dialog";
import { RetireButtons, RetireDialog, TakeOffButton } from "./account-retire-dialog";
import { clock } from "./chat-time";
import type { Profile } from "./contract";
import { enginesDefaults, readEngines } from "./engines";
import { DefaultsSection } from "./engines-defaults";
import { harnessRows, readHarnesses } from "./harness";
import { natures } from "./harnesses";
import { OldLogin } from "./old-login";
import { accountRows } from "./one-read";
import { readStrategy, TokenStrategy } from "./one-strategy";
import { signInDialog } from "./pair-dialog";
import { PairDialog } from "./pairing";
import { profileList, readProfiles } from "./profiles";
import { serverNames } from "./server-names";
import { FarToken, SignIn, TokenFields } from "./sign-in";
import { Updates } from "./updates-sheet";

// Engines > Accounts (docs/research/horrible-account/ux.md 5.0 and 5.8): each login once, however many servers it is
// on, with one status word, its room, when it resets and its servers. "Needs you" sits on top with each fix in its
// row. At 1024 px and up the list and the open login sit side by side; on a phone the list shows, then the login on a
// page of its own, with its main action at the bottom.

// the mission page's sections (src/chats/mission-chat.tsx): a small grey head, rows between two lines
const section = "flex flex-col pt-5";
const why = "text-xs text-muted-foreground";
const sub = "px-6 pb-1.5 text-xs text-muted-foreground max-sm:px-4";
const card = "divide-y border-y bg-card";
const pad = "px-6 max-sm:px-4";

/** A harness's name over its logins: as the chats menu's project head (src/chats/chats-screen.tsx). */
const head =
  "flex h-8 items-center gap-2 border-b bg-primary/5 px-4 pt-1 font-mono text-xs font-medium text-primary shadow-[inset_2px_0_0_var(--color-primary)] select-none";

const needsHead =
  "flex h-8 items-center gap-2 border-b bg-muted/60 px-4 pt-1 font-mono text-xs font-medium text-signal-text shadow-[inset_2px_0_0_var(--color-signal-text)] select-none";

const words: Record<LoginStatus, string> = {
  ready: "Ready",
  low: "Low",
  out: "Out",
  signedout: "Signed out",
  unpaid: UNPAID,
  notchecked: "Not checked",
  off: "Off",
};

const tones: Record<LoginStatus, string> = {
  ready: "text-foreground",
  low: "text-working",
  out: "text-muted-foreground",
  signedout: "text-signal-text",
  unpaid: "text-signal-text",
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

/**
 * The place, as Mission's other places (src/chats/place-panes.tsx): the logins as a menu, the one in the address
 * (/accounts/$login) beside it; on a phone the menu is the page and the login opens as its own.
 */
export function AccountsSection() {
  const kit = useResource(accountsKit);
  const key = useParams({ strict: false }).login;
  return (
    <div ref={kit.shows} data-accounts-tab className="contents">
      <PlacePanes
        title="Accounts"
        action={<AccountsAction />}
        list={
          <>
            <Updates />
            <AccountsRead selected={Boolean(key)} />
          </>
        }
      >
        {key ? <LoginPage login={key} /> : null}
      </PlacePanes>
      <RollingSheet updates />
      <AddAccountDialog />
      <PairDialog />
      <MoveWorkDialog />
      <RetireDialog />
    </div>
  );
}

/** The menu's actions: read again, and add an account. */
function AccountsAction() {
  return (
    <span className="flex items-center justify-end gap-1 max-sm:px-2 max-sm:py-1.5">
      <ReadAgain />
      <AddAccountButton />
    </span>
  );
}

/** Loading, a read that failed, or the logins. */
function AccountsRead({ selected }: { selected: boolean }) {
  const got = useData(loginBook);
  switch (got.kind) {
    case "loading":
      return selected ? null : <Loading kind="menu" label="Loading accounts…" />;
    case "failed":
      return (
        <p role="alert" className="px-4 py-3 text-xs text-destructive">
          Could not read the accounts: {got.error}
        </p>
      );
    case "read":
      return <LoginMenu book={got} />;
  }
}

/** Reads the logins, the profiles, the defaults and the harnesses again. */
function ReadAgain() {
  const strategy = useRun(readStrategy);
  const profiles = useRun(readProfiles);
  const engines = useRun(readEngines);
  const harnesses = useRun(readHarnesses);

  // a profile read reads the logins too: one read of them per refresh
  const busy = profiles.status === "pending" || strategy.isPending;
  return (
    <Button
      size="icon-compact"
      variant="ghost"
      aria-label="Read the accounts again"
      disabled={busy}
      onClick={() => {
        profiles.run({ input: {} });
        engines.run({ input: {} });
        harnesses.run({ input: {} });
        strategy.run({ input: {} });
      }}
    >
      {busy ? <Spinner role="presentation" aria-hidden="true" /> : <RotateCw />}
    </Button>
  );
}

/** The menu: what needs you on top, where new leads go, then the logins by harness. */
function LoginMenu({ book }: { book: LoginBook }) {
  // a server that did not answer may have rows from before
  const had = new Set(
    book.logins.flatMap((login) => login.places.flatMap((one) => (one.old ? [one.server] : []))),
  );
  // A login can be both signed out and switched off. Keep it listed while any server has it on.
  const enabled = book.logins.filter((login) => login.places.some((place) => place.enabled));
  return (
    <div data-accounts className="min-h-0 flex-1 overflow-y-auto">
      <NeedsYou logins={enabled} />
      <ul>
        <RollingLine logins={book.logins} />
      </ul>
      <TokenStrategy />
      <LoginList logins={enabled} />
      {book.servers
        .filter((one) => one.note)
        .map((one) => (
          <p
            key={one.server}
            data-server-note={one.server}
            className="px-4 py-2 text-xs text-destructive"
          >
            {one.name}: {one.note}.{" "}
            {had.has(one.server) ? "Its logins show as they were." : "Its logins do not show."}
          </p>
        ))}
      {book.note ? (
        <p className="px-4 py-2 text-xs text-muted-foreground">
          The logins seen could not be kept: {book.note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The login in the address; one not (or not yet) read says so. All on it acts, so it shows with only the servers that
 * answer; one that no server answered for says which did not.
 */
function LoginPage({ login }: { login: string }) {
  const { opened } = useResource(accountRows);
  const found = useData(actLogins, (book) =>
    book.kind === "read" ? opened(book.logins, login) : undefined,
  );
  const first = found?.places[0];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {found ? (
        // by its place: the address and the login's key change with a new token, the form in it stays
        <LoginDetail key={first ? first.server + "/" + first.provider : login} login={found} />
      ) : (
        <NoLogin login={login} />
      )}
    </div>
  );
}

/** Why a login's page shows no login: a server that did not answer has it, none has it, or the read is not done. */
function NoLogin({ login }: { login: string }) {
  const { opened, silentOn } = useResource(accountRows);
  const got = useData(loginBook);
  const old = got.kind === "read" ? opened(got.logins, login) : undefined;

  if (got.kind === "loading") return <Loading label="Loading accounts…" />;

  const why = () => {
    if (got.kind === "failed") return "Could not read the accounts: " + got.error;

    const silent = old && silentOn(got, old);
    return silent ? silent + " did not answer. Read the accounts again." : "No account shows here.";
  };
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{old ? old.name : "Accounts"}</EmptyTitle>
        <EmptyDescription>{why()}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** The logins that need the human: signed out, not checked, or a failed probe; each a row with its fix, on top. */
function NeedsYou({ logins }: { logins: readonly Login[] }) {
  const fixes = useData(loginFixes);
  const needs = fixes.flatMap(({ key, fix }) => {
    const login = logins.find((one) => one.key === key);
    return login ? [{ login, fix }] : [];
  });
  if (!needs.length) return null;
  return (
    <section data-needs-you>
      <h3 className={needsHead}>
        <CircleAlert aria-hidden="true" className="size-3.5" />
        Needs you · {needs.length}
      </h3>
      <ul>
        {needs.map(({ login, fix }) => (
          <li key={login.key} data-needs={login.key} className={placeRow}>
            <Link
              to="/accounts/$login"
              params={{ login: login.key }}
              className="flex min-w-0 flex-1 flex-col gap-0.5 py-2.5 pr-2 pl-4 text-sm"
            >
              <span className="truncate font-medium">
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
            </Link>
            <span className="shrink-0 pr-3">
              {fix.kind === "probe" ? (
                <ProbeButton login={login} place={fix.place} label="Probe now" />
              ) : (
                <FixButton login={login} kind={fix.kind} label={fix.label} />
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A fix that is done on the login's page: a link to that page, drawn as a button (a link shuts the phone's drawer). */
function FixButton({ login, kind, label }: { login: Login; kind: string; label: string }) {
  return (
    <Link
      to="/accounts/$login"
      params={{ login: login.key }}
      data-fix={kind}
      className={buttonVariants({ size: "sm", variant: "primary" })}
    >
      {label}
    </Link>
  );
}

/** Where new leads go, in one line; it opens the rolling and the new-lead defaults. */
export function RollingLine({ logins }: { logins: readonly Login[] }) {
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
    ) : got.rotation?.next.account === null ? (
      <span>New leads · {got.rotation.next.why}</span>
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
    <li className={placeRow}>
      <button
        type="button"
        data-rolling-line
        onClick={() => sheet.run({ input: { open: true } })}
        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left text-sm"
      >
        <Rocket aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">{said}</span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

/** The rolling and what a new lead runs on: a side sheet on a desktop, the whole screen on a phone. */
export function RollingSheet({ updates = false }: { updates?: boolean }) {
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
          {updates ? <Updates more /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The logins, by harness: each harness a head, each login a row. */
function LoginList({ logins }: { logins: readonly Login[] }) {
  const harnesses = [...new Set(logins.map((one) => one.harness))];
  if (!logins.length) {
    return <p className="px-4 py-3 text-sm text-muted-foreground">No account here.</p>;
  }

  return (
    <>
      {harnesses.map((harness) => {
        const rows = logins.filter((one) => one.harness === harness);
        return (
          <section key={harness} data-harness-group={harness}>
            <h3 className={head}>
              <HarnessName id={harness} />
              <span className="ml-auto font-sans font-normal text-muted-foreground">
                {rows.length} account{rows.length === 1 ? "" : "s"}
              </span>
            </h3>
            <ul>
              {rows.map((login) => (
                <LoginRow key={login.key} login={login} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/** A login's place in the rolling (1 first), by its profiles on this server; nothing when none is in it. */
function RollingTag({ login }: { login: Login }) {
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const got = useData(enginesDefaults);

  const ids = got.kind === "read" ? (got.rotation?.rooms.map((one) => one.id) ?? []) : [];
  const at = login.places
    .filter((one) => one.server === home)
    .map((one) => ids.indexOf(one.provider) + 1)
    .filter((one) => one > 0);
  return at.length ? <Tag>rolling {Math.min(...at)}</Tag> : null;
}

/** One login: name, kind, rolling place, status and room; its servers, reset and work; the room bar as its edge. */
function LoginRow({ login }: { login: Login }) {
  const { left } = login.room;
  return (
    <li className={placeRow}>
      <Link
        to="/accounts/$login"
        params={{ login: login.key }}
        data-login={login.key}
        className="relative flex min-w-0 flex-1 flex-col gap-1 px-4 pt-2.5 pb-4 text-sm"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium">{login.name}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
            <Word status={login.status} />
            {left === null || login.status === "signedout" ? null : (
              <span className="tabular-nums text-muted-foreground">{Math.round(left)} %</span>
            )}
          </span>
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Tag>{kinds[login.kind]}</Tag>
          <RollingTag login={login} />
          <CheckTag login={login} />
          {login.places.map((place) => (
            <ServerChip key={place.server + "/" + place.provider} place={place} />
          ))}
          <Reset at={login.room.resetsAt} />
          <span>
            <WorkWords places={login.places} />
          </span>
        </span>
        <RoomBar login={login} className="absolute inset-x-4 bottom-1.5 h-[3px]" />
      </Link>
    </li>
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

/**
 * A place's last check, short (the human, 12-20: "just show the compact tag"): "checked 09:41" when it could be used
 * then, "check failed" with its words when not; nothing while it is not known. An older check shows its day.
 */
function CheckWords({ check }: { check: LoginPlace["check"] }) {
  const device = useData(clock({}));
  if (!check || check.ok === null) return null;

  const day = new Date(check.at);
  const when = (
    day.toDateString() === device.today.toDateString() ? device.short : device.day
  ).format(day);
  return check.ok ? (
    <span data-check="ok"> · checked {when}</span>
  ) : (
    <span data-check="failed" className="text-destructive">
      {" "}
      · check failed {when}: {check.why}
    </span>
  );
}

/** A login's newest failed check on any server: a short tag on its row. */
function CheckTag({ login }: { login: Login }) {
  const failed = login.places.filter((one) => one.check?.ok === false);
  if (!failed.length) return null;

  return (
    <span data-check-tag className="shrink-0 text-[11px] font-medium text-destructive">
      check failed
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
  const device = useData(clock({}));
  const when = Date.parse(at);
  if (Number.isNaN(when)) return null;

  const date = new Date(when);
  const time = device.short.format(date);
  const day =
    date.toDateString() === device.today.toDateString()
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
  const fix = useData(loginFixes, (all) => all.find((one) => one.key === login.key)?.fix);
  return (
    <div data-login-detail={login.key} className="mx-auto flex w-full max-w-2xl flex-col pb-6">
      <div className="flex items-start gap-3 px-6 pt-5 max-sm:px-4">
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
      <RetireButtons login={login} />
    </div>
  );
}

/** The room card: left %, its bar, its reset, where it was read and when; a token's probe. */
function Room({ login }: { login: Login }) {
  const sticky = useData(loginFixes, (all) =>
    all.some((one) => one.key === login.key && one.fix.kind === "probe"),
  );
  const { left, failed } = login.room;
  const place = login.places.find((one) => one.enabled) ?? login.places[0];
  return (
    <section data-room className={section}>
      <h3 className={sub}>Room</h3>
      <div className={"flex flex-col gap-3 border-y bg-card py-3 " + pad}>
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
            // on a phone whose fix is a probe, the sticky button at the bottom is the one
            <span className={sticky ? "max-lg:hidden" : undefined}>
              <ProbeButton login={login} place={place} label="Probe now" />
            </span>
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

/** Why a room does not read: Paseo gives no usage of its harness at all on these places' servers; a login on several
 * servers names them. */
function NoUsage({ login }: { login: Login }) {
  // a login with two profiles on one server has two places there: each server once
  const servers = new Set(login.places.map((one) => one.server));
  const none = [
    ...new Set(login.places.filter((one) => one.usage === "none").map((one) => one.serverName)),
  ];
  return (
    <>
      Paseo gives no <HarnessName id={login.harness} first /> usage on{" "}
      {servers.size > 1 ? none.join(", ") : "this server"}.
    </>
  );
}

/** Where the room was read and when, and when it resets; or why it is not known. */
function RoomRead({ login }: { login: Login }) {
  const { source, at, resetsAt } = login.room;
  const none =
    login.kind === "token" ? (
      "Not probed yet. A probe sends one tiny request and reads how full the plan is."
    ) : login.places.some((one) => one.usage === "none") ? (
      <NoUsage login={login} />
    ) : (
      "Its usage does not read."
    );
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

/** Each server the login is on: signed in or not, its work, its actions; one that needs it offers its sign-in. */
export function Servers({ login }: { login: Login }) {
  const fix = useData(loginFixes, (all) => all.find((one) => one.key === login.key)?.fix);
  const home = useData(profileList, (list) => list.book);
  const hosts = useData(profileList, (list) => list.hosts);

  // a server the login is on more than once: each row and its actions name the profile too
  const books = [home, ...hosts.map((host) => host.book)];
  const names: Record<string, string> = Object.fromEntries(
    login.places.map((place) => {
      const label = books
        .find((one) => one?.server === place.server)
        ?.entries.find((one) => one.id === place.provider)?.label;
      const twice = login.places.filter((one) => one.server === place.server).length > 1;
      const name = place.serverName + (twice ? " · " + (label ?? place.provider) : "");
      return [place.server + "/" + place.provider, name];
    }),
  );
  return (
    <section data-servers className={section}>
      <h3 className={sub}>Servers</h3>
      <p className={sub}>Where this login is signed in. Each server runs its own work.</p>
      <div className={card}>
        {login.places.map((place) => (
          <PlaceRow
            key={place.server + "/" + place.provider}
            login={login}
            place={place}
            name={names[place.server + "/" + place.provider] ?? place.serverName}
            needs={
              place.signedIn === false ||
              (fix?.kind === "signin" &&
                fix.place.server === place.server &&
                fix.place.provider === place.provider)
            }
          />
        ))}
      </div>
      {login.kind === "token" ? (
        <p className={sub + " pt-1.5"}>A token runs on one server.</p>
      ) : null}
      <PlaceSheet login={login} names={names} />
    </section>
  );
}

/** One server of a login: its state and work, "⋯" for its actions, and its sign-in when it needs one. */
function PlaceRow({
  login,
  place,
  needs,
  name,
}: {
  login: Login;
  place: LoginPlace;
  needs: boolean;
  /** the server's name, and the profile's when the login is on that server more than once */
  name: string;
}) {
  const key = place.server + "/" + place.provider;
  const open = useData(placeOpen, (now) => (now?.key === key ? now : null));
  const menu = useRun(openPlace);

  const names = useResource(serverNames);
  const role = useData(loginBook, (book) =>
    book.kind === "read" ? names.detail(book, place.server, place.serverName) : "",
  );
  const title = [name, role].filter(Boolean).join(" · ");
  return (
    <div data-place={place.server} className={"flex flex-col gap-2 py-2.5 " + pad}>
      <div className="flex min-h-8 items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col">
          <span data-place-name className="text-sm font-medium">
            {name}
          </span>
          <span className={why}>
            {role && role + " · "}
            {place.signedIn === null
              ? "sign-in not known"
              : place.signedIn
                ? "signed in"
                : "signed out"}
            {place.enabled ? "" : " · off"} · <WorkWords places={[place]} />
            <CheckWords check={place.check} />
          </span>
        </span>
        <Button
          size="icon-compact"
          variant="ghost"
          data-place-menu
          aria-label={"Actions on " + title}
          aria-expanded={Boolean(open)}
          onClick={() =>
            menu.run({
              input: {
                key: open ? null : key,
                // a phone shows the actions in a sheet; a desktop, under the row
                sheet: matchMedia("(max-width: 1023px)").matches,
                action: "menu",
              },
            })
          }
        >
          <Ellipsis />
        </Button>
      </div>
      {needs ? <PlaceSignIn login={login} place={place} /> : null}
      {open && !open.sheet ? (
        <div data-place-actions={place.server} className="rounded-md border bg-muted/30 p-3">
          <PlaceActions
            login={login}
            place={place}
            name={title}
            sheet={false}
            action={open.action}
          />
        </div>
      ) : null}
    </div>
  );
}

/** What names a server row in placeOpen. */
const placeKey = operation({
  label: "accounts.place.key",
  run: (_, { input }: { input: LoginPlace }) => input.server + "/" + input.provider,
});

/**
 * What the sheet of an open server row shows: its place; on a row of two servers, before an action is picked, the places
 * of both. Only a server that answered has actions: `login` is without the others.
 */
const sheetPlaces = resource({
  label: "accounts.place.sheet",
  depends: { key: placeKey },
  factory:
    ({ key }) =>
    (
      login: Login,
      rows: readonly (readonly LoginPlace[])[],
      open: { key: string; sheet: boolean; action: PlaceAction } | null,
    ) => {
      const keyOf = (one: LoginPlace) => key.run({ input: one });
      const place = login.places.find((one) => open?.sheet && keyOf(one) === open.key);
      const row = rows.find(
        (one) => one.length > 1 && one.some((each) => keyOf(each) === open?.key),
      );
      if (!place || !row) return { shown: place ? [place] : [], twin: false };

      const keys = login.places.map(keyOf);
      const both = row.filter((one) => keys.includes(keyOf(one)));
      return { shown: open?.action === "menu" ? both : [place], twin: true };
    },
});

/**
 * On a phone, the actions of the server row that is open, in a sheet from the bottom. A row of two servers (one machine
 * with two Paseos) has the actions of each, under its `side`; one action's form stands alone.
 */
export function PlaceSheet({
  login,
  names,
  rows = [],
  owners,
  actionNames = names,
  side,
}: {
  login: Login;
  names: Record<string, string>;
  /** the places of each row; none: each place is its own */
  rows?: readonly (readonly LoginPlace[])[];
  /** A joined row has separate owners, so it offers Pause and Remove per place. */
  owners?: ReadonlyMap<string, Login> | undefined;
  actionNames?: Record<string, string>;
  side?: (place: LoginPlace) => ReactNode;
}) {
  const open = useData(placeOpen);
  const menu = useRun(openPlace);
  const { shown, twin } = useResource(sheetPlaces)(login, rows, open);
  return (
    <Sheet
      open={shown.length > 0}
      onOpenChange={(next) =>
        next ? undefined : menu.run({ input: { key: null, sheet: true, action: "menu" } })
      }
    >
      <SheetContent
        side="bottom"
        data-place-sheet
        className="max-h-[92vh] overflow-y-auto rounded-t-xl px-4 pb-6"
      >
        <SheetHeader className="px-0">
          <SheetTitle>{open ? names[open.key] : ""}</SheetTitle>
        </SheetHeader>
        {shown.map((one) => (
          <div
            key={one.server + "/" + one.provider}
            data-paseo={one.server}
            className="flex flex-col gap-3"
          >
            {twin ? side?.(one) : null}
            <PlaceActions
              login={owners?.get(one.server + "/" + one.provider) ?? login}
              place={one}
              name={actionNames[one.server + "/" + one.provider] ?? one.serverName}
              sheet
              retireHere={Boolean(owners)}
              action={open?.action ?? "menu"}
            />
          </div>
        ))}
      </SheetContent>
    </Sheet>
  );
}

/** A server row's actions: sign in again, a token or key, turn on or off; then the form of the one picked. */
function PlaceActions({
  retireHere,
  login,
  place,
  name,
  sheet,
  action,
}: {
  retireHere?: boolean;
  login: Login;
  place: LoginPlace;
  /** the row's name: the server's, and the profile's when the login is on that server twice */
  name: string;
  sheet: boolean;
  action: PlaceAction;
}) {
  const local = useData(profileList, (list) => list.book?.server === place.server);
  const profile = useData(profileList, (list) =>
    list.book?.server === place.server
      ? list.profiles.find((one) => one.id === place.provider)
      : undefined,
  );
  const base = useData(profileList, (list) => {
    if (list.book?.server !== place.server) return null;
    const one = list.profiles.find((profile) => profile.id === place.provider);
    return one?.custom && (one.base === "claude" || one.base === "codex") ? one.base : null;
  });
  const { book, entry, enabled, power } = useData(profileList, (list) => {
    const book = [list.book, ...list.hosts.map((host) => host.book)].find(
      (one) => one?.server === place.server,
    );
    const entry = book?.entries.find((one) => one.id === place.provider);
    const enabled = entry?.enabled ?? place.enabled;
    const off = retireHere ? "" : "Turn off";
    return { book, entry, enabled, power: entry ? (enabled ? off : "Turn on") : "" };
  });

  const target = { login, place, sheet, action };
  return (
    <div className="flex flex-col gap-3">
      <PlaceChoices
        {...target}
        name={name}
        signs={!local || Boolean(profile)}
        local={local}
        tokens={Boolean(base)}
        power={power}
      />
      <OtherLogin place={place} />
      {retireHere ? null : <TakeOffButton login={login} place={place} name={name} />}
      {retireHere && action === "menu" ? (
        <RetireButtons login={login} at={{ place, name, enabled }} />
      ) : null}
      <PlaceForm {...target} token={{ local, profile, base }} book={book} entry={entry} />
      {retireHere ? null : <OldLogin places={[place]} />}
    </div>
  );
}

/** Said when that server shows another login than the one Replace token put there. */
function OtherLogin({ place }: { place: LoginPlace }) {
  return place.other ? (
    <p role="status" className="text-xs text-signal-text">
      This server uses another login now.
    </p>
  ) : null;
}

/** Where a place's token is kept: on this server (local), its profile there, and the CLI it is for. */
type TokenAt = {
  local: boolean;
  profile: Profile | undefined;
  base: "claude" | "codex" | null;
};

/** The token's form of a server row: in the profile's folder here, or in a linked server's Paseo config. */
function PlaceToken({
  login,
  place,
  at: { local, profile, base },
}: {
  login: Login;
  place: LoginPlace;
  at: TokenAt;
}) {
  if (!local) return <FarToken login={login} place={place} />;

  return profile && base ? (
    <div data-token={profile.id} className="text-xs">
      <TokenFields profile={profile} base={base} />
    </div>
  ) : null;
}

/** The form of the action picked on a server row: sign in, a token or key, or turn on or off. */
function PlaceForm({
  login,
  place,
  action,
  token,
  book,
  entry,
}: {
  login: Login;
  place: LoginPlace;
  action: PlaceAction;
  token: TokenAt;
  book: AccountBook | undefined;
  entry: AccountEntry | undefined;
}) {
  if (action === "signin") {
    return <PlaceSignIn login={{ ...login, kind: "subscription" }} place={place} />;
  }

  if (action === "token") return <PlaceToken login={login} place={place} at={token} />;

  return action === "power" && book && entry ? (
    <div className="text-xs">
      <Availability book={book} entry={entry} />
    </div>
  ) : null;
}

/** The buttons of a server row's actions: each one that this place has. */
function PlaceChoices({
  login,
  place,
  sheet,
  action,
  name,
  local,
  signs,
  tokens,
  power,
}: {
  login: Login;
  place: LoginPlace;
  name: string;
  sheet: boolean;
  action: PlaceAction;
  local: boolean;
  signs: boolean;
  /** this server keeps a token or a key in the profile's folder */
  tokens: boolean;
  /** the word of the turn on or off; "" when the server's book has no entry for it */
  power: string;
}) {
  const menu = useRun(openPlace);
  const flow = useResource(signInDialog);
  // on a linked server Mission can write only a Claude token: it sits in the profile's env there
  const far = !local && login.harness === "claude" && login.kind === "token";
  const choices = [
    { action: "signin" as const, text: "Sign in again", shown: signs },
    { action: "token" as const, text: tokenWords[login.kind], shown: tokens || far },
    { action: "power" as const, text: power, shown: Boolean(power) },
  ].filter((one) => one.shown);
  return (
    <div role="group" aria-label={"Actions on " + name} className="flex flex-wrap gap-2">
      {choices.map((one) => (
        <Button
          key={one.action}
          size="sm"
          variant={action === one.action ? "pick" : "plain"}
          data-action={one.action}
          className="max-lg:h-10 max-lg:flex-1"
          onClick={() =>
            one.action === "signin"
              ? flow.start({ id: place.provider, server: local ? undefined : place.server })
              : menu.run({
                  input: { key: place.server + "/" + place.provider, sheet, action: one.action },
                })
          }
        >
          {one.text}
        </Button>
      ))}
    </div>
  );
}

/** What the token action says, by the kind of the login. */
const tokenWords: Record<Login["kind"], string> = {
  subscription: "Paste a token or key",
  token: "Replace token",
  apikey: "Replace key",
};

/** The sign-in of one signed-out place: a new token or the login here, the login on a linked server. */
function PlaceSignIn({ login, place }: { login: Login; place: LoginPlace }) {
  const home = useData(profileList, (list) => list.book?.server ?? "");
  if (place.server === home) return <HomeSignIn login={login} place={place} />;

  return (
    <div data-fix-for={place.server} className="flex flex-col gap-2 text-xs">
      {login.harness === "claude" && login.kind === "token" ? (
        <FarToken inline login={login} place={place} />
      ) : (
        <RemoteLogin server={place.server} id={place.provider} />
      )}
    </div>
  );
}

/** On this server: a token or a key is pasted again; a subscription uses its provider’s sign-in page. */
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
    </div>
  );
}

/** The leads on it on all its servers: the first 3, then the rest in a fold. */
export function Work({ login }: { login: Login }) {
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
      className={"flex min-h-10 items-center gap-2 text-sm " + pad}
    >
      <span className="min-w-0 flex-1 truncate">{lead.name}</span>
      {many ? <span className={why}>on {lead.where}</span> : null}
    </div>
  );
  return (
    <section data-work className={section}>
      <h3 className={"flex items-baseline justify-between gap-2 " + sub}>
        Work on it{" "}
        <span className={why}>
          <WorkWords places={login.places} />
        </span>
      </h3>
      <span className={"pb-2 " + pad}>
        <MoveWorkButton login={login} />
      </span>
      {leads.length ? (
        <div className={card}>
          {leads.slice(0, 3).map(row)}
          {leads.length > 3 ? (
            <details data-all-work className="group/work">
              <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 px-6 max-sm:px-4 text-sm text-muted-foreground [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 group-open/work:rotate-90" />
                All {leads.length}
              </summary>
              <div className="divide-y border-t">{leads.slice(3).map(row)}</div>
            </details>
          ) : null}
        </div>
      ) : (
        <p className={sub}>No lead runs on it.</p>
      )}
    </section>
  );
}

/** Use for (the rolling), Defaults (model and thinking) and How it works (read only). */
export function Settings({ login }: { login: Login }) {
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
      <h3 className={sub}>Settings</h3>
      <div className={card}>
        <div className={"flex flex-col gap-2 py-3 " + pad}>
          <span className="text-sm font-medium">Use for</span>
          <UseFor login={login} />
        </div>
        <div data-defaults-of={login.key} className={"flex flex-col gap-3 py-3 " + pad}>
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
        <div data-how className={"flex flex-col gap-1 py-3 text-sm " + pad}>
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

/** The defaults did not read: the file's own fault in words, when that is it. */
function NotRead({ got }: { got: Extract<EnginesRead, { kind: "failed" }> }) {
  return <p className={why}>{got.wrong ? got.error : "The defaults are not read."}</p>;
}

/** In the rolling or not, by its profiles on this server (more than one: each is named). */
export function UseFor({ login }: { login: Login }) {
  const words = useResource(rollingWords);
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const got = useData(enginesDefaults);
  const local = login.places.filter((one) => one.server === home).map((one) => one.provider);
  if (!local.length) {
    return <p className={why}>The rolling uses this server's accounts; this one is not on it.</p>;
  }
  if (got.kind === "failed") return <NotRead got={got} />;
  if (got.kind !== "read") return <p className={why}>The defaults are not read.</p>;

  const only = got.doerOnly ?? [];
  if (local.every((one) => only.includes(one))) {
    return <p className={why}>This account is for doers only.</p>;
  }

  const ids = got.rotation?.rooms.map((one) => one.id) ?? [];
  const rolling = local.filter((one) => ids.includes(one));
  const place = words(got.rotation, local).replace(/^Place/, "In rolling, place");
  const free = local.filter((one) => !only.includes(one));
  return <RollingSwitch local={free} rolling={rolling} place={place} />;
}

/** Its place in the rolling, in words; a button takes it out, or puts one of its profiles in (last). */
function RollingSwitch({
  local,
  rolling,
  place,
}: {
  local: readonly string[];
  rolling: readonly string[];
  place: string;
}) {
  const use = useRun(useInRolling);
  const profiles = useData(profileList, (list) => list.profiles);

  const said = use.data;
  const name = (id: string) => profiles.find((one) => one.id === id)?.label ?? id;
  const puts = rolling.length ? [] : local;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span data-use-for className="text-sm text-muted-foreground">
          {place}
        </span>
        <span className="flex flex-wrap gap-2">
          {rolling.length ? (
            <Button
              size="sm"
              variant="plain"
              data-rolling-out
              disabled={use.status === "pending"}
              onClick={() => use.run({ input: { providers: [...rolling], on: false } })}
            >
              Take out of rolling
            </Button>
          ) : null}
          {puts.map((id) => (
            <Button
              key={id}
              size="sm"
              variant="plain"
              data-rolling-in={id}
              disabled={use.status === "pending"}
              onClick={() => use.run({ input: { providers: [id], on: true } })}
            >
              {puts.length > 1 ? "Put " + name(id) + " in rolling" : "Put in rolling"}
            </Button>
          ))}
        </span>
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
export function MainAction({ login, fix }: { login: Login; fix: LoginFix }) {
  return (
    <div data-main-action className="sticky bottom-0 z-10 bg-background px-4 py-3 lg:hidden">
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
