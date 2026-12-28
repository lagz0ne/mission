import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun, useResource } from "@tinkered/react";
import {
  Bell,
  CalendarDays,
  ChevronRight,
  CodeXml,
  FileText,
  Info,
  Moon,
  Puzzle,
  Send,
  Type,
} from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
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
import { TopBar } from "@/shell/top-bar";
import { forceUpdate } from "@/shell/update";

import { HostsSection } from "./hosts-screen";
import { Column, PageTitle, Row, RowText, rowTap, title } from "./one-row";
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
    <Column>
      <PageTitle name={one.installation.i18n.resolve(item.title)} back="/settings" />
      <Suspense fallback={null}>
        <PluginFrame installation={one.installation}>
          {(host) => <item.Component {...host} />}
        </PluginFrame>
      </Suspense>
    </Column>
  );
}

function NotRunning({ title, settings }: { title: string; settings?: boolean }) {
  const body = (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>Not running</EmptyTitle>
        <EmptyDescription>
          Let the plugin run in{" "}
          <Link to="/settings" className="inline-flex min-h-11 items-center">
            Settings
          </Link>
          .
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
  return settings ? (
    <Column>
      <PageTitle name={title} back="/settings" />
      {body}
    </Column>
  ) : (
    <>
      <TopBar>
        <Heading>{title}</Heading>
      </TopBar>
      {body}
    </>
  );
}

const icon = "size-5 shrink-0 text-muted-foreground";

/** Separate targets: opening the description or a settings screen never grants permission. */
function PluginRow({ id }: { id: string }) {
  const plugin = useData(installed, (all) => all.find((one) => one.id === id));
  const failed = useData(failures, (all) => all[id]);
  if (!plugin) return null;

  const detail = !plugin.client
    ? "Runs on the server only"
    : failed
      ? "Couldn’t start"
      : plugin.description;
  return (
    <div data-settings-row data-plugin={id} className="flex items-center">
      <Dialog>
        <DialogTrigger data-row className={rowTap + " min-w-0 flex-1"}>
          <Puzzle className={icon} aria-hidden="true" />
          <RowText
            name={plugin.name}
            detail={detail ? <span className="block truncate">{detail}</span> : undefined}
          />
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </DialogTrigger>
        <DialogContent className="max-h-[85dvh] overflow-y-auto wrap-anywhere [&_[data-slot=dialog-close]]:size-11">
          <DialogTitle className={title + " pr-8"}>{plugin.name}</DialogTitle>
          <DialogDescription>
            {plugin.description}
            {plugin.client ? "" : " Runs on the server only."}
          </DialogDescription>
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              {failed}
            </p>
          ) : null}
          <PluginLinks id={id} label={plugin.name} />
        </DialogContent>
      </Dialog>
      {plugin.client ? <PluginSwitch id={id} name={plugin.name} /> : null}
    </div>
  );
}

function PluginSwitch({ id, name }: { id: string; name: string }) {
  const allowed = useData(approved, (all) => all.includes(id));
  const allow = useRun(approve);
  const stop = useRun(revoke);

  return (
    <Switch
      className="mx-4"
      aria-label={`Run ${name} in Mission`}
      checked={allowed}
      disabled={allow.isPending || stop.isPending}
      onCheckedChange={(next) => (next ? allow.run({ input: id }) : stop.run({ input: id }))}
    />
  );
}

function PluginLinks({ id, label }: { id: string; label: string }) {
  const one = useData(running, (all) => all[id]);
  if (!one) return null;

  const screens = one.items.filter((item): item is Of<"settings"> => item.slot === "settings");
  return screens.length ? (
    <SettingsCard>
      {screens.map((item) => {
        const name = one.installation.i18n.resolve(item.title);
        return (
          <Row
            key={item.id}
            link={{
              to: "/settings/plugins/$plugin/$screen",
              params: { plugin: id, screen: item.id },
            }}
          >
            <RowText name={name === label ? "Settings" : name} />
          </Row>
        );
      })}
    </SettingsCard>
  ) : null;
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
      mark={<Send className={icon} aria-hidden="true" />}
      hint={
        sent === null
          ? "A note to every device that is on."
          : `Sent to ${sent} device${sent === 1 ? "" : "s"}.`
      }
    >
      <Button
        className="min-h-11"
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
      <SettingsRow
        label="Notify this device"
        mark={<Bell className={icon} aria-hidden="true" />}
        hint={pushHints[state]}
      >
        <Switch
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
    <Column keep="settings">
      <PageTitle name="Settings" />
      <SettingsSection title="Look">
        <SettingsCard>
          <SettingsRow label="Dark mode" mark={<Moon className={icon} aria-hidden="true" />}>
            <Switch aria-label="Dark mode" checked={isDark} onCheckedChange={() => theme.run()} />
          </SettingsRow>
          <SettingsRow inline label="Text font" mark={<Type className={icon} aria-hidden="true" />}>
            <FaceSelect
              label="Text font"
              value={text}
              faces={textFaces}
              onPick={(face) => pickText.run({ input: face })}
            />
          </SettingsRow>
          <SettingsRow
            inline
            label="Code font"
            mark={<CodeXml className={icon} aria-hidden="true" />}
          >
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
          <SettingsRow
            inline
            label="Recent missions"
            mark={<CalendarDays className={icon} aria-hidden="true" />}
          >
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
          <SettingsRow
            inline
            label="Version"
            mark={<Info className={icon} aria-hidden="true" />}
            hint={
              <span data-version className="tabular-nums">
                {mine || "dev"}
              </span>
            }
          >
            <Button
              className="min-h-11"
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
      <SettingsSection title="Roles">
        <SettingsCard>
          <Row link={{ to: "/settings/role-prompts" }} mark={<FileText className={icon} aria-hidden="true" />}>
            <RowText
              name="Role prompts"
              detail="The text each role starts with, read only."
            />
          </Row>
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
    </Column>
  );
}
