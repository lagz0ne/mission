import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { ChevronRight } from "lucide-react";

import { TopBar } from "@/shell/top-bar";

import { bridge } from "./bridge";
import { ChatBody } from "./chat-screen";
import { offDay } from "./far";
import { hostList, hostViews, watchHost } from "./hosts";
import { Heading } from "./screens";

// A chat with an agent on another host: the same lines and composer as a chat here, read, followed and sent through
// Mission's daemon, routed to the host (bridge.server.ts, `via`). The route says which host (src/paseo/homes.ts).

/** The host's agents, live while the chat shows: its permits and its state. */
function HostWatch({ server }: { server: string }) {
  void useData(watchHost({ server }));
  return <></>;
}

/**
 * One host agent's chat: the host, the agent's name, then its lines and the composer. A host that was switched off is
 * not watched; the chat's place says so (ChatBody).
 */
export function HostChat({ server, agent }: { server: string; agent: string }) {
  const day = useResource(offDay);
  const off = useData(bridge.live.farReach, (hosts) => day(hosts, server));
  const host = useData(hostList).hosts.find((one) => one.serverId === server);
  const title = useData(hostViews)[server]?.agents.find((one) => one.id === agent)?.title;
  return (
    <>
      {off ? null : <HostWatch server={server} />}
      <TopBar>
        <Heading>
          <Link
            to="/hosts/$server"
            params={{ server }}
            className="font-normal text-muted-foreground hover:text-foreground"
          >
            {host ? (host.label ?? host.targetDescription) : server}
          </Link>
          <ChevronRight className="size-3.5 text-muted-foreground" />
          <span className="truncate">{title || "Agent"}</span>
        </Heading>
      </TopBar>
      <ChatBody agent={agent} server={server} />
    </>
  );
}
