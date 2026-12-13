import { useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { PluginCommands } from "@/paseo/commands";

import { palette, setPalette, toggleTheme } from "./state";

const places = [
  { to: "/", label: "Home" },
  { to: "/missions", label: "Missions" },
  { to: "/asks", label: "Asks" },
  { to: "/agents", label: "Agents" },
  { to: "/workspaces", label: "Workspaces" },
  { to: "/settings", label: "Settings" },
] as const;

/** ⌘K: go to a place, or run an action. Each running plugin adds a group of its own. */
export function Palette() {
  const open = useData(palette);
  const set = useRun(setPalette);
  const theme = useRun(toggleTheme);
  const navigate = useNavigate();
  return (
    <CommandDialog
      open={open}
      onOpenChange={(next) => set.run({ input: next })}
      className="top-24 sm:max-w-[560px] max-sm:top-0 max-sm:max-w-full max-sm:rounded-none!"
    >
      <Command>
        <CommandInput placeholder="Go to, or do" />
        <CommandList>
          <CommandEmpty>No match.</CommandEmpty>
          <CommandGroup heading="Go to">
            {places.map((place) => (
              <CommandItem
                key={place.to}
                onSelect={() => {
                  set.run({ input: false });
                  void navigate({ to: place.to });
                }}
              >
                {place.label}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => theme.run()}>Light or dark</CommandItem>
          </CommandGroup>
          <PluginCommands close={() => set.run({ input: false })} />
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
