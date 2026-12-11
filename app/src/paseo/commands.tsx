import { useData } from "@tinkered/react";

import { CommandGroup, CommandItem } from "@/components/ui/command";

import { installed, running, type Of, type Running } from "./state";

// The palette's plugin groups: they load with the palette.

/** The plugin's own name for a thing: a text, or a message in its translations. */
function Title({ one, title }: { one: Running; title: Of<"command">["title"] }) {
  return <>{one.installation.i18n.resolve(title)}</>;
}

/** ⌘K: a group for each running plugin, its global commands. */
export function PluginCommands({ close }: { close: () => void }) {
  const all = useData(running);
  const plugins = useData(installed);
  return (
    <>
      {Object.values(all).map((one) => {
        const commands = one.items.flatMap((item) =>
          item.slot === "command" && item.context === "global" ? [item] : [],
        );
        return commands.length ? (
          <CommandGroup
            key={one.plugin}
            heading={plugins.find((plugin) => plugin.id === one.plugin)?.name ?? one.plugin}
          >
            {commands.map((item) => (
              <CommandItem
                key={item.id}
                keywords={[...item.keywords]}
                onSelect={() => {
                  close();
                  void Promise.resolve(item.onSelect({ ...one.capabilities, context: "global" }));
                }}
              >
                <Title one={one} title={item.title} />
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null;
      })}
    </>
  );
}
