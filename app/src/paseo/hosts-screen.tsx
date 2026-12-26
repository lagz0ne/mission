import { Link } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { cn } from "cn";
import { ChevronRight, RotateCw, Trash2 } from "lucide-react";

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
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

import { bridge } from "./bridge";
import { offSaid } from "./far";
import { addHost, dropHost, hostList, loadHosts, turnHost, type Host } from "./hosts";

// Settings > Hosts: the machines this Paseo reaches, as `paseo host ls` lists them (src/paseo/hosts.ts). Each says how
// it is now (a dot and a word), and can be turned off or removed; a host is added by its connection.

/** How a host is, in a dot of the road's colours: online as done, connecting as now, failed as an ask. */
const dots = {
  online: "bg-leg-done",
  connecting: "bg-leg-now",
  error: "bg-signal",
  offline: "bg-signal",
  disabled: "border border-leg-next",
} as const;

/**
 * One host: its name, where it is, how it is now; a switch connects it or lets it go; remove forgets it. `off`: it was
 * switched off for good, so nothing connects it: the config's word would have to go first.
 */
function HostRow({ host, hint, off }: { host: Host; hint: string; off: boolean }) {
  const turn = useRun(turnHost);
  const drop = useRun(dropHost);

  const name = host.label ?? host.targetDescription;
  // what a turn or a remove said, when it failed; else what the daemon says of the host
  const said = turn.data?.kind === "failed" ? turn.data : drop.data;
  const busy = [turn.status, drop.status].includes("pending");
  return (
    <div data-host={host.registrationId}>
      <SettingsRow
        label={name}
        hint={hint}
        error={said?.kind === "failed" ? said.error : host.error?.message}
      >
        <span className="flex shrink-0 items-center gap-3 max-sm:w-full">
          <span
            data-host-status={host.status}
            className="mr-auto flex items-center gap-1.5 font-mono text-xs text-muted-foreground"
          >
            <span aria-hidden="true" className={cn("size-2 rounded-full", dots[host.status])} />
            {host.status}
          </span>
          <OpenHost host={host} name={name} />
          <Switch
            size="sm"
            aria-label={`Connect to ${name}`}
            checked={host.enabled}
            disabled={busy || off}
            onCheckedChange={(on) => turn.run({ input: { registration: host.registrationId, on } })}
          />
          <AlertDialog>
            <Tip label={`Remove ${name}`}>
              <AlertDialogTrigger
                render={
                  <Button
                    size="icon-compact"
                    variant="ghost"
                    aria-label={`Remove ${name}`}
                    disabled={busy}
                  />
                }
              >
                <Trash2 />
              </AlertDialogTrigger>
            </Tip>
            <AlertDialogContent size="sm">
              <AlertDialogHeader>
                <AlertDialogTitle className="wrap-anywhere">Remove {name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Paseo lets it go and forgets it. Its agents and files stay on it; add it again any
                  time.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep</AlertDialogCancel>
                <AlertDialogCancel
                  variant="danger"
                  onClick={() => drop.run({ input: { registration: host.registrationId } })}
                >
                  Remove
                </AlertDialogCancel>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </span>
      </SettingsRow>
    </div>
  );
}

/** An online host opens whole: its workspaces and agents, read through the daemon. */
function OpenHost({ host, name }: { host: Host; name: string }) {
  return host.serverId && host.status === "online" ? (
    <Tip label={`Open ${name}`}>
      <Link
        to="/hosts/$server"
        params={{ server: host.serverId }}
        aria-label={`Open ${name}`}
        className={buttonVariants({ size: "icon-compact", variant: "ghost" })}
      >
        <ChevronRight />
      </Link>
    </Tip>
  ) : null;
}

/** A host by its connection, and a name for it if you like; the daemon connects to it. */
function AddHost() {
  const add = useRun(addHost);
  const failed = add.data?.kind === "failed" ? add.data.error : "";
  return (
    <form
      aria-label="Add a host"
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
          {failed}
        </p>
      ) : null}
    </form>
  );
}

/** The Hosts section of Settings: this Paseo first, then each host added to it, then a way to add one. */
export function HostsSection() {
  const list = useData(hostList);
  const read = useRun(loadHosts);
  const offIn = useResource(offSaid);
  const known = useData(bridge.live.farReach);

  return (
    <SettingsSection
      title="Hosts"
      trailing={
        <Tip label="Read the hosts again">
          <Button
            size="icon-compact"
            variant="ghost"
            aria-label="Read the hosts again"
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
          Could not read the hosts: {list.error}
        </p>
      ) : null}
      <SettingsCard>
        {list.self ? (
          <SettingsRow inline label={list.self}>
            <span className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
              <span aria-hidden="true" className="size-2 rounded-full bg-leg-done" />
              This server
            </span>
          </SettingsRow>
        ) : null}
        {list.hosts.map((one) => (
          <HostRow
            key={one.registrationId}
            host={one}
            off={offIn(known, one.serverId) !== ""}
            // that it was switched off; else where it is, when it has a name of its own, and its Paseo's version
            hint={
              offIn(known, one.serverId) ||
              [one.label && one.targetDescription, one.version && `Paseo ${one.version}`]
                .filter(Boolean)
                .join(" · ")
            }
          />
        ))}
        <AddSetting kind="host">
          <p className="px-3 text-xs text-muted-foreground">
            Use ssh://host or a pairing link from <code>paseo pair</code>.
          </p>
          <AddHost />
        </AddSetting>
      </SettingsCard>
    </SettingsSection>
  );
}
