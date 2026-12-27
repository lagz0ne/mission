import { useData, useResource } from "@tinkered/react";

import { bridge } from "./bridge";
import { offDay } from "./far";
import { hostList } from "./hosts";
import { serverNames } from "./server-names";

/**
 * The empty option always names home. Unavailable links stay visible with their status; one that was switched off for
 * good is no choice.
 */
export function ServerField({
  initial,
  onPick,
  automatic,
}: {
  automatic?: string;
  initial?: string;
  onPick?: (server: string) => void;
}) {
  const servers = useData(hostList);
  const names = useResource(serverNames);

  const day = useResource(offDay);
  const known = useData(bridge.live.farReach);
  const hosts = servers.hosts.filter((one) => !day(known, one.serverId));

  const missing =
    initial && initial !== automatic && !hosts.some((one) => one.serverId === initial);
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      Paseo server
      <select name="host" value={initial} onChange={(event) => onPick?.(event.currentTarget.value)}>
        <option value="">
          Home
          {servers.self && servers.self.trim().toLowerCase() !== "home" ? " · " + servers.self : ""}
        </option>
        {automatic ? <option value={automatic}>Least busy server</option> : null}
        {missing ? (
          <option value={initial} disabled>
            Unavailable
          </option>
        ) : null}
        {hosts.map((one) => (
          <option
            key={one.registrationId ?? one.serverId}
            value={one.serverId ?? ""}
            disabled={!one.serverId || one.status !== "online" || one.enabled === false}
          >
            {[one.label || "Linked server", names.linked(servers.self, hosts, one.label ?? "")]
              .filter(Boolean)
              .join(" · ")}
            {one.status !== "online" ? " · " + one.status : ""}
          </option>
        ))}
      </select>
      {servers.state === "failed" ? (
        <span role="alert" className="text-xs text-destructive">
          Could not load linked servers. {servers.error}
        </span>
      ) : null}
    </label>
  );
}
