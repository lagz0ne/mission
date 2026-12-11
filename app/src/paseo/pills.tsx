import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useData } from "@tinkered/react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import { kit, PluginFrame } from "./runtime";
import { running, type Of, type Running } from "./state";

// Composer pills: they load with the plugin runtime, when a plugin adds one.

type PillProps = { one: Running; pill: Of<"pill"> };

/** The plugins' pills for this agent, under the message box. */
export function ComposerPills({ agent }: { agent: string }) {
  const all = useData(running);
  const pills = Object.values(all).flatMap((one) =>
    one.items.flatMap((item) =>
      item.slot === "pill" && item.agentId === agent && item.button.visible !== false
        ? [{ one, pill: item }]
        : [],
    ),
  );
  return (
    <>
      {pills.map(({ one, pill }) => (
        <Pill key={`${one.plugin}/${pill.id}`} one={one} pill={pill} />
      ))}
    </>
  );
}

/** A pill's face: its icon and its label, the title when it has no label. */
function Face({ one, pill }: PillProps) {
  const { i18n } = one.installation;
  return (
    <>
      <kit.Icon icon={pill.button.icon} size={12} />
      {i18n.resolve(pill.button.label ?? pill.button.title)}
    </>
  );
}

/** One pill: a press, a menu, or a popover, as the plugin asked. */
function Pill({ one, pill }: PillProps) {
  const behavior = pill.button.behavior;
  const shared = {
    size: "xs",
    variant: "plain",
    title: one.installation.i18n.resolve(pill.button.title),
    disabled: pill.button.disabled,
  } as const;
  switch (behavior.kind) {
    case "action":
      return (
        <Button {...shared} onClick={() => void Promise.resolve(behavior.onPress())}>
          <Face one={one} pill={pill} />
        </Button>
      );
    case "menu":
      return (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button {...shared} />}>
            <Face one={one} pill={pill} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {behavior.items.map((entry) =>
              entry.kind === "separator" ? (
                <DropdownMenuSeparator key={entry.id} />
              ) : entry.visible === false ? null : (
                <DropdownMenuItem
                  key={entry.id}
                  disabled={entry.disabled || entry.behavior.kind !== "action"}
                  onClick={() => {
                    if (entry.behavior.kind === "action") {
                      void Promise.resolve(entry.behavior.onPress());
                    }
                  }}
                >
                  {one.installation.i18n.resolve(entry.title)}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      );
    case "popover":
      return <PillPopover one={one} pill={pill} />;
  }
}

/** A pill that opens the plugin's own content; the content closes it when it is done. */
function PillPopover({ one, pill }: PillProps) {
  const actions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const behavior = pill.button.behavior;
  if (behavior.kind !== "popover") return null;

  const { Content } = behavior;
  return (
    <Popover actionsRef={actions}>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="plain"
            title={one.installation.i18n.resolve(pill.button.title)}
            disabled={pill.button.disabled}
          />
        }
      >
        <Face one={one} pill={pill} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <PluginFrame installation={one.installation}>
          {(host) => (
            <Content
              {...host}
              context="agent"
              agentId={pill.agentId}
              workspaceId={pill.workspaceId}
              close={() => actions.current?.close()}
            />
          )}
        </PluginFrame>
      </PopoverContent>
    </Popover>
  );
}
