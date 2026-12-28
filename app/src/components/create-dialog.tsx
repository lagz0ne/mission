import { useResource } from "@tinkered/react";
import type { ReactNode } from "react";

import { tap } from "@/components/tap";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

/** The body scrolls independently of the title and actions, even with the keyboard up.
 * The submit button names its form so a second form (New project) can sit beside it. */
export function CreateDialog({
  title,
  description,
  form,
  action,
  busy,
  disabled,
  children,
}: {
  title: string;
  description: string;
  form: string;
  action: string;
  busy: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  const press = useResource(tap);
  return (
    <DialogContent
      initialFocus={false}
      showCloseButton={false}
      data-create={form}
      className="top-[calc(var(--app-h,100dvh)/2)] flex max-h-[calc(var(--app-h,100dvh)-2rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 max-sm:h-[var(--app-h,100dvh)] max-sm:max-h-[var(--app-h,100dvh)] max-sm:max-w-full max-sm:rounded-none sm:max-w-xl"
    >
      <header className="shrink-0 border-b px-4 py-2.5 max-sm:pt-[max(.625rem,env(safe-area-inset-top))] sm:px-5">
        <DialogTitle className="text-sm font-medium">{title}</DialogTitle>
        <DialogDescription className="mt-0.5 text-xs">{description}</DialogDescription>
      </header>
      <div
        data-create-body=""
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3 text-sm break-words sm:px-5 [&>form]:gap-3 [&_label.flex-col]:gap-1 [&>*]:shrink-0 [&_form]:min-w-0 [&_[data-new-project]>summary]:min-h-8 [&_[data-new-project]>summary]:py-1 [&_label]:min-w-0 [&_select]:w-full [&_select]:min-w-0 [&_select]:truncate [&_select]:border [&_select]:bg-transparent [&_select]:text-foreground [&_textarea]:min-h-16 [&_textarea]:resize-y"
      >
        {children}
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/30 px-4 py-2.5 max-sm:pb-[max(.625rem,env(safe-area-inset-bottom))] sm:px-5">
        <DialogClose render={<Button variant="ghost" />}>Close</DialogClose>
        <Button
          ref={press}
          type="submit"
          form={form}
          variant="primary"
          className="min-w-20"
          disabled={busy || disabled}
        >
          {busy ? <Spinner /> : null}
          {action}
        </Button>
      </footer>
    </DialogContent>
  );
}
