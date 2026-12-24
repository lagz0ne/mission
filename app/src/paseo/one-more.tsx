import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { accountsKit, openRolling } from "./account-book";
import type { Login } from "./account-contract";
import { loginBook } from "./account-logins";
import { RollingSheet } from "./accounts-tab";
import { enginesDefaults } from "./engines";
import { harnessRows } from "./harness";
import { Column, group, link, title } from "./one-live";
import { accountRows, Reading, vendors } from "./one-read";
import { Row, RowButton, RowEnd, RowText } from "./one-row";
import { Vendor } from "./one-service";
import { profileList } from "./profiles";

const head = "mt-5 mb-3 text-base font-semibold";

/**
 * What only Manage accounts and Harnesses had, behind the last row of Accounts: the accounts no work uses, where new
 * leads go, and the harnesses. /accounts/manage and /harnesses still open.
 */
export function OneMore() {
  const kit = useResource(accountsKit);
  const { essential, nameOf } = useResource(accountRows);
  const book = useData(loginBook);
  const harnesses = useData(harnessRows);
  const logins = book.kind === "read" ? book.logins : [];
  const idle = logins.filter((one) => !essential(one));
  return (
    <div ref={kit.shows} data-more className="contents">
      <Column>
        <div className="mb-4 flex items-center gap-2">
          <Link to="/accounts" className={link} aria-label="Back to accounts">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className={title + " min-w-0"}>More</h1>
        </div>
        {book.kind === "loading" ? <p role="status">Loading…</p> : null}
        {book.kind === "failed" ? <p>Couldn’t read accounts.</p> : null}
        <div className={group}>
          <NewLeads logins={logins} />
        </div>
        {idle.length ? (
          <>
            <h2 className={head}>Not in use</h2>
            <ul className={group}>
              {idle.map((one) => {
                const vendor = vendors[one.harness] ?? one.harness;
                return (
                  <li key={one.key}>
                    <Row
                      link={{ to: "/accounts/$login", params: { login: one.key } }}
                      mark={<Vendor name={vendor} />}
                    >
                      <Reading room={one.room} name={nameOf(one, vendor)} />
                    </Row>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
        {harnesses.kind === "read" && harnesses.harnesses.length ? (
          <>
            <h2 className={head}>Harnesses</h2>
            <ul className={group}>
              {harnesses.harnesses.map((one) => (
                <li key={one.id}>
                  <Row link={{ to: "/harnesses/$id", params: { id: one.id } }}>
                    <RowText name={one.label} />
                    <RowEnd className="text-xs">
                      {one.pins.length} model{one.pins.length === 1 ? "" : "s"}
                    </RowEnd>
                  </Row>
                </li>
              ))}
            </ul>
          </>
        ) : harnesses.kind === "failed" ? (
          <p className="mt-5">Couldn’t read harnesses.</p>
        ) : null}
      </Column>
      <RollingSheet />
    </div>
  );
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
        <RowText name="New leads" detail="Couldn’t read where they go." />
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
