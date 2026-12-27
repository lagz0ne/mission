import { Link } from "@tanstack/react-router";
import { operation, resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { Loading } from "@/shell/loading";

import { accountsKit, openPlace, probeLogin, rollingWords } from "./account-book";
import {
  type AccountBook,
  type AccountEntry,
  type Login,
  type LoginPlace,
  type LoginsRead,
  UNPAID,
  unpaidWords,
} from "./account-contract";
import { DefaultsForm } from "./account-controls";
import { actionPlaces, actLogins, loginBook, overviewBook, readLogins } from "./account-logins";
import { openMove } from "./account-move";
import { MoveWorkDialog } from "./account-move-dialog";
import { openRetire } from "./account-retire";
import { RetireDialog } from "./account-retire-dialog";
import { PlaceSheet, RollingSheet, UseFor } from "./accounts-tab";
import { enginesDefaults } from "./engines";
import { OldLogin } from "./old-login";
import { accountRows, Ago, LimitRow, Reading, currentPlaces, rowOpens, vendors } from "./one-read";
import {
  Column,
  group,
  link,
  title,
  Row,
  RowAway,
  RowButton,
  RowEnd,
  RowOpen,
  RowText,
  type RowLink,
} from "./one-row";
import { Vendor } from "./one-service";
import { signInDialog } from "./pair-dialog";
import { PairDialog } from "./pairing";
import { profileList } from "./profiles";
import { serverNames } from "./server-names";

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
  const { find, rowOf, together } = useResource(accountPage);
  const { membersOf } = useResource(accountRows);
  const overview = useData(overviewBook);
  const read = useRun(readLogins);

  const managed = got.kind === "read" ? got.logins : [];
  const first = find(managed, login);
  const match = rowOf(managed, overview, first, login);
  const row = match ?? undefined;
  const { members, combined } = membersOf(managed, login, row);
  const found = match === null ? undefined : together(members);
  const active = useData(actLogins, (current) => (current.kind === "read" ? current.logins : []));
  const { members: targets } = membersOf(active, login, row);

  return (
    <div ref={kit.shows} data-one-account={login} className="contents">
      <div
        className="contents"
        ref={(box) => {
          if (!box || overview.kind !== "loading" || !read.isIdle) return;

          read.run({ input: { overview: true, automatic: true } });
        }}
      >
        <Column>
          <div className="mb-4 flex items-center gap-2">
            <Link to="/accounts" className={link} aria-label="Back to accounts">
              <ArrowLeft className="size-5" />
            </Link>
            <Title login={found} row={row} />
          </div>
          {found ? (
            <Parts login={found} targets={targets} combined={combined} row={row} />
          ) : got.kind === "read" && !got.reading ? (
            <p role="status">No such account.</p>
          ) : got.kind === "failed" ? (
            <p role="status">Couldn’t read accounts.</p>
          ) : (
            <Loading label="Loading account…" />
          )}
        </Column>
      </div>
      <RollingSheet />
      <PairDialog />
      <MoveWorkDialog />
      <RetireDialog />
    </div>
  );
}

/** Its name as the list's row says it; with no such row, the management book's name. */
function Title({ login, row }: { login: Login | undefined; row: Login | undefined }) {
  const { nameOf } = useResource(accountRows);
  const shown = row ?? login;
  if (!shown) return <h1 className={title + " min-w-0 wrap-anywhere"}>Account</h1>;

  const vendor = vendors[shown.harness] ?? shown.harness;
  const name = (row ? "" : shown.name) || nameOf(shown, vendor);
  return <h1 className={title + " min-w-0 wrap-anywhere"}>{name}</h1>;
}

type Books = readonly (AccountBook | null | undefined)[];
type Lead = AccountEntry["leads"][number] & { place: LoginPlace };

/** What says that a login is signed in on a server, or not, and when. */
type Sign = { ok: boolean; word: string; at: number };

const mark = <span aria-hidden="true" className="w-5 shrink-0" />;

/** Where a Claude plan is paid: this fixed address, never one read from an answer. */
const billing = "https://claude.ai/settings/billing";

/** What a server says of a sign-in there: Paseo's usage read, and the last check of Mission's controller. */
const placeSigns = operation({
  label: "accounts.one.signs",
  run: (_, { input: { signedIn, signedAt = "", check } }: { input: LoginPlace }): Sign[] => [
    ...(signedIn === null
      ? []
      : [{ ok: signedIn, word: signedIn ? "Signed in" : "Signed out", at: Date.parse(signedAt) }]),
    ...(typeof check?.ok === "boolean"
      ? [
          {
            ok: check.ok,
            word: check.ok
              ? "Signed in"
              : unpaidWords.test(check.why)
                ? UNPAID
                : "Check failed: " + check.why,
            at: check.at,
          },
        ]
      : []),
  ],
});

/** What the last probe of a token says: it is one token, so it says it for each server. A failed one proves nothing. */
const probeSigns = operation({
  label: "accounts.one.signs.probe",
  run: (_, { input: { kind, room } }: { input: Login }): Sign[] =>
    kind === "token" && room.source === "probe" && !room.failed
      ? [{ ok: true, word: "Signed in", at: Date.parse(room.at) }]
      : [],
});

/** The sign-in of a row: the worst that its servers say (out, not known, in), and the oldest of those. */
const worstSign = operation({
  label: "accounts.one.signs.worst",
  run: (_, { input }: { input: readonly (Sign | undefined)[] }) => {
    // Sort skips undefined, so represent missing readings with null while comparing them.
    const order = [false, undefined, true];
    const [first] = input
      .map((sign) => sign ?? null)
      .sort((a, b) => order.indexOf(a?.ok) - order.indexOf(b?.ok) || (a?.at || 0) - (b?.at || 0));

    return first ?? undefined;
  },
});

/** What a server's own list says of the profile a login has there. */
const entryIn = operation({
  label: "accounts.one.entry",
  run: (_, { input: { books, place } }: { input: { books: Books; place: LoginPlace } }) =>
    books
      .find((book) => book?.server === place.server)
      ?.entries.find((entry) => entry.id === place.provider),
});

/** One row of "Signed in on": a machine, by its name, and the login's place on each Paseo there. */
type Machine = { name: string; places: LoginPlace[] };

/**
 * The rows a login's places make. Two servers of one name are one machine with two Paseos: one row, this server's first.
 * Two profiles on one server stay two rows, each with its profile's name.
 */
const machineRows = operation({
  label: "accounts.one.machines",
  depends: { entryIn, books: loginBook.controller },
  run: (
    { entryIn, books: logins },
    { input: { books, login } }: { input: { books: Books; login: Login } },
  ): Machine[] => {
    const { places } = login;
    const got = logins.get();
    const home = got.kind === "read" ? got.home : "";
    const twice = new Set(
      places
        .filter((one, at) => places.findIndex((each) => each.server === one.server) !== at)
        .map((one) => one.serverName),
    );

    const profile = (place: LoginPlace) =>
      entryIn.run({ input: { books, place } })?.label || place.provider;
    const rows: Machine[] = [];
    for (const place of places) {
      const same = places.some(
        (one) => one !== place && one.server === place.server && profile(one) === profile(place),
      );
      const label = same ? place.provider : profile(place);
      const name = place.serverName + (twice.has(place.serverName) ? " · " + label : "");
      const row = rows.find(
        (one) => one.name === name && !one.places.some((each) => each.server === place.server),
      );
      if (!row) rows.push({ name, places: [place] });
      else if (place.server === home) row.places.unshift(place);
      else row.places.push(place);
    }

    return rows;
  },
});

/**
 * What an account page reads off a login. The list reads the overview book, this page the management book: the server
 * keys and drops some logins differently in each, so the two are matched by place (server and profile).
 */
const accountPage = resource({
  label: "accounts.one.page",
  depends: {
    opens: rowOpens,
    rows: accountRows,
    currentPlaces,
    said: placeSigns,
    probed: probeSigns,
    worst: worstSign,
    entryIn,
    machines: machineRows,
    servers: serverNames,
  },
  factory: ({ opens, rows, currentPlaces, said, probed, worst, entryIn, machines, servers }) => ({
    side: servers.side,
    keyOf: (place: LoginPlace) => place.server + "/" + place.provider,
    /** Display only. Actions keep the key of the management login that owns each place. */
    together: (members: Login[]) => {
      const first = members[0];
      if (!first || members.length === 1) return first;
      return { ...first, places: members.flatMap((one) => one.places) };
    },
    /** the login a row opened, by the rule More uses too */
    find: (logins: readonly Login[], key: string) => opens.run({ input: { logins, key } }),
    /** the list's row that opens this login: the page shows its name, age, number and problem */
    rowOf: (
      managed: readonly Login[],
      book: LoginsRead | { kind: "loading" },
      login: Login | undefined,
      key: string,
    ) => {
      const overview = book.kind === "read" ? book.logins : [];
      const exact = overview.find((row) => row.key === key);
      if (exact || !login) return exact;

      // More links to an uncovered subscription by place. A saved management key cannot
      // borrow a row's name if that row opens only part of the login.
      if (login.kind === "subscription") {
        if (login.key !== key) return undefined;
        const partial = overview
          .filter(rows.essential)
          .some((row) =>
            rows
              .membersOf(managed, row.key, row)
              .members.some((one) => one.key === key && one.places.length < login.places.length),
          );
        if (partial) return null;
      }

      return overview.find(
        (row) => opens.run({ input: { logins: managed, key: row.key } }) === login,
      );
    },
    // The heading, server rows and sign-in button use the same answers.
    current: (login: Login, row: Login | undefined, overview: readonly Login[]) => ({
      ...login,
      places: currentPlaces.run({ input: { login, rows: row ? [row] : overview } }),
    }),
    /** A refusal of a named place never transfers to another place. Only a
     * refusal of the login alone can point to its single unanswered profile. */
    troubleOf: (login: Login, row: Login | undefined, book: LoginsRead | { kind: "loading" }) => {
      const { places } = login;
      const reachable = (one: LoginPlace) =>
        !one.old &&
        book.kind === "read" &&
        !book.reading?.includes(one.server) &&
        book.servers.some((server) => server.server === one.server && !server.note);
      const room = (row ?? login).room;
      const rejection = /^(expired|rejected|request failed: status (401|403))$/;
      const failed = [room, login.room].some((one) => rejection.test(one.failed?.why ?? ""));
      const unpaid = [room, login.room].some((one) => one.failed?.why === UNPAID);

      const live = places.filter(reachable);
      const refused = places.filter((one) => one.signedIn === false);
      const refusedHere = refused.find(reachable);
      const target = () => {
        if (unpaid) return {};
        if (refused.length) {
          return refusedHere ? { place: refusedHere } : { offline: refused[0]?.serverName };
        }
        if (failed && live.length === 1 && !places.some((one) => one.signedIn === true)) {
          return { place: live[0] };
        }
        return {};
      };
      // A token still needs a place for Check now, even when the plan is unpaid.
      const choose = () => {
        if (login.kind === "subscription") {
          const { place, offline } = target();
          return { place, offline, prompt: Boolean(place || offline) };
        }
        const place = refusedHere ?? live.find((one) => one.enabled) ?? live[0];
        return { place, offline: undefined, prompt: !unpaid && Boolean(failed || refusedHere) };
      };
      const { place, offline, prompt } = choose();
      const reading = (): Login["room"] => {
        if (prompt && !room.failed) return { ...room, failed: { why: "expired", at: room.at } };
        if (prompt || !rejection.test(room.failed?.why ?? "")) return room;
        const { failed: _stale, ...rest } = room;
        return rest;
      };
      return { failed: prompt, place, offline, room: reading() };
    },
    entryOf: (books: Books, place: LoginPlace) => entryIn.run({ input: { books, place } }),
    /** the leads on it, from each server's own list: the count and the rows always agree */
    leadsOf: (books: Books, login: Login): Lead[] =>
      login.places.flatMap((place) =>
        (entryIn.run({ input: { books, place } })?.leads ?? []).map((lead) => ({ ...lead, place })),
      ),
    /** whether a login is signed in on a server, by the newest that says it, with each reason when not; undefined: nothing does */
    signOf: (login: Login, place: LoginPlace): Sign | undefined => {
      const signs = [...said.run({ input: place }), ...probed.run({ input: login })];
      const newest = signs.toSorted((a, b) => (b.at || 0) - (a.at || 0))[0];
      if (!newest || newest.ok) return newest;

      const reasons = signs.filter((one) => !one.ok).map((one) => one.word);
      return { ...newest, word: reasons.join(" · ") };
    },
    /** a row's other words: another login on one of its servers, off on one, then the work on them all */
    wordsOf: (books: Books, places: readonly LoginPlace[]) => {
      const leads = places.map((one) => entryIn.run({ input: { books, place: one } })?.leads ?? []);
      const work = (
        [
          [leads.flat().length, "lead"],
          [places.reduce((sum, one) => sum + one.chats, 0), "chat"],
        ] as const
      )
        .filter(([n]) => n > 0)
        .map(([n, word]) => n + " " + word + (n === 1 ? "" : "s"));

      const state = (
        [
          [places.some((one) => one.other === true), "This server uses another login now"],
          [places.some((one) => !one.enabled), "Off"],
        ] as const
      )
        .filter(([holds]) => holds)
        .map(([, words]) => words);

      return [...state, work.join(" · ") || "No work"].join(" · ");
    },
    rowsOf: (books: Books, login: Login) => machines.run({ input: { books, login } }),
    /** Prefer a profile label, then its provider. Only identical linked rows need a target or id ending. */
    qualifiers: (
      books: Books,
      rows: Machine[],
      home: string,
      book: LoginsRead | { kind: "loading" },
    ) => {
      const names = new Map<LoginPlace, string>();
      for (const { places } of rows) {
        const linked = places.filter(
          (one) => one.server !== home && !(book.kind === "read" && book.mission === one.server),
        );
        if (linked.length < 2) continue;

        const labels = linked.map(
          (place) =>
            place.profileLabel || entryIn.run({ input: { books, place } })?.label || place.provider,
        );
        const providers = linked.map((place) => place.provider);
        const unique = (words: string[]) => new Set(words).size === linked.length;

        const words = unique(labels) ? labels : unique(providers) ? providers : undefined;
        const peers = linked.map(
          ({ server, serverName }) =>
            (book.kind === "read" && book.servers.find((one) => one.server === server)) || {
              server,
              name: serverName,
            },
        );
        linked.forEach((place, index) =>
          names.set(
            place,
            words?.[index] ?? servers.ending.run({ input: { peers, server: place.server } }),
          ),
        );
      }
      return names;
    },
    worstOf: (signs: readonly (Sign | undefined)[]) => worst.run({ input: signs }),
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

function PendingSignIn({
  login,
  act,
  pending,
}: {
  login: Login;
  act: Login | undefined;
  pending: LoginPlace;
}) {
  const vendor = vendors[login.harness] ?? login.harness;
  const book = useData(loginBook);
  const names = useResource(serverNames);
  const where = names.label(
    book.kind === "read" ? book : undefined,
    pending.server,
    pending.serverName,
  );
  return (
    <>
      <div className={group}>
        <Row mark={<Vendor name={vendor} />}>
          <RowText name={vendor + " on " + where} detail="Not signed in yet" />
        </Row>
        {act && !pending.old ? <SignInRow subscription place={pending} name={undefined} /> : null}
      </div>
      {act ? <RetireCard login={act} /> : <SilentCard login={login} />}
    </>
  );
}

/** Each action uses the management login of the selected profile on a server that answered. */
function Parts({
  login: held,
  targets,
  combined,
  row,
}: {
  login: Login;
  targets: Login[];
  combined: boolean;
  row: Login | undefined;
}) {
  const { current, keyOf, rowsOf, qualifiers, together, side } = useResource(accountPage);
  const overview = useData(overviewBook, (book) => (book.kind === "read" ? book.logins : []));
  const login = current(held, row, overview);
  const books = useData(profileList, (list) => [list.book, ...list.hosts.map((one) => one.book)]);
  const home = useData(profileList, (list) => list.book?.server ?? "");

  const own = useData(loginBook, (book) => (book.kind === "read" ? book.home : ""));
  const book = useData(loginBook);
  const act = together(targets);
  const pending = login.places.find((one) => one.pendingSignIn);
  if (pending) return <PendingSignIn login={login} pending={pending} act={act} />;
  const rows = rowsOf(books, login);
  const linked = qualifiers(books, rows, own || home, book);
  const names = Object.fromEntries(
    rows.flatMap((row) => row.places.map((one) => [keyOf(one), row.name])),
  );
  const targetsByName = Object.fromEntries(
    rows.flatMap(({ name, places }) =>
      places.map((one) => {
        const label =
          linked.get(one) ??
          side(
            one.server === (own || home),
            undefined,
            book.kind === "read" && book.mission === one.server,
          );
        return [keyOf(one), places.length === 1 ? name : name + " · " + label];
      }),
    ),
  );
  const owners = new Map(
    targets.flatMap((one) => one.places.map((place) => [keyOf(place), one] as const)),
  );
  return (
    <>
      <RoomCard login={login} act={act} row={row} names={targetsByName} />
      <PlacesCard login={login} act={act} books={books} rows={rows} />
      <WorkCard
        login={login}
        names={targetsByName}
        act={combined ? undefined : act}
        books={books}
        home={home}
      />
      {act ? (
        <>
          <SettingsCard login={act} books={books} home={own || home} names={targetsByName} />
          {combined ? null : <RetireCard login={act} />}
          <PlaceSheet
            login={act}
            owners={combined ? owners : undefined}
            names={names}
            rows={rows.map((row) => row.places)}
            actionNames={targetsByName}
            side={(place) => (
              <Side
                login={login}
                place={place}
                books={books}
                home={own || home}
                qualifier={linked.get(place)}
              />
            )}
          />
        </>
      ) : (
        <SilentCard login={login} />
      )}
    </>
  );
}

/** Its room as the list shows it; "Sign in again" only when a sign-in failed, "Pay or renew" when the plan ended; "Check now" for a token. */
function RoomCard({
  login,
  act,
  names,
  row,
}: {
  login: Login;
  act: Login | undefined;
  row: Login | undefined;
  names: Record<string, string>;
}) {
  const { troubleOf } = useResource(accountPage);

  const vendor = vendors[login.harness] ?? login.harness;
  const book = useData(loginBook);
  const { failed, place, offline, room } = troubleOf(login, row, book);
  const shown = row ?? login;
  const limits = room.windows ?? [];

  return (
    <div className={group}>
      <Row mark={<Vendor name={vendor} />}>
        <Reading room={room} name={vendor} split={limits.length > 0} places={login.places} />
      </Row>
      {shown.places.map((place) =>
        place.unchecked && !place.old ? (
          <CheckLogin
            key={place.server + "/" + place.provider}
            overview={!!row}
            place={place}
            detail={
              shown.places.length > 1 ? names[place.server + "/" + place.provider] : undefined
            }
          />
        ) : null,
      )}
      {limits.map((limit) => (
        <LimitRow
          key={limit.name + limit.resetsAt}
          limit={limit}
          faded={Boolean(room.failed ?? room.missed)}
        />
      ))}
      {room.failed?.why === UNPAID ? (
        <RowAway mark={mark} href={billing}>
          <RowText name="Pay or renew" />
        </RowAway>
      ) : null}
      {act ? (
        <RoomFixes
          names={names}
          login={act}
          failed={Boolean(failed)}
          place={place}
          offline={offline}
        />
      ) : null}
    </div>
  );
}

/** What can be done about its room, on the servers that answer: sign in again, check a token, reload its old chats. */
function RoomFixes({
  names,
  login,
  failed,
  place: out,
  offline,
}: {
  offline: string | undefined;
  login: Login;
  names: Record<string, string>;
  failed: boolean;
  place: LoginPlace | undefined;
}) {
  const { keyOf } = useResource(accountPage);

  return (
    <>
      {offline ? <RetryRow servers={offline} /> : null}
      {failed && out ? (
        <SignInRow
          subscription={login.kind === "subscription"}
          place={out}
          name={login.places.length > 1 ? names[keyOf(out)] : undefined}
        />
      ) : null}
      {login.kind === "token" && out ? <CheckRow login={login} place={out} /> : null}
      <OldLogin places={login.places} className="px-4" />
    </>
  );
}

/** Opens the sign-in of a server row, in the sheet Manage accounts has. */
function SignInRow({
  subscription,
  place,
  name,
}: {
  subscription: boolean;
  place: LoginPlace;
  name: string | undefined;
}) {
  const { keyOf } = useResource(accountPage);
  const flow = useResource(signInDialog);
  const open = useRun(openPlace);
  return (
    <RowButton
      mark={mark}
      onClick={() =>
        subscription
          ? flow.place(place.server, place.provider)
          : open.run({ input: { key: keyOf(place), sheet: true, action: "signin" } })
      }
    >
      <RowText
        detail={name}
        name={
          place.pendingSignIn ? "Sign in" : <span className="text-signal-text">Sign in again</span>
        }
      />
    </RowButton>
  );
}

/** A linked sign-in check needs a temporary terminal on that machine. */
function CheckLogin({
  place,
  detail,
  overview,
}: {
  place: LoginPlace;
  detail: string | undefined;
  overview: boolean;
}) {
  const read = useRun(readLogins);
  const check = { server: place.server, provider: place.provider };
  return (
    <RowButton
      mark={mark}
      disabled={read.isPending}
      onClick={() => read.run({ input: { overview, check } })}
    >
      <RowText name={read.isPending ? "Checking…" : "Check"} detail={detail} />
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

/**
 * The sign-in on a row's servers, and when it was last read: the worst one, when they differ. On one server where nothing is wrong it says nothing: the
 * reading above says it already.
 */
function SignWord({ login, places }: { login: Login; places: readonly LoginPlace[] }) {
  const { signOf, worstOf } = useResource(accountPage);
  const worst = worstOf(places.map((one) => signOf(login, one)));
  const { ok, word, at } = worst ?? { ok: null, word: "Not known", at: NaN };
  if (login.places.length < 2 && ok !== false) return null;

  return (
    <span data-sign={ok === null ? "unknown" : ok ? "in" : "out"}>
      {word}
      <Ago at={at} />
      {" · "}
    </span>
  );
}

/** One of a machine's two Paseos, over its own actions: which one it is, its state and its work. */
function Side({
  login,
  place,
  books,
  home,
  qualifier,
}: {
  login: Login;
  place: LoginPlace;
  books: Books;
  home: string;
  qualifier: string | undefined;
}) {
  const { wordsOf, side } = useResource(accountPage);
  const mission = useData(
    loginBook,
    (book) => book.kind === "read" && book.mission === place.server,
  );

  return (
    <div data-side-name className="text-sm">
      <RowText
        name={side(place.server === home, qualifier, mission)}
        detail={
          <>
            <SignWord login={login} places={[place]} />
            {wordsOf(books, [place])}
          </>
        }
      />
    </div>
  );
}

/** Each machine it is on: its name, its state and work, and its options; one that did not answer has none. */
function PlacesCard({
  login,
  act,
  books,
  rows,
}: {
  login: Login;
  act: Login | undefined;
  books: Books;
  rows: readonly Machine[];
}) {
  const { keyOf, wordsOf } = useResource(accountPage);
  const open = useRun(openPlace);
  const servers = useData(loginBook, (book) => (book.kind === "read" ? book.servers : []));
  const silent = new Set(servers.filter((one) => one.note).map((one) => one.server));
  const acts = new Set(act?.places.map(keyOf));

  return (
    <Card name="Signed in on">
      {rows.map(({ name, places }) => {
        const opens = places.find((one) => acts.has(keyOf(one)));
        return (
          <div
            key={places.map(keyOf).join(" ")}
            data-place={places[0]?.server}
            data-row
            className="flex min-h-14 items-center gap-3 pl-4 text-sm"
          >
            <RowText
              name={name}
              detail={
                <>
                  {places.some((one) => silent.has(one.server)) ? "Did not answer · " : null}
                  <SignWord login={login} places={places} />
                  {wordsOf(books, places)}
                </>
              }
            />
            {opens ? (
              <button
                type="button"
                data-place-menu
                aria-label={"Options for " + name}
                className="flex size-14 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
                onClick={() =>
                  open.run({ input: { key: keyOf(opens), sheet: true, action: "menu" } })
                }
              >
                <Ellipsis aria-hidden="true" className="size-4" />
              </button>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}

/** Each lead on it, a tap to its chat, and "Move work here"; nothing to show: no card. */
function WorkCard({
  names,
  login,
  act,
  books,
  home,
}: {
  names: Record<string, string>;
  login: Login;
  act: Login | undefined;
  books: Books;
  home: string;
}) {
  const { leadsOf, chatOf, keyOf } = useResource(accountPage);
  const move = useRun(openMove);
  const { pick } = useResource(actionPlaces);
  const leads = leadsOf(books, login);
  const { offers } = useResource(accountRows);
  const to =
    act && offers(act).some((one) => !one.mode)
      ? { key: act.key, selected: pick(act.places) }
      : undefined;
  if (!leads.length && !to) return null;

  const many = login.places.length > 1;
  return (
    <Card name="Work">
      {leads.map((lead) => (
        <Row key={lead.place.server + "/" + lead.id} link={chatOf(home, lead)}>
          <RowText name={lead.name} detail={many ? names[keyOf(lead.place)] : undefined} />
        </Row>
      ))}
      {to ? (
        <RowButton onClick={() => move.run({ input: to })}>
          <RowText name="Move work here" />
        </RowButton>
      ) : null}
    </Card>
  );
}

/** Use for new work and Defaults: each value at the right, today's controls under it after a tap. */
function SettingsCard({
  login,
  books,
  home,
  names,
}: {
  login: Login;
  books: Books;
  home: string;
  names: Record<string, string>;
}) {
  const { modelOf, keyOf } = useResource(accountPage);
  const local = login.places.filter((one) => one.server === home);
  const choices = local.length > 1 ? local.map((one) => ({ ...login, places: [one] })) : [login];
  return (
    <Card name="Settings">
      {choices.map((choice) => {
        const place = choice.places[0];
        if (!place) return null;
        const label = choices.length > 1 ? names[keyOf(place)] : undefined;
        return (
          <RowOpen
            key={keyOf(place)}
            head={
              <>
                <RowText
                  name="Use for new work"
                  detail={
                    label ? (
                      <>
                        {label} · <Rolling login={choice} home={home} />
                      </>
                    ) : undefined
                  }
                />
                {!label ? (
                  <RowEnd className="text-xs">
                    <Rolling login={choice} home={home} />
                  </RowEnd>
                ) : null}
              </>
            }
          >
            <UseFor login={choice} />
          </RowOpen>
        );
      })}
      <RowOpen
        head={
          <>
            <RowText name="Defaults" />
            <RowEnd className="text-xs">{modelOf(books, login)}</RowEnd>
          </>
        }
      >
        <Defaults login={login} books={books} names={names} />
      </RowOpen>
    </Card>
  );
}

/** Today's defaults form of each server it is on. */
function Defaults({
  login,
  books,
  names,
}: {
  login: Login;
  books: Books;
  names: Record<string, string>;
}) {
  const { keyOf, entryOf } = useResource(accountPage);
  const many = login.places.length > 1;
  return (
    <div data-defaults-of={login.key} className="flex flex-col gap-3 text-xs">
      {login.places.map((one) => {
        const book = books.find((each) => each?.server === one.server);
        const entry = entryOf(books, one);
        if (!book || !entry) return null;

        return (
          <div key={keyOf(one)} className="flex flex-col gap-1">
            {many ? <span className="text-muted-foreground">{names[keyOf(one)]}</span> : null}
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

/** In place of its actions, when no server it is on answered the last read: which did not, and a tap reads again. */
function SilentCard({ login }: { login: Login }) {
  const { silentOn } = useResource(accountRows);
  const servers = useData(loginBook, (book) => (book.kind === "read" ? silentOn(book, login) : ""));
  return (
    <Card>
      <RetryRow servers={servers} />
    </Card>
  );
}

function RetryRow({ servers }: { servers: string }) {
  const read = useRun(readLogins);
  return (
    <RowButton
      disabled={read.status === "pending"}
      onClick={() => {
        read.run({ input: { overview: true } });
        read.run({ input: {} });
      }}
    >
      <RowText name="Try again" detail={servers && servers + " did not answer"} />
    </RowButton>
  );
}

/** Pause while it is on, and Remove. */
function RetireCard({ login }: { login: Login }) {
  const rows = useResource(accountRows)
    .offers(login)
    .flatMap(({ word, mode }) => (mode ? [{ word, mode }] : []));

  return (
    <Card>
      {rows.map(({ word, mode }) => (
        <RetireRow key={mode} login={login} mode={mode}>
          <span className={mode === "remove" ? "text-destructive" : undefined}>{word}</span>
        </RetireRow>
      ))}
    </Card>
  );
}

/** Its place in the rolling, as Use for says it; the rolling is this server's. */
function Rolling({ login, home }: { login: Login; home: string }) {
  const words = useResource(rollingWords);
  const got = useData(enginesDefaults);
  const local = login.places.filter((one) => one.server === home).map((one) => one.provider);
  if (!local.length) return <>Not here</>;
  if (got.kind !== "read") return null;

  return <>{words(got.rotation, local)}</>;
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
  const { pick } = useResource(actionPlaces);
  const selected = pick(login.places);
  return (
    <RowButton onClick={() => retire.run({ input: { key: login.key, mode, selected } })}>
      <RowText name={children} />
    </RowButton>
  );
}
