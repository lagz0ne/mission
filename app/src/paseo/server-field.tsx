import { useData } from "@tinkered/react";

import { hostList } from "./hosts";

/** The empty option always names home. Unavailable links stay visible with their status. */
export function ServerField({ onPick }: { onPick?: (server: string) => void }) {
  const servers = useData(hostList);
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      Paseo server
      <select name="host" defaultValue="" onChange={(event) => onPick?.(event.currentTarget.value)}>
        <option value="">
          Home
          {servers.self && servers.self.trim().toLowerCase() !== "home" ? " · " + servers.self : ""}
        </option>
        {servers.hosts.map((one) => (
          <option
            key={one.registrationId ?? one.serverId}
            value={one.serverId ?? ""}
            disabled={!one.serverId || one.status !== "online" || one.enabled === false}
          >
            {one.label || one.targetDescription || one.serverId}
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
