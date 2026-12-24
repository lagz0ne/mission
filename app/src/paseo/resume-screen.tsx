import { Link } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";
import { ChevronRight, Import } from "lucide-react";
import { useRef } from "react";

import { ShutDetails } from "@/components/shut-outside";
import { Button } from "@/components/ui/button";
import { TopBar } from "@/shell/top-bar";

import { Failed } from "./agent-menu";
import { bridge } from "./bridge";
import {
  againArchived,
  findSessions,
  importSession,
  loadArchived,
  resume,
  sessions,
  shelf,
  type Archived,
  type Session,
  type Sessions,
  type Shelf,
} from "./resume";
import { Heading } from "./screens";

// The archived agents, each one to resume; and a provider's session to import, from the agents' bar.

const quiet = "px-6 py-3 text-sm text-muted-foreground max-sm:px-4";

/** The archived agents, newest archive first, with a search by title; the route reads them on each visit. */
export function ArchivedScreen() {
  const shown = useData(shelf);
  const load = useRun(loadArchived);
  const again = useRun(againArchived);

  const paseoOut = useData(bridge.live.reach, (reach) => reach === "out");
  const linkDown = useData(bridge.live.faults, (faults) => faults.reach?.fault === "link");
  const away = paseoOut || linkDown;
  const wasAway = useRef(false);
  return (
    <>
      <TopBar>
        <Heading>
          <Link to="/agents" className="font-normal text-muted-foreground hover:text-foreground">
            Agents
          </Link>
          <ChevronRight className="size-3.5 text-muted-foreground" />
          <span className="truncate">Archived</span>
        </Heading>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto">
        <form
          role="search"
          className="px-6 pt-3 max-sm:px-4"
          onSubmit={(event) => {
            event.preventDefault();
            const search = String(new FormData(event.currentTarget).get("search") ?? "").trim();
            load.run({ input: { search } });
          }}
        >
          <input
            name="search"
            type="search"
            aria-label="Search archived agents"
            placeholder="Search archived agents"
            className="w-full rounded-sm border bg-transparent px-2 py-1 text-sm"
          />
        </form>
        <span
          hidden
          ref={(node) => {
            if (!node) return;
            if (wasAway.current && !away) again.run({ input: {} });
            wasAway.current = away;
          }}
        />
        <Shelved shelf={shown} away={away} />
      </div>
    </>
  );
}

/** The list as last read: a row for each archived agent, or why there is none. */
function Shelved({ shelf, away }: { shelf: Shelf; away: boolean }) {
  if (away && !shelf.entries.length) {
    return (
      <p role="status" className={quiet}>
        Paseo is out of reach. The list loads when it is back.
      </p>
    );
  }

  if (shelf.state === "failed") {
    return (
      <p role="alert" className="px-6 py-3 text-sm text-destructive max-sm:px-4">
        Could not read the archived agents: {shelf.error}
      </p>
    );
  }

  if (!shelf.entries.length) {
    return <p className={quiet}>{shelf.state === "done" ? "No archived agents" : "Reading…"}</p>;
  }

  return (
    <>
      <ul className="mt-2 divide-y" aria-busy={shelf.state === "loading"}>
        {shelf.entries.map((one) => (
          <ArchivedRow key={one.id} one={one} />
        ))}
      </ul>
      {shelf.more ? <p className={quiet}>Search to find older ones.</p> : null}
    </>
  );
}

/** One archived agent: its name, project and archive day, and Resume. */
function ArchivedRow({ one }: { one: Archived }) {
  const back = useRun(resume);
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 px-6 py-1 max-sm:px-4">
      <span className="min-w-0 flex-1 truncate text-sm">{one.title || "Untitled"}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{one.project}</span>
      <time
        dateTime={one.archivedAt}
        className="shrink-0 text-xs text-muted-foreground tabular-nums"
      >
        {one.archivedAt.slice(5, 10)}
      </time>
      <Button
        size="sm"
        variant="plain"
        disabled={back.status === "pending"}
        onClick={() => back.run({ input: { agent: one.id } })}
      >
        Resume
      </Button>
      <div className="basis-full empty:hidden">
        <Failed answer={back.data} />
      </div>
    </li>
  );
}

/**
 * Import session, over the agents' list: the providers' sessions Paseo never ran, in a folder or in every folder,
 * newest first; one opens as an agent. The folders come from the new agent's list beside it (`paseo-folders`).
 */
export function ImportSession() {
  const found = useData(sessions);
  const look = useRun(findSessions);
  return (
    <ShutDetails className="relative">
      <summary
        aria-label="Import session"
        className="grid size-8 cursor-pointer list-none place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Import className="size-4" />
      </summary>
      <div className="absolute top-full right-0 z-20 mt-1 flex w-80 flex-col gap-2 rounded-md border bg-popover p-3 text-sm shadow-md">
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const [cwd = "", query = ""] = ["cwd", "query"].map((name) =>
              String(form.get(name) ?? "").trim(),
            );
            look.run({ input: { cwd, query } });
          }}
        >
          <input
            name="cwd"
            aria-label="Folder"
            placeholder="Folder (none: every folder, slower)"
            list="paseo-folders"
            className="rounded-sm border bg-transparent px-2 py-1 font-mono text-xs"
          />
          <input
            name="query"
            type="search"
            aria-label="Search sessions"
            placeholder="Search sessions"
            className="rounded-sm border bg-transparent px-2 py-1"
          />
          <Button type="submit" size="sm" variant="primary" disabled={found.state === "loading"}>
            Find sessions
          </Button>
        </form>
        <Found sessions={found} />
      </div>
    </ShutDetails>
  );
}

/** The sessions as last read, or why there are none. */
function Found({ sessions }: { sessions: Sessions }) {
  if (sessions.state === "idle") return null;

  if (sessions.state === "loading") {
    return <p className="text-xs text-muted-foreground">Reading sessions…</p>;
  }

  if (sessions.state === "failed") {
    return (
      <p role="alert" className="text-xs text-destructive">
        {sessions.error}
      </p>
    );
  }

  return (
    <>
      {sessions.entries.length ? (
        <ul className="-mx-1 max-h-72 divide-y overflow-auto">
          {sessions.entries.map((one) => (
            <SessionRow key={`${one.provider}/${one.handle}`} one={one} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No sessions to import</p>
      )}
      {sessions.skipped.map((why) => (
        <p key={why} className="text-xs text-muted-foreground">
          Not read: {why}
        </p>
      ))}
    </>
  );
}

/** One session: its title or first prompt, its provider, last activity and folder; a tap imports it. */
function SessionRow({ one }: { one: Session }) {
  const brought = useRun(importSession);
  return (
    <li>
      <button
        type="button"
        disabled={brought.status === "pending"}
        onClick={() =>
          brought.run({ input: { provider: one.provider, handle: one.handle, cwd: one.cwd } })
        }
        className="flex w-full flex-col items-start gap-0.5 rounded-sm px-1 py-1.5 text-left hover:bg-muted disabled:opacity-50"
      >
        <span className="w-full truncate">{one.title || "Untitled"}</span>
        <span className="w-full truncate text-xs text-muted-foreground">
          {one.provider} · {one.at.slice(5, 16).replace("T", " ")} · {one.cwd}
        </span>
      </button>
      <Failed answer={brought.data} />
    </li>
  );
}
