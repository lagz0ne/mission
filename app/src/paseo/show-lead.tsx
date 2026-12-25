import { useData, useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import { dropShown, putShown, shown, type Shown } from "./show";

/**
 * What goes to this chat, for the human to look at first: the picture of the view, and the facts under it. Put it in
 * the message, or shut it and nothing goes. It stands beside the chat's menu, which has shut by then.
 */
export function ShowDialog({ agent }: { agent: string }) {
  const one = useData(shown, (now) => (now?.agent === agent ? now : null));
  const drop = useRun(dropShown);
  const put = useRun(putShown);
  return (
    <Dialog open={one !== null} onOpenChange={(open) => (open ? undefined : drop.run())}>
      {one ? (
        <DialogContent data-show className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>What you see now</DialogTitle>
          </DialogHeader>
          <Picture one={one} />
          <pre className="max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {one.text}
          </pre>
          <DialogFooter>
            <Button
              type="button"
              variant="primary"
              className="max-sm:h-11"
              disabled={one.drawing}
              onClick={() => put.run()}
            >
              Add to the message
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

/** The picture, whole; its place while the server draws it; or why there is none. */
function Picture({ one }: { one: Shown }) {
  if (one.picture) {
    return (
      <img
        src={"data:image/png;base64," + one.picture()}
        alt="The view now"
        className="max-h-[50dvh] w-full rounded-md border object-contain"
      />
    );
  }
  return one.drawing ? (
    <div
      role="status"
      aria-label="Drawing the picture"
      className="grid h-40 place-items-center rounded-md border"
    >
      <Spinner />
    </div>
  ) : (
    <p role="alert" className="text-sm text-destructive">
      No picture: {one.why}
    </p>
  );
}
