import { cn } from "cn";
import { Check, Copy } from "lucide-react";
import type { ReactNode } from "react";

// Copy what a person would paste somewhere else (the human, 12-16: "codeblock and meant to be copyable, some other
// places should be so as well"), as shadcn's and Vercel's code blocks do: a quiet button, "Copied" for a moment after.

/** How long the button says Copied. */
const said = 1500;

/** Each button's timer: a second press starts the moment again, so the first one's end does not cut it short. */
const timers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

/** Each button's frame that says it to a screen reader: the next press and the moment's end cancel it. */
const frames = new WeakMap<HTMLButtonElement, number>();

/**
 * A button that copies `text` (read when pressed, from the button): navigator.clipboard where the page has it, else
 * (a page on plain http) a hidden field and the copy command, in the click's own task. When the clipboard refuses, the
 * copy command is tried too, but after the await: a browser that lets it copy only in the click's own task (Safari)
 * refuses it as well, so that is no sure fallback. It says "Copied" a moment, or "Not copied" when neither worked, on the button and to a screen reader (a status beside it, not in its
 * name); `data-copied` or `data-failed` is set meanwhile, for its look.
 */
export function CopyButton({
  text,
  label,
  className,
  children,
}: {
  text: (button: HTMLButtonElement) => string;
  label: string;
  className?: string;
  /** a word on the button, where it is the thing to press: "Copied" takes its place for the moment */
  children?: ReactNode;
}) {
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
          // with no clipboard API (plain http), no await before the copy command: a browser lets it copy only in
          // the click's own task
          const copied = navigator.clipboard
            ? await navigator.clipboard.writeText(value).then(
                () => true,
                () => false,
              )
            : false;

          /** The copy command, through a hidden field it focuses and selects; then focus goes back to the button. */
          const byCommand = () => {
            const field = document.createElement("textarea");
            field.value = value;
            field.setAttribute("readonly", "");
            field.className = "fixed top-0 left-0 opacity-0";

            document.body.append(field);
            field.focus();
            field.select();
            const done = document.execCommand("copy");

            field.remove();
            button.focus();
            return done;
          };
          const ok = copied === true || byCommand();

          // say how it went for a moment, on the button and in its status
          const shown = button.querySelector("[data-copy-said]");
          const status = button.nextElementSibling;
          const word = ok ? "Copied" : "Not copied";
          clearTimeout(timers.get(button));
          cancelAnimationFrame(frames.get(button) ?? 0);
          delete button.dataset.copied;
          delete button.dataset.failed;

          // the word on the button at once; the status cleared, then said on the next frame, so a screen reader
          // announces a second press again
          button.dataset[ok ? "copied" : "failed"] = "";
          if (shown) shown.textContent = word;
          if (status) status.textContent = "";
          frames.set(
            button,
            requestAnimationFrame(() => {
              if (status) status.textContent = word;
            }),
          );
          timers.set(
            button,
            setTimeout(() => {
              cancelAnimationFrame(frames.get(button) ?? 0);
              delete button.dataset.copied;
              delete button.dataset.failed;
              for (const one of [shown, status]) if (one) one.textContent = "";
            }, said),
          );
        }}
      >
        <Copy aria-hidden="true" className="size-3.5 group-data-copied/copy:hidden" />
        <Check aria-hidden="true" className="hidden size-3.5 group-data-copied/copy:block" />
        {children ? (
          <span
            aria-hidden="true"
            className="group-data-copied/copy:hidden group-data-failed/copy:hidden"
          >
            {children}
          </span>
        ) : null}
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
