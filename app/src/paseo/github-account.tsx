import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { ArrowLeft, Ellipsis } from "lucide-react";
import type { ReactNode } from "react";

import { MenuItem, RowMenu } from "@/components/row-menu";
import { Loading } from "@/shell/loading";

import { githubNow, type GithubRow } from "./github";
import { githubUses, githubWords, githubWorking, openRemove, openSign } from "./github-acts";
import { newestGithubCheck, type GithubMachine, type GithubPlace } from "./github-contract";
import { GithubDialogs } from "./github-dialogs";
import { Ago, GithubReading, serviceMinute, ServiceWord } from "./one-read";
import { Column, group, link, title, Row, RowButton, RowText } from "./one-row";
import { Vendor } from "./one-service";
import { serverNames } from "./server-names";

const mark = <span aria-hidden="true" className="w-5 shrink-0" />;

/**
 * One GitHub login, as a page of Accounts (the human, 12-26: "build it as drawn"): whether it works, its machines, the
 * projects that push with it, and Remove.
 */
export function GithubAccount({ login }: { login: string }) {
  const rows = useData(githubNow);
  const row = rows?.find((one) => one.name.toLowerCase() === login.toLowerCase());
  return (
    <>
      <Column>
        <div className="mb-4 flex items-center gap-2">
          <Link to="/accounts" className={link} aria-label="Back to accounts">
            <ArrowLeft className="size-5" />
          </Link>
          <h1 className={title + " min-w-0 wrap-anywhere"}>{row?.name ?? login}</h1>
        </div>
        {row ? (
          <Parts row={row} />
        ) : rows ? (
          <p role="status">No such account.</p>
        ) : (
          <Loading label="Loading account…" />
        )}
      </Column>
      <GithubDialogs />
    </>
  );
}

function Card({ name, children }: { name?: string; children: ReactNode }) {
  return (
    <>
      {name ? <h2 className="mt-5 mb-3 text-base font-semibold">{name}</h2> : null}
      <div className={group + (name ? "" : " mt-5")}>{children}</div>
    </>
  );
}

function Parts({ row }: { row: GithubRow }) {
  const sign = useRun(openSign);
  const remove = useRun(openRemove);
  const { name, places } = row;
  const names = useResource(serverNames);

  useData(serviceMinute);
  const check = useResource(newestGithubCheck);
  const refused = places.filter((one) => check.works(one) === false);
  const far = places.some((one) => one.server);
  return (
    <>
      <div className={group}>
        <Row mark={<Vendor name="GitHub" />}>
          <GithubReading summary login={{ ...row, name: "GitHub" }} />
        </Row>
        {refused.map((place) => (
          <RowButton
            key={place.server}
            mark={mark}
            onClick={() => sign.run({ input: { login: name, server: place.server } })}
          >
            <RowText
              name={
                <span className="text-signal-text">
                  {"Sign in again" + (far ? " on " + place.serverName : "")}
                </span>
              }
              detail={names.github(places, place) || undefined}
            />
          </RowButton>
        ))}
      </div>
      <Card name="Signed in on">
        {places.map((one) => (
          <PlaceRow key={one.server} login={name} place={one} role={names.github(places, one)} />
        ))}
      </Card>
      <Pushes login={name} places={places} />
      <Card>
        <RowButton onClick={() => remove.run({ input: { login: name } })}>
          <RowText name={<span className="text-destructive">Remove</span>} />
        </RowButton>
      </Card>
    </>
  );
}

/** A machine it is signed in on: its word there, whether Git pushes as it, and its options. */
function PlaceRow({ login, place, role }: { login: string; place: GithubPlace; role: string }) {
  const words = useResource(githubWords);
  const uses = useData(githubUses);
  const sign = useRun(openSign);
  const remove = useRun(openRemove);

  const { server, serverName, works, at, silent } = place;
  const machine = words.machine(uses, server);
  const pushes = machine ? words.pushesAs(machine, login) : false;
  const input = { login, server };
  return (
    <RowMenu
      name={login + " on " + serverName}
      items={
        <>
          <MenuItem onClick={() => sign.run({ input })}>Sign in again</MenuItem>
          <MenuItem danger onClick={() => remove.run({ input })}>
            Remove
          </MenuItem>
        </>
      }
    >
      <div
        data-github-place={server}
        data-row
        className="flex min-h-14 items-center gap-3 pl-4 text-sm"
      >
        <RowText
          name={serverName}
          detail={
            <>
              {role && role + " · "}
              <span className={works === false ? "text-signal-text" : undefined}>
                <ServiceWord word={words.state(place)} expires={place.expires} layout="inline" />
              </span>
              <Ago at={Date.parse(at)} />
              {silent ? " · did not answer" : null}
              {pushes ? " · Git pushes as it" : null}
            </>
          }
        />
        <button
          type="button"
          aria-label={"Options for " + serverName}
          className="flex size-14 shrink-0 items-center justify-center text-muted-foreground outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            event.currentTarget.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: box.left,
                clientY: box.bottom - 8,
              }),
            );
          }}
        >
          <Ellipsis aria-hidden="true" className="size-4" />
        </button>
      </div>
    </RowMenu>
  );
}

/** The projects that push with it, by machine, with the missions that work there now. */
function Pushes({ login, places }: { login: string; places: readonly GithubPlace[] }) {
  const words = useResource(githubWords);
  const uses = useData(githubUses);

  const machines = words.on(uses, places);
  const rows = machines
    .filter((one) => words.pushesAs(one, login))
    .flatMap((machine) => machine.pushes.map((project) => ({ machine, project })));
  const note = words.usageNote(uses, machines);
  return (
    <Card name="Pushes with it">
      {rows.map(({ machine, project }) => (
        <PushRow key={machine.server + "/" + project} machine={machine} project={project} />
      ))}
      {note || !rows.length ? (
        <Row>
          <RowText
            name={
              <span className="text-muted-foreground">{note || "No project pushes with it"}</span>
            }
          />
        </Row>
      ) : null}
    </Card>
  );
}

/** A project that pushes with it on a machine; the mission that works there now opens. */
function PushRow({ machine, project }: { machine: GithubMachine; project: string }) {
  const words = useResource(githubWords);
  const { slugs, known } = useData(githubWorking)(project, [machine.server, ...machine.also]);
  const [slug] = slugs;
  const state = slug
    ? words.list(slugs) + (slugs.length > 1 ? " work now" : " works now")
    : words.noneOf(known);
  return (
    <div data-pushes={project}>
      <Row link={slug ? { to: "/accounts/$project/$slug", params: { project, slug } } : undefined}>
        <RowText name={project} detail={machine.serverName + " · " + state} />
      </Row>
    </div>
  );
}
