import { useParams } from "@tanstack/react-router";

import { ChatScreen } from "@/paseo/chat-screen";
import { HostChat } from "@/paseo/host-chat";

// The app's two pages of one agent's chat (src/routes.tsx), for the screens of these tests.

/** An agent here. */
export function AgentPage() {
  const { agent = "" } = useParams({ strict: false });
  return <ChatScreen agent={agent} />;
}

/** An agent on a linked host. */
export function HostPage() {
  const { server = "", agent = "" } = useParams({ strict: false });
  return <HostChat server={server} agent={agent} />;
}
