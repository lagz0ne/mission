import { AlertDialog as BaseAlert } from "@base-ui/react/alert-dialog";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { resource } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { Globe, Server, Laptop, RotateCw, Trash2 } from "lucide-react";
import { useId, useRef } from "react";

import { MenuItem, RowMenu } from "@/components/row-menu";
import { AddSetting, SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Tip } from "@/components/tip";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

import { bridge } from "./bridge";
import { offSaid } from "./far";
import { addHost, dropHost, hostList, loadHosts, turnHost, type Host } from "./hosts";
import { Row, rowTap, RowText } from "./one-row";
import { serverNames } from "./server-names";

const icon = "size-5 shrink-0 text-muted-foreground";

const states = {
  online: "Online",
  connecting: "Connecting",
  error: "Not answering",
  offline: "Offline",
  disabled: "Off",
};

function HostStatus({ host, off }: { host: Host; off: string }) {
  const names = useResource(serverNames);
  const role = useData(hostList, (list) => names.linked(list.self, list.hosts, host));
  const status = off || !host.enabled ? "disabled" : host.status;

  return (
    <span data-host-status={status} className="block truncate">
      {role && role + " · "}
      {states[status]}
      {host.version && " · Paseo " + host.version}
    </span>
  );
}

export function LocalStatus() {
  const out = useData(bridge.live.reach, (state) => state === "out");
  const version = useData(
    bridge.live.updates,
    (book) => book.places[0]?.items.find((item) => item.name === "Paseo server")?.running,
  );
  return (
    <>
      This server{out && " · Not answering"}
      {version && " · Paseo " + version}
    </>
  );
}

function LocalRow({ name, server }: { name: string; server?: string }) {
  const navigate = useNavigate();
  const link = server ? { to: "/hosts/$server" as const, params: { server } } : undefined;
  const row = (
    <Row link={link} menu={!!link} mark={<Laptop className={icon} />}>
      <RowText name={<span className="block truncate">{name}</span>} detail={<LocalStatus />} />
    </Row>
  );

  return link ? (
    <RowMenu name={name} items={<MenuItem onClick={() => void navigate(link)}>Open</MenuItem>}>
      {row}
    </RowMenu>
  ) : (
    row
  );
}

export const hostNames = resource({
  label: "hosts.names",
  depends: { serverNames },
  factory: ({ serverNames }) => ({
    // Keep pasted addresses and names intact. Translate only the daemon's own wording.
    problem: (message = "") =>
      message
        .replace(/^Host (?=.+ is offline$)/, "Server ")
        .replace(/^Cannot reach host\.$/, "Cannot reach the server."),
    keyOf: (host: Host) =>
      JSON.stringify([
        host.registrationId,
        host.serverId,
        host.serverId ? undefined : host.targetDescription,
      ]),
    nameOf: serverNames.hostName,
  }),
});

/** A registration can exist before Paseo knows its server. Keep the actions on that registration. */
export function HostEntry({ host, off, page }: { host: Host; off: string; page?: boolean }) {
  const confirm = useRef(BaseAlert.createHandle()).current;
  const turn = useRun(turnHost);
  const drop = useRun(dropHost);
  const router = useRouter();

  const registration = host.registrationId;
  const { nameOf, problem } = useResource(hostNames);
  const name = nameOf(host);
  const names = useResource(serverNames);
  const role = useData(hostList, (list) => names.linked(list.self, list.hosts, host));
  const busy = turn.isPending || drop.isPending;
  const change = (on: boolean) => turn.run({ input: { registration, on } });

  const error =
    turn.data?.kind === "failed"
      ? turn.data.error
      : drop.data?.kind === "failed"
        ? drop.data.error
        : "";

  const remove = () => {
    const here = router.history.location;
    void drop.runAsync({ input: { registration } }).then((done) => {
      if (page && done.kind === "removed" && router.history.location === here) {
        void router.navigate({ to: "/settings", replace: true });
      }
    });
  };

  const actions = { host, off, busy, change, name };

  return (
    <AlertDialog handle={confirm}>
      {page ? (
        <HostControls {...actions} />
      ) : (
        <HostRow {...actions} ask={() => confirm.open(null)} />
      )}
      {error ? (
        <p role="alert" className="px-4 py-2 text-sm text-destructive">
          {problem(error)}
        </p>
      ) : null}
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            Remove {[name, role].filter(Boolean).join(" · ")}?
          </AlertDialogTitle>
          <AlertDialogDescription className="wrap-anywhere">
            {host.targetDescription}. Paseo lets it go and forgets it. Its agents and files stay on
            it. You can add it again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11!">Keep</AlertDialogCancel>
          <AlertDialogCancel className="min-h-11!" variant="danger" onClick={remove}>
            Remove
          </AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

type HostActions = {
  host: Host;
  off: string;
  busy: boolean;
  change: (on: boolean) => void;
  name: string;
};

function HostControls({ host, off, busy, change, name }: HostActions) {
  const { problem } = useResource(hostNames);
  return (
    <SettingsCard>
      <SettingsRow
        inline
        label="Connection"
        mark={<Server className={icon} />}
        hint={<HostStatus host={host} off={off} />}
      >
        <Switch
          aria-label={`Connect to ${name}`}
          checked={host.enabled && !off}
          disabled={busy || !!off}
          onCheckedChange={change}
        />
      </SettingsRow>
      <SettingsRow
        label="Address"
        mark={<Globe className={icon} />}
        hint={host.targetDescription}
        error={problem(host.error?.message)}
      />
      <AlertDialogTrigger
        className={rowTap + " text-destructive"}
        disabled={busy}
        aria-label={`Remove ${name}`}
      >
        <Trash2 className="size-5" />
        Remove
      </AlertDialogTrigger>
    </SettingsCard>
  );
}

function HostRow({ host, off, busy, change, name, ask }: HostActions & { ask: () => void }) {
  const description = useId();
  const navigate = useNavigate();
  const registration = host.registrationId;
  const link = {
    to: "/hosts/$server" as const,
    params: { server: host.serverId || "pending" },
    search: { registration },
  };

  return (
    <div data-host={registration}>
      <RowMenu
        name={name}
        items={
          <>
            <MenuItem onClick={() => void navigate(link)}>Open</MenuItem>
            <MenuItem disabled={busy || !!off} onClick={() => change(!host.enabled)}>
              {host.enabled && !off ? "Turn off" : "Turn on"}
            </MenuItem>
            <MenuItem danger disabled={busy} onClick={ask}>
              Remove
            </MenuItem>
          </>
        }
      >
        <Row
          link={link}
          menu
          description={description}
          label={`Open ${name}`}
          mark={<Server className={icon} />}
        >
          <RowText
            name={<span className="block truncate">{name}</span>}
            detail={
              <span id={description}>
                <HostStatus host={host} off={off} />
              </span>
            }
          />
        </Row>
      </RowMenu>
    </div>
  );
}

/** A host by its connection, and a name for it if you like; the daemon connects to it. */
function AddHost() {
  const add = useRun(addHost);
  const { problem } = useResource(hostNames);
  const failed = add.data?.kind === "failed" ? add.data.error : "";
  return (
    <form
      aria-label="Add a server"
      className="flex flex-col gap-2 px-3 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const connection = fields.get("connection");
        const label = fields.get("label");

        void add
          .runAsync({
            input: {
              connection: typeof connection === "string" ? connection : "",
              label: typeof label === "string" ? label : "",
            },
          })
          .then((done) => done.kind === "added" && form.reset());
      }}
    >
      <div className="flex gap-2 max-sm:flex-col">
        <Input
          name="connection"
          required
          aria-label="Connection"
          placeholder="Connection"
          autoComplete="off"
          className="sm:flex-[2]"
        />
        <Input
          name="label"
          aria-label="Name"
          placeholder="Name (optional)"
          autoComplete="off"
          className="sm:flex-1"
        />
        <Button
          type="submit"
          variant="primary"
          className="self-start max-sm:w-full"
          disabled={add.status === "pending"}
        >
          {add.status === "pending" ? <Spinner /> : null}
          Connect
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-xs text-destructive">
          {problem(failed)}
        </p>
      ) : null}
    </form>
  );
}

/** The Hosts section of Settings: this Paseo first, then each host added to it, then a way to add one. */
export function HostsSection() {
  const list = useData(hostList);
  const read = useRun(loadHosts);
  const { keyOf, problem } = useResource(hostNames);
  const offIn = useResource(offSaid);
  const known = useData(bridge.live.farReach);

  return (
    <SettingsSection
      title="Servers"
      trailing={
        <Tip label="Read the servers again">
          <Button
            size="icon"
            className="-my-2 size-11 min-h-11 min-w-11"
            variant="ghost"
            aria-label="Read the servers again"
            disabled={list.state === "loading"}
            onClick={() => read.run({ input: {} })}
          >
            {list.state === "loading" ? <Spinner /> : <RotateCw />}
          </Button>
        </Tip>
      }
    >
      {list.state === "failed" ? (
        <p role="alert" className="text-xs text-destructive">
          Could not read the servers: {problem(list.error)}
        </p>
      ) : null}
      <SettingsCard>
        {list.self ? <LocalRow name={list.self} server={list.selfId} /> : null}
        {list.hosts.map((one) => (
          <HostEntry key={keyOf(one)} host={one} off={offIn(known, one.serverId)} />
        ))}
        <AddSetting kind="host">
          <p className="px-3 text-xs text-muted-foreground">
            Use ssh://server or a pairing link from <code>paseo pair</code>.
          </p>
          <AddHost />
        </AddSetting>
      </SettingsCard>
    </SettingsSection>
  );
}
