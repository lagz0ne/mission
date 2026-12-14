import type { PluginText } from "@getpaseo/plugin";
import type {
  PluginAgentPanelProps,
  PluginButtonContentProps,
  PluginClientContext,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginSurfaceProps,
  PluginTimelineItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import type {
  PluginClientStateSource,
  PluginSubscribe,
  PluginTranslationRuntime,
} from "@getpaseo/plugin/client/host";
import type { QueryClient } from "@tanstack/react-query";
import { lazyRouteComponent } from "@tanstack/react-router";
import { data, tag } from "@tinkered/core";
import type { ComponentType } from "react";

import { fresh } from "@/shell/stale";

import type { TimelinePage } from "./daemon";
import type { FrameProps } from "./runtime";

/**
 * A chat's newest items that came in the page's HTML (src/first.server.ts): the chat draws them before the socket
 * opens. Here, not in the feed, so the start code does not load the feed.
 */
export type Seed = { agent: string; page: TimelinePage };

export const seed = tag<Seed | null>({ label: "paseo.chat.seed", default: null });

/** Where the approvals are kept: the tab's local storage in the page. */
export const store = tag<Pick<Storage, "getItem" | "setItem">>({ label: "paseo.store" });

/** Moves the tab to a path of the app: a plugin opens its screen or its settings this way. */
export const go = tag<(href: string) => void>({ label: "paseo.go" });

/** A plugin the daemon runs, as Settings lists it. */
export type Installed = {
  id: string;
  name: string;
  description: string;
  status: string;
  /** It has client code: a screen, a command or a block for Mission to run. */
  client: boolean;
};

/** The daemon's plugins; empty until the first sync. */
export const installed = data<readonly Installed[]>({
  label: "paseo.plugins.installed",
  initial: [],
});

/** Whether the daemon answered the last sync. */
export const reach = data<"unknown" | "on" | "out">({ label: "paseo.reach", initial: "unknown" });

/** The plugins whose client code the human let run in Mission, kept on this device. */
export const approved = data<readonly string[]>({ label: "paseo.plugins.approved", initial: [] });

/** Why a plugin's client code did not start, by plugin. */
export const failures = data<Readonly<Record<string, string>>>({
  label: "paseo.plugins.failures",
  initial: {},
});

/** One running plugin's own runtime: its query cache, its texts, its calls to its server half. */
export type Installation = {
  plugin: string;
  lifetime: AbortController;
  queryClient: QueryClient;
  i18n: PluginTranslationRuntime;
  paseo: PluginClientContext["paseo"];
  invoke: (method: string, input: unknown) => Promise<unknown>;
  subscribe: PluginSubscribe;
  /** Workspaces, agents and projects for the plugin's hooks: empty until the paseo-backend leg. */
  state: PluginClientStateSource;
};

type Screen = { id: string; title: PluginText | ((params: Record<string, string>) => PluginText) };

/** A panel beside a chat: for the agent's workspace, or for the agent itself. */
type Panel = {
  slot: "panel";
  id: string;
  title: PluginText;
  icon: unknown;
  /** Its params schema: Mission opens a panel with no caller params, so it shows one that takes none. */
  params?: { safeParse(data: unknown): { success: boolean } };
};

/** What a plugin adds to Mission, by the slot it fills. */
export type Contribution =
  | (Panel & { context: "workspace"; Component: ComponentType<PluginWorkspacePanelProps> })
  | (Panel & { context: "agent"; Component: ComponentType<PluginAgentPanelProps> })
  | (Screen & { slot: "screen"; Component: ComponentType<PluginScreenProps> })
  | {
      slot: "settings";
      id: string;
      title: PluginText;
      icon: unknown;
      Component: ComponentType<PluginSurfaceProps>;
    }
  | {
      slot: "sidebar";
      id: string;
      title: PluginText;
      Component: ComponentType<PluginSidebarItemProps>;
    }
  | {
      slot: "command";
      id: string;
      title: PluginText;
      icon: unknown;
      keywords: readonly string[];
      context: "global" | "workspace" | "agent";
      onSelect: (context: object) => unknown;
    }
  | {
      slot: "slash";
      name: string;
      description: PluginText;
      argumentHint: PluginText;
      context: "workspace" | "agent";
      onSubmit: (context: object) => unknown;
    }
  | { slot: "transformer"; id: string; itemType: string; transform: (input: object) => unknown }
  | {
      slot: "pill";
      id: string;
      agentId: string;
      workspaceId: string;
      button: PillButton;
    }
  | {
      slot: "renderer";
      kind: string;
      version: number;
      schema: { safeParse(data: unknown): { success: boolean } };
      Component: ComponentType<PluginTimelineItemProps>;
    };

/** What a plugin button does, as Paseo's buttons take it (SDK client/buttons.ts). */
export type PillBehavior =
  | { kind: "action"; onPress: () => unknown }
  | { kind: "menu"; items: readonly PillEntry[] }
  | { kind: "popover"; Content: ComponentType<PluginButtonContentProps> };

export type PillEntry =
  | { kind: "separator"; id: string }
  | {
      kind: "item";
      id: string;
      title: PluginText;
      icon?: unknown;
      visible?: boolean;
      disabled?: boolean;
      behavior: PillBehavior;
    };

/** A composer pill: a plugin's button under the message box, for one agent. */
export type PillButton = {
  title: PluginText;
  icon: unknown;
  label?: PluginText;
  visible?: boolean;
  disabled?: boolean;
  behavior: PillBehavior;
};

/** The contributions that fill one slot. */
export type Of<S extends Contribution["slot"]> = Extract<Contribution, { slot: S }>;

/** A running plugin: its runtime, what a command gets to act with, and what it added. */
export type Running = {
  plugin: string;
  installation: Installation;
  /**
   * What goes around each of its parts (runtime.tsx PluginFrame), loaded with the plugin. A part draws in it at once:
   * through React.lazy it would wait 300 ms on its first draw (React shows a part that waited only then).
   */
  Frame: ComponentType<FrameProps>;
  capabilities: object;
  items: readonly Contribution[];
};

/**
 * A chat's plugin panels (panels.tsx). They load with the first plugin (host.ts), so a chat draws them at once:
 * TanStack's lazyRouteComponent draws at once when it is loaded, where React.lazy waits 300 ms on its first draw.
 */
export const ChatPanels = lazyRouteComponent(() => fresh(() => import("./panels")), "ChatPanels");

/** The plugins running in this tab. */
export const running = data<Readonly<Record<string, Running>>>({
  label: "paseo.plugins.running",
  initial: {},
});
