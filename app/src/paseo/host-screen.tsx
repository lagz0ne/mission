import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { Bot, FolderGit2, FolderOpen } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { TopBar } from "@/shell/top-bar";

import { bridge } from "./bridge";
import type { Agent, Workspace } from "./contract";
import { offDay } from "./far";
import { hostList, hostViews, watchHost, type HostView } from "./hosts";
import { Heading } from "./screens";
import { SwitchedOff } from "./switched-off";

// One host added to the daemon, whole: its workspaces and agents, read through Mission's daemon (routed, as Paseo's
// app reaches a host), never by a client of its own (docs/research/embed.md, Daemon to daemon). The route reads it.

/** A host's page: its name, then what it has; one that was switched off says so, and nothing asks it. */
export function HostScreen({ server }: { server: string }) {
  const day = useResource(offDay);
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, server));
  return off ? (
    <>
      <HostBar server={server} loading={false} />
      <div className="min-h-0 flex-1" data-host-page={server}>
        <SwitchedOff host={server} className="px-6 pt-5 max-sm:px-4" />
      </div>
    </>
  ) : (
    <HostLive server={server} />
  );
}

/** The page's line: the way back to the hosts, and this one's name. */
function HostBar({ server, loading }: { server: string; loading: boolean }) {
  const host = useData(hostList).hosts.find((one) => one.serverId === server);
  return (
    <TopBar>
      <Heading>
        <Link to="/settings" className="text-muted-foreground hover:text-foreground">
          Hosts
        </Link>
        <span className="text-muted-foreground">/</span>
        {host ? (host.label ?? host.targetDescription) : server}
        {loading ? <Spinner className="size-3" /> : null}
      </Heading>
    </TopBar>
  );
}

/** A host that is on: what it has, live. */
function HostLive({ server }: { server: string }) {
  // its agents, live while the page shows
  void useData(watchHost({ server }));
  // not read yet: the route's read is on its way
  const view = useData(hostViews)[server] ?? {
    state: "loading",
    read: false,
    out: false,
    workspaces: [],
    agents: [],
    error: "",
  };
  return (
    <>
      <HostBar server={server} loading={view.state === "loading"} />
      <div className="min-h-0 flex-1 overflow-auto pb-6" data-host-page={server}>
        <Said state={view.state} out={view.out} error={view.error} />
        {/* the lists once a read has landed, both at once: nothing counts 0 before, nothing moves after */}
        {view.read ? (
          <>
            <SpaceRows server={server} spaces={view.workspaces} />
            <AgentRows server={server} agents={view.agents} />
          </>
        ) : view.state === "loading" ? (
          <Spinner className="mx-6 mt-4 size-4 max-sm:mx-4" />
        ) : null}
      </div>
    </>
  );
}

/** Why the page may not be whole: its read failed, or the host went out of reach (what it said last stays). */
function Said({ state, out, error }: { state: HostView["state"]; out: boolean; error: string }) {
  if (state !== "failed" && !out) return null;

  return (
    <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
      <AlertDescription>
        {state === "failed" ? error : "The host is out of reach. This is what it said last."}
      </AlertDescription>
    </Alert>
  );
}

/** A list with nothing in it, said in words. */
function None({ children }: { children: string }) {
  return (
    <p className="border-y bg-card px-6 py-2.5 text-sm text-muted-foreground max-sm:px-4">
      {children}
    </p>
  );
}

/** A list's head: what it holds, and how many. */
function Head({ title, count }: { title: string; count: number }) {
  return (
    <h2 className="px-6 pt-6 pb-2 font-mono text-xs text-muted-foreground uppercase max-sm:px-4">
      {title} · {count}
    </h2>
  );
}

/** The host's workspaces: each one's name, its folder and its branch; its files a tap away. */
function SpaceRows({ server, spaces }: { server: string; spaces: readonly Workspace[] }) {
  return (
    <section data-host-workspaces>
      <Head title="Workspaces" count={spaces.length} />
      {spaces.length ? null : <None>No workspaces on this host.</None>}
      <ul className="divide-y border-y bg-card empty:hidden">
        {spaces.map((one) => (
          <li key={one.id} className="flex items-center gap-3 px-6 py-2.5 max-sm:px-4">
            <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm">{one.name}</span>
            <span className="max-w-1/2 truncate font-mono text-xs text-muted-foreground">
              {one.branch ?? one.dir}
            </span>
            <Link
              to="/workspaces/$space/files"
              params={{ space: one.id }}
              search={{ path: "", host: server }}
              aria-label={`Files of ${one.name}`}
              className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <FolderOpen className="size-4" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The host's agents: each one's name and what it does now; a row opens its chat. */
function AgentRows({ server, agents }: { server: string; agents: readonly Agent[] }) {
  return (
    <section data-host-agents>
      <Head title="Agents" count={agents.length} />
      {agents.length ? null : <None>No agents on this host.</None>}
      <ul className="divide-y border-y bg-card empty:hidden">
        {agents.map((one) => (
          <li key={one.id}>
            <Link
              to="/hosts/$server/a/$agent"
              params={{ server, agent: one.id }}
              className="flex items-center gap-3 px-6 py-2.5 hover:bg-muted max-sm:px-4"
            >
              <Bot className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm">{one.title || one.id}</span>
              {one.asks?.length ? (
                <span data-waits className="font-mono text-xs text-signal-text">
                  waits on you
                </span>
              ) : (
                <span className="font-mono text-xs text-muted-foreground">{one.status}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
