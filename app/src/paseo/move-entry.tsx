import { ContextMenu } from "@base-ui/react/context-menu";
import { useRun } from "@tinkered/react";
import { ArrowRightLeft } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { onePlace } from "@/shell/one-place";

import type { Login } from "./account-contract";
import { bridge } from "./bridge";
import { moveTitle, show } from "./move-panel";

// Only a held row asks. An old command, a failed read and no applicable lead all leave the menu alone.
export function MoveEntry({
  project,
  slug,
  login,
  foot,
}: {
  foot?: boolean;
  project?: string;
  slug?: string;
  login?: Login;
}) {
  const list = useRun(bridge.api["move.read"]);
  const set = useRun(show);
  const offered = () => onePlace && (!login || ["low", "out"].includes(login.status));
  if (!offered()) return null;

  if (list.isIdle) {
    return (
      <span
        hidden
        ref={(node) => {
          if (node) list.run({ input: { kind: "list" } });
        }}
      />
    );
  }
  if (list.data?.kind !== "list") return null;

  const rows = list.data.rows.filter((row) => {
    if (login) {
      return login.places.some(
        (place) =>
          place.server === row.server &&
          place.provider === row.current.profile &&
          place.moveMark === row.current.mark,
      );
    }
    return slug ? row.mission === project + "/" + slug : row.mission.startsWith(project + "/");
  });
  if (!rows.length) return null;
  const Item = foot ? DropdownMenuItem : ContextMenu.Item;
  const count = () => (rows.length === 1 ? "1 mission" : rows.length + " missions");
  return (
    <Item
      className="flex h-10 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent"
      onClick={() => set.run({ input: { rows, project, slug } })}
    >
      <ArrowRightLeft className="size-4 text-muted-foreground" />
      {login ? moveTitle + " · " + count() : moveTitle}
    </Item>
  );
}
