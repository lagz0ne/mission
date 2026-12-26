import { Await, Link } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import {
  ArrowLeft,
  CircleDot,
  Laptop,
  Plus,
  RotateCw,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useRef, type ReactNode } from "react";

import { board } from "@/board";
import { groupsOf } from "@/board/order";
import { projectList, readProjects } from "@/board/project-list";

import { openAdd } from "./account-add";
import { AddAccountDialog } from "./account-add-dialog";
import { type Login, UNPAID } from "./account-contract";
import { overviewBook, overviewReads, readLogins } from "./account-logins";
import { MoveWorkDialog } from "./account-move-dialog";
import { retireDraft } from "./account-retire";
import { RetireDialog } from "./account-retire-dialog";
import { bridge } from "./bridge";
import { agents } from "./chat";
import { CloudProject } from "./cloudflare-accounts";
import type { MissionUses } from "./contract";
import type { FarHost, FarLead } from "./far";
import { githubNow, readGithub } from "./github";
import { GithubDialogs } from "./github-dialogs";
import { hostRead, leadOf } from "./lead-of";
import { accountRows, Reading, ReadAccounts } from "./one-read";
import { Row, RowEnd, RowText } from "./one-row";
import { Vendor } from "./one-service";
import { readStrategy, TokenStrategy } from "./one-strategy";
import { readProfiles } from "./profiles";
import { models } from "./tune";
import { Updates } from "./updates-sheet";

const icon = "size-5 shrink-0 text-muted-foreground";
export const group = "divide-y overflow-hidden rounded-xl border bg-card";
export const title = "text-xl font-semibold tracking-tight";
const quiet = "text-xs text-muted-foreground";

export const link =
  "rounded-md px-2 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground";

/** Where the Accounts list was scrolled when it was left: Back, or the back arrow, finds it there again. */
const listAt = { top: 0 };

export function Column({ children, keep = false }: { children: ReactNode; keep?: boolean }) {
  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      ref={(box) => {
        if (!box || !keep) return;

        // while it loads it is too short to reach that place: it goes on as it grows, until the human scrolls
        let short = true;
        const put = () => {
          if (!short) return;
          box.scrollTop = listAt.top;
          short = box.scrollTop < listAt.top - 1;
        };
        put();
        const grows = new ResizeObserver(put);
        for (const part of box.children) grows.observe(part);

        const gone = new AbortController();
        const heard = { passive: true, signal: gone.signal };
        for (const act of ["wheel", "touchmove", "pointerdown", "keydown"]) {
          box.addEventListener(act, () => (short = false), heard);
        }
        box.addEventListener(
          "scroll",
          () => {
            if (!short) listAt.top = box.scrollTop;
          },
          heard,
        );

        return () => {
          gone.abort();
          grows.disconnect();
        };
      }}
    >
      <div className="mx-auto w-full max-w-xl px-4 pt-3 pb-8 sm:px-6 sm:pt-6">{children}</div>
    </div>
  );
}

type Roster = {
  hosts: Readonly<Record<string, FarHost>>;
  far: readonly FarLead[];
  failed: readonly string[];
};

// The ledger survives a lost link, even after a restart with no mirrored agents yet.
const lastHost = resource({
  label: "missions.uses.lastHost",
  depends: { hostRead },
  factory:
    ({ hostRead }) =>
    (roster: Roster, project: string, slug: string, host?: string) => {
      const where = hostRead.run({ input: { host, hosts: roster.hosts } });
      if (
        host &&
        (!where.read || roster.failed.includes(where.server ?? "") || roster.failed.includes(host))
      ) {
        return host;
      }
      return roster.far.find(
        ({ agent, stale, server }) =>
          (stale || roster.failed.includes(server)) &&
          agent.labels.project === project &&
          agent.labels.mission === slug,
      )?.host;
    },
});

function Projects({ failed, logins }: { failed: readonly string[]; logins: readonly Login[] }) {
  const { all } = useData(groupsOf({}));
  const projects = useData(projectList);
  const lastPlace = useResource(lastHost);

  const leads = useResource(leadOf);
  const { serviceOf } = useResource(accountRows);
  const here = useData(agents);
  const reach = useData(bridge.live.reach);
  const rows = useData(board.live.missions.where({}));
  const hosts = useData(bridge.live.farReach);
  const doers = useData(bridge.live.farDoers.where({}));

  const farLeads = useData(bridge.live.farLeads.where({}));
  const roster = { hosts, far: [...farLeads, ...doers], failed };
  const ledger = new Map([...rows].map((one) => [one.project + "/" + one.slug, one.host]));

  const names = new Map(all.map((one) => [one.project, one.missions]));
  for (const name of projects.names) if (!names.has(name)) names.set(name, []);
  return (
    <>
      <h2 className={"mt-5 mb-3 " + title}>Projects</h2>
      {[...names].map(([project, missions]) => (
        <section className={group + " mb-3"} key={project}>
          <CloudProject project={project} />
          {missions.map((slug) => {
            const host = ledger.get(project + "/" + slug);
            const last = lastPlace(roster, project, slug, host);
            // the service its lead uses, from the agents the tab holds; none known: no icon
            const lead = leads.agentOf(
              leads.of({ project, slug, agents: here, far: farLeads, reach, host, hosts }),
            );
            const vendor = lead ? serviceOf(lead.provider, logins) : "";
            return (
              <Row
                key={slug}
                link={{ to: "/accounts/$project/$slug", params: { project, slug } }}
                // its name under its project's name, as an account's is under its service's
                mark={<span aria-hidden="true" className="w-5 shrink-0" />}
              >
                <RowText name={slug} detail={last ? "Last known" : undefined} />
                {vendor && (
                  <span className="flex shrink-0 items-center" title={vendor}>
                    <Vendor name={vendor} />
                    <span className="sr-only">{vendor}</span>
                  </span>
                )}
              </Row>
            );
          })}
        </section>
      ))}
      {projects.state === "failed" && <p className={quiet}>Couldn’t read all projects.</p>}
      {!names.size && projects.state === "done" && <p>No projects.</p>}
    </>
  );
}

// a title-line button: 44 px on a phone, 36 px on a desk; its margin keeps the line as high as the title
const action =
  "-my-2 inline-flex size-11 shrink-0 items-center justify-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 sm:-my-1 sm:size-auto sm:h-9 sm:px-2.5";

/** Reads the accounts and the projects again; it turns for as long as a server has not answered. */
function ReadAgain() {
  const strategy = useRun(readStrategy);
  const busy = useData(overviewReads) || strategy.isPending;
  const logins = useRun(readLogins);
  const github = useRun(readGithub);
  const projects = useRun(readProjects);

  return (
    <button
      type="button"
      className={action}
      aria-label="Read again"
      disabled={busy}
      onClick={() => {
        logins.run({ input: { overview: true } });
        github.run({ input: { fresh: true } });
        projects.run({ input: {} });
        strategy.run({ input: {} });
      }}
    >
      <RotateCw aria-hidden="true" className={"size-5 sm:size-4 " + (busy ? "animate-spin" : "")} />
      <span className="max-sm:sr-only">Read again</span>
    </button>
  );
}

/** Opens the add dialog of Manage accounts; it reads the sign-in places first, as that page does. */
function Add() {
  const open = useRun(openAdd);
  const profiles = useRun(readProfiles);
  return (
    <button
      type="button"
      data-add-account
      className={action}
      aria-label="Add"
      onClick={() => {
        profiles.run({ input: { automatic: true } });
        open.run({ input: { open: true } });
      }}
    >
      <Plus aria-hidden="true" className="size-5 sm:size-4" />
      <span className="max-sm:sr-only">Add</span>
    </button>
  );
}

/** The dialogs a row's menu opens; an account paused or removed there: the list is read again. */
function RowDialogs() {
  const read = useRun(readLogins);
  const done = useData(
    retireDraft,
    (draft) => draft.changes.filter((one) => one.state === "done").length,
  );
  const seen = useRef(done);
  return (
    <>
      <MoveWorkDialog />
      <RetireDialog />
      <GithubDialogs />
      <span
        hidden
        ref={(box) => {
          if (!box || seen.current === done) return;
          seen.current = done;
          if (done) read.run({ input: { overview: true } });
        }}
      />
    </>
  );
}

export function OneLive() {
  const book = useData(overviewBook);
  // GitHub's rows as they were come at once too: later they would push the projects down
  const waits = useData(githubNow, (logins) => logins === null);
  // the first look ever: this server has not answered yet, and there is no list from before
  const first = useData(
    overviewBook,
    (one) => one.kind === "loading" || (one.kind === "read" && one.reading && !one.logins.length),
  );
  const failed =
    book.kind === "read"
      ? book.servers.filter((one) => one.note).flatMap((one) => [one.server, one.name])
      : [];

  return (
    <Column keep>
      <div className="mb-4 flex items-center gap-1">
        <h1 className={title + " min-w-0 flex-1"}>Accounts</h1>
        <ReadAgain />
        <Add />
      </div>
      <AddAccountDialog />
      <RowDialogs />
      <Updates />
      {first || waits ? (
        // the rest waits too: it would jump down when the first accounts come
        <p role="status">Loading accounts…</p>
      ) : (
        <>
          {book.kind === "read" ? <ReadAccounts book={book} /> : <p>Couldn’t read accounts.</p>}
          <TokenStrategy />
          <Projects failed={failed} logins={book.kind === "read" ? book.logins : []} />
          <div className={group + " mt-5"}>
            <Row link={{ to: "/accounts/manage" }}>
              <RowText name="More" />
            </Row>
          </div>
        </>
      )}
    </Column>
  );
}

type Assignment = MissionUses["missions"][number]["agents"][number];

/**
 * A model by the name the New mission list gives it ("Opus 5.6"): the label of a model list read, else one made from a
 * Claude id ("claude-opus-5-6"), else the id as it is.
 */
const modelName = resource({
  label: "missions.uses.modelName",
  factory: () => (id: string | null, listed: string | undefined) => {
    const claude = /^claude-([a-z]+)-(\d+)-(\d+)(?:-\d{8})?$/.exec(id ?? "");
    if (listed || !claude) return listed ?? id ?? "";

    const [, family = "", major, minor] = claude;
    return family.charAt(0).toUpperCase() + family.slice(1) + " " + major + "." + minor;
  },
});

function Model({ id }: { id: string | null }) {
  const name = useResource(modelName);
  const listed = useData(models, (all) =>
    id
      ? Object.values(all)
          .flat()
          .find((one) => one.id === id)?.label
      : undefined,
  );
  const shown = name(id, listed);
  return shown ? <span className={"block " + quiet}>{shown}</span> : null;
}

function Role({ agent, label, last }: { agent: Assignment; label: string; last: boolean }) {
  const { serviceOf } = useResource(accountRows);
  const vendor = serviceOf(agent.service, []);
  const name = (
    <>
      <span className="block font-medium">
        {label} · {vendor}
      </span>
      <span className={"block " + quiet}>{agent.login ?? "Login not known"}</span>
      <Model id={agent.model} />
    </>
  );
  const room = agent.room;
  return (
    <Row mark={<Vendor name={vendor} />}>
      {last || !room ? (
        <>
          <RowText name={name} />
          <RowEnd className="text-xs">{last ? "Last known" : "Not known"}</RowEnd>
        </>
      ) : (
        <Reading
          name={name}
          room={{
            ...room,
            source: "usage",
            resetsAt: room.resetsAt ?? "",
            failed: room.failed ? { why: room.unpaid ? UNPAID : "failed", at: room.at } : undefined,
          }}
        />
      )}
    </Row>
  );
}

function Item({
  mark: Mark,
  name,
  detail,
  value,
}: {
  mark: LucideIcon;
  name: string;
  detail?: string;
  value?: string;
}) {
  return (
    <Row mark={<Mark className={icon} />}>
      <RowText name={name} detail={detail} />
      <RowEnd className="text-xs">{value}</RowEnd>
    </Row>
  );
}

/** A mission's page: its title at once, where Accounts draws its own; its rows when the read of its uses comes. */
export function OneMission({
  project,
  slug,
  usage,
}: {
  project: string;
  slug: string;
  usage: Promise<MissionUses>;
}) {
  return (
    <Column>
      <div className="mb-4 flex items-center gap-2">
        <Link to="/accounts" className={link} aria-label="Back to accounts">
          <ArrowLeft className="size-5" />
        </Link>
        <h1 className={title + " min-w-0 wrap-anywhere"}>
          {project} / {slug}
        </h1>
      </div>
      <Await promise={usage} fallback={<p role="status">Loading mission…</p>}>
        {(read) => <MissionRows project={project} slug={slug} usage={read} />}
      </Await>
    </Column>
  );
}

function MissionRows({
  project,
  slug,
  usage,
}: {
  project: string;
  slug: string;
  usage: MissionUses;
}) {
  const lastPlace = useResource(lastHost);
  const mission = useData(board.live.missions.of({ project, slug }));
  const hosts = useData(bridge.live.farReach);
  const far = [
    ...useData(bridge.live.farLeads.where({})),
    ...useData(bridge.live.farDoers.where({})),
  ];

  const last = lastPlace({ hosts, far, failed: usage.unreachable }, project, slug, mission?.host);
  const agents = usage.missions.find((one) => one.mission === slug)?.agents ?? [];
  const stale = far.filter(
    (one) =>
      one.stale &&
      one.agent.status !== "closed" &&
      one.agent.labels.project === project &&
      one.agent.labels.mission === slug &&
      !agents.some((a) => a.id === one.agent.id && a.role === one.agent.labels.role),
  );

  const previous: Assignment[] = stale.map(({ agent, host, server }) => ({
    id: agent.id,
    role: agent.labels.role === "lead" ? "lead" : "doer",
    server,
    serverName: host,
    service: agent.provider,
    login: null,
    model: agent.model,
    running: false,
    room: null,
  }));

  const roster = [...agents, ...previous];
  const machines = new Set(roster.map((one) => one.serverName));
  if (last) machines.add(last);
  const roles = (role: "lead" | "doer", label: string) => {
    const found = roster.filter((one) => one.role === role);
    if (!found.length) return <Item mark={CircleDot} name={label} value="Not known" />;
    return found.map((one, index) => (
      <Role
        key={one.server + "/" + one.id}
        agent={one}
        label={index ? label + " " + (index + 1) : label}
        last={previous.includes(one) || one.serverName === last}
      />
    ));
  };

  const services = usage.tools.filter((one) => one.account);
  const tools = usage.tools.filter((one) => !one.account);

  return (
    <>
      <div className={group}>
        {roles("lead", "Lead")}
        {roles("doer", "Doer")}
        {[...machines].map((name) => (
          <Item
            key={name}
            mark={Laptop}
            name="Machine"
            detail={name}
            value={last === name || usage.unreachable.includes(name) ? "Last known" : "Reachable"}
          />
        ))}
        {!machines.size && <Item mark={Laptop} name="Machine" value="Not known" />}
        {services.map(({ name, account }) => {
          const service = /^(gh|github)$/i.test(name)
            ? "GitHub"
            : /^(wrangler|cloudflare)$/i.test(name)
              ? "Cloudflare"
              : name;
          return (
            <Row key={name} mark={<Vendor name={service} />}>
              <RowText name={service} detail={account} />
              <RowEnd className="text-xs">Required</RowEnd>
            </Row>
          );
        })}
        {tools.length > 0 && (
          <Item
            mark={Wrench}
            name="Tools"
            detail={tools.map((tool) => tool.name).join(", ")}
            value="Required"
          />
        )}
      </div>
      {usage.error && <p className={"mt-3 " + quiet}>{usage.error}</p>}
    </>
  );
}
