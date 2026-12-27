import { useData, useResource } from "@tinkered/react";

import { CopyButton } from "@/components/copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { pairPanel, signInDialog } from "./pair-dialog";

function Challenge({ device }: { device: boolean }) {
  const flow = useResource(signInDialog);
  return (
    <>
      <div className="flex gap-2">
        <Button
          variant="primary"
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
            flow.finish();
          }}
        >
          <label htmlFor="approval-code">Paste the code</label>
          <Input
            id="approval-code"
            className="min-h-11!"
            required
            type="password"
            autoComplete="off"
            maxLength={4096}
            ref={(node) => {
              if (node) node.value = flow.draft();
            }}
            onChange={(e) => flow.edit(e.currentTarget.value)}
          />
          <Button type="submit" className="min-h-11!" variant="pick">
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
      <DialogContent data-left-out="" data-pair="" className="grid-cols-1 gap-4">
        <DialogTitle className="text-lg">Sign in</DialogTitle>
        {view.ready ? (
          <Challenge device={!!view.device} />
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
          <Button className="min-h-11!" onClick={flow.retry}>
            Get a new link
          </Button>
        ) : null}
        <Button variant={done ? "primary" : "plain"} className="min-h-11!" onClick={flow.close}>
          {done ? "Done" : "Cancel"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
