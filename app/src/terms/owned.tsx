import { Link } from "@tanstack/react-router";
import { useData, useResource } from "@tinkered/react";
import { SquareTerminal } from "lucide-react";

import { agents } from "@/paseo/chat";

import { terms } from "./contract";
import { TermName } from "./term-label";
import { liveTerms, termsKit } from "./terms";

/**
 * A mission's own terminals, at its lead's asks (mission/terminal, tie): each one live, a tap opens it whole; one its
 * lead waits on the human in is marked. None: nothing.
 */
export function OwnedTerms({ project, slug }: { project: string; slug: string }) {
  const kit = useResource(termsKit);
  const owners = useData(terms.live.termOwners.where({}));
  const live = useData(liveTerms, (list) => list.terms);
  const waiting = useData(agents, (list) => list.map((one) => one.terminal?.id ?? "").join(" "));

  const key = `${project}/${slug}`;
  const mine = live.filter((one) =>
    owners.some((each) => each.id === one.id && each.owner === key),
  );

  return (
    <div
      ref={kit.once}
      data-owned-terms={key}
      className={mine.length ? "flex shrink-0 flex-wrap gap-1.5 border-t px-4 py-1.5" : "hidden"}
    >
      {mine.map((one) => (
        <Link
          key={one.id}
          to="/terminals/$terminal"
          params={{ terminal: one.id }}
          search={{ space: one.workspaceId ?? "", ...(one.server ? { host: one.server } : {}) }}
          data-owned-term={one.id}
          className="flex items-center gap-1.5 rounded-sm border bg-card px-2 py-0.5 text-xs hover:bg-muted"
        >
          <SquareTerminal
            className={
              waiting.split(" ").includes(one.id)
                ? "size-3.5 text-signal"
                : "size-3.5 text-muted-foreground"
            }
          />
          <TermName id={one.id} name={one.name} title={one.title} />
        </Link>
      ))}
    </div>
  );
}
