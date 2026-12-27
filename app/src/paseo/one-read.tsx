import { ContextMenu } from "@base-ui/react/context-menu";
import { useNavigate } from "@tanstack/react-router";
import { data, operation, type Operation, resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { Plus } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { z } from "zod/mini";

import { RowMenu, MenuItem, item } from "@/components/row-menu";
import { MoveEntry } from "@/paseo/move-entry";

import { openAdd } from "./account-add";
import {
  type Login,
  type LoginRoom,
  type LoginPlace,
  type LoginBook,
  type RoomWindow,
  UNPAID,
} from "./account-contract";
import { actionPlaces, actLogins, loginBook, loginsWait, readLogins } from "./account-logins";
import { openMove } from "./account-move";
import { openRetire } from "./account-retire";
import { clock } from "./chat-time";
import { CloudRows } from "./cloudflare-accounts";
import { readEngines } from "./engines";
import { githubNow, githubRow, type GithubRow } from "./github";
import { openRemove, openSign } from "./github-acts";
import { Row, RowButton, RowEnd, RowText, type RowLink } from "./one-row";
import { Service } from "./one-service";
import { readProfiles } from "./profiles";

export const vendors: Record<string, string> = { claude: "Claude", codex: "Codex" };

type ResetClock = { day: Intl.DateTimeFormat; short: Intl.DateTimeFormat };

/** A time alone is clear for a day; after that its date is said. */
const DAY_MS = 24 * 60 * 60_000;

/** Repaint dated service checks on the existing age tick. */
export const serviceMinute = data<number>({ label: "accounts.serviceMinute", initial: 0 });

/** An age and a reset in words, and what keeps them true while the page stays open. */
export const ages = resource({
  label: "accounts.ages",
  depends: { minute: serviceMinute.controller },
  factory: ({ minute }) => ({
    /** Under 10% left show both day and time. Leave out a past or unknown reset. */
    resets: ({ left, resetsAt, of = "" }: LoginRoom, now: number, { day, short }: ResetClock) => {
      const at = Date.parse(resetsAt);
      if (left === null || !(at > now)) return "";
      if (left < 10) return "Back " + day.format(at) + ", " + short.format(at);

      const when = (at - now < DAY_MS ? short : day).format(at);
      return (/\bWeek\b/.test(of) ? "Week resets " : "Resets ") + when;
    },
    limit: (at: number, now: number, { day, short }: ResetClock) =>
      "Resets " + (at - now < DAY_MS ? "" : day.format(at) + ", ") + short.format(at),
    expiry: (
      at: number | undefined,
      now: number,
      detail: boolean,
      device: { day: Intl.DateTimeFormat; date: Intl.DateTimeFormat },
    ) => {
      if (at === undefined || !Number.isFinite(at)) return "";
      const day = Math.abs(at - now) > 180 * DAY_MS ? device.date : device.day;
      if (at <= now) return detail ? "Ended " + day.format(at) : "Ended";
      return detail || at - now <= 14 * DAY_MS ? "Ends " + day.format(at) : "";
    },
    /** the colour of what is left */
    color: (left: number | null) =>
      left === 0 ? "text-signal-text" : left !== null && left < 25 ? "text-working" : "",
    ago: (read: number, now: number) => {
      const minutes = Math.floor((now - read) / 60_000);
      if (minutes < 0) return "";
      return minutes < 1
        ? "just now"
        : minutes < 60
          ? minutes + " min ago"
          : minutes < 2880
            ? Math.round(minutes / 60) + " h ago"
            : Math.round(minutes / 1440) + " d ago";
    },
    /** Runs `tick` now, each minute, and when the tab shows again; returns what ends it. */
    each: (tick: () => void) => {
      tick();
      const refresh = () => {
        const now = Math.floor(Date.now() / 60_000);
        if (minute.get() !== now) minute.set(now);
        tick();
      };
      const timer = setInterval(refresh, 60_000);
      document.addEventListener("visibilitychange", refresh);
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", refresh);
      };
    },
  }),
});

/** " · 5 min ago": how long ago something was read, after its word; nothing when the time is not known. */
export function Ago({ at }: { at: number }) {
  const { ago, each } = useResource(ages);
  return Number.isFinite(at) ? (
    <span
      key={at}
      ref={(box) => {
        if (!box) return;

        return each(() => {
          const age = ago(at, Date.now());
          box.textContent = age && " · " + age;
        });
      }}
    />
  ) : null;
}

/** What is left, as a thin bar under its number. */
function LeftBar({ left }: { left: number }) {
  const { color } = useResource(ages);
  return (
    <span data-bar className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
      <span
        className={"block h-full rounded-full bg-current " + color(left)}
        style={{ width: Math.max(0, Math.min(100, left)) + "%" }}
      />
    </span>
  );
}

/** When a room resets and how old its reading is, as a line of its own: "Week resets Dec 29 · 13 min ago". */
export function RoomLine({ room, className }: { room: LoginRoom; className: string }) {
  const { ago, each, resets } = useResource(ages);
  const device = useData(clock({}));
  const read = Date.parse(room.at);
  return (
    <span
      key={room.at + room.resetsAt}
      data-room-line
      className={className}
      ref={(line) => {
        if (!line) return;

        return each(() => {
          const now = Date.now();
          line.textContent = [resets(room, now, device), ago(read, now)]
            .filter(Boolean)
            .join(" · ");
        });
      }}
    />
  );
}

/**
 * One limit of an account on its page: its name, when it resets, and what was left of it. Once it has reset neither is
 * known any more, until the next reading.
 */
export function LimitRow({ limit, faded }: { limit: RoomWindow; faded: boolean }) {
  const { each, limit: words, color } = useResource(ages);
  const device = useData(clock({}));
  const { name, left, resetsAt } = limit;
  const at = Date.parse(resetsAt);
  const when = useRef<HTMLSpanElement>(null);

  return (
    <Row mark={<span aria-hidden="true" className="w-5 shrink-0" />}>
      <RowText key={resetsAt + left} name={name} detailRef={when} />
      <RowEnd width="min-w-16 whitespace-nowrap sm:w-24">
        <span
          key={resetsAt + left}
          className={"block " + color(left)}
          ref={(number) => {
            const line = when.current;
            if (!number || !line) return;

            return each(() => {
              const now = Date.now();
              const over = at <= now;
              line.textContent = at > now ? words(at, now, device) : "";
              number.textContent = over ? "Not known" : Math.round(left) + "% left";

              number.classList.toggle("text-muted-foreground!", over);
              number.classList.toggle("opacity-60", over || faded);
              number.nextElementSibling?.classList.toggle("hidden", over);
              number.nextElementSibling?.classList.toggle("opacity-60", faded);
            });
          }}
        />
        <LeftBar left={left} />
      </RowEnd>
    </Row>
  );
}

// Age in place like the sample, even when the tab was left open. A reset
// without another observation never makes the balance look freshly measured.
export function Reading({
  room,
  name,
  where,
  split = false,
  places,
}: {
  places?: readonly LoginPlace[];
  room: LoginRoom;
  name: ReactNode;
  /** the machine, before the age, when two rows have one name */
  where?: string;
  /** its limits follow, each with its own number and reset: only the age is here */
  split?: boolean;
}) {
  const { left, at, resetsAt, failed, missed } = room;
  const read = Date.parse(at);
  const { ago, each, resets, color } = useResource(ages);
  const device = useData(clock({}));
  const timestamp = useRef<HTMLSpanElement>(null);
  const issue = () => {
    if (!failed) return null;
    if (failed.why === UNPAID) return UNPAID;
    return /^(expired|rejected|request failed: status (401|403))$/.test(failed.why)
      ? "Sign in again"
      : "Try again later";
  };
  const partialRefusal = () => {
    if (failed?.why === UNPAID || !places?.some((place) => place.signedIn === true)) return "";
    const refused = places.filter((place) => place.signedIn === false);
    const first = refused[0];
    if (!first) return "";

    const count = new Set(refused.map((place) => place.server)).size;
    return "Sign in again on " + (count === 1 ? first.serverName : count + " servers");
  };
  const partial = partialRefusal();
  const failure = issue();
  const problem = partial ? null : failure;
  const faded = (minutes: number, now: number) => {
    if (missed || minutes >= 60 || Date.parse(resetsAt) <= now) return true;
    return Boolean(failed) && !(partial && failure === "Sign in again");
  };
  // A subscription may be verified even though Paseo has no usage to measure.
  const unread = () =>
    places?.some((place) => place.pendingSignIn)
      ? "Not signed in yet"
      : places?.length && places.every((place) => place.signedIn === true && !place.old)
        ? "Signed in"
        : places?.some((place) => place.unchecked)
          ? "Not checked yet"
          : "Not known";
  // why there is no new number, after the last one's age
  const reason = () => {
    if (!missed) return "";
    return missed.kind === "silent" ? missed.servers + " did not answer" : "Token on no machine";
  };
  const why = reason();
  const end = () => {
    if (split && !problem) return "hidden";
    if (!problem && left === null) return partial ? "hidden" : "whitespace-nowrap";
    // two short lines on a phone, so the name keeps its room
    if (problem === UNPAID) return "w-20 sm:w-auto sm:whitespace-nowrap";
    return problem ? "whitespace-nowrap sm:w-24" : "w-16 sm:w-24";
  };
  // the line's own words: when it resets, but not beside a reading that is no longer read
  const back = (now: number) => {
    if (split || why) return "";
    return problem && (left ?? 0) >= 10 ? "" : resets(room, now, device);
  };

  return (
    <>
      <RowText
        key={at + left + partial}
        name={<span className="block truncate">{name}</span>}
        detail={
          partial ? <span className="block truncate text-signal-text">{partial}</span> : where
        }
        detailRef={timestamp}
      />
      {/* a number and bar: a fixed column, 64 px on a phone; words: their own width, on one line */}
      <RowEnd width={end()}>
        <span
          key={at + left}
          className={"block " + color(left)}
          ref={(number) => {
            const node = timestamp.current;
            if (!node || left === null || !Number.isFinite(read)) return;
            if (!number) return;

            const tick = () => {
              const now = Date.now();
              const minutes = Math.floor((now - read) / 60_000);

              const line = back(now);
              // out or under 10%: when it comes back, in place of the reading's age
              const age = line.startsWith("Back") ? "" : ago(read, now);
              if (!partial) node.textContent = [where, line, age, why].filter(Boolean).join(" · ");
              number.textContent = minutes < 0 ? "Not known" : Math.round(left) + "% left";
              const old = faded(minutes, now);

              // the number and its bar fade together; a "Sign in again" under them stays bright
              number.classList.toggle("opacity-60", old);
              number.nextElementSibling?.classList.toggle("opacity-60", old);
            };

            return each(tick);
          }}
        >
          {problem ? "" : unread()}
        </span>
        {left !== null && !problem && <LeftBar left={left} />}
        {problem && <span className="block text-signal-text">{problem}</span>}
      </RowEnd>
    </>
  );
}

/** An expiry belongs to the login on that machine. */
export function ServiceWord({
  word,
  expires,
  layout = "list",
}: {
  word: string;
  expires: number | undefined;
  layout?: "list" | "detail" | "inline";
}) {
  const device = useData(clock({}));
  const { expiry } = useResource(ages);
  useData(serviceMinute);
  const now = Date.now();
  const when = expiry(expires, now, layout !== "list", device);
  if (!when) return <>{word}</>;
  if (word === "Works" && expires !== undefined && expires <= now) {
    return <span className="text-signal-text">{when}</span>;
  }

  return (
    <>
      {word}
      {layout === "inline" ? " · " + when : <span className="block text-xs">{when}</span>}
    </>
  );
}

/** A GitHub login: whether it works, and since when that is known. It fades as an account's number does. */
export function GithubReading({ login, summary = false }: { login: GithubRow; summary?: boolean }) {
  const { ago, each } = useResource(ages);
  useData(serviceMinute);
  const { name } = login;
  const { end, where, at, note, silent, expires } = useResource(githubRow)(login);

  const timestamp = useRef<HTMLSpanElement>(null);
  const bad = end === "Sign in again" || end === "Ended";
  const key = [end, where, at, note].join();
  return (
    <>
      <RowText
        key={key}
        name={<span className="block truncate">{name}</span>}
        detail=""
        detailRef={timestamp}
      />
      <RowEnd width="whitespace-nowrap sm:w-24">
        <span
          key={key}
          className={"block " + (bad ? "text-signal-text" : "")}
          ref={(word) => {
            const node = timestamp.current;
            if (!node || !word) return;

            return each(() => {
              const now = Date.now();
              const age = Number.isFinite(at) ? ago(at, now) : "";
              node.textContent = [where, age, note].filter(Boolean).join(" · ");
              word.classList.toggle("opacity-60", !bad && (silent || now - at >= 60 * 60_000));
            });
          }}
        >
          <ServiceWord word={end} expires={summary || bad ? undefined : expires} />
        </span>
      </RowEnd>
    </>
  );
}

/** menu: the name its options are shown under, and its login in the list's book; none there: a GitHub login */
type Line = {
  key: string;
  link?: RowLink;
  menu?: { name: string; listed?: Login };
  content: ReactNode;
};

/**
 * Why the menu's actions do not work yet, in a card of its own under the menu, in the room the menu keeps there: as it
 * comes and goes, no action moves under the finger. A read that ended short, failed or is lost: a tap reads again.
 */
function MenuWait({ listed }: { listed: Login }) {
  const { silentOn } = useResource(accountRows);
  const book = useData(loginBook);
  const wait = useData(loginsWait);
  const read = useRun(readLogins);

  const why = () => {
    if (wait === "late") return "No answer yet.";
    if (wait === "running" || book.kind === "loading") return "";
    if (book.kind === "failed") return "Couldn’t read accounts.";

    const silent = silentOn(book, listed);
    return silent ? silent + " did not answer." : "This account is not there now.";
  };
  const said = why();
  return (
    <div className="absolute inset-x-0 top-full mt-1 rounded-lg bg-popover p-1 shadow-overlay ring-1 ring-foreground/10">
      <ContextMenu.Item
        data-menu-wait
        closeOnClick={false}
        disabled={!said}
        className="flex h-12 cursor-default flex-col justify-center rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent"
        onClick={() => read.run({ input: {} })}
      >
        <span role="status" className="text-xs text-muted-foreground">
          {said || "Loading…"}
        </span>
        {said ? <span>Try again</span> : null}
      </ContextMenu.Item>
    </div>
  );
}

/**
 * What an account row's menu does: open it, then what its page offers (offers), each with that page's dialog, which
 * asks first. The dialogs know the accounts of the management book, so the row's login is found there, as its page
 * finds it. Until that read comes, the actions show as the list's own login has them, and take no tap (MenuWait).
 */
function AccountActions({ row, listed }: { row: string; listed: Login }) {
  const { membersOf, offers } = useResource(accountRows);
  const { pick } = useResource(actionPlaces);
  const managed = useData(loginBook);
  const navigate = useNavigate();
  const move = useRun(openMove);
  const retire = useRun(openRetire);

  // Count all places, including any that did not answer this time.
  const { members, combined } = membersOf(
    managed.kind === "read" ? managed.logins : [],
    row,
    listed,
  );
  const login = useData(actLogins, (book) =>
    book.kind === "read" ? book.logins.find((one) => one.key === members[0]?.key) : undefined,
  );
  const input = login && { key: login.key, selected: pick(login.places) };
  const now = login ? offers(login) : [];
  // the actions it opened with keep their place while it is open; one that only the later read offers comes last
  const first = useRef(login ? now : offers(listed)).current;
  const later = now.filter(({ word }) => !first.some((one) => one.word === word));
  return (
    <>
      <ContextMenu.Item
        className={item}
        onClick={() => void navigate({ to: "/accounts/$login", params: { login: row } })}
      >
        Open
      </ContextMenu.Item>
      <MoveEntry login={listed} />
      {!combined &&
        [...first, ...later].map(({ word, mode }) => (
          <ContextMenu.Item
            key={word}
            disabled={!now.some((one) => one.word === word)}
            className={item + (mode === "remove" ? " text-destructive" : "")}
            onClick={() => {
              if (!input) return;
              if (mode) retire.run({ input: { ...input, mode } });
              else move.run({ input });
            }}
          >
            {word}
          </ContextMenu.Item>
        ))}
      {combined || login ? null : <MenuWait listed={listed} />}
    </>
  );
}

/** An account row with its options. */
function AccountMenu({
  row,
  name,
  listed,
  children,
}: {
  row: string;
  name: string;
  /** its login in the list's book */
  listed: Login;
  children: ReactNode;
}) {
  const profiles = useRun(readProfiles);
  const engines = useRun(readEngines);
  return (
    <RowMenu
      name={name}
      opened={() => {
        // what the account's page reads for the dialogs: the accounts, and the rolling a pause or a remove leaves
        profiles.run({ input: { automatic: true } });
        engines.run({ input: { automatic: true } });
      }}
      items={<AccountActions row={row} listed={listed} />}
    >
      {children}
    </RowMenu>
  );
}

/** A GitHub login's row with its options: each asks first, or can be shut with nothing done. */
function GithubMenu({ login, children }: { login: string; children: ReactNode }) {
  const navigate = useNavigate();
  const sign = useRun(openSign);
  const remove = useRun(openRemove);
  return (
    <RowMenu
      name={login}
      items={
        <>
          <MenuItem onClick={() => void navigate({ to: "/accounts/$login", params: { login } })}>
            Open
          </MenuItem>
          <MenuItem onClick={() => sign.run({ input: { login } })}>Sign in again</MenuItem>
          <MenuItem danger onClick={() => remove.run({ input: { login } })}>
            Remove
          </MenuItem>
        </>
      }
    >
      {children}
    </RowMenu>
  );
}

/** The room of a service icon in front of a row: its name lines up under the service's name. */
const indent = <span aria-hidden="true" className="w-5 shrink-0" />;

/**
 * Which login of the management book a list row opens: the one of its key, else the one with a place the overview
 * keyed "<server>/<profile>". One rule for one account's page and for More.
 */
export const rowOpens = operation({
  label: "accounts.one.opens",
  run: (_, { input: { logins, key } }: Operation.Ctx<{ logins: readonly Login[]; key: string }>) =>
    logins.find((one) => one.key === key) ??
    logins.find((one) => one.places.some((place) => place.server + "/" + place.provider === key)),
});

/** A management login belongs to a combined row only where the overview proves the same service and mail.
 * A profile label or a machine name is never proof. Keep the management objects for action keys. */
export const rowMembers = operation({
  label: "accounts.one.members",
  depends: { opens: rowOpens },
  run: (
    { opens },
    { input }: Operation.Ctx<{ logins: readonly Login[]; key: string; row?: Login | undefined }>,
  ) => {
    const { logins, row, key } = input;
    const first = opens.run({ input: { logins, key } });
    const single = () => (first ? [first] : []);
    if (row?.key !== key || row.kind !== "subscription") return single();

    const anchor =
      row.places.find((one) => one.server + "/" + one.provider === key) ?? row.places[0];
    const email = anchor?.signInLabel?.trim().toLowerCase();
    if (!z.email().safeParse(email).success) return single();

    const same = (place: LoginPlace) => place.signInLabel?.trim().toLowerCase() === email;
    const proven = new Set(row.places.filter(same).map((one) => one.server + "/" + one.provider));
    const matches = (one: Login) => one.kind === row.kind && one.harness === row.harness;
    const included = (place: LoginPlace) =>
      proven.has(place.server + "/" + place.provider) && (!place.signInLabel || same(place));
    return logins.filter((one) => matches(one) && one.places.some(included));
  },
});

/** The books can arrive in either order. Match answers by server and profile,
 * keeping the management book's places and reachability. An unknown is no answer. */
export const currentPlaces = operation({
  label: "accounts.one.currentPlaces",
  run: (_, { input: { login, rows } }: Operation.Ctx<{ login: Login; rows: readonly Login[] }>) => {
    const listed = rows.flatMap((row) => row.places);
    return login.places.map((place) => {
      const same = listed.filter(
        (one) => one.server === place.server && one.provider === place.provider,
      );
      const newest = [place, ...same]
        .filter((one) => one.signedIn !== null)
        .sort(
          (a, b) =>
            (Date.parse(b.signedAt ?? "") || 0) - (Date.parse(a.signedAt ?? "") || 0) ||
            Number(a.signedIn) - Number(b.signedIn),
        )[0];
      if (!newest || newest === place) return place;
      const { signedAt: _before, ...kept } = place;
      return {
        ...kept,
        signedIn: newest.signedIn,
        ...(newest.signedAt ? { signedAt: newest.signedAt } : {}),
      };
    });
  },
});

/**
 * Only the essentials (the human, 12-24: "clean clutter ... keep only essentials"): an account shows when it has a
 * sign-in, a reading or work that uses it (a lead, a doer, a Project chat), or when it failed to sign in. The others
 * stay under Manage accounts. Each is named by its own label, else its service and machine: "Claude on Loft".
 */
export const accountRows = resource({
  label: "accounts.one.rows",
  depends: { opens: rowOpens, members: rowMembers, currentPlaces },
  factory: ({ opens, members, currentPlaces }) => {
    const rows = {
      essential: (one: Login) => {
        const signedIn = one.places.some(
          (place) =>
            place.pendingSignIn || place.signInLabel || place.unchecked || place.signedIn === true,
        );
        const reading = one.room.source !== "none" && one.room.left !== null;
        const used = one.places.some((place) => place.leads > 0 || place.chats > 0);
        const failed =
          Boolean(one.room.failed) ||
          one.places.some((place) => place.signedIn === false || place.check?.ok === false);
        return signedIn || reading || used || failed;
      },
      /** the login of the management book a list row opens */
      opened: (logins: readonly Login[], key: string) => opens.run({ input: { logins, key } }),
      /** Page and hold menu share a scope. A key that also belongs to another row is never a whole account here. */
      membersOf: (logins: readonly Login[], key: string, row?: Login) => {
        const owners = members.run({ input: { logins, key, row } });
        const within = (keys: Set<string>, byPlace = false) => {
          const visible = owners.flatMap((owner) => {
            const places = owner.places.filter((one) => keys.has(one.server + "/" + one.provider));
            return places.length ? [{ ...owner, places, name: byPlace ? "" : owner.name }] : [];
          });
          const combined =
            owners.length > 1 || visible[0]?.places.length !== owners[0]?.places.length;
          return { members: visible, combined };
        };

        // A place link from More has no overview row. Never expand it back to the owner's whole key.
        if (!row && owners[0]?.kind === "subscription" && owners[0].key !== key) {
          return within(new Set([key]), true);
        }
        if (row?.key === key && row.kind === "subscription") {
          return within(new Set(row.places.map((one) => one.server + "/" + one.provider)));
        }
        return { members: owners, combined: false };
      },
      /** the servers it is on that did not answer the last read, by name; "" when each did */
      silentOn: (book: LoginBook, login: Login) => {
        const silent = new Set(book.servers.filter((one) => one.note).map((one) => one.server));
        const names = login.places
          .filter((one) => silent.has(one.server))
          .map((one) => one.serverName);
        return [...new Set(names)].join(", ");
      },
      /** what its page and its row's menu offer besides: move work to it, pause it, remove it (its dialog says why a server's own cannot) */
      offers: (login: Login) => {
        const move = login.status === "ready" || login.status === "low";
        const on = login.places.some((one) => one.enabled);
        return [
          ...(move ? [{ word: "Move work here" } as const] : []),
          ...(on ? [{ word: "Pause", mode: "pause" } as const] : []),
          { word: "Remove", mode: "remove" } as const,
        ];
      },
      /** the essential accounts by service; Claude has a card also when only a kept reading is left of it */
      cards: (book: LoginBook) => {
        const cards = Map.groupBy(book.logins.filter(rows.essential), (one) => one.harness);
        if (book.kept?.length && !cards.has("claude")) cards.set("claude", []);
        return cards;
      },
      /**
       * The logins of a card in the order they are drawn: the most room first when the page opens; then each stays in
       * its place as its number changes, and a new one comes last. `held`: the places ("<server>/<profile>") as drawn
       * so far, kept by the page.
       */
      inOrder: (logins: readonly Login[], held: string[]) => {
        const drawn = logins.map((one) => {
          const keys = one.places.map((place) => place.server + "/" + place.provider);
          const at = Math.min(...keys.map((key) => held.indexOf(key) >>> 0));
          return { one, keys, at, left: one.room.left ?? -1 };
        });
        drawn.sort((a, b) => a.at - b.at || b.left - a.left);

        const keys = new Set(drawn.flatMap((row) => row.keys));
        held.push(...[...keys].filter((key) => !held.includes(key)));
        return drawn.map(({ one }) => one);
      },
      nameOf: (one: Login, vendor: string) => {
        const own =
          one.places.find((place) => place.signInLabel)?.signInLabel ||
          one.places.find((place) => place.profileLabel)?.profileLabel;
        const machines = [...new Set(one.places.map((place) => place.serverName))];
        return own || vendor + " on " + machines.join(", ");
      },
      /**
       * More covers the places no essential row opens. A partly shown login gets a link per remaining place,
       * since its management key can already open a different owner's row. Unread servers wait for their answer.
       */
      others: (managed: readonly Login[], list: Pick<LoginBook, "logins" | "reading">) => {
        const overview = list.logins;
        const opened = new Set(
          overview
            .filter(rows.essential)
            .flatMap((row) => rows.membersOf(managed, row.key, row).members)
            .flatMap((one) => one.places),
        );

        const there = new Set(overview.flatMap((row) => row.places.map((one) => one.server)));
        const unread = new Set(list.reading?.filter((server) => !there.has(server)));
        const missing = (place: LoginPlace) => !opened.has(place) && !unread.has(place.server);

        const essential = new Set(managed.filter(rows.essential));
        return managed.flatMap((one) => {
          if (!(one.harness in vendors) && !essential.has(one)) return [];
          const rest = one.places.filter(missing);
          if (rest.length === one.places.length) return [one];
          // A token or API key always opens as a whole. Wait for the remaining servers as before.
          if (one.kind !== "subscription") return [];
          return rest.map((place) => ({
            ...one,
            key: place.server + "/" + place.provider,
            name: "",
            places: [place],
          }));
        });
      },
      /** a login More lists whose sign-in failed, there or in a list row on a place it holds */
      refusedIn: (login: Login, overview: readonly Login[]) =>
        login.room.failed?.why !== UNPAID &&
        currentPlaces
          .run({ input: { login, rows: overview } })
          .some((one) => one.signedIn === false),
      /** the service of a lead's provider: a profile ("claude-work") is its login's harness, else its own name */
      serviceOf: (provider: string, logins: readonly Login[]) => {
        const harness =
          logins.find((one) => one.places.some((place) => place.provider === provider))?.harness ??
          provider.replace(/-.*$/, "");
        return vendors[harness] ?? vendors[provider] ?? provider;
      },
    };
    return rows;
  },
});

/** A service with its rows; add: what its last row adds an account to, when Mission can. */
type ServiceCard = {
  vendor: string;
  add?: "claude" | "codex" | "github" | undefined;
  accounts: Line[];
};

/** The last row of a service: opens its add dialog; the sign-in places are read first, as Add at the top does. */
function AddRow({ to, vendor }: { to: "claude" | "codex" | "github"; vendor: string }) {
  const open = useRun(openAdd);
  const profiles = useRun(readProfiles);
  const sign = useRun(openSign);
  return (
    <RowButton
      mark={<Plus aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />}
      onClick={() => {
        if (to === "github") return sign.run({ input: { login: "" } });

        profiles.run({ input: { automatic: true } });
        open.run({ input: { open: true, harness: to } });
      }}
    >
      <RowText
        name={
          <>
            Add an account<span className="sr-only"> for {vendor}</span>
          </>
        }
      />
    </RowButton>
  );
}

/** A row's options, when it has them. */
function Options({
  row,
  menu,
  children,
}: Pick<Line, "menu"> & { row: string; children: ReactNode }) {
  if (!menu) return children;

  return menu.listed ? (
    <AccountMenu row={row} name={menu.name} listed={menu.listed}>
      {children}
    </AccountMenu>
  ) : (
    <GithubMenu login={menu.name}>{children}</GithubMenu>
  );
}

export function ReadAccounts({ book }: { book: LoginBook }) {
  const { cards, inOrder, nameOf } = useResource(accountRows);
  const held = useRef<string[]>([]).current;
  const github = useData(githubNow);
  // a token login that went from every server's answer stays in Claude's card: it has no page, so it is no target
  const kept = (book.kept ?? []).map((one): Line => ({
    key: one.key,
    content: <Reading room={one.room} name={one.name} />,
  }));
  const services = [...cards(book)].map(([harness, logins]): ServiceCard => {
    const vendor = vendors[harness] ?? harness;
    const named = inOrder(logins, held).map((one) => ({ one, name: nameOf(one, vendor) }));
    // two logins not proven the same keep two rows: the second of a name gets its number
    const seen = new Map<string, number>();
    return {
      vendor,
      add: harness === "claude" || harness === "codex" ? harness : undefined,
      accounts: named
        .map(({ one, name }): Line => {
          const count = (seen.get(name) ?? 0) + 1;
          seen.set(name, count);
          const shown = count > 1 ? name + " (" + count + ")" : name;

          // a sign-in that Paseo says expired or was refused asks for a new sign-in, as a failed reading does
          const refused = !one.room.failed && one.places.some((place) => place.signedIn === false);
          const room = refused
            ? { ...one.room, failed: { why: "expired", at: one.room.at } }
            : one.room;
          // the whole row opens the account; one that asks for a sign-in opens it with its sign-in shown
          return {
            key: one.key,
            link: { to: "/accounts/$login", params: { login: one.key } },
            menu: { name: shown, listed: one },
            content: <Reading room={room} name={shown} places={one.places} />,
          };
        })
        .concat(harness === "claude" ? kept : []),
    };
  });
  if (github?.length) {
    services.push({
      vendor: "GitHub",
      add: "github",
      accounts: github.map((login): Line => ({
        key: login.name,
        link: { to: "/accounts/$login", params: { login: login.name } },
        menu: { name: login.name },
        content: <GithubReading login={login} />,
      })),
    });
  }

  // a server that did not answer and has no row from before; one that has says it on its rows
  const shown = new Set(book.logins.flatMap((one) => one.places.map((place) => place.server)));
  const partial = book.servers.some((one) => one.note && !shown.has(one.server));
  return (
    <>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {services.map(({ vendor, add, accounts }) => (
          <section key={vendor}>
            <h2 className="px-4 pt-3 pb-1">
              <Service name={vendor} />
            </h2>
            <ul className="divide-y">
              {accounts.map(({ key, link, menu, content }) => (
                <li key={key}>
                  <Options row={key} menu={menu}>
                    <Row link={link} mark={indent} menu={Boolean(menu)}>
                      {content}
                    </Row>
                  </Options>
                </li>
              ))}
              {add ? (
                <li>
                  <AddRow to={add} vendor={vendor} />
                </li>
              ) : null}
            </ul>
          </section>
        ))}
        <CloudRows />
      </div>
      {partial ? <p className="mt-3 text-sm">Couldn’t read all accounts.</p> : null}
    </>
  );
}
