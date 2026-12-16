import { cn } from "cn";
import { Check, Copy } from "lucide-react";
import type { ReactNode } from "react";

// Copy what a person would paste somewhere else (the human, 12-16: "codeblock and meant to be copyable, some other
// places should be so as well"), as shadcn's and Vercel's code blocks do: a quiet button, "Copied" for a moment after.

/** How long the button says Copied. */
const said = 1500;

/**
 * A button that copies `text` (read when pressed, from the button): navigator.clipboard where the page may use it,
 * else a hidden field and the copy command (a page on plain http, or a browser that refuses). It says "Copied" a
 * moment, to the eye and to a screen reader (role status); `data-copied` is set meanwhile, for its look.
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
  return (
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
        if (!copied) {
          const field = document.createElement("textarea");
          field.value = value;
          field.setAttribute("readonly", "");
          field.className = "fixed top-0 left-0 opacity-0";

          document.body.append(field);
          field.select();
          document.execCommand("copy");

          field.remove();
        }

        const status = button.querySelector("[role='status']");
        button.dataset.copied = "";
        if (status) status.textContent = "Copied";
        setTimeout(() => {
          delete button.dataset.copied;
          if (status) status.textContent = "";
        }, said);
      }}
    >
      <Copy aria-hidden="true" className="size-3.5 group-data-copied/copy:hidden" />
      <Check aria-hidden="true" className="hidden size-3.5 group-data-copied/copy:block" />
      <span role="status" className="empty:hidden" />
    </button>
  );
}

/**
 * A block to copy whole (a code block, a tool's output): its copy button sits at its top right, seen on hover or focus,
 * and always on a touch screen, where nothing hovers. `top`: the button's offset, past a margin the block has.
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
    <div data-copy-block className="group/code relative">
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
          "absolute right-1.5 bg-muted opacity-0 group-focus-within/code:opacity-100 group-hover/code:opacity-100 data-copied:opacity-100 pointer-coarse:opacity-100",
          top,
        )}
      />
    </div>
  );
}
