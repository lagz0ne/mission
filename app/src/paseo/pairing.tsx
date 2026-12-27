import { useData, useResource } from "@tinkered/react";

import { CopyButton } from "@/components/copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { loginBook, overviewBook } from "./account-logins";
import { type Panel, pairPanel, signInDialog } from "./pair-dialog";
import { serverNames } from "./server-names";

function PairContent({ view }: { view: Panel }) {
  const flow = useResource(signInDialog);
  const { id, server, label, machine } = flow.current();
  const overview = useData(overviewBook);
  const book = useData(loginBook);

  const reads = [overview, book].filter((read) => read.kind === "read");
  const here = server ?? reads.find((read) => read.home)?.home;
  const rows = reads.flatMap((read) => read.logins);
  const own = rows.find((row) => row.places.some((p) => p.server === here && p.provider === id));
  const at = own?.places.find((p) => p.server === here && p.provider === id);
  const duplicate = () =>
    view.email &&
    rows.some(
      (row) =>
        row.kind === "subscription" &&
        row.harness === (own?.harness ?? "claude") &&
        row.places.some(
          (p) =>
            p.server === here &&
            p.provider !== id &&
            p.signInLabel?.toLowerCase() === view.email?.toLowerCase(),
        ),
    );

  const name = () => at?.signInLabel || at?.profileLabel || label || id;
  // The add picker uses the management book, even if another overview is already in memory.
  const directory = [book, overview]
    .filter((read) => read.kind === "read")
    .find((read) => read.servers.length > 1);
  const names = useResource(serverNames);
  const where = () => {
    const place =
      machine ||
      (directory && (directory.servers.find((s) => s.server === here)?.name || at?.serverName));
    return here && place ? names.label(directory, here, place) : place;
  };
  const location = where();
  return (
    <>
      <DialogTitle className="text-lg leading-snug wrap-anywhere">
        Sign in to {name()}
        {location ? " on " + location : ""}
      </DialogTitle>
      <PairMessage view={view} account={at?.signInLabel} />
      {duplicate() ? (
        <>
          <p>This account is also used by another profile on this server.</p>
          <Button className="min-h-11!" variant="plain" onClick={flow.retry}>
            Sign in again
          </Button>
        </>
      ) : null}
    </>
  );
}

function PairMessage({ view, account }: { view: Panel; account?: string }) {
  return view.ready ? (
    <Challenge account={account} device={!!view.device} filled={!!view.filled} />
  ) : (
    <p
      role={view.phase === "failed" ? "alert" : "status"}
      className="flex items-center gap-2 wrap-anywhere"
    >
      {view.phase === "waiting" ? <Spinner /> : null}
      {view.message}
    </p>
  );
}

function Challenge({
  account,
  device,
  filled,
}: {
  account?: string;
  device: boolean;
  filled: boolean;
}) {
  const flow = useResource(signInDialog);
  return (
    <>
      <div className="grid gap-1">
        <Button
          variant={filled ? "plain" : "primary"}
          className="min-h-11! flex-1"
          onClick={() => window.open(flow.link(), "_blank", "noopener,noreferrer")}
        >
          Open the sign-in page
        </Button>
        {account ? <p className="wrap-anywhere">Use {account}.</p> : null}
        <div className="flex items-center text-sm text-muted-foreground">
          <CopyButton
            className="-ml-1.5 h-11 text-sm text-foreground"
            text={flow.link}
            label="Copy the link"
          >
            Copy the link
          </CopyButton>
          for a private window.
        </div>
      </div>
      {device ? (
        <div className="flex flex-col gap-2">
          <p>Enter this code on the sign-in page.</p>
          <div className="flex items-center rounded-md bg-muted px-3">
            <input
              aria-label="Device code"
              readOnly
              ref={(node) => {
                if (node) node.value = flow.device();
              }}
              className="min-w-0 flex-1 select-all bg-transparent font-mono text-2xl! tracking-wider"
            />
            <CopyButton className="size-11 justify-center" text={flow.device} label="Copy code" />
          </div>
          <p role="status" className="text-muted-foreground">
            Waiting for approval…
          </p>
        </div>
      ) : (
        <form
          className="grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            flow.finish(e.currentTarget.querySelector("input")?.value ?? "");
          }}
        >
          <label htmlFor="approval-code">Paste the code</label>
          <Input
            id="approval-code"
            className="min-h-11!"
            required
            type="text"
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            maxLength={4096}
            ref={(node) => {
              if (node && node.value !== flow.draft()) node.value = flow.draft();
            }}
            onChange={(e) => flow.edit(e.currentTarget.value)}
          />
          <Button
            type="submit"
            className="min-h-11!"
            disabled={!filled}
            variant={filled ? "primary" : "plain"}
          >
            Finish
          </Button>
        </form>
      )}
    </>
  );
}

function Sharing({ view }: { view: Panel }) {
  const flow = useResource(signInDialog);
  if (!view.sharing) return null;
  return (
    <>
      <p role="status" className="text-sm text-muted-foreground">
        {view.sharing}
      </p>
      <Button variant="plain" className="min-h-11!" onClick={flow.share}>
        Try again
      </Button>
    </>
  );
}

export function PairDialog() {
  const flow = useResource(signInDialog);
  const view = useData(pairPanel);
  if (!view) {
    return (
      <span
        hidden
        ref={(node) => {
          if (node) flow.resume();
        }}
      />
    );
  }
  const done = view.phase === "finished";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) flow.close();
      }}
    >
      <DialogContent
        data-left-out=""
        data-pair=""
        showCloseButton={false}
        className="top-[calc(var(--app-h,100dvh)/2)] max-h-[calc(var(--app-h,100dvh)-1rem)] grid-cols-1 gap-2 overflow-y-auto p-4"
      >
        <PairContent view={view} />
        <Sharing view={view} />
        {view.phase === "unconfirmed" ? (
          <Button variant="primary" className="min-h-11!" onClick={flow.check}>
            Check again
          </Button>
        ) : null}
        {view.phase === "failed" || view.phase === "unconfirmed" ? (
          <Button
            variant={view.phase === "failed" ? "primary" : "plain"}
            className="min-h-11!"
            onClick={flow.retry}
          >
            Get a new link
          </Button>
        ) : null}
        <Button variant={done ? "primary" : "ghost"} className="min-h-11!" onClick={flow.close}>
          {done ? "Done" : "Cancel"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
