import { Link } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { accountsKit, openPlace, probeLogin } from "./account-book";
import type { AccountBook, AccountEntry, Login, LoginPlace } from "./account-contract";
import { DefaultsForm } from "./account-controls";
import { loginBook, overviewBook } from "./account-logins";
import { openMove } from "./account-move";
import { MoveWorkDialog } from "./account-move-dialog";
import { openRetire } from "./account-retire";
import { RetireDialog } from "./account-retire-dialog";
import { PlaceSheet, RollingSheet, UseFor } from "./accounts-tab";
import { enginesDefaults } from "./engines";
import { Column, group, link, title } from "./one-live";
import { Reading, vendors } from "./one-read";
import { Row, RowButton, RowEnd, RowOpen, RowText, type RowLink } from "./one-row";
import { Vendor } from "./one-service";
import { profileList } from "./profiles";

const head = "mt-5 mb-3 text-base font-semibold";

/** A card of rows under its heading, as the list's. */
function Card({ name, children }: { name?: string; children: ReactNode }) {
  return (
    <>
      {name ? <h2 className={head}>{name}</h2> : null}
      <div className={group + (name ? "" : " mt-5")}>{children}</div>
    </>
  );
}

/**
 * One account, as a page of Accounts (the human, 12-24: "we'll want to consolidate"): only the list's card and row.
 * Its room, where it is signed in, the work on it, its settings, then pause and remove. Every action is the one
 * Manage accounts has, with its dialog or sheet.
 */
export function OneAccount({ login }: { login: string }) {
  const kit = useResource(accountsKit);
  const got = useData(loginBook);
  const { find } = useResource(accountPage);
  const found = got.kind === "read" ? find(got.logins, login) : undefined;
  return (
    <div ref={kit.shows} data-one-account={login} className="contents">
      <Column>
        <div className="mb-4 flex items-center gap-2">
          <Link to="/accounts" className={link} aria-label="Back to accounts">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className={title + " min-w-0 wrap-anywhere"}>{found?.name || "Account"}</h1>
        </div>
        {found ? (
          <Parts login={found} />
        ) : (
          <p role="status">
            {got.kind === "read"
              ? "No such account."
              : got.kind === "failed"
                ? "Couldn’t read accounts."
                : "Loading account…"}
          </p>
        )}
      </Column>
      <RollingSheet />
      <MoveWorkDialog />
      <RetireDialog />
    </div>
  );
}

type Books = readonly (AccountBook | null | undefined)[];
type Lead = AccountEntry["leads"][number] & { place: LoginPlace };

const mark = <span aria-hidden="true" className="w-5 shrink-0" />;

/**
 * What an account page reads off a login. The list reads the overview book, this page the management book: the server
 * keys and drops some logins differently in each, so the two are matched by place (server and profile).
 */
const accountPage = resource({
  label: "accounts.one.page",
  factory: () => ({
    keyOf: (place: LoginPlace) => place.server + "/" + place.provider,
    /** the login a row opened: by its key, else by a place the overview keyed "<server>/<profile>" */
    find: (logins: readonly Login[], key: string) =>
      logins.find((one) => one.key === key) ??
      logins.find((one) => one.places.some((place) => place.server + "/" + place.provider === key)),
    /**
     * A sign-in that failed (Paseo says it expired or was refused, or a usage read was refused), here or in the list's
     * row that holds one of its places: the list says "Sign in again" from that row.
     */
    failedAny: (login: Login, overview: readonly Login[]) => {
      const keys = new Set(login.places.map((place) => place.server + "/" + place.provider));
      const rows = overview.filter((row) =>
        row.places.some((place) => keys.has(place.server + "/" + place.provider)),
      );

      return [login, ...rows].some(
        (one) =>
          one.places.some((place) => place.signedIn === false) ||
          /^(expired|rejected|request failed: status (401|403))$/.test(one.room.failed?.why ?? ""),
      );
    },
    /** the server row whose sign-in a "Sign in again" opens */
    outOf: (login: Login) =>
      login.places.find((one) => one.signedIn === false) ??
      login.places.find((one) => one.enabled) ??
      login.places[0],
    entryOf: (books: Books, place: LoginPlace) =>
      books
        .find((book) => book?.server === place.server)
        ?.entries.find((entry) => entry.id === place.provider),
    /** the leads on it, from each server's own list: the count and the rows always agree */
    leadsOf: (books: Books, login: Login): Lead[] =>
      login.places.flatMap((place) =>
        (
          books
            .find((book) => book?.server === place.server)
            ?.entries.find((entry) => entry.id === place.provider)?.leads ?? []
        ).map((lead) => ({ ...lead, place })),
      ),
    /** a server row's second line: signed out, a failed check, off, then its work */
    wordsOf: (place: LoginPlace, entry: AccountEntry | undefined) => {
      const work = (
        [
          [entry?.leads.length ?? 0, "lead"],
          [place.chats, "chat"],
        ] as const
      )
        .filter(([n]) => n > 0)
        .map(([n, word]) => n + " " + word + (n === 1 ? "" : "s"));

      return [
        place.signedIn === false ? "Signed out" : "",
        place.check?.ok === false ? "Check failed: " + place.check.why : "",
        place.enabled ? "" : "Off",
        work.join(" · ") || "No work",
      ]
        .filter(Boolean)
        .join(" · ");
    },
    /** a server's name, and its profile's when the login is there twice */
    nameOf: (login: Login, place: LoginPlace, entry: AccountEntry | undefined) =>
      login.places.filter((one) => one.server === place.server).length > 1
        ? place.serverName + " · " + (entry?.label ?? place.provider)
        : place.serverName,
    chatOf: (home: string, lead: Lead): RowLink =>
      lead.place.server === home
        ? { to: "/agents/$agent", params: { agent: lead.id } }
        : { to: "/hosts/$server/a/$agent", params: { server: lead.place.server, agent: lead.id } },
    /** its default model, by the name its server lists */
    modelOf: (books: Books, login: Login) => {
      const entry = login.places
        .map((place) =>
          books
            .find((book) => book?.server === place.server)
            ?.entries.find((one) => one.id === place.provider),
        )
        .find((one) => one?.model);
      const model = entry?.models.find((one) => one.id === entry.model);

      return model?.label ?? entry?.model ?? "Not set";
    },
  }),
});

function Parts({ login }: { login: Login }) {
  const { keyOf, entryOf, nameOf } = useResource(accountPage);
  const books = useData(profileList, (list) => [list.book, ...list.hosts.map((one) => one.book)]);
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const names = Object.fromEntries(
    login.places.map((one) => [keyOf(one), nameOf(login, one, entryOf(books, one))]),
  );
  return (
    <>
      <RoomCard login={login} />
      <PlacesCard login={login} books={books} />
      <WorkCard login={login} books={books} home={home} />
      <SettingsCard login={login} books={books} home={home} />
      <RetireCard login={login} />
      <PlaceSheet login={login} names={names} />
    </>
  );
}

/** Its room as the list shows it; "Sign in again" only when a sign-in failed; "Check now" for a token. */
function RoomCard({ login }: { login: Login }) {
  const { failedAny, outOf } = useResource(accountPage);
  const overview = useData(overviewBook, (book) => (book.kind === "read" ? book.logins : []));

  const vendor = vendors[login.harness] ?? login.harness;
  const failed = failedAny(login, overview);
  const room =
    failed && !login.room.failed
      ? { ...login.room, failed: { why: "expired", at: login.room.at } }
      : login.room;
  const out = outOf(login);

  return (
    <div className={group}>
      <Row mark={<Vendor name={vendor} />}>
        <Reading room={room} name={vendor} />
      </Row>
      {failed && out ? <SignInRow place={out} /> : null}
      {login.kind === "token" && out ? <CheckRow login={login} place={out} /> : null}
    </div>
  );
}

/** Opens the sign-in of a server row, in the sheet Manage accounts has. */
function SignInRow({ place }: { place: LoginPlace }) {
  const { keyOf } = useResource(accountPage);
  const open = useRun(openPlace);
  return (
    <RowButton
      mark={mark}
      onClick={() => open.run({ input: { key: keyOf(place), sheet: true, action: "signin" } })}
    >
      <RowText name={<span className="text-signal-text">Sign in again</span>} />
    </RowButton>
  );
}

/** Probes a token now; a refusal says why. */
function CheckRow({ login, place }: { login: Login; place: LoginPlace }) {
  const probe = useRun(probeLogin);
  const said = probe.data;
  return (
    <RowButton
      mark={mark}
      disabled={probe.status === "pending"}
      onClick={() =>
        probe.run({ input: { key: login.key, server: place.server, provider: place.provider } })
      }
    >
      <RowText name="Check now" detail={said?.kind === "refused" ? said.why : undefined} />
    </RowButton>
  );
}

/** Each server it is on: its name, its state and work, and its options. */
function PlacesCard({ login, books }: { login: Login; books: Books }) {
  const { keyOf, entryOf, nameOf, wordsOf } = useResource(accountPage);
  const open = useRun(openPlace);
  return (
    <Card name="Signed in on">
      {login.places.map((one) => {
        const entry = entryOf(books, one);
        const name = nameOf(login, one, entry);
        return (
          <div
            key={keyOf(one)}
            data-place={one.server}
            data-row
            className="flex min-h-14 items-center gap-3 pl-4 text-sm"
          >
            <RowText name={name} detail={wordsOf(one, entry)} />
            <button
              type="button"
              data-place-menu
              aria-label={"Options for " + name}
              className="flex size-14 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
              onClick={() => open.run({ input: { key: keyOf(one), sheet: true, action: "menu" } })}
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </button>
          </div>
        );
      })}
    </Card>
  );
}

/** Each lead on it, a tap to its chat, and "Move work here"; nothing to show: no card. */
function WorkCard({ login, books, home }: { login: Login; books: Books; home: string }) {
  const { leadsOf, chatOf } = useResource(accountPage);
  const move = useRun(openMove);
  const leads = leadsOf(books, login);
  const movable = login.status === "ready" || login.status === "low";
  if (!leads.length && !movable) return null;

  const many = login.places.length > 1;
  return (
    <Card name="Work">
      {leads.map((lead) => (
        <Row key={lead.place.server + "/" + lead.id} link={chatOf(home, lead)}>
          <RowText name={lead.name} detail={many ? lead.place.serverName : undefined} />
        </Row>
      ))}
      {movable ? (
        <RowButton onClick={() => move.run({ input: { key: login.key } })}>
          <RowText name="Move work here" />
        </RowButton>
      ) : null}
    </Card>
  );
}

/** Use for new work and Defaults: each value at the right, today's controls under it after a tap. */
function SettingsCard({ login, books, home }: { login: Login; books: Books; home: string }) {
  const { modelOf } = useResource(accountPage);
  return (
    <Card name="Settings">
      <RowOpen
        head={
          <>
            <RowText name="Use for new work" />
            <RowEnd className="text-xs">
              <Rolling login={login} home={home} />
            </RowEnd>
          </>
        }
      >
        <UseFor login={login} />
      </RowOpen>
      <RowOpen
        head={
          <>
            <RowText name="Defaults" />
            <RowEnd className="text-xs">{modelOf(books, login)}</RowEnd>
          </>
        }
      >
        <Defaults login={login} books={books} />
      </RowOpen>
    </Card>
  );
}

/** Today's defaults form of each server it is on. */
function Defaults({ login, books }: { login: Login; books: Books }) {
  const { keyOf, entryOf, nameOf } = useResource(accountPage);
  const many = login.places.length > 1;
  return (
    <div data-defaults-of={login.key} className="flex flex-col gap-3 text-xs">
      {login.places.map((one) => {
        const book = books.find((each) => each?.server === one.server);
        const entry = entryOf(books, one);
        if (!book || !entry) return null;

        return (
          <div key={keyOf(one)} className="flex flex-col gap-1">
            {many ? (
              <span className="text-muted-foreground">{nameOf(login, one, entry)}</span>
            ) : null}
            <DefaultsForm
              book={book}
              entry={entry}
              key={JSON.stringify([entry.model, entry.thinkingOptionId])}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Pause while it is on, Remove unless it is the harness's own login. */
function RetireCard({ login }: { login: Login }) {
  const on = login.places.some((one) => one.enabled);
  const own = login.places.some((one) => one.provider === login.harness);
  if (!on && own) return null;

  return (
    <Card>
      {on ? (
        <RetireRow login={login} mode="pause">
          Pause
        </RetireRow>
      ) : null}
      {own ? null : (
        <RetireRow login={login} mode="remove">
          <span className="text-destructive">Remove</span>
        </RetireRow>
      )}
    </Card>
  );
}

/** Its place in the rolling, as Use for says it; the rolling is this server's. */
function Rolling({ login, home }: { login: Login; home: string }) {
  const got = useData(enginesDefaults);
  const local = login.places.filter((one) => one.server === home).map((one) => one.provider);
  if (!local.length) return <>Not here</>;
  if (got.kind !== "read") return null;

  const ids = got.rotation?.rooms.map((one) => one.id) ?? [];
  const at = local.filter((one) => ids.includes(one)).map((one) => ids.indexOf(one));
  return <>{at.length ? "Place " + (Math.min(...at) + 1) : "Not in rolling"}</>;
}

/** Pause or Remove: each asks first, in the dialog Manage accounts has. */
function RetireRow({
  login,
  mode,
  children,
}: {
  login: Login;
  mode: "pause" | "remove";
  children: ReactNode;
}) {
  const retire = useRun(openRetire);
  return (
    <RowButton onClick={() => retire.run({ input: { key: login.key, mode } })}>
      <RowText name={children} />
    </RowButton>
  );
}
