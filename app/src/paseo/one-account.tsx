import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { accountsKit, openPlace, probeLogin } from "./account-book";
import type { Login, LoginPlace } from "./account-contract";
import { DefaultsForm } from "./account-controls";
import { loginBook } from "./account-logins";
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
  const found = got.kind === "read" ? got.logins.find((one) => one.key === login) : undefined;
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

/** A sign-in that failed: Paseo says it expired or was refused, or a usage read was refused, as the list says. */
const signInFailed = (login: Login) =>
  login.places.some((place) => place.signedIn === false) ||
  /^(expired|rejected|request failed: status (401|403))$/.test(login.room.failed?.why ?? "");

function Parts({ login }: { login: Login }) {
  const place = useRun(openPlace);
  const probe = useRun(probeLogin);
  const move = useRun(openMove);
  const books = useData(profileList, (list) => [list.book, ...list.hosts.map((one) => one.book)]);
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const vendor = vendors[login.harness] ?? login.harness;
  const failed = signInFailed(login);
  const room =
    failed && !login.room.failed
      ? { ...login.room, failed: { why: "expired", at: login.room.at } }
      : login.room;
  const out =
    login.places.find((one) => one.signedIn === false) ??
    login.places.find((one) => one.enabled) ??
    login.places[0];
  const keyOf = (one: LoginPlace) => one.server + "/" + one.provider;

  // the work on each server, from the one list the server gives: its count and its rows always agree
  const entryOf = (one: LoginPlace) =>
    books
      .find((book) => book?.server === one.server)
      ?.entries.find((entry) => entry.id === one.provider);
  const leads = login.places.flatMap((one) =>
    (entryOf(one)?.leads ?? []).map((lead) => ({ ...lead, place: one })),
  );
  const workOf = (one: LoginPlace) => {
    // only the leads the Work card lists: none until the server's list is read
    const count = entryOf(one)?.leads.length ?? 0;
    const parts = [
      count ? count + " lead" + (count === 1 ? "" : "s") : "",
      one.chats ? one.chats + " chat" + (one.chats === 1 ? "" : "s") : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : "No work";
  };
  const many = login.places.length > 1;
  const nameOf = (one: LoginPlace) =>
    one.serverName +
    (login.places.filter((each) => each.server === one.server).length > 1
      ? " · " + (entryOf(one)?.label ?? one.provider)
      : "");
  const chat = (lead: (typeof leads)[number]): RowLink =>
    lead.place.server === home
      ? { to: "/agents/$agent", params: { agent: lead.id } }
      : { to: "/hosts/$server/a/$agent", params: { server: lead.place.server, agent: lead.id } };

  const on = login.places.some((one) => one.enabled);
  const own = login.places.some((one) => one.provider === login.harness);
  const movable = login.status === "ready" || login.status === "low";
  return (
    <>
      <div className={group}>
        <Row mark={<Vendor name={vendor} />}>
          <Reading room={room} name={vendor} />
        </Row>
        {failed && out ? (
          <RowButton
            mark={<span aria-hidden="true" className="w-5 shrink-0" />}
            onClick={() => place.run({ input: { key: keyOf(out), sheet: true, action: "signin" } })}
          >
            <RowText name={<span className="text-signal-text">Sign in again</span>} />
          </RowButton>
        ) : null}
        {login.kind === "token" && out ? (
          <RowButton
            mark={<span aria-hidden="true" className="w-5 shrink-0" />}
            disabled={probe.status === "pending"}
            onClick={() =>
              probe.run({ input: { key: login.key, server: out.server, provider: out.provider } })
            }
          >
            <RowText
              name="Check now"
              detail={probe.data?.kind === "refused" ? probe.data.why : undefined}
            />
          </RowButton>
        ) : null}
      </div>

      <Card name="Signed in on">
        {login.places.map((one) => (
          <div
            key={keyOf(one)}
            data-place={one.server}
            data-row
            className="flex min-h-14 items-center gap-3 pl-4 text-sm"
          >
            <RowText name={nameOf(one)} detail={(one.enabled ? "" : "Off · ") + workOf(one)} />
            <button
              type="button"
              data-place-menu
              aria-label={"Options for " + nameOf(one)}
              className="flex size-14 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
              onClick={() => place.run({ input: { key: keyOf(one), sheet: true, action: "menu" } })}
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </button>
          </div>
        ))}
      </Card>

      {leads.length || movable ? (
        <Card name="Work">
          {leads.map((lead) => (
            <Row key={lead.place.server + "/" + lead.id} link={chat(lead)}>
              <RowText name={lead.name} detail={many ? lead.place.serverName : undefined} />
            </Row>
          ))}
          {movable ? (
            <RowButton onClick={() => move.run({ input: { key: login.key } })}>
              <RowText name="Move work here" />
            </RowButton>
          ) : null}
        </Card>
      ) : null}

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
              <RowEnd className="text-xs">{modelOf(login, entryOf)}</RowEnd>
            </>
          }
        >
          <div data-defaults-of={login.key} className="flex flex-col gap-3 text-xs">
            {login.places.map((one) => {
              const book = books.find((each) => each?.server === one.server);
              const entry = entryOf(one);
              if (!book || !entry) return null;
              return (
                <div key={keyOf(one)} className="flex flex-col gap-1">
                  {many ? <span className="text-muted-foreground">{nameOf(one)}</span> : null}
                  <DefaultsForm
                    book={book}
                    entry={entry}
                    key={JSON.stringify([entry.model, entry.thinkingOptionId])}
                  />
                </div>
              );
            })}
          </div>
        </RowOpen>
      </Card>

      {on || !own ? (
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
      ) : null}
      <PlaceSheet
        login={login}
        names={Object.fromEntries(login.places.map((one) => [keyOf(one), nameOf(one)]))}
      />
    </>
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

/** Its default model, by the name its server lists. */
function modelOf(
  login: Login,
  entryOf: (
    one: LoginPlace,
  ) => { model?: string; models: { id: string; label?: string }[] } | undefined,
) {
  const entry = login.places.map(entryOf).find((one) => one?.model);
  const model = entry?.models.find((one) => one.id === entry.model);
  return model?.label ?? entry?.model ?? "Not set";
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
