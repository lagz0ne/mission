import { Link } from "@tanstack/react-router";

import type { Agent } from "./contract";

/** Only top-level chats appear in the Chats menu. Each lead opens its mission. */
export function AccountUse({
  rows,
  id,
  server,
}: {
  rows: readonly Agent[];
  id: string;
  server?: string;
}) {
  if (!rows.length) return null;
  const style =
    "flex min-h-10 min-w-0 items-center justify-between gap-2 rounded px-2 py-1 hover:bg-muted max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:gap-0.5";

  return (
    <div
      data-account-use={server ? server + "/" + id : id}
      className="max-h-64 overflow-y-auto px-1 text-xs"
    >
      {rows.map((row) => {
        const { project, mission, role } = row.labels;
        const model = row.model ? (
          <span className="text-muted-foreground sm:max-w-1/2">{row.model}</span>
        ) : null;
        if (role === "lead" && project && mission) {
          return (
            <Link
              key={row.id}
              className={style}
              to="/m/$project/$slug"
              params={{ project, slug: mission }}
            >
              <span>
                {project}/{mission}
              </span>
              {model}
            </Link>
          );
        }

        const name = <span>{row.title || row.id}</span>;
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
  );
}
