import { useData, useResource, useRun } from "@tinkered/react";

import { accountsKit, openRolling } from "./account-book";
import type { EnginesRead, Login } from "./account-contract";
import { loginBook, overviewBook, readLogins } from "./account-logins";
import { RollingSheet } from "./accounts-tab";
import { enginesDefaults } from "./engines";
import { harnessRows } from "./harness";
import { accountRows, Reading, vendors } from "./one-read";
import { Column, group, PageTitle, SectionTitle, Row, RowButton, RowEnd, RowText } from "./one-row";
import { Vendor } from "./one-service";
import { profileList } from "./profiles";
import { Updates } from "./updates-sheet";

/**
 * What only Manage accounts and Harnesses had, behind the last row of Accounts: where new leads go, the other
 * accounts (each one the list does not show), and the harnesses. /accounts/manage and /harnesses still open.
 */
export function OneMore() {
  const kit = useResource(accountsKit);
  const book = useData(loginBook);
  const logins = book.kind === "read" ? book.logins : [];
  return (
    <div ref={kit.shows} data-more className="contents">
      <Column keep="more">
        <PageTitle name="More" back="/accounts" />
        {book.kind === "loading" ? <p role="status">Loading…</p> : null}
        {book.kind === "failed" ? <p>Couldn’t read accounts.</p> : null}
        <div className={group}>
          <NewLeads logins={logins} />
          <Updates more />
        </div>
        <Others logins={logins} />
        <Harnesses />
      </Column>
      <RollingSheet />
    </div>
  );
}

/** The accounts the list does not show; the list's own read comes first, so none shows twice or nowhere. */
function Others({ logins }: { logins: readonly Login[] }) {
  const { others, nameOf, refusedIn } = useResource(accountRows);
  const overview = useData(overviewBook);
  const read = useRun(readLogins);

  const listed =
    overview.kind === "read" ? overview : overview.kind === "failed" ? { logins: [] } : null;
  const label = (one: Login) => one.name || nameOf(one, vendors[one.harness] ?? one.harness);
  // Claude first, then Codex, then the others, each by name
  const rest = (listed ? others(logins, listed) : []).toSorted(
    (a, b) =>
      (["claude", "codex"].indexOf(a.harness) >>> 0) -
        (["claude", "codex"].indexOf(b.harness) >>> 0) || label(a).localeCompare(label(b)),
  );

  return (
    <div
      className="contents"
      ref={(box) => {
        if (!box || overview.kind !== "loading" || !read.isIdle) return;

        read.run({ input: { overview: true, automatic: true } });
      }}
    >
      {rest.length ? (
        <>
          <SectionTitle>Other accounts</SectionTitle>
          <ul className={group}>
            {rest.map((one) => {
              const vendor = vendors[one.harness] ?? one.harness;
              const name = label(one);
              const twice = rest.filter((each) => label(each) === name).length > 1;
              const machine = twice
                ? [...new Set(one.places.map((place) => place.serverName))].join(", ")
                : undefined;
              return (
                <li key={one.key}>
                  <Row
                    link={{ to: "/accounts/$login", params: { login: one.key } }}
                    mark={<Vendor name={vendor} />}
                  >
                    {refusedIn(one, listed?.logins ?? []) ? (
                      <Reading
                        room={{ ...one.room, failed: { why: "expired", at: one.room.at } }}
                        name={name}
                        where={machine}
                      />
                    ) : one.room.left === null && !one.room.failed ? (
                      <RowText name={name} detail={machine} />
                    ) : (
                      <Reading room={one.room} name={name} where={machine} />
                    )}
                  </Row>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** Each harness, a row to its page; a read that failed says so. */
function Harnesses() {
  const harnesses = useData(harnessRows);
  if (harnesses.kind === "failed") return <p className="mt-5">Couldn’t read harnesses.</p>;
  if (harnesses.kind !== "read" || !harnesses.harnesses.length) return null;

  return (
    <>
      <SectionTitle>Harnesses</SectionTitle>
      <ul className={group}>
        {harnesses.harnesses.map((one) => (
          <li key={one.id}>
            <Row link={{ to: "/harnesses/$id", params: { id: one.id } }}>
              <RowText name={one.label} />
              {one.pins.length ? (
                <RowEnd className="text-xs">{one.pins.length} pinned</RowEnd>
              ) : null}
            </Row>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Why nobody knows where new leads go: the file's own fault in words, when that is it. */
function NotRead({ got }: { got: Extract<EnginesRead, { kind: "failed" }> }) {
  const why = got.wrong ? got.error : "Couldn’t read where they go.";
  return <RowText name="New leads" detail={why} />;
}

/** Where new leads go, as one row: a tap opens the rolling and the new-lead defaults. */
function NewLeads({ logins }: { logins: readonly Login[] }) {
  const got = useData(enginesDefaults);
  const sheet = useRun(openRolling);
  const home = useData(profileList, (list) => list.book?.server ?? "");
  const profiles = useData(profileList, (list) => list.profiles);
  if (got.kind === "loading") return null;

  const name = (id: string) =>
    logins.find((login) => login.places.some((one) => one.server === home && one.provider === id))
      ?.name ??
    profiles.find((one) => one.id === id)?.label ??
    id;

  return (
    <RowButton onClick={() => sheet.run({ input: { open: true } })}>
      {got.kind === "failed" ? (
        <NotRead got={got} />
      ) : got.rotation?.next.account === null ? (
        <RowText name="New leads" detail={got.rotation.next.why} />
      ) : (
        <>
          <RowText
            name="New leads go to"
            detail={name(got.rotation?.next.account ?? got.lead.provider)}
          />
          <RowEnd className="text-xs">
            {got.rotation ? "Rolling " + got.rotation.rooms.length : "Rolling off"}
          </RowEnd>
        </>
      )}
    </RowButton>
  );
}
