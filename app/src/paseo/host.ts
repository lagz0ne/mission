import type { PluginRpcContract, PluginText } from "@getpaseo/plugin";
import type {
  PluginAgentPanelProps,
  PluginButtonContentProps,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginSurfaceProps,
  PluginTimelineItemProps,
  PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { resource } from "@tinkered/core";
import type { ComponentType } from "react";

import { daemon } from "./daemon";
import { paseoLinks } from "./links";
import {
  ChatPanels,
  go,
  running,
  type Contribution,
  type Installation,
  type Of,
  type PillEntry,
} from "./state";

/** A plugin's client code, as the catalog gives it. */
export type Bundle = { id: string; clientBundle: string; clientBundleHash: string };

/** How one start went: no `error` when the plugin runs. */
export type Started = { plugin: string; error?: string };

/** Runs plugins' client code in this tab, and stops it. A test fakes this shape. */
export type Host = {
  start(bundle: Bundle): Promise<Started>;
  stop(plugin: string): Promise<void>;
};

/** A contribution id, as Paseo checks it (APP/evaluate.ts). */
const idPattern = /^[a-z][a-z0-9-]*$/;

/**
 * The plugin runtime: React Query, react-native-web, the Paseo SDK and the kit. It loads with the first plugin, as
 * an own file loads (tinker/module): the host reads its names.
 */
export const runtime = resource({
  label: "module:./runtime",
  factory: () => import("./runtime"),
});

/** The chat's plugin panels, loaded beside the runtime, so a chat draws them at once (state.ts ChatPanels). */
const panels = resource({
  label: "paseo.panels",
  factory: async () => {
    await ChatPanels.preload?.();
    return true;
  },
});

/**
 * The plugin host: Paseo's `runPluginClientBundle` (APP/evaluate.ts) for Mission. It evaluates a bundle with a
 * `require` that hands out Mission's own React, react-native-web, zod, React Query and Paseo SDK, calls its default
 * export with a context, and keeps what the plugin adds in `paseo.plugins.running`. Its code loads on first use.
 */
export const host = resource({
  label: "paseo.host",
  depends: { rt: runtime, panels, daemon, go, links: paseoLinks, running: running.controller },
  factory: async ({ rt, daemon, go, links, running }, { defer }): Promise<Host> => {
    const { z } = rt.libs.zod;
    const cleanups = new Map<string, () => Promise<void>>();
    const hashes = new Map<string, string>();

    // GenUI passes a file callback to the chat block. Its gallery has no agent
    // scope and keeps the plugin's own behavior. No other plugin uses this adapter.
    const agentScope = z.object({ scope: z.object({ agentId: z.string() }) });
    const { jsxRuntime } = rt.libs;
    const child = (node: unknown) =>
      rt.libs.React.isValidElement<{ children?: unknown }>(node) ? node.props.children : undefined;

    // GenUI 0.3.3 and 0.4.1 wrap the drawing in ScrollView > size > scale.
    // Keep its renderer, selection and source switch. Leave unfamiliar frames alone.
    const diagram = (props: unknown) => {
      if (!props || typeof props !== "object" || !("children" in props)) return;
      if (!Array.isArray(props.children) || props.children.length !== 5) return;
      const [bar, , scroll, details] = props.children;
      const controls = child(bar);
      if (!Array.isArray(controls)) return;

      const drawing = child(child(child(scroll)));
      const source = controls[3];
      return isDrawing(drawing, source) ? { drawing, details, source } : undefined;
    };
    const isDrawing = (node: unknown, source: unknown) =>
      child(child(source)) === "Mermaid" &&
      rt.libs.React.isValidElement<{ parsed?: unknown; onSelectDetail?: unknown }>(node) &&
      node.props.parsed &&
      typeof node.props.onSelectDetail === "function";
    // GenUI 0.3.3 and 0.4.1 pass links to Spans and actions to their runtime provider.
    // Bind the caller here, before the SDK reduces either to a URL without an agent.
    const spanPart = (spans: unknown[]) =>
      spans.some(
        (span) => span && typeof span === "object" && "kind" in span && span.kind === "link",
      )
        ? rt.CardLinks
        : undefined;
    const cardPart = (props: object) => {
      if ("content" in props && Array.isArray(props.content)) return spanPart(props.content);
      if (!("value" in props)) return;

      const value = props.value;
      return value && typeof value === "object" && "run" in value && "openFile" in value
        ? rt.CardLinks
        : undefined;
    };
    const isBlock = (props: object) =>
      "openFile" in props &&
      typeof props.openFile === "function" &&
      agentScope.safeParse(props).success;
    const chatJsx =
      (draw: typeof jsxRuntime.jsx): typeof jsxRuntime.jsx =>
      (part, props, key) => {
        if (!props || typeof props !== "object") return draw(part, props, key);
        const adapter = isBlock(props) ? rt.AgentBlock : cardPart(props);
        if (adapter) return jsxRuntime.jsx(adapter, { part, values: props }, key);

        const frame = part === rt.dressed.View && diagram(props);
        if (frame) return jsxRuntime.jsx(rt.libs.Diagram, frame, key);
        return draw(part, props, key);
      };
    const genuiJsx = {
      ...jsxRuntime,
      jsx: chatJsx(jsxRuntime.jsx),
      jsxs: chatJsx(jsxRuntime.jsxs),
    };

    /**
     * Changes builds new paths on every render and sets its state to the RPC result. Give repeated reads
     * the same parsed answer, even on failure, so a render cannot start another round trip. A new widget
     * or a changed request starts fresh, and an explicit refresh replaces the last read.
     */
    function useGenuiRpc(contract: PluginRpcContract) {
      const { React, sdkClient, query } = rt.libs;
      const invoke = sdkClient.useRpc(contract);
      const last = React.useRef<{
        invoke: typeof invoke;
        key: string;
        answer: Promise<unknown>;
      } | null>(null);

      const changes = React.useCallback(
        (input: unknown) => {
          if (!input || typeof input !== "object" || !("refresh" in input)) return invoke(input);
          const { refresh, ...request } = input;
          const key = query.hashKey([request]);
          const previous = last.current;
          if (!refresh && previous?.invoke === invoke && previous.key === key) {
            return previous.answer;
          }

          const answer = invoke(input).catch(() => ({
            ok: false,
            reason: "unavailable",
            message: "Could not load changes. Reopen the chat to retry.",
          }));
          last.current = { invoke, key, answer };
          return answer;
        },
        [invoke],
      );

      return contract.name === "genui.project_changes" ? changes : invoke;
    }

    // react-native for a plugin: react-native-web, copied by property, less `default` and `PushNotificationIOS`;
    // the parts it draws with are in Mission's look (runtime.tsx `dressed`).
    const native = Object.defineProperties(
      {},
      {
        ...Object.fromEntries(
          Object.entries(Object.getOwnPropertyDescriptors(rt.libs.rnw)).filter(
            ([key]) => key !== "default" && key !== "PushNotificationIOS",
          ),
        ),
        ...Object.fromEntries(
          Object.entries(rt.dressed).map(([key, value]) => [key, { value, enumerable: true }]),
        ),
      },
    );

    const text = z.custom<PluginText>(
      (value) => typeof value === "string" || rt.libs.sdkHost.isPluginMessage(value),
    );
    // A plugin button's behavior; a menu's entries are checked when the menu opens.
    const behavior = z.union([
      z.object({
        kind: z.literal("action"),
        onPress: z.custom<() => unknown>((value) => typeof value === "function"),
      }),
      z.object({
        kind: z.literal("menu"),
        items: z.array(z.custom<PillEntry>((value) => typeof value === "object" && value !== null)),
      }),
      z.object({
        kind: z.literal("popover"),
        Content: z.custom<ComponentType<PluginButtonContentProps>>(
          (value) => typeof value === "function",
        ),
      }),
    ]);
    const pill = z.object({
      title: text,
      icon: z.unknown(),
      label: text.optional(),
      visible: z.boolean().optional(),
      disabled: z.boolean().optional(),
      behavior,
    });
    const contract = z.object({
      name: z.string(),
      output: z.custom<{ parseAsync(value: unknown): Promise<unknown> }>(),
    });

    const self = {
      start: async (bundle: Bundle): Promise<Started> => {
        if (hashes.get(bundle.id) === bundle.clientBundleHash) return { plugin: bundle.id };

        await self.stop(bundle.id);

        const installation = self.installation(bundle.id);
        const context = self.context(installation);

        running.update((all) => ({
          ...all,
          [bundle.id]: {
            plugin: bundle.id,
            installation,
            Frame: rt.PluginFrame,
            capabilities: context.capabilities,
            items: [],
          },
        }));

        try {
          const cleanup = self.evaluate(bundle, installation, context);
          cleanups.set(bundle.id, async () => {
            await cleanup();
            self.release(installation);
          });
          hashes.set(bundle.id, bundle.clientBundleHash);
          return { plugin: bundle.id };
        } catch (error) {
          self.release(installation);
          return {
            plugin: bundle.id,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
      stop: async (plugin: string) => {
        const cleanup = cleanups.get(plugin);
        cleanups.delete(plugin);
        hashes.delete(plugin);
        await cleanup?.();
      },
      /** Ends a plugin's runtime and takes away all it added. */
      release: (installation: Installation) => {
        installation.lifetime.abort();
        installation.i18n.dispose();
        installation.queryClient.clear();
        running.update((all) =>
          Object.fromEntries(Object.entries(all).filter(([id]) => id !== installation.plugin)),
        );
      },
      installation: (plugin: string): Installation => {
        const lifetime = new AbortController();
        const paseo = daemon.api(lifetime.signal);

        // The language is the browser's; Mission has no language setting to follow yet.
        const locale = {
          getLocale: () => globalThis.navigator?.language ?? "en",
          subscribe: () => () => undefined,
        };
        const references = {
          paseo,
          resolveHost: () => paseo,
          readProject: () => null,
          navigation: {
            openWorkspace: () => undefined,
            openAgent: (ref: { id: string }) => go(`/agents/${encodeURIComponent(ref.id)}`),
            openTerminal: () => undefined,
            openProject: () => undefined,
          },
        };

        return {
          plugin,
          lifetime,
          queryClient: new rt.libs.query.QueryClient(),
          i18n: new rt.libs.sdkHost.PluginTranslationRuntime(locale),
          paseo: rt.libs.sdkHost.createPluginReferenceApi(references),
          invoke: (method, input) => daemon.invoke(plugin, method, input),
          subscribe: daemon.subscribe(plugin, lifetime.signal),
        };
      },
      /** Paseo's evaluation (APP/uncaught-errors.ts, APP/evaluate.ts): the bundle is a function expression. */
      evaluate: (
        bundle: Bundle,
        installation: Installation,
        context: object,
      ): (() => Promise<void>) => {
        const source = `return (\n${bundle.clientBundle}\n);\n//# sourceURL=paseo-plugin://mission/${bundle.id}/index.client.js`;
        const factory: unknown = Reflect.apply(new Function("Function", source), undefined, [
          Function,
        ]);
        if (typeof factory !== "function") {
          throw new Error(`Plugin ${bundle.id} has no client bundle`);
        }

        const exported: unknown = Reflect.apply(factory, undefined, [self.require(installation)]);
        const setup =
          typeof exported === "object" && exported !== null && "default" in exported
            ? exported.default
            : undefined;
        if (typeof setup !== "function") {
          throw new Error(`Plugin ${bundle.id} must default export a function`);
        }

        const cleanup: unknown = Reflect.apply(setup, undefined, [context]);
        if (typeof cleanup !== "function") {
          throw new Error(`Plugin ${bundle.id} contribution must return a cleanup function`);
        }

        return async () => {
          await Reflect.apply(cleanup, undefined, []);
        };
      },
      /** The nine modules a plugin may `require` (APP/evaluate.ts): Mission's own copies. */
      require: (installation: Installation) => {
        const kit = { ...rt.kit, ...self.kitHooks() };
        const modules: Record<string, unknown> = {
          react: rt.libs.React,
          "react/jsx-runtime": installation.plugin === "genui" ? genuiJsx : jsxRuntime,
          "react-native": native,
          zod: rt.libs.zod,
          "@tanstack/react-query": rt.libs.query,
          "@getpaseo/plugin": rt.libs.sdk,
          "@getpaseo/plugin/client": { ...rt.libs.sdkClient, ...self.hostHooks(installation) },
          "@getpaseo/plugin/client/ui": kit,
          "@getpaseo/plugin/client/react-native": {
            ...kit,
            useRevealedText: (value: string) => value,
          },
        };
        return (name: string) => {
          if (Object.hasOwn(modules, name)) return modules[name];
          throw new Error(`Module "${name}" is not available in plugin client code`);
        };
      },
      /** The UI kit's calls that are no component. */
      kitHooks: () => ({
        useToast: () => ({
          show: (message: string, options?: { variant?: string; durationMs?: number }) =>
            rt.libs.toast(message, { duration: options?.durationMs }),
          error: (message: string) => rt.libs.toast.error(message),
        }),
        copyText: (value: string) => globalThis.navigator.clipboard.writeText(value),
      }),
      /** What `@getpaseo/plugin/client` leaves to the host (APP/evaluate.ts L972-987). */
      hostHooks: (installation: Installation) => ({
        ...(installation.plugin === "genui" ? { useRpc: useGenuiRpc } : {}),
        useSettings: rt.useSettings,
        useActionScope: () => undefined,
        useActionHandler: () => undefined,
        openExternalUrl: (href: string) => {
          if (!/^(?:https?|paseo):\/\//i.test(href)) return;

          // CardLinks has already supplied the host for links that inherit it from a chat.
          const place = links.place(href, "", location.origin);
          if (place.kind === "none") {
            rt.libs.toast.error(place.note);
          } else if (place.kind === "web") {
            globalThis.open(href, "_blank", "noopener,noreferrer");
          } else {
            go(place.to);
          }
        },
        getPaseoClient: () => installation.paseo,
        useHosts: () => [{ serverId: "local", label: "Paseo", status: "online" }],
      }),
      /** The context a plugin's default export gets (SDKC/contracts.ts): Mission keeps each add in `running`. */
      context: (installation: Installation) => {
        const plugin = installation.plugin;

        const capabilities = {
          paseo: installation.paseo,
          rpc: async (raw: unknown, input: unknown) => {
            const { name, output } = contract.parse(raw);
            return output.parseAsync(await installation.invoke(name, input));
          },
          openScreen: (raw: unknown) => {
            const { screenId, params } = z
              .object({ screenId: z.string(), params: z.record(z.string(), z.string()).optional() })
              .parse(raw);
            const search = new URLSearchParams(params).toString();
            go(`/plugins/${plugin}/${screenId}${search ? `?${search}` : ""}`);
          },
          openSurface: (screenId: string) => go(`/plugins/${plugin}/${screenId}`),
          openSettings: (screenId: string) => go(`/settings/plugins/${plugin}/${screenId}`),
          composers: () => [],
        };
        const none = () => () => undefined;

        return {
          ...capabilities,
          capabilities,
          i18n: installation.i18n,
          subscribe: (
            raw: unknown,
            input: unknown,
            onEvent: (event: unknown) => void,
            options?: { signal?: AbortSignal },
          ) =>
            rt.libs.sdkHost.subscribePluginRpc(
              z.custom<Parameters<typeof rt.libs.sdkHost.subscribePluginRpc>[0]>().parse(raw),
              installation.subscribe,
              input,
              onEvent,
              options,
            ),
          openPanel: () => undefined,
          playAudio: (raw: unknown) => {
            const { base64, mimeType } = z
              .object({ base64: z.string(), mimeType: z.string() })
              .parse(raw);
            const audio = new Audio(`data:${mimeType};base64,${base64}`);
            installation.lifetime.signal.addEventListener("abort", () => audio.pause(), {
              once: true,
            });
            return new Promise<void>((resolve, reject) => {
              audio.addEventListener("ended", () => resolve(), { once: true });
              audio.addEventListener("error", () => reject(new Error("The audio did not play")), {
                once: true,
              });
              audio.play().catch(reject);
            });
          },
          sidebarView: {
            isActive: () => false,
            select: () => undefined,
            selectDefault: () => undefined,
            toggle: () => undefined,
            subscribe: () => () => undefined,
          },
          addScreen: (raw: unknown) =>
            self.add(plugin, {
              slot: "screen",
              ...z
                .object({
                  id: z.string().regex(idPattern),
                  title: z.union([
                    text,
                    z.custom<(params: Record<string, string>) => PluginText>(
                      (value) => typeof value === "function",
                    ),
                  ]),
                  Component: self.component<PluginScreenProps>(),
                })
                .parse(raw),
            }),
          addSurface: (id: string, Component: unknown) =>
            self.add(plugin, {
              slot: "screen",
              id,
              title: id,
              Component: self.component<PluginScreenProps>().parse(Component),
            }),
          addSettingsScreen: (raw: unknown) =>
            self.add(plugin, {
              slot: "settings",
              ...z
                .object({
                  id: z.string().regex(idPattern),
                  title: text,
                  icon: z.unknown(),
                  Component: self.component<PluginSurfaceProps>(),
                })
                .parse(raw),
            }),
          addSidebarHeaderItem: (raw: unknown) =>
            self.add(plugin, {
              slot: "sidebar",
              ...z
                .object({
                  id: z.string().regex(idPattern),
                  title: text,
                  Component: self.component<PluginSidebarItemProps>(),
                })
                .parse(raw),
            }),
          addSidebarFooterItem: (raw: unknown) =>
            self.add(plugin, {
              slot: "sidebar",
              ...z
                .object({
                  id: z.string().regex(idPattern),
                  title: text,
                  Component: self.component<PluginSidebarItemProps>(),
                })
                .parse(raw),
            }),
          addCommandCenterItem: (raw: unknown) => {
            const item = z
              .object({
                id: z.string().regex(idPattern),
                title: text.optional(),
                icon: z.unknown(),
                keywords: z.array(z.string()).default([]),
                context: z.enum(["global", "workspace", "agent"]).default("global"),
                onSelect: z
                  .custom<(context: object) => unknown>((value) => typeof value === "function")
                  .optional(),
              })
              .parse(raw);
            // An `action` item runs a plugin action: Mission has no actions yet, so it shows none.
            if (!item.onSelect || item.title === undefined) return () => undefined;
            return self.add(plugin, {
              ...item,
              slot: "command",
              title: item.title,
              onSelect: item.onSelect,
            });
          },
          addSlashCommand: (raw: unknown) =>
            self.add(plugin, {
              slot: "slash",
              ...z
                .object({
                  name: z.string().regex(idPattern),
                  description: text,
                  argumentHint: text,
                  context: z.enum(["workspace", "agent"]),
                  onSubmit: z.custom<(context: object) => unknown>(
                    (value) => typeof value === "function",
                  ),
                })
                .parse(raw),
            }),
          addTimelineTransformer: (raw: unknown) => {
            const item = z
              .object({
                id: z.string().regex(idPattern),
                query: z.object({ itemType: z.string() }),
                transform: z.custom<(input: object) => unknown>(
                  (value) => typeof value === "function",
                ),
              })
              .parse(raw);
            return self.add(plugin, {
              slot: "transformer",
              id: item.id,
              itemType: item.query.itemType,
              transform: item.transform,
            });
          },
          addTimelineRenderer: (raw: unknown) => {
            const item = z
              .object({
                kind: z.string(),
                version: z.number().int().min(1),
                schema: z.custom<{ safeParse(value: unknown): { success: boolean } }>(),
                Component: self.component<PluginTimelineItemProps>(),
              })
              .parse(raw);
            return self.add(plugin, {
              slot: "renderer",
              kind: item.kind,
              version: item.version,
              schema: item.schema,
              Component: item.Component,
            });
          },
          // Accepted and kept out of sight until Mission has the slot (workspaces, panels, actions, themes).
          addSidebarItem: none,
          addSidebarView: none,
          addWorkspaceRowBadgeItem: none,
          addWorkspacePanel: (raw: unknown) =>
            z.object({ context: z.enum(["workspace", "agent"]).default("workspace") }).parse(raw)
              .context === "agent"
              ? self.panel(plugin, raw)
              : self.add(plugin, {
                  slot: "panel",
                  context: "workspace",
                  ...self.panelBase
                    .extend({ Component: self.component<PluginWorkspacePanelProps>() })
                    .parse(raw),
                }),
          addAgentPanel: (raw: unknown) => self.panel(plugin, raw),
          addFilePanel: none,
          addAction: none,
          addKeybinding: none,
          addComposerPillItem: none,
          addComposerItem: none,
          addNewWorkspaceItem: none,
          addAttachmentSource: none,
          addTheme: none,
          addChatFooterItem: none,
          onNotificationOpen: none,
          addHeaderButton: () => ({ update: () => undefined, remove: () => undefined }),
          addComposerPill: (raw: unknown) => {
            const given = z
              .object({
                id: z.string(),
                workspaceId: z.string(),
                agentId: z.string(),
                button: pill,
              })
              .parse(raw);
            const held = {
              item: { slot: "pill", ...given } satisfies Of<"pill">,
              gone: false,
            };
            self.add(plugin, held.item);
            // Paseo's registration: an update changes the pill in place, a remove takes it away once.
            return {
              update: (patch: unknown) => {
                if (held.gone) return;
                const next = {
                  ...held.item,
                  button: { ...held.item.button, ...pill.partial().parse(patch) },
                };
                self.swap(plugin, held.item, next);
                held.item = next;
              },
              remove: () => {
                held.gone = true;
                self.drop(plugin, held.item);
              },
            };
          },
          workspaceLayout: () => {
            throw new Error("Mission has no workspace layout yet");
          },
        };
      },
      /** What every panel gives (SDKC/contracts.ts PluginWorkspacePanelBase). */
      panelBase: z.object({
        id: z.string().regex(idPattern),
        title: text,
        icon: z.unknown(),
        params: z
          .custom<{ safeParse(data: unknown): { success: boolean } }>(
            (value) => typeof value === "object" && value !== null && "safeParse" in value,
          )
          .optional(),
      }),
      /** An agent panel: Paseo gives it the agent's id in its params. */
      panel: (plugin: string, raw: unknown) =>
        self.add(plugin, {
          slot: "panel",
          context: "agent",
          ...self.panelBase
            .extend({ Component: self.component<PluginAgentPanelProps>() })
            .parse(raw),
        }),
      /** A schema for a component a plugin hands over: a function, as React takes it. */
      component: <P>() => z.custom<ComponentType<P>>((value) => typeof value === "function"),
      /** Keeps one contribution; the remover takes it away again, once. */
      add: (plugin: string, item: Contribution) => {
        running.update((all) => {
          const one = all[plugin];
          return one ? { ...all, [plugin]: { ...one, items: [...one.items, item] } } : all;
        });
        return () => self.drop(plugin, item);
      },
      /** Takes one contribution away. */
      drop: (plugin: string, item: Contribution) =>
        running.update((all) => {
          const one = all[plugin];
          return one
            ? { ...all, [plugin]: { ...one, items: one.items.filter((kept) => kept !== item) } }
            : all;
        }),
      /** Puts a changed contribution where the old one was. */
      swap: (plugin: string, before: Contribution, after: Contribution) =>
        running.update((all) => {
          const one = all[plugin];
          const items = one?.items.map((kept) => (kept === before ? after : kept));
          return one && items ? { ...all, [plugin]: { ...one, items } } : all;
        }),
    };
    defer(async () => {
      await Promise.all([...cleanups.keys()].map((plugin) => self.stop(plugin)));
    });
    return self;
  },
});
