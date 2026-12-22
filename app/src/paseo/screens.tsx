import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun, useResource } from "@tinkered/react";
import { ChevronRight } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import { disablePush, enablePush, pushState, testPush } from "@/push/device";
import { ownBuild } from "@/shell/build";
import {
  codeFace,
  codeFaces,
  faceNames,
  setCodeFace,
  setTextFace,
  textFace,
  textFaces,
} from "@/shell/fonts";
import { activeDays, dark, setActiveDays, toggleTheme } from "@/shell/state";
import { PlaceTitle, TopBar } from "@/shell/top-bar";
import { forceUpdate } from "@/shell/update";

import { HostsSection } from "./hosts-screen";
import { approve, revoke } from "./plugins";
import { approved, failures, installed, reach, running, type Of } from "./state";

// A plugin's screens and Settings: each loads with its route.
const PluginFrame = lazy(() => import("./runtime").then((m) => ({ default: m.PluginFrame })));

/** A screen's name in the top bar. */
export function Heading({ children }: { children: ReactNode }) {
  return <h1 className="flex items-center gap-1.5 text-sm font-medium">{children}</h1>;
}

type ScreenProps = { plugin: string; screen: string; params: Record<string, string> };

/** A plugin's screen at `/plugins/<plugin>/<screen>`, its params in the search. */
export function PluginScreen({ plugin, screen, params }: ScreenProps) {
  const one = useData(running, (all) => all[plugin]);
  const navigate = useNavigate();
  const item = one?.items.find(
    (kept): kept is Of<"screen"> => kept.slot === "screen" && kept.id === screen,
  );
  if (!one || !item) return <NotRunning title={plugin} />;

  const title = typeof item.title === "function" ? item.title(params) : item.title;
  return (
    <>
      <TopBar>
        <Heading>{one.installation.i18n.resolve(title)}</Heading>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto">
        <Suspense fallback={null}>
          <PluginFrame installation={one.installation}>
            {(host) => (
              <item.Component
                {...host}
                params={params}
                openScreen={(next) =>
                  void navigate({
                    to: "/plugins/$plugin/$screen",
                    params: { plugin, screen: next.screenId },
                    search: next.params ?? {},
                  })
                }
              />
            )}
          </PluginFrame>
        </Suspense>
      </div>
    </>
  );
}

/** A plugin's settings screen at `/settings/plugins/<plugin>/<screen>`. */
export function PluginSettingsScreen({ plugin, screen }: { plugin: string; screen: string }) {
  const one = useData(running, (all) => all[plugin]);
  const item = one?.items.find(
    (kept): kept is Of<"settings"> => kept.slot === "settings" && kept.id === screen,
  );
  if (!one || !item) return <NotRunning title="Settings" settings />;
  return (
    <>
      <PlaceTitle>
        <Heading>
          <Link to="/settings" className="font-normal text-muted-foreground hover:text-foreground">
            Settings
          </Link>
          <ChevronRight className="size-3.5 text-muted-foreground" />
          <span className="truncate">{one.installation.i18n.resolve(item.title)}</span>
        </Heading>
      </PlaceTitle>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-6 max-sm:px-4">
        <div className="mx-auto max-w-2xl">
          <Suspense fallback={null}>
            <PluginFrame installation={one.installation}>
              {(host) => <item.Component {...host} />}
            </PluginFrame>
          </Suspense>
        </div>
      </div>
    </>
  );
}

function NotRunning({ title, settings }: { title: string; settings?: boolean }) {
  const Bar = settings ? PlaceTitle : TopBar;
  return (
    <>
      <Bar>
        <Heading>{title}</Heading>
      </Bar>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Not running</EmptyTitle>
          <EmptyDescription>
            Let the plugin run in <Link to="/settings">Settings</Link>.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </>
  );
}

/** One plugin in Settings: may its code run here, why it failed, and its settings screens. */
function PluginRow({ id }: { id: string }) {
  const plugin = useData(installed, (all) => all.find((one) => one.id === id));
  const allowed = useData(approved, (all) => all.includes(id));
  const failed = useData(failures, (all) => all[id]);
  const one = useData(running, (all) => all[id]);
  const allow = useRun(approve);
  const stop = useRun(revoke);
  if (!plugin) return null;

  const screens =
    one?.items.filter((item): item is Of<"settings"> => item.slot === "settings") ?? [];
  return (
    <>
      <SettingsRow
        label={plugin.name}
        hint={
          plugin.client ? plugin.description : `${plugin.description} Runs on the host only.`.trim()
        }
        error={failed}
      >
        {plugin.client ? (
          <Switch
            size="sm"
            aria-label={`Run ${plugin.name} in Mission`}
            checked={allowed}
            disabled={allow.isPending || stop.isPending}
            onCheckedChange={(next) => (next ? allow.run({ input: id }) : stop.run({ input: id }))}
          />
        ) : null}
      </SettingsRow>
      {one
        ? screens.map((item) => (
            <Link
              key={item.id}
              to="/settings/plugins/$plugin/$screen"
              params={{ plugin: id, screen: item.id }}
              className="flex min-h-10 items-center justify-between gap-3 py-1 pr-3 pl-6 text-sm hover:bg-accent"
            >
              {/* A screen named as its plugin is the plugin's settings: say so, not the name again. */}
              {one.installation.i18n.resolve(item.title) === plugin.name
                ? "Settings"
                : one.installation.i18n.resolve(item.title)}
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            </Link>
          ))
        : null}
    </>
  );
}

/** What the Notify row says under its label, for each state of push on this device. */
const pushHints = {
  unknown: "When a mission asks you, or a lead's turn ends.",
  off: "When a mission asks you, or a lead's turn ends.",
  on: "When a mission asks you, or a lead's turn ends.",
  unsupported: "Unsupported here. On iPhone, add Mission to the Home Screen.",
  blocked: "Notifications are blocked for this site in the browser's settings.",
  away: "This server sends no notifications.",
  failed: "The browser's push service said no. Try again.",
} as const;

/** A test note, once this device is on: it should show within seconds. */
function TestPush() {
  const test = useRun(testPush);
  const sent = test.data?.kind === "sent" ? test.data.sent : null;

  return (
    <SettingsRow
      label="Send a test"
      hint={
        sent === null
          ? "A note to every device that is on."
          : `Sent to ${sent} device${sent === 1 ? "" : "s"}.`
      }
    >
      <Button
        size="sm"
        variant="plain"
        disabled={test.status === "pending"}
        onClick={() => test.run()}
      >
        Send
      </Button>
    </SettingsRow>
  );
}

/** Notify this device: on subscribes it (the browser asks first), off lets it go. */
export function NotifyRow() {
  const state = useData(pushState);
  const enable = useRun(enablePush);
  const disable = useRun(disablePush);
  const busy = enable.status === "pending" || disable.status === "pending";
  const stuck = state === "unsupported" || state === "blocked" || state === "away";

  return (
    <>
      <SettingsRow label="Notify this device" hint={pushHints[state]}>
        <Switch
          size="sm"
          aria-label="Notify this device"
          checked={state === "on"}
          disabled={busy || stuck}
          onCheckedChange={(on) =>
            void (on ? enable.runAsync() : disable.runAsync()).catch(() => undefined)
          }
        />
      </SettingsRow>
      {state === "on" ? <TestPush /> : null}
    </>
  );
}

/** A face to pick, each option in its own name; the app shows the new one at once. */
function FaceSelect<Face extends keyof typeof faceNames>(props: {
  label: string;
  value: Face;
  faces: readonly Face[];
  onPick: (face: Face) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      onChange={(event) => {
        const face = props.faces.find((one) => one === event.currentTarget.value);
        if (face) props.onPick(face);
      }}
      className="truncate"
    >
      {props.faces.map((one) => (
        <option key={one} value={one}>
          {faceNames[one]}
        </option>
      ))}
    </select>
  );
}

/** Settings: the plugins the daemon runs, and which may run their code in this tab. */
export function SettingsScreen() {
  const plugins = useData(installed, (all) => all.map((one) => one.id).join("\n"));
  const state = useData(reach);
  const isDark = useData(dark);
  const theme = useRun(toggleTheme);
  const update = useRun(forceUpdate);
  const mine = useResource(ownBuild);
  const days = useData(activeDays);
  const setDays = useRun(setActiveDays);
  const text = useData(textFace);
  const code = useData(codeFace);
  const pickText = useRun(setTextFace);
  const pickCode = useRun(setCodeFace);

  return (
    <>
      <PlaceTitle
        actions={
          <Link
            to="/accounts"
            className="flex h-10 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground sm:h-7 sm:px-2 sm:hover:bg-accent"
          >
            Accounts <ChevronRight className="size-3.5" aria-hidden="true" />
          </Link>
        }
      >
        <Heading>Settings</Heading>
      </PlaceTitle>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-2 sm:px-6">
        <div className="mx-auto flex max-w-2xl flex-col gap-4">
          <SettingsSection title="Look">
            <SettingsCard>
              <SettingsRow label="Dark mode">
                <Switch
                  size="sm"
                  aria-label="Dark mode"
                  checked={isDark}
                  onCheckedChange={() => theme.run()}
                />
              </SettingsRow>
              <SettingsRow inline label="Text font">
                <FaceSelect
                  label="Text font"
                  value={text}
                  faces={textFaces}
                  onPick={(face) => pickText.run({ input: face })}
                />
              </SettingsRow>
              <SettingsRow inline label="Code font">
                <FaceSelect
                  label="Code font"
                  value={code}
                  faces={codeFaces}
                  onPick={(face) => pickCode.run({ input: face })}
                />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="App">
            <SettingsCard>
              <SettingsRow inline label="Recent missions">
                <select
                  aria-label="Recent missions"
                  value={days}
                  onChange={(event) => setDays.run({ input: Number(event.currentTarget.value) })}
                  className="truncate"
                >
                  {[3, 7, 14, 30, 90].map((one) => (
                    <option key={one} value={one}>
                      {one} days
                    </option>
                  ))}
                </select>
              </SettingsRow>
              <NotifyRow />
              <SettingsRow inline label="Version">
                <span data-version className="font-mono text-xs tabular-nums text-muted-foreground">
                  {mine || "dev"}
                </span>
                <Button
                  size="sm"
                  variant="plain"
                  title="Clear the cached app and load the latest build"
                  disabled={update.status === "pending"}
                  onClick={() => void update.runAsync().then(() => location.reload())}
                >
                  Update
                </Button>
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>
          <HostsSection />
          <SettingsSection
            title="Plugins"
            info="Plugins have full access to this tab. Enable only those you trust."
          >
            {state === "out" ? (
              <Alert>
                <AlertDescription>Paseo is out of reach.</AlertDescription>
              </Alert>
            ) : null}
            {plugins ? (
              <SettingsCard>
                {plugins.split("\n").map((id) => (
                  <PluginRow key={id} id={id} />
                ))}
              </SettingsCard>
            ) : null}
          </SettingsSection>
        </div>
      </div>
    </>
  );
}
