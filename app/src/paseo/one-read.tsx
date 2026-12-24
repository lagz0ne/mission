import { ContextMenu } from "@base-ui/react/context-menu";
import { useNavigate } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useResource, useRun } from "@tinkered/react";
import { useRef, type ReactNode } from "react";

import type { Login, LoginRoom, LoginBook } from "./account-contract";
import { openMove } from "./account-move";
import { openRetire } from "./account-retire";
import { Row, RowEnd, RowText, type RowLink } from "./one-row";
import { Service } from "./one-service";
import { readProfiles } from "./profiles";

export const vendors: Record<string, string> = { claude: "Claude", codex: "Codex" };

// The day and time a window comes back, in the viewer's own time zone: "Dec 26, 00:00".
const backAt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// Age in place like the sample, even when the tab was left open. A reset
// without another observation never makes the balance look freshly measured.
export function Reading({ room, name }: { room: LoginRoom; name: ReactNode }) {
  const { left, at, resetsAt, failed } = room;
  const read = Date.parse(at);
  const timestamp = useRef<HTMLSpanElement>(null);
  const issue = () => {
    if (!failed) return null;
    return /^(expired|rejected|request failed: status (401|403))$/.test(failed.why)
      ? "Sign in again"
      : "Try again later";
  };
  const problem = issue();
  const color = () =>
    left === 0 ? "text-signal-text" : left !== null && left < 25 ? "text-working" : "";

  return (
    <>
      <RowText key={at + left} name={name} detailRef={timestamp} />
      <RowEnd>
        <span
          key={at + left}
          className={"block " + color()}
          ref={(number) => {
            const node = timestamp.current;
            if (!node || left === null || !Number.isFinite(read)) return;
            if (!number) return;

            const age = (now: number) => {
              const minutes = Math.floor((now - read) / 60_000);
              if (minutes < 0) return "";
              return minutes < 1
                ? "just now"
                : minutes < 60
                  ? minutes + " min ago"
                  : minutes < 2880
                    ? Math.round(minutes / 60) + " h ago"
                    : Math.round(minutes / 1440) + " d ago";
            };
            // out or under 10%: when it comes back, in place of the reading's age
            const back = (now: number) => {
              const at = Date.parse(resetsAt);
              return left < 10 && at > now ? "Back " + backAt.format(at) : "";
            };
            const tick = () => {
              const now = Date.now();
              const minutes = Math.floor((now - read) / 60_000);
              node.textContent = back(now) || age(now);
              number.textContent = minutes < 0 ? "Not known" : Math.round(left) + "% left";
              const old = Boolean(failed) || minutes >= 60 || Date.parse(resetsAt) <= now;
              // the number and its bar fade together; a "Sign in again" under them stays bright
              number.classList.toggle("opacity-60", old);
              number.nextElementSibling?.classList.toggle("opacity-60", old);
            };

            tick();
            const timer = setInterval(tick, 60_000);
            document.addEventListener("visibilitychange", tick);
            return () => {
              clearInterval(timer);
              document.removeEventListener("visibilitychange", tick);
            };
          }}
        >
          {problem ? "" : "Not known"}
        </span>
        {left !== null && !problem && (
          // the room left as a thin bar under its number
          <span data-bar className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
            <span
              className={"block h-full rounded-full bg-current " + color()}
              style={{ width: Math.max(0, Math.min(100, left)) + "%" }}
            />
          </span>
        )}
        {problem && <span className="block text-signal-text">{problem}</span>}
      </RowEnd>
    </>
  );
}

type Line = { key: string; link?: RowLink; login?: Login; content: ReactNode };

const item =
  "flex h-10 cursor-default items-center rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent";

/**
 * An account row's options on a hold or a right click (the human, 12-24 07:00), with the project row's menu
 * (menu-groups.tsx): open it, move work to it, pause it, remove it. Each opens what Manage accounts opens.
 */
function AccountMenu({ login, children }: { login: Login; children: ReactNode }) {
  const navigate = useNavigate();
  const profiles = useRun(readProfiles);
  const move = useRun(openMove);
  const retire = useRun(openRetire);
  const box = useRef<HTMLDivElement>(null);
  const on = login.places.some((one) => one.enabled);
  const own = login.places.some((one) => one.provider === login.harness);
  const open = () => void navigate({ to: "/accounts/$login", params: { login: login.key } });
  return (
    <ContextMenu.Root
      onOpenChange={(shown) => {
        if (!shown) return;
        // the dialogs read the accounts as Manage accounts does; a hold must not open the row as well
        box.current?.setAttribute("data-held", "");
        profiles.run({ input: { automatic: true } });
      }}
    >
      <ContextMenu.Trigger
        render={<div ref={box} />}
        className="[-webkit-touch-callout:none]"
        onPointerDown={() => box.current?.removeAttribute("data-held")}
        onKeyDown={(event) => {
          if (event.key === "Enter") box.current?.removeAttribute("data-held");
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const at = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: at.left,
              clientY: at.bottom,
            }),
          );
        }}
        onClickCapture={(event) => {
          if (!box.current?.hasAttribute("data-held")) return;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50 outline-none">
          <ContextMenu.Popup
            aria-label={login.name}
            className="min-w-40 rounded-lg bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-foreground/10 outline-none"
          >
            <ContextMenu.Item className={item} onClick={open}>
              Open
            </ContextMenu.Item>
            {(login.status === "ready" || login.status === "low") && (
              <ContextMenu.Item
                className={item}
                onClick={() => move.run({ input: { key: login.key } })}
              >
                Move work here
              </ContextMenu.Item>
            )}
            {on && (
              <ContextMenu.Item
                className={item}
                onClick={() => retire.run({ input: { key: login.key, mode: "pause" } })}
              >
                Pause
              </ContextMenu.Item>
            )}
            {!own && (
              <ContextMenu.Item
                className={item}
                onClick={() => retire.run({ input: { key: login.key, mode: "remove" } })}
              >
                Remove
              </ContextMenu.Item>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/** The room of a service icon in front of a row: its name lines up under the service's name. */
const indent = <span aria-hidden="true" className="w-5 shrink-0" />;

/**
 * Only the essentials (the human, 12-24: "clean clutter ... keep only essentials"): an account shows when it has a
 * sign-in, a reading or work that uses it (a lead, a doer, a Project chat), or when it failed to sign in. The others
 * stay under Manage accounts. Each is named by its own label, else its service and machine: "Claude on Loft".
 */
export const accountRows = resource({
  label: "accounts.one.rows",
  factory: () => ({
    essential: (one: Login) => {
      const signedIn = one.places.some((place) => place.signInLabel || place.signedIn === true);
      const reading = one.room.source !== "none" && one.room.left !== null;
      const used = one.places.some((place) => place.leads > 0 || place.chats > 0);
      const failed =
        Boolean(one.room.failed) ||
        one.places.some((place) => place.signedIn === false || place.check?.ok === false);
      return signedIn || reading || used || failed;
    },
    nameOf: (one: Login, vendor: string) => {
      const own =
        one.places.find((place) => place.signInLabel)?.signInLabel ||
        one.places.find((place) => place.profileLabel)?.profileLabel;
      const machines = [...new Set(one.places.map((place) => place.serverName))];
      return own || vendor + " on " + machines.join(", ");
    },
  }),
});

export function ReadAccounts({ book }: { book: LoginBook }) {
  const { essential, nameOf } = useResource(accountRows);
  const rows = Map.groupBy(book.logins.filter(essential), (one) => one.harness);
  const services = [...rows].map(([harness, logins]) => {
    const vendor = vendors[harness] ?? harness;
    const named = logins
      .sort((a, b) => (b.room.left ?? -1) - (a.room.left ?? -1))
      .map((one) => ({ one, name: nameOf(one, vendor) }));
    // two logins not proven the same keep two rows: the second of a name gets its number
    const seen = new Map<string, number>();
    return {
      vendor,
      accounts: named.map(({ one, name }): Line => {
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
          login: one,
          content: <Reading room={room} name={shown} />,
        };
      }),
    };
  });
  if (book.github?.length) {
    services.push({
      vendor: "GitHub",
      // no page behind a GitHub account yet: its row is not a target
      accounts: book.github.map((name): Line => ({
        key: name,
        content: (
          <>
            <RowText name={name} />
            <RowEnd>Configured</RowEnd>
          </>
        ),
      })),
    });
  }

  const partial = book.servers.some((server) => server.note);
  return (
    <>
      {services.length > 0 && (
        <div className="divide-y overflow-hidden rounded-xl border bg-card">
          {services.map(({ vendor, accounts }) => (
            <section key={vendor}>
              <h2 className="px-4 pt-3 pb-1">
                <Service name={vendor} />
              </h2>
              <ul className="divide-y">
                {accounts.map(({ key, link, login, content }) => {
                  const row = (
                    <Row link={link} mark={indent}>
                      {content}
                    </Row>
                  );
                  return (
                    <li key={key}>
                      {login ? <AccountMenu login={login}>{row}</AccountMenu> : row}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      {partial ? (
        <p className="mt-3 text-sm">Couldn’t read all accounts.</p>
      ) : (
        !services.length && <p>No accounts.</p>
      )}
    </>
  );
}
