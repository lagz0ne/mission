import { useData, useResource } from "@tinkered/react";

import { CopyButton } from "@/components/copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { loginBook, overviewBook } from "./account-logins";
import { pairPanel, signInDialog } from "./pair-dialog";
import { serverNames } from "./server-names";

function PairTitle() {
  const { id, server, label, machine } = useResource(signInDialog).current();
  const overview = useData(overviewBook);
  const book = useData(loginBook);

  const reads = [overview, book].filter((read) => read.kind === "read");
  const here = server ?? reads.find((read) => read.home)?.home;
  const at = reads
    .flatMap((read) => read.logins.flatMap((login) => login.places))
    .find((p) => p.server === here && p.provider === id);

  const name = () => at?.signInLabel || at?.profileLabel || label || id;
  // The add picker uses the management book, even if another overview is already in memory.
  const many = [book, overview].find((read) => read.kind === "read" && read.servers.length > 1);
  const directory = many?.kind === "read" ? many : undefined;
  const names = useResource(serverNames);
  const where = () => {
    const place =
      machine ||
      (directory && (directory.servers.find((s) => s.server === here)?.name || at?.serverName));
    return here && place ? names.label(directory, here, place) : place;
  };
  const location = where();
  return (
    <DialogTitle className="text-lg leading-snug wrap-anywhere">
      Sign in to {name()}
      {location ? " on " + location : ""}
    </DialogTitle>
  );
}

function Challenge({ device, filled }: { device: boolean; filled: boolean }) {
  const flow = useResource(signInDialog);
  return (
    <>
      <div className="flex gap-2">
        <Button
          variant={filled ? "plain" : "primary"}
          className="min-h-11! flex-1"
          onClick={() => window.open(flow.link(), "_blank", "noopener,noreferrer")}
        >
          Open the sign-in page
        </Button>
        <CopyButton className="size-11 justify-center" text={flow.link} label="Copy link" />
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
        className="top-[calc(var(--app-h,100dvh)/2)] max-h-[calc(var(--app-h,100dvh)-1rem)] grid-cols-1 gap-3 overflow-y-auto"
      >
        <PairTitle />
        {view.ready ? (
          <Challenge device={!!view.device} filled={!!view.filled} />
        ) : (
          <p
            role={view.phase === "failed" ? "alert" : "status"}
            className="flex items-center gap-2 wrap-anywhere"
          >
            {view.phase === "waiting" ? <Spinner /> : null}
            {view.message}
          </p>
        )}
        {view.phase === "failed" ? (
          <Button variant="primary" className="min-h-11!" onClick={flow.retry}>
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
