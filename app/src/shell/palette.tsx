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
  CommandShortcut,
} from "@/components/ui/command";
import { PluginCommands } from "@/paseo/commands";

import { KeyCaps } from "./keys";
import { onePlace } from "./one-place";
import { palette, setKeySheet, setPalette, toggleTheme } from "./state";

const places = [
  { to: "/", label: "Missions" },
  { to: "/asks", label: "Asks" },
  { to: "/agents", label: "Agents" },
  { to: "/workspaces", label: "Workspaces" },
  { to: "/accounts", label: "Accounts" },
  ...(onePlace ? [] : ([{ to: "/harnesses", label: "Harnesses" }] as const)),
  { to: "/settings", label: "Settings" },
] as const;

/** ⌘K: go to a place, or run an action. Each running plugin adds a group of its own. */
export function Palette() {
  const open = useData(palette);
  const set = useRun(setPalette);
  const theme = useRun(toggleTheme);
  const help = useRun(setKeySheet);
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
                {place.to === "/settings" ? (
                  <CommandShortcut>
                    <KeyCaps name="settings" />
                  </CommandShortcut>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandGroup heading="Actions">
            <CommandItem onSelect={() => theme.run()}>Light or dark</CommandItem>
            <CommandItem
              onSelect={() => {
                set.run({ input: false });
                help.run({ input: true });
              }}
            >
              Every key
              <CommandShortcut>
                <KeyCaps name="help" />
              </CommandShortcut>
            </CommandItem>
          </CommandGroup>
          <PluginCommands close={() => set.run({ input: false })} />
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
