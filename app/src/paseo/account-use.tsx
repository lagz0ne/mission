import { Link } from "@tanstack/react-router";

import type { Agent } from "./contract";

/** Only top-level chats appear in the Chats menu. Each lead opens its mission. */
export function AccountUse({
  rows,
  provider,
  server,
}: {
  rows: readonly Agent[];
  provider: string;
  server?: string;
}) {
  const matches = rows.filter(
    (row) => row.provider === provider && row.labels["paseo.parent-agent-id"] === undefined,
  );
  if (!matches.length) return null;

  const missions = matches.filter((row) => row.labels.role === "lead").length;
  const chats = matches.length - missions;
  const style = "flex min-h-9 items-center justify-between gap-2 rounded px-2 hover:bg-muted";

  return (
    <details
      data-account-use={server ? server + "/" + provider : provider}
      className="px-3 pb-2 text-xs"
    >
      <summary className="cursor-pointer py-1 font-medium">
        {[
          missions && missions + " mission" + (missions === 1 ? "" : "s"),
          chats && chats + " chat" + (chats === 1 ? "" : "s"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </summary>
      <div className="max-h-64 overflow-y-auto">
        {matches.map((row) => {
          const { project, mission, role } = row.labels;
          const model = (
            <span className="max-w-1/2 truncate text-muted-foreground">{row.model}</span>
          );
          if (role === "lead" && project && mission) {
            return (
              <Link
                key={row.id}
                className={style}
                to="/m/$project/$slug"
                params={{ project, slug: mission }}
              >
                <span className="truncate">
                  {project}/{mission}
                </span>
                {model}
              </Link>
            );
          }

          const name = <span className="truncate">{row.title || row.id}</span>;
          return server ? (
            <Link
              key={row.id}
              className={style}
              to="/hosts/$server/a/$agent"
              params={{ server, agent: row.id }}
            >
              {name}
              {model}
            </Link>
          ) : (
            <Link key={row.id} className={style} to="/chats/$agent" params={{ agent: row.id }}>
              {name}
              {model}
            </Link>
          );
        })}
      </div>
    </details>
  );
}
