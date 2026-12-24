import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { accountsKit } from "./account-book";
import { loginBook } from "./account-logins";
import { RollingLine, RollingSheet } from "./accounts-tab";
import { harnessRows } from "./harness";
import { Column, group, link, title } from "./one-live";
import { accountRows, Reading, vendors } from "./one-read";
import { Row, RowEnd, RowText } from "./one-row";
import { Vendor } from "./one-service";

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
        <ul className={group}>
          <RollingLine logins={logins} />
        </ul>
        <h2 className={head}>Not in use</h2>
        {book.kind === "read" ? (
          idle.length ? (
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
          ) : (
            <p>None.</p>
          )
        ) : (
          <p role="status">{book.kind === "failed" ? "Couldn’t read accounts." : "Loading…"}</p>
        )}
        <h2 className={head}>Harnesses</h2>
        {harnesses.kind === "read" ? (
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
        ) : (
          <p role="status">
            {harnesses.kind === "failed" ? "Couldn’t read harnesses." : "Loading…"}
          </p>
        )}
      </Column>
      <RollingSheet />
    </div>
  );
}
