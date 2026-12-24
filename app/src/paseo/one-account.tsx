import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { ArrowLeft } from "lucide-react";

import { accountsKit } from "./account-book";
import type { Login } from "./account-contract";
import { loginBook, loginFixes } from "./account-logins";
import { MoveWorkDialog } from "./account-move-dialog";
import { RetireButtons, RetireDialog } from "./account-retire-dialog";
import { MainAction, RollingSheet, Servers, Settings, Work } from "./accounts-tab";
import { Column, group, link, title } from "./one-live";
import { Reading, vendors } from "./one-read";
import { Row } from "./one-row";
import { Vendor } from "./one-service";

/**
 * One account, as a page of Accounts (the human, 12-24: "we'll want to consolidate"): its room as the list shows it,
 * then where it is signed in, the work that uses it, its settings and the actions Manage accounts has today.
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

function Parts({ login }: { login: Login }) {
  const fix = useData(loginFixes, (all) => all.find((one) => one.key === login.key)?.fix);
  const vendor = vendors[login.harness] ?? login.harness;
  // a sign-in that Paseo says expired or was refused asks for a new one, as the list says
  const refused = !login.room.failed && login.places.some((place) => place.signedIn === false);
  const room = refused
    ? { ...login.room, failed: { why: "expired", at: login.room.at } }
    : login.room;
  return (
    <>
      <div className={group}>
        <Row mark={<Vendor name={vendor} />}>
          <Reading room={room} name={vendor} />
        </Row>
      </div>
      <div className="-mx-4 sm:-mx-6">
        {fix ? <MainAction login={login} fix={fix} /> : null}
        <Servers login={login} />
        <Work login={login} />
        <Settings login={login} />
        <RetireButtons login={login} />
      </div>
    </>
  );
}
