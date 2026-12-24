import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useController, useData, useResource, useRun } from "@tinkered/react";
import { Ellipsis, Hand, Plus, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import { board } from "@/board";
import { Age } from "@/board/mission-row";
import { projectList, readProjects } from "@/board/project-list";
import { PlacePanes, placeRow } from "@/chats/place-panes";
import { CreateDialog } from "@/components/create-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { hostList, hostViews, readHost } from "@/paseo/hosts";
import { ServerField } from "@/paseo/server-field";

import { type TermOwner, terms } from "./contract";
import { termNames, type TermNames } from "./name";
import { Notes, TermAbout, TermName, TermRows } from "./term-label";
import { endTerm, liveTerms, newOwned, terminalServer, termsKit, type LiveTerm } from "./terms";

// The terminals, a first-level place (mission/terminal): one flat list of every live terminal of the daemon, each with
// its owner (a mission or a project) or "unmanaged", its age, a mark when a lead waits on the human in it, and whether
// it is handed to its mission. A tap opens it whole (src/paseo/terminal-screen.tsx); its menu sets its owner, hands it
// over or takes it back, and ends it. A new one asks for its owner and opens where that owner works.

/** Why an action failed, when it did. */
function Failed({
  answer,
}: {
  answer: { kind: string; error?: string; why?: string } | undefined;
}) {
  const why =
    answer?.kind === "failed" ? answer.error : answer?.kind === "refused" ? answer.why : "";
  return why ? (
    <p role="alert" className="text-xs text-destructive">
      {why}
    </p>
  ) : null;
}

/**
 * The owners to pick: the missions on the board that are not retired, then the projects. The one picked is marked on its
 * option: Preact gives a select's defaultValue only to options that are its direct children.
 */
function OwnerOptions({ picked }: { picked?: string }) {
  const missions = useData(board.live.missions.where({}));
  const named = useData(projectList, (list) => list.names.join(" "));

  const live = missions
    .filter((one) => !one.retired)
    .map((one) => `${one.project}/${one.slug}`)
    .sort();
  const projects = [
    ...new Set([...missions.map((one) => one.project), ...named.split(" ").filter(Boolean)]),
  ].sort();

  return (
    <>
      <optgroup label="Missions">
        {live.map((one) => (
          <option key={one} value={one} selected={one === picked}>
            {one}
          </option>
        ))}
      </optgroup>
      <optgroup label="Projects">
        {projects.map((one) => (
          <option key={one} value={one} selected={one === picked}>
            {one}
          </option>
        ))}
      </optgroup>
    </>
  );
}

/** A menu that opens over the list: a summary, and what it holds. */
const pop =
  "absolute top-full right-0 z-20 mt-1 flex w-72 max-w-[calc(min(var(--menu-w),100vw_-_3.5rem)_-_2rem)] flex-col gap-2 rounded-md border bg-popover p-2 text-sm shadow-md";

/** A workspace is local to the selected server, including its folder. */
function Destination({ server }: { server: string }) {
  const view = useData(hostViews, (all) => all[server]);
  const target = useController(terminalServer);
  const workspace = useData(terminalServer, (one) => one.workspace);
  if (!server) {
    return (
      <label className="flex flex-col gap-1.5">
        Mission or project
        <select name="owner" required aria-label="Owner of the new terminal">
          <OwnerOptions />
        </select>
      </label>
    );
  }
  if (!view || view.state === "loading") return <p role="status">Loading workspaces…</p>;
  if (view.state === "failed") {
    return (
      <p role="alert" className="text-destructive">
        {view.error}
      </p>
    );
  }
  if (!view.workspaces.length) return <p role="status">No workspaces on this server.</p>;

  const folder = view.workspaces.find((space) => space.id === workspace)?.dir;
  return (
    <label className="flex flex-col gap-1.5">
      Workspace
      <select
        key={server}
        name="workspace"
        required
        value={workspace}
        onChange={(event) =>
          target.set({ server, workspace: event.currentTarget.value, scratch: false })
        }
      >
        <option disabled value="">
          Choose a workspace
        </option>
        {view.workspaces.map((one) => (
          <option key={one.id} value={one.id} disabled={!one.dir}>
            {one.mission || one.name} · {one.dir}
          </option>
        ))}
      </select>
      {folder ? (
        <span className="font-mono text-xs break-all text-muted-foreground">{folder}</span>
      ) : null}
    </label>
  );
}

function NewTerm() {
  const make = useRun(newOwned);
  const read = useRun(readProjects);
  const refresh = useRun(readHost);
  const { server, workspace, scratch } = useData(terminalServer);
  const target = useController(terminalServer);
  const ready = useData(
    hostViews,
    (all) => all[server]?.state === "done" && all[server]?.workspaces.some((one) => one.dir),
  );
  const count = useData(liveTerms, (list) => list.terms.length);
  const navigate = useNavigate();
  const fallback = "Terminal " + (count + 1);

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) return;
        target.set({ server: "", workspace: "", scratch: false });
        make.reset();
        read.run({ input: {} });
      }}
    >
      <DialogTrigger
        render={
          <Button
            aria-label="New terminal"
            size="icon-sm"
            variant="ghost"
            title="New terminal"
            className="max-sm:h-11 max-sm:w-full"
          />
        }
      >
        <Plus />
        <span className="sm:hidden">New terminal</span>
      </DialogTrigger>
      <CreateDialog
        title="New terminal"
        description="Choose where the shell will run."
        form="new-terminal"
        action="Open"
        busy={make.status === "pending"}
        disabled={Boolean(!scratch && server && (!ready || !workspace))}
      >
        <form
          id="new-terminal"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            if (make.status === "pending" || form.get("host") !== server) return;
            const field = (key: string) => {
              const value = form.get(key);
              return typeof value === "string" ? value.trim() : "";
            };
            const owner = field("owner");
            const workspace = field("workspace");
            const name = field("name") || fallback;

            void make
              .runAsync({ input: { owner, name, server: server || undefined, workspace, scratch } })
              .then((done) =>
                done.kind === "made"
                  ? navigate({
                      to: "/terminals/$terminal",
                      params: { terminal: done.id },
                      search: { space: done.space, ...(done.server ? { host: done.server } : {}) },
                    })
                  : undefined,
              );
          }}
        >
          <ServerField
            onPick={(next) => {
              target.set({ server: next, workspace: "", scratch });
              if (next) refresh.run({ input: { server: next } });
            }}
          />
          <label className="flex min-h-10 items-center gap-2">
            <input
              type="checkbox"
              name="scratch"
              checked={scratch}
              onChange={(event) =>
                target.set({ server, workspace, scratch: event.currentTarget.checked })
              }
            />
            Scratch · no owner
          </label>
          {scratch ? (
            <p className="text-xs text-muted-foreground">
              Uses a separate folder on this server, shared by Scratch terminals in this tab.
            </p>
          ) : (
            <Destination server={server} />
          )}
          <label className="flex flex-col gap-1.5">
            Name (optional)
            <input
              name="name"
              autoComplete="off"
              placeholder={fallback}
              className="rounded-md border bg-background px-3"
            />
          </label>
          <Failed answer={make.data} />
        </form>
      </CreateDialog>
    </Dialog>
  );
}

/** A row's owner to set or change: the missions and the projects to pick from. */
function OwnerForm({
  id,
  name,
  kept,
  owner,
}: {
  id: string;
  name: string;
  kept: string;
  owner: string;
}) {
  const own = useRun(terms.api["terms.own"]);

  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get("owner");
          const next = typeof value === "string" ? value : "";
          // an owner set on a terminal that is there adopts it (made: false): a retire or a sweep never ends it
          // the record keeps the name given (its own, Paseo's), never the two words shown for none
          if (next !== "") own.run({ input: { id, owner: next, name: kept, made: false } });
        }}
      >
        <select
          name="owner"
          aria-label={`Owner of ${name}`}
          className="min-w-0 flex-1 rounded-sm border bg-background px-2 py-1 text-sm"
        >
          <OwnerOptions picked={owner} />
        </select>
        <Button type="submit" size="sm" variant="plain" disabled={own.status === "pending"}>
          Set owner
        </Button>
      </form>
      <Failed answer={own.data} />
    </>
  );
}

/** A hand-over of a terminal with no owner: to any mission on the board, picked. */
function HandPick({ id, name }: { id: string; name: string }) {
  const hand = useRun(terms.api["terms.hand"]);
  const missions = useData(board.live.missions.where({}));

  const live = missions
    .filter((one) => !one.retired)
    .map((one) => `${one.project}/${one.slug}`)
    .sort();

  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get("to");
          const to = typeof value === "string" ? value : "";
          if (to !== "") hand.run({ input: { id, to } });
        }}
      >
        <select
          name="to"
          aria-label={`Mission to hand ${name} to`}
          className="min-w-0 flex-1 rounded-sm border bg-background px-2 py-1 text-sm"
        >
          {live.map((one) => (
            <option key={one} value={one}>
              {one}
            </option>
          ))}
        </select>
        <Button type="submit" size="sm" variant="plain">
          Hand over
        </Button>
      </form>
      <Failed answer={hand.data} />
    </>
  );
}

/** A hand-over to its owner mission, while it is not handed there. */
function HandToOwner({ id, owner }: { id: string; owner: TermOwner | undefined }) {
  const hand = useRun(terms.api["terms.hand"]);
  const mission = owner?.owner.includes("/") ? owner.owner : "";
  if (!mission || owner?.handedTo === mission) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="plain"
        onClick={() => hand.run({ input: { id, to: mission } })}
      >
        Hand over to {mission}
      </Button>
      <Failed answer={hand.data} />
    </>
  );
}

/** The hand-over taken back, while it is handed. */
function TakeBack({ id }: { id: string }) {
  const hand = useRun(terms.api["terms.hand"]);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="plain"
        onClick={() => hand.run({ input: { id, to: "" } })}
      >
        Take back
      </Button>
      <Failed answer={hand.data} />
    </>
  );
}

/**
 * A row's hand-over (the human, 12-16: "Lead types into my terminal only after I hand it over"): to its owner mission,
 * when it has one and is not handed yet; to a mission picked, when it has no owner; back, when it is handed.
 */
function HandOver({ id, name, owner }: { id: string; name: string; owner: TermOwner | undefined }) {
  const handed = owner?.handedTo ?? "";
  if (handed) return <TakeBack id={id} />;

  return owner?.owner ? <HandToOwner id={id} owner={owner} /> : <HandPick id={id} name={name} />;
}

/** A row's end: the daemon kills it, and its owner's line says so. */
function EndOne({ term }: { term: LiveTerm }) {
  const router = useRouter();
  const end = useRun(endTerm);

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="danger"
        disabled={end.status === "pending"}
        onClick={() =>
          void end.runAsync({ input: { id: term.id, server: term.server } }).then((done) => {
            if (done.kind !== "ended") return;
            const here = router.matchRoute(
              {
                to: "/terminals/$terminal",
                params: { terminal: term.id },
                search: { space: term.workspaceId ?? "", host: term.server },
              },
              { includeSearch: false },
            );
            if (here && router.state.location.search.host === term.server) {
              return router.navigate({ to: "/terminals", replace: true });
            }
            return undefined;
          })
        }
      >
        End terminal
      </Button>
      <Failed answer={end.data} />
    </>
  );
}

/** A row's menu: its owner to set or change, its hand-over to its mission or back, its end. */
function RowMenu({ term, owner }: { term: LiveTerm; owner: TermOwner | undefined }) {
  // the name its row shows (TermName), so its labels say the same terminal
  return (
    <Notes id={term.id}>
      {(_, noted) => (
        <MenuOf
          term={term}
          owner={owner}
          named={{ id: term.id, names: [owner?.name, noted], paseo: term.name, title: term.title }}
        />
      )}
    </Notes>
  );
}

/** The menu itself, for the terminal its labels name. */
function MenuOf({
  term,
  owner,
  named,
}: {
  term: LiveTerm;
  owner: TermOwner | undefined;
  named: TermNames;
}) {
  const read = useRun(readProjects);
  const kit = useResource(termNames);
  const name = kit.of(named);

  return (
    <details
      className="relative mr-3"
      onToggle={(event) => event.currentTarget.open && read.run({ input: {} })}
    >
      <summary
        aria-label={`Menu of ${name}`}
        className="grid size-8 cursor-pointer list-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Ellipsis className="size-4" />
      </summary>
      <div className={pop}>
        <OwnerForm id={term.id} name={name} kept={kit.kept(named)} owner={owner?.owner ?? ""} />
        <HandOver id={term.id} name={name} owner={owner} />
        <EndOne term={term} />
      </div>
    </details>
  );
}

/** A tag on a row: its owner, unmanaged, or handed to a mission. */
const tag = "max-w-full break-all rounded-sm px-1.5 py-0.5 font-mono text-[10px]";

/** A row's icon and name: the icon in the ask's colour while a lead waits on the human there. */
function RowName({ term, waits }: { term: LiveTerm; waits: boolean }) {
  return (
    <>
      <SquareTerminal
        className={waits ? "size-4 shrink-0 text-signal" : "size-4 shrink-0 text-muted-foreground"}
      />
      <TermName
        id={term.id}
        name={term.name}
        title={term.title}
        className="min-w-0 flex-1 truncate text-sm"
      />
    </>
  );
}

/** A row's tags: a lead waiting there, the mission it is handed to, its owner or "unmanaged". */
function RowTags({ owner, waits }: { owner: TermOwner | undefined; waits: boolean }) {
  return (
    <>
      {waits ? (
        <span data-term-waits className={`${tag} bg-leg-ask/15 text-signal`}>
          waits on you
        </span>
      ) : null}
      {owner?.handedTo ? (
        <span
          data-term-handed
          className={`${tag} flex items-center gap-1 bg-muted text-muted-foreground`}
        >
          <Hand className="size-3" /> handed to {owner.handedTo}
        </span>
      ) : null}
      {owner?.owner ? (
        <span data-term-owner className={`${tag} bg-primary/10 text-primary`}>
          {owner.owner}
        </span>
      ) : (
        <span data-term-owner className={`${tag} border border-dashed text-muted-foreground`}>
          unmanaged
        </span>
      )}
    </>
  );
}

/** One terminal: its name (a tap opens it whole), its owner or "unmanaged", a lead waiting there, its age, its menu. */
function TermRow({ term, owner }: { term: LiveTerm; owner: TermOwner | undefined }) {
  const label = useData(
    hostList,
    (list) => list.hosts.find((one) => one.serverId === term.server)?.label,
  );
  // a lead waits here: one of this daemon's, or a far lead or doer on a linked host (src/paseo/far.ts)
  const here = useData(agents, (list) => list.some((one) => one.terminal?.id === term.id));
  const far = [
    ...useData(bridge.live.farLeads.where({})),
    ...useData(bridge.live.farDoers.where({})),
  ].some((one) => one.agent.terminal?.id === term.id);
  const waits = [here, far].includes(true);

  return (
    <li data-terminal={term.id} className={placeRow}>
      <Link
        to="/terminals/$terminal"
        params={{ terminal: term.id }}
        search={{ space: term.workspaceId ?? "", ...(term.server ? { host: term.server } : {}) }}
        activeOptions={{ exact: true, includeSearch: true }}
        className="flex min-w-0 flex-1 flex-col gap-1 py-2.5 pr-2 pl-4"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <RowName term={term} waits={waits} />
          {term.server ? (
            <span className="max-w-24 truncate text-xs text-muted-foreground" title={term.server}>
              {label || term.server}
            </span>
          ) : null}
          <Age at={term.createdAt || owner?.t || ""} />
        </span>
        {/* the quiet line: whose it is and a lead's wait (tags), then what runs there */}
        <span className="flex min-h-5 min-w-0 flex-wrap items-center gap-1">
          <RowTags owner={owner} waits={waits} />
          {/* the command takes the room left; with too little it goes to its own line */}
          <span className="flex min-w-32 flex-1">
            <TermAbout id={term.id} name={term.name} title={term.title} bare />
          </span>
        </span>
      </Link>
      <RowMenu term={term} owner={owner} />
    </li>
  );
}

/** The terminals' place: every live terminal of the daemon, live as they come and go. */
function TermList() {
  const list = useData(liveTerms);
  const owners = useData(terms.live.termOwners.where({}));
  const kit = useResource(termsKit);

  const byId = new Map(owners.map((one) => [one.id, one]));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-6" ref={kit.live}>
      {!list.read && !list.error ? (
        <p role="status" className="px-4 py-5 text-sm text-muted-foreground sm:px-6">
          Loading terminals…
        </p>
      ) : null}
      {list.error ? (
        <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
          <AlertDescription>{list.error}</AlertDescription>
        </Alert>
      ) : null}
      {list.read && !list.error && list.terms.length === 0 ? (
        <p className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4">No terminals.</p>
      ) : null}
      <TermRows list={list.terms} aria-label="Terminals">
        {list.terms.map((one) => (
          <TermRow key={(one.server ?? "") + "/" + one.id} term={one} owner={byId.get(one.id)} />
        ))}
      </TermRows>
    </div>
  );
}

export function TermsScreen({ children }: { children?: ReactNode }) {
  return (
    <PlacePanes title="Terminals" list={<TermList />} action={<NewTerm />}>
      {children}
    </PlacePanes>
  );
}
