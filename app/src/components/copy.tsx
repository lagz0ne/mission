import { cn } from "cn";
import { Check, Copy } from "lucide-react";
import type { ReactNode } from "react";

// Copy what a person would paste somewhere else (the human, 12-16: "codeblock and meant to be copyable, some other
// places should be so as well"), as shadcn's and Vercel's code blocks do: a quiet button, "Copied" for a moment after.

/** How long the button says Copied. */
const said = 1500;

/** Each button's timer: a second press starts the moment again, so the first one's end does not cut it short. */
const timers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

/**
 * A button that copies `text` (read when pressed, from the button): navigator.clipboard where the page may use it,
 * else a hidden field and the copy command (a page on plain http, or a browser that refuses). It says "Copied" a
 * moment, or "Not copied" when neither worked, on the button and to a screen reader (a status beside it, not in its
 * name); `data-copied` or `data-failed` is set meanwhile, for its look.
 */
export function CopyButton({
  text,
  label,
  className,
}: {
  text: (button: HTMLButtonElement) => string;
  label: string;
  className?: string;
}) {
  /** The copy command, through a hidden field it focuses and selects; then focus goes back to the button. */
  const byCommand = (button: HTMLButtonElement, value: string) => {
    const field = document.createElement("textarea");
    field.value = value;
    field.setAttribute("readonly", "");
    field.className = "fixed top-0 left-0 opacity-0";

    document.body.append(field);
    field.focus();
    field.select();
    const ok = document.execCommand("copy");

    field.remove();
    button.focus();
    return ok;
  };

  /** Says how it went for a moment, on the button and in its status. */
  const say = (button: HTMLButtonElement, ok: boolean) => {
    const words = [button.querySelector("[data-copy-said]"), button.nextElementSibling];
    const show = (word: string) => {
      for (const one of words) if (one) one.textContent = word;
    };
    clearTimeout(timers.get(button));
    delete button.dataset.copied;
    delete button.dataset.failed;

    // cleared, then said on the next frame: a screen reader announces a second press again
    button.dataset[ok ? "copied" : "failed"] = "";
    show("");
    requestAnimationFrame(() => show(ok ? "Copied" : "Not copied"));
    timers.set(
      button,
      setTimeout(() => {
        delete button.dataset.copied;
        delete button.dataset.failed;
        show("");
      }, said),
    );
  };

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        data-copy
        className={cn(
          "group/copy inline-flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
          className,
        )}
        onClick={async (event) => {
          const button = event.currentTarget;
          const value = text(button);
          const copied = await navigator.clipboard?.writeText(value).then(
            () => true,
            () => false,
          );
          say(button, copied === true || byCommand(button, value));
        }}
      >
        <Copy aria-hidden="true" className="size-3.5 group-data-copied/copy:hidden" />
        <Check aria-hidden="true" className="hidden size-3.5 group-data-copied/copy:block" />
        <span data-copy-said aria-hidden="true" className="empty:hidden" />
      </button>
      <span role="status" className="sr-only" />
    </>
  );
}

/**
 * A block to copy whole (a code block, a tool's output): its copy button sits at its top right, seen on hover or focus,
 * and always on a touch screen, where nothing hovers (there the block keeps room for it at its right). `top`: the button's offset, past a margin the block has.
 */
export function CopyBlock({
  children,
  label,
  top = "top-1.5",
}: {
  children: ReactNode;
  label: string;
  top?: string;
}) {
  return (
    // on a touch screen the button always shows: the block's text keeps clear of it
    <div data-copy-block className="group/code relative pointer-coarse:[&_pre]:pr-12">
      {children}
      <CopyButton
        label={label}
        text={(button) =>
          (button.closest("[data-copy-block]")?.querySelector("pre")?.textContent ?? "").replace(
            /\n$/,
            "",
          )
        }
        className={cn(
          "absolute right-1.5 bg-muted opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100 data-copied:opacity-100 data-failed:opacity-100 pointer-coarse:opacity-100",
          top,
        )}
      />
    </div>
  );
}
