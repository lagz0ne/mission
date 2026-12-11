import { useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import { kit, PluginFrame } from "./runtime";
import { running, type Of, type Running } from "./state";
import { keepTab, tabs } from "./tabs";

// Panels beside a chat: they load with the plugin runtime, when a plugin adds one.

type Where = { agent: string; workspace: string };

/** The plugins' panels for this chat, as icons in its top bar; each opens beside the chat. */
export function ChatPanels({ agent, workspace }: Where) {
  const all = useData(running);
  const panels = Object.values(all).flatMap((one) =>
    one.items.flatMap((item) =>
      item.slot === "panel" &&
      (item.params?.safeParse(item.context === "agent" ? { agentId: agent } : {}).success ?? true)
        ? [{ one, panel: item }]
        : [],
    ),
  );
  return (
    <>
      {panels.map(({ one, panel }) => (
        <Panel
          key={`${one.plugin}/${panel.id}`}
          one={one}
          panel={panel}
          agent={agent}
          workspace={workspace}
        />
      ))}
    </>
  );
}

/** One panel: its icon, and the sheet that holds it. */
function Panel({ one, panel, agent, workspace }: Where & { one: Running; panel: Of<"panel"> }) {
  const navigate = useNavigate();

  const id = `${one.plugin}/${panel.id}/${panel.context === "agent" ? agent : workspace}`;
  const kept = useData(tabs.of({ id })) ?? { id, title: null, modified: false, state: undefined };
  const keep = useRun(keepTab);
  const title = one.installation.i18n.resolve(panel.title);

  return (
    <Sheet>
      <SheetTrigger
        render={<Button size="icon-sm" variant="ghost" title={title} aria-label={title} />}
      >
        <kit.Icon icon={panel.icon} size={16} />
      </SheetTrigger>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle>
            {kept.title || title}
            {kept.modified ? (
              <span aria-label="Not saved" className="ml-1.5 text-muted-foreground">
                •
              </span>
            ) : null}
          </SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto">
          <PluginFrame installation={one.installation}>
            {(host) => {
              const shared = {
                ...host,
                workspaceId: workspace,
                revision: 0,
                tab: {
                  id,
                  state: kept.state,
                  setModified: (modified: boolean) => keep.run({ input: { id, modified } }),
                  setTitle: (next: string | null) => keep.run({ input: { id, title: next } }),
                  setState: (state: unknown) => keep.run({ input: { id, state } }),
                },
                openScreen: ({
                  screenId,
                  params,
                }: {
                  screenId: string;
                  params?: Record<string, string>;
                }) =>
                  void navigate({
                    to: "/plugins/$plugin/$screen",
                    params: { plugin: one.plugin, screen: screenId },
                    search: params ?? {},
                  }),
              };
              return panel.context === "agent" ? (
                <panel.Component
                  {...shared}
                  context="agent"
                  agentId={agent}
                  params={{ agentId: agent }}
                />
              ) : (
                <panel.Component {...shared} context="workspace" params={{}} />
              );
            }}
          </PluginFrame>
        </div>
      </SheetContent>
    </Sheet>
  );
}
