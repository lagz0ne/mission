import { useData, useResource, useRun } from "@tinkered/react";
import { Bot, FolderGit2, Laptop, MessagesSquare, Terminal } from "lucide-react";

import { SettingsCard, SettingsSection } from "@/components/settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loading } from "@/shell/loading";

import { bridge } from "./bridge";
import type { Agent, Workspace } from "./contract";
import { offSaid } from "./far";
import { hostList, hostViews, watchHost, readHost, type Host, type HostView } from "./hosts";
import { HostEntry, hostNames, LocalStatus } from "./hosts-screen";
import { Column, group, PageTitle, Row, RowText } from "./one-row";
import { SwitchedOff } from "./switched-off";

const icon = "size-5 shrink-0 text-muted-foreground";

/** A disabled or unanswered server still has a local registration. Only a live server gets a watch. */
export function HostScreen({ server, registration }: { server: string; registration?: string }) {
  const list = useData(hostList);
  const { nameOf } = useResource(hostNames);
  const local = !registration && server === list.selfId;
  const host = list.hosts.find((one) =>
    registration ? one.registrationId === registration : one.serverId === server,
  );
  const id = host?.serverId ?? (registration ? "" : server);

  return (
    <Column>
      <PageTitle name={local ? list.self : host ? nameOf(host) : "Server"} back="/settings" />
      <div data-host-page={id}>{local ? <LocalLinks /> : <LinkedHost host={host} id={id} />}</div>
    </Column>
  );
}

function LocalLinks() {
  return (
    <SettingsCard>
      <Row mark={<Laptop className={icon} />}>
        <RowText name={<LocalStatus />} />
      </Row>
      <Row link={{ to: "/workspaces" }} mark={<FolderGit2 className={icon} />}>
        <RowText name="Workspaces" />
      </Row>
      <Row link={{ to: "/chats" }} mark={<MessagesSquare className={icon} />}>
        <RowText name="Chats" />
      </Row>
      <Row link={{ to: "/terminals" }} mark={<Terminal className={icon} />}>
        <RowText name="Terminals" />
      </Row>
    </SettingsCard>
  );
}

function LinkedHost({ host, id }: { host: Host | undefined; id: string }) {
  const { keyOf } = useResource(hostNames);
  const says = useResource(offSaid);
  const off = useData(bridge.live.farReach, (hosts) => says(hosts, id));

  return (
    <>
      {host ? <HostEntry key={keyOf(host)} host={host} off={off} page /> : null}
      {off ? <SwitchedOff host={id} className="mt-3" /> : <HostContents host={host} id={id} />}
    </>
  );
}

function HostContents({ host, id }: { host: Host | undefined; id: string }) {
  const list = useData(hostList);
  const { problem } = useResource(hostNames);
  if (!host) {
    if (["loading", "idle"].includes(list.state)) return <Loading label="Loading server…" />;
    if (!id) {
      return <p role="status">{problem(list.error) || "This server is no longer linked."}</p>;
    }
  } else if (!host.enabled || host.status !== "online") return null;

  return id ? <HostLive key={id} server={id} /> : null;
}

function HostLive({ server }: { server: string }) {
  void useData(watchHost({ server }));
  const read = useRun(readHost);
  const view = useData(hostViews)[server];
  return (
    <div
      ref={(box) => {
        if (box && read.isIdle) read.run({ input: { server } });
      }}
    >
      {view ? <Said state={view.state} out={view.out} error={view.error} /> : null}
      {view?.read ? (
        <>
          <SpaceRows server={server} spaces={view.workspaces} />
          <AgentRows server={server} agents={view.agents} />
        </>
      ) : !view || view.state === "loading" ? (
        <Loading label="Loading server…" />
      ) : null}
    </div>
  );
}

function Said({ state, out, error }: { state: HostView["state"]; out: boolean; error: string }) {
  const { problem } = useResource(hostNames);
  if (state !== "failed" && !out) return null;
  return (
    <Alert className="mt-4" role="alert">
      <AlertDescription>
        {state === "failed"
          ? problem(error)
          : "The server is out of reach. This is what it said last."}
      </AlertDescription>
    </Alert>
  );
}

function SpaceRows({ server, spaces }: { server: string; spaces: readonly Workspace[] }) {
  return (
    <div data-host-workspaces>
      <SettingsSection title={`Workspaces · ${spaces.length}`}>
        {spaces.length ? null : (
          <p className="text-sm text-muted-foreground">No workspaces on this server.</p>
        )}
        <ul className={group + " empty:hidden"}>
          {spaces.map((one) => (
            <li key={one.id}>
              <Row
                link={{
                  to: "/workspaces/$space/files",
                  params: { space: one.id },
                  search: { path: "", host: server },
                }}
                label={`Files of ${one.name}`}
                mark={<FolderGit2 className={icon} />}
              >
                <RowText name={one.name} detail={one.branch ?? one.dir} />
              </Row>
            </li>
          ))}
        </ul>
      </SettingsSection>
    </div>
  );
}

function AgentRows({ server, agents }: { server: string; agents: readonly Agent[] }) {
  return (
    <div data-host-agents>
      <SettingsSection title={`Agents · ${agents.length}`}>
        {agents.length ? null : (
          <p className="text-sm text-muted-foreground">No agents on this server.</p>
        )}
        <ul className={group + " empty:hidden"}>
          {agents.map((one) => (
            <li key={one.id}>
              <Row
                link={{ to: "/hosts/$server/a/$agent", params: { server, agent: one.id } }}
                mark={<Bot className={icon} />}
              >
                <RowText
                  name={one.title || one.id}
                  detail={
                    one.asks?.length ? (
                      <span data-waits className="text-signal-text">
                        waits on you
                      </span>
                    ) : (
                      one.status
                    )
                  }
                />
              </Row>
            </li>
          ))}
        </ul>
      </SettingsSection>
    </div>
  );
}
