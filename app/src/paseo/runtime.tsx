import * as sdk from "@getpaseo/plugin";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import * as sdkClient from "@getpaseo/plugin/client";
import * as sdkHost from "@getpaseo/plugin/client/host";
import * as query from "@tanstack/react-query";
import { CatchBoundary, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { Bot, Folder } from "lucide-react";
import { DynamicIcon, iconNames } from "lucide-react/dynamic";
import * as React from "react";
import * as rnw from "react-native-web";
import * as jsxRuntime from "react/jsx-runtime";
import { toast } from "sonner";
import * as zod from "zod";

import { Markdown } from "@/components/markdown";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
  type SettingsRowProps,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Toaster } from "@/components/ui/sonner";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { dark } from "@/shell/state";

import { clientState } from "./client-state";
import { Diagram } from "./diagram";
import { openFile } from "./files";
import { GenuiLinks } from "./genui-links";
import { homes } from "./homes";
import { ChatLink, FilePanelHere, LinkFolder, LinkFrom, paseoLinks } from "./links";
import { dress, type Kind } from "./look";
import type { Installation } from "./state";

// The plugin runtime: this file and all it imports load when the first plugin starts, never at start.

/** The modules a plugin's `require` hands out: Mission's own copies, so React and the SDK are one each. */
export const libs = { React, jsxRuntime, rnw, zod, query, sdk, sdkClient, sdkHost, toast, Diagram };

/** GenUI's web block assumes a Paseo workspace URL. Give its file callback the same
 * chat, folder, panel and host as a Markdown link, even on a mission page. */
export function AgentBlock({ part: Part, values }: { part: React.ElementType; values: object }) {
  const from = React.use(LinkFrom);
  const folder = React.use(LinkFolder);
  const beside = React.use(FilePanelHere);

  const links = useResource(paseoLinks);
  const show = useRun(openFile);
  const router = useRouter();

  const open = (name: string, at?: number) => {
    const mark = at && at > 0 ? `:${Math.round(at)}` : "";
    const place = links.filePlace(encodeURIComponent(name) + mark, from, folder);
    if (place.kind === "none") return toast.error(place.note);
    if (place.kind !== "file") return;
    if (!beside) return router.history.push(place.to);

    const { agent, space, host, path, line } = place;
    show.run({ input: { agent, space, host, path, line } });
  };

  return (
    <GenuiLinks>
      <Part {...values} openFile={open} />
    </GenuiLinks>
  );
}

/** Attach the chat host to Mission URLs while the card still knows its agent.
 * Keep each action in its original sequence, including a link after an async action. */
export function CardLinks({ part: Part, values }: { part: React.ElementType; values: object }) {
  const from = React.use(LinkFrom);
  const host = useData(homes, (all) => all[from]);
  const links = useResource(paseoLinks);
  const scoped = (item: unknown) => {
    if (!item || typeof item !== "object" || !("url" in item)) return item;
    const href = item.url;
    if (typeof href !== "string" || !href.startsWith(location.origin + "/")) return item;
    const place = links.place(href, from, location.origin);
    return place.kind === "route" ? { ...item, url: location.origin + place.to } : item;
  };

  if (!host) return <Part {...values} />;
  if ("content" in values && Array.isArray(values.content)) {
    return <Part {...values} content={values.content.map(scoped)} />;
  }
  const value = "value" in values && values.value;
  if (!value || typeof value !== "object" || !("run" in value)) return <Part {...values} />;

  const run = value.run;
  const bound = (actions: unknown[]) =>
    typeof run === "function" && Reflect.apply(run, value, [actions.map(scoped)]);
  return <Part {...values} value={{ ...value, run: bound }} />;
}

type IconProps = { name?: string; icon?: unknown; size?: number; color?: string };

/** The kit's `Icon`: a Lucide name, or `{ svg }`. An icon it cannot draw draws nothing, as in Paseo. */
function PluginIcon({ name, icon, size = 24, color = "currentColor" }: IconProps) {
  const value = icon ?? name;

  if (typeof value === "string") return <LucideIcon name={value} size={size} color={color} />;
  if (typeof value === "object" && value !== null && "svg" in value) {
    return <SvgIcon svg={value.svg} size={size} />;
  }
  return <></>;
}

/** One Lucide icon by name: each icon is its own small file, fetched the first time a plugin draws it. */
function LucideIcon({ name, size, color }: { name: string; size: number; color: string }) {
  // "GitBranch" is git-branch, "Maximize2" is maximize-2
  const kebab = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([a-z]{2})(\d)/gi, "$1-$2")
    .toLowerCase();
  const known = iconNames.find((one) => one === kebab);
  return known ? <DynamicIcon name={known} size={size} color={color} strokeWidth={1.75} /> : <></>;
}

/** A plugin's own SVG, as an image: it draws, it runs nothing. */
function SvgIcon({ svg, size }: { svg: unknown; size: number }) {
  return typeof svg === "string" ? (
    <img
      alt=""
      width={size}
      height={size}
      src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
    />
  ) : (
    <></>
  );
}

function ProviderIcon({ size = 16 }: { size?: number }) {
  return <Bot size={size} strokeWidth={1.75} />;
}

function ProjectIcon({ size = 16 }: { size?: number }) {
  return <Folder size={size} strokeWidth={1.75} />;
}

/** A slot Mission does not fill yet: it renders nothing. */
function Nothing() {
  return <></>;
}

type ModalProps = {
  title: string;
  icon?: unknown;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children?: React.ReactNode;
};

/** The kit's `Modal`: Mission's dialog, full width on a phone. */
function ModalRoot({ title, icon, open, onOpenChange, children }: ModalProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {icon ? <PluginIcon icon={icon} size={14} /> : null}
            {title}
          </DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

type ContentProps = {
  children?: React.ReactNode;
  style?: unknown;
  contentContainerStyle?: unknown;
  scrollable?: boolean;
};

function ModalContent({ children, style, contentContainerStyle, scrollable = true }: ContentProps) {
  return scrollable ? (
    <rnw.ScrollView
      style={[{ flexShrink: 1 }, style]}
      contentContainerStyle={contentContainerStyle}
    >
      {children}
    </rnw.ScrollView>
  ) : (
    <rnw.View style={style}>{children}</rnw.View>
  );
}

const Modal = Object.assign(ModalRoot, { Content: ModalContent });

/** A react-native part's props, as Mission dresses them: its style may be a function of its state (Pressable). */
type PartProps = { style?: unknown; contentContainerStyle?: unknown };

/** One react-native part in Mission's look (look.ts `dress`): its style, and a ScrollView's content style. */
function Dressed({
  part: Part,
  kind,
  style,
  contentContainerStyle,
  ...props
}: PartProps & { part: React.ComponentType<PartProps>; kind: Kind }) {
  const look = useResource(dress);
  const restyled =
    typeof style === "function"
      ? (state: unknown) => look.restyle(rnw.StyleSheet.flatten(style(state)) ?? {}, kind)
      : look.restyle(rnw.StyleSheet.flatten(style) ?? {}, kind);
  const content =
    contentContainerStyle === undefined
      ? undefined
      : look.restyle(rnw.StyleSheet.flatten(contentContainerStyle) ?? {}, "none");
  return <Part {...props} style={restyled} contentContainerStyle={content} />;
}

function DressedView(props: PartProps) {
  return <Dressed part={rnw.View} kind="none" {...props} />;
}

function DressedPressable(props: PartProps) {
  return <Dressed part={rnw.Pressable} kind="none" {...props} />;
}

function DressedScrollView(props: PartProps) {
  return <Dressed part={rnw.ScrollView} kind="none" {...props} />;
}

function DressedTouchableOpacity(props: PartProps) {
  return <Dressed part={rnw.TouchableOpacity} kind="none" {...props} />;
}

function DressedTouchableHighlight(props: PartProps) {
  return <Dressed part={rnw.TouchableHighlight} kind="none" {...props} />;
}

function DressedTextInput(props: PartProps) {
  return <Dressed part={rnw.TextInput} kind="root" {...props} />;
}

/** Inside a text: a text in it inherits its font. */
const InText = React.createContext(false);

/** Text in Mission's look: only the outer text gets Mission's sans; text inside text inherits it. */
function DressedText(props: PartProps) {
  const nested = React.use(InText);
  return (
    <InText.Provider value>
      <Dressed part={rnw.Text} kind={nested ? "nested" : "root"} {...props} />
    </InText.Provider>
  );
}

/** The react-native parts a plugin draws with, in Mission's look: the host hands these out for react-native-web's own. */
export const dressed = {
  View: DressedView,
  Pressable: DressedPressable,
  ScrollView: DressedScrollView,
  TouchableOpacity: DressedTouchableOpacity,
  TouchableHighlight: DressedTouchableHighlight,
  TextInput: DressedTextInput,
  Text: DressedText,
};

function StreamedText({ text, style }: { text: string; style?: unknown }) {
  return <rnw.Text style={style}>{text}</rnw.Text>;
}

type RowProps = {
  id?: string;
  icon?: unknown;
  label?: string;
  onPress: () => void;
  active?: boolean;
  trailing?: React.ReactNode;
};

/** The kit's `SidebarRow`, in the Rail: an icon, its label in a tooltip. */
function SidebarRow({ icon, label, onPress, active }: RowProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-active={active ? "" : undefined}
            onClick={() => onPress()}
            className="grid size-9 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground data-[active]:bg-accent data-[active]:text-foreground"
          />
        }
      >
        <PluginIcon icon={icon ?? "puzzle"} size={16} />
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function SidebarSeparator() {
  return <div className="my-1 h-px w-6 bg-border" />;
}

function WorkspaceRowBadge({ icon, label }: { icon?: unknown; label?: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      {icon ? <PluginIcon icon={icon} size={12} /> : null}
      {label}
    </span>
  );
}

type PillProps = {
  icon: unknown;
  label: string;
  title?: string;
  disabled?: boolean;
  onPress: () => void;
};

function ComposerPill({ icon, label, title, disabled, onPress }: PillProps) {
  return (
    <Button size="xs" variant="plain" title={title} disabled={disabled} onClick={() => onPress()}>
      <PluginIcon icon={icon} size={12} />
      {label}
    </Button>
  );
}

function ExternalLink({ href, children }: { href: string; children?: React.ReactNode }) {
  return (
    <span className="underline underline-offset-2">
      <ChatLink href={href}>{children}</ChatLink>
    </span>
  );
}

/** A page a plugin names: sandboxed, no access to Mission. */
function DocumentFrame({ url }: { url: string }) {
  return <iframe title={url} src={url} sandbox="allow-scripts" className="size-full border-0" />;
}

function HtmlFrame({ html, height }: { html: string; height?: number }) {
  return (
    <iframe
      title="plugin"
      srcDoc={html}
      sandbox="allow-scripts"
      style={{ height: height ?? 320 }}
      className="w-full border-0"
    />
  );
}

function Loading() {
  return (
    <div className="grid place-items-center p-6">
      <Spinner />
    </div>
  );
}

type SwitchProps = SettingsRowProps & {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
};

function SettingsSwitch({ value, onValueChange, disabled, ...row }: SwitchProps) {
  return (
    <SettingsRow {...row}>
      <Switch
        aria-label={row.label}
        checked={value}
        disabled={disabled}
        onCheckedChange={(next) => onValueChange(next)}
      />
    </SettingsRow>
  );
}

type SelectProps = SettingsRowProps & {
  value: string;
  options: readonly { label: string; value: string }[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
};

function SettingsSelect({ value, options, onValueChange, disabled, ...row }: SelectProps) {
  return (
    <SettingsRow {...row}>
      <select
        aria-label={row.label}
        value={value}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
        className="h-8 rounded-md border bg-background px-2 text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </SettingsRow>
  );
}

type InputProps = SettingsRowProps & {
  initialValue?: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  secureTextEntry?: boolean;
};

function SettingsInput({
  initialValue,
  onChangeText,
  placeholder,
  disabled,
  secureTextEntry,
  ...row
}: InputProps) {
  return (
    <SettingsRow {...row}>
      <Input
        aria-label={row.label}
        className="max-w-64"
        defaultValue={initialValue}
        placeholder={placeholder}
        disabled={disabled}
        type={secureTextEntry ? "password" : "text"}
        onChange={(event) => onChangeText(event.target.value)}
      />
    </SettingsRow>
  );
}

type ActionProps = SettingsRowProps & {
  actionLabel: string;
  onPress: () => void;
  disabled?: boolean;
};

function SettingsAction({ actionLabel, onPress, disabled, ...row }: ActionProps) {
  return (
    <SettingsRow {...row}>
      <Button className="min-h-11" size="sm" disabled={disabled} onClick={() => onPress()}>
        {actionLabel}
      </Button>
    </SettingsRow>
  );
}

/** `@getpaseo/plugin/client/ui` as Mission draws it. The hooks and `copyText` are added by the host. */
export const kit = {
  Icon: PluginIcon,
  ProviderIcon,
  ProjectIcon,
  Shortcut: Nothing,
  Modal,
  ScrollView: rnw.ScrollView,
  FlatList: rnw.FlatList,
  TextInput: rnw.TextInput,
  StreamedText,
  Markdown,
  AgentChat: Nothing,
  SidebarRow,
  SidebarSeparator,
  WorkspaceRowBadge,
  ComposerPill,
  Toggle: Nothing,
  Select: Nothing,
  Action: Nothing,
  Combobox: Nothing,
  SettingsSection,
  SettingsCard,
  SettingsRow,
  SettingsSwitch,
  SettingsSelect,
  SettingsInput,
  SettingsAction,
  SettingsGroup: SettingsCard,
  ExternalLink,
  DocumentFrame,
  HtmlFrame,
  Loading,
};

/** A plugin part that threw: one line, and Mission goes on. */
function PluginFault({ error }: ErrorComponentProps) {
  return (
    <p className="p-3 text-xs text-destructive">
      The plugin failed: {error instanceof Error ? error.message : String(error)}
    </p>
  );
}

export type FrameProps = {
  installation: Installation;
  children: (host: PluginHostProps) => React.ReactNode;
};

/**
 * Around every plugin part: its query cache, its Paseo API, its calls, its texts and the client state, as Paseo's
 * installation provider (APP/installation-provider.tsx). The theme is Mission's, read from the page's tokens.
 */
export function PluginFrame({ installation, children }: FrameProps) {
  const isDark = useData(dark);
  const state = useResource(clientState);
  // The colours change with the theme: read them again when it flips, and only then.
  const host = React.useMemo((): PluginHostProps => {
    const css = getComputedStyle(document.documentElement);
    return {
      theme: {
        colors: {
          surface0: css.getPropertyValue("--background").trim(),
          surface1: css.getPropertyValue("--card").trim(),
          // A plugin fills its tiles, table heads and quiet buttons with surface2: Mission's ground, lighter than --muted.
          surface2: css.getPropertyValue("--background").trim(),
          border: css.getPropertyValue("--border").trim(),
          foreground: css.getPropertyValue("--foreground").trim(),
          foregroundMuted: css.getPropertyValue("--muted-foreground").trim(),
          accent: css.getPropertyValue("--primary").trim(),
          accentForeground: css.getPropertyValue("--primary-foreground").trim(),
          statusSuccess: css.getPropertyValue("--leg-done").trim(),
          statusWarning: css.getPropertyValue("--leg-ask").trim(),
          statusDanger: css.getPropertyValue("--destructive").trim(),
        },
      },
      host: { id: "local", label: "Paseo" },
      layout: {
        compact: globalThis.matchMedia?.("(max-width: 639px)").matches ?? false,
        platform: "web",
      },
    };
  }, [isDark]);
  return (
    <CatchBoundary getResetKey={() => installation.plugin} errorComponent={PluginFault}>
      <query.QueryClientProvider client={installation.queryClient}>
        <sdkHost.PaseoApiProvider paseo={installation.paseo}>
          <sdkHost.PluginRpcProvider
            invoke={installation.invoke}
            subscribe={installation.subscribe}
          >
            <sdkHost.PluginTranslationProvider runtime={installation.i18n}>
              <sdkHost.PluginClientStateProvider source={state}>
                {children(host)}
              </sdkHost.PluginClientStateProvider>
            </sdkHost.PluginTranslationProvider>
          </sdkHost.PluginRpcProvider>
        </sdkHost.PaseoApiProvider>
      </query.QueryClientProvider>
    </CatchBoundary>
  );
}

/**
 * `useSettings`, as Paseo's (APP/settings/use-settings.ts): the values live with the plugin's server half
 * (`settings.<id>.read/write/reset`). A `device` definition is kept there too, for now.
 */
export function useSettings(raw: unknown) {
  const { z } = zod;
  const definition = z
    .object({
      id: z.string(),
      schema: z.custom<{
        safeParse(value: unknown): { success: boolean; data?: unknown; error?: Error };
      }>(),
    })
    .parse(raw);
  const rpc = React.useMemo(() => sdk.settingsRpc(definition.id), [definition.id]);
  const read = sdkClient.useRpc(rpc.read);
  const write = sdkClient.useRpc(rpc.write);
  const reset = sdkClient.useRpc(rpc.reset);
  const client = query.useQueryClient();
  const key = ["plugin-settings", definition.id];

  const current = query.useQuery({ queryKey: key, queryFn: () => read({}), retry: false });
  const mutation = query.useMutation({
    mutationFn: async (input: { revision: string; values?: unknown }) => {
      const result =
        input.values === undefined
          ? await reset({ revision: input.revision })
          : await write({ revision: input.revision, values: z.json().parse(input.values) });
      if (result.status !== "saved") throw new Error(result.error);
      client.setQueryData(key, { ...result, status: "ready" });
    },
  });

  const actions = {
    saving: mutation.isPending,
    saveError: mutation.error ? mutation.error.message : null,
    save: (values: unknown, revision: string) =>
      mutation.mutateAsync({ values, revision }).then(
        () => true,
        () => false,
      ),
    reset: () =>
      current.data
        ? mutation.mutateAsync({ revision: current.data.revision }).then(
            () => true,
            () => false,
          )
        : Promise.resolve(false),
    reload: async () => {
      mutation.reset();
      await current.refetch();
    },
  };

  if (current.isPending) return { ...actions, status: "loading" };
  if (current.isError) return { ...actions, status: "error", error: current.error.message };
  if (current.data.status === "invalid") return { ...actions, ...current.data };
  const parsed = definition.schema.safeParse(current.data.values);
  if (!parsed.success) {
    return {
      ...actions,
      status: "invalid",
      revision: current.data.revision,
      error: String(parsed.error),
    };
  }
  return { ...actions, ...current.data, values: parsed.data };
}

/** The toasts a plugin shows, while a plugin runs. */
export function PluginLayer() {
  const isDark = useData(dark);
  return <Toaster dark={isDark} />;
}
