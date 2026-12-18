import type { ReactNode } from "react";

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
  return (
    <DialogContent
      initialFocus={false}
      showCloseButton={false}
      data-create={form}
      className="top-[calc(var(--app-h,100dvh)/2)] flex max-h-[calc(var(--app-h,100dvh)-2rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 max-sm:h-[var(--app-h,100dvh)] max-sm:max-h-[var(--app-h,100dvh)] max-sm:max-w-full max-sm:rounded-none sm:max-w-xl"
    >
      <header className="shrink-0 border-b px-5 py-4 max-sm:pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        <DialogDescription className="mt-1 text-sm">{description}</DialogDescription>
      </header>
      <div
        data-create-body=""
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-5 break-words sm:px-6 [&>*]:shrink-0 [&_form]:min-w-0 [&_label]:min-w-0 [&_select]:w-full [&_select]:min-w-0 [&_select]:truncate [&_select]:rounded-md [&_select]:border [&_select]:bg-background [&_select]:px-3 [&_select]:text-foreground [&_textarea]:min-h-24 [&_textarea]:resize-y [&_input:not([type=radio])]:min-h-10 [&_select]:min-h-10 max-sm:[&_input]:text-base max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base"
      >
        {children}
      </div>
      <footer className="flex shrink-0 items-center justify-end gap-3 border-t bg-muted/30 px-5 py-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
        <DialogClose render={<Button variant="ghost" size="lg" />}>Close</DialogClose>
        <Button
          type="submit"
          form={form}
          variant="primary"
          size="lg"
          className="min-w-28 max-sm:flex-1"
          disabled={busy || disabled}
        >
          {busy ? <Spinner /> : null}
          {action}
        </Button>
      </footer>
    </DialogContent>
  );
}
