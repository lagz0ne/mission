import { Plus } from "lucide-react";
import type { ReactNode } from "react";

// Settings rows, one look for Mission's own settings and a plugin's (the kit's `Settings*`).

type SectionProps = { title: string; info?: string; trailing?: ReactNode; children?: ReactNode };

/** A titled group of settings. */
export function SettingsSection({ title, info, trailing, children }: SectionProps) {
  return (
    <section data-settings-section className="flex min-w-0 flex-col gap-1.5 wrap-anywhere">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        {trailing}
      </div>
      {info ? <p className="text-xs text-muted-foreground">{info}</p> : null}
      {children}
    </section>
  );
}

/** The rows of a group, in one bordered list. */
export function SettingsCard({ children }: { children?: ReactNode }) {
  return (
    <div data-settings-card className="divide-y rounded-md border bg-card">
      {children}
    </div>
  );
}

export type SettingsRowProps = {
  label: string;
  inline?: boolean;
  hint?: string;
  error?: string;
  children?: ReactNode;
};

/** Let wider controls move below the label when there isn't room to read both. */
export function SettingsRow({ label, hint, error, children, inline }: SettingsRowProps) {
  return (
    <div
      data-settings-row
      data-inline={inline ? "" : undefined}
      className="flex min-h-10 max-sm:min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1 wrap-anywhere max-sm:[&>input]:max-w-full max-sm:[&_[data-slot=switch]]:after:-inset-y-3"
    >
      <div className={inline ? "min-w-0 flex-1" : "min-w-0 flex-[1_1_10rem]"}>
        <div className="text-sm">{label}</div>
        {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </div>
      {children}
    </div>
  );
}

/** Creation fields stay mounted so opening a different row keeps the draft. */
export function AddSetting({ kind, children }: { kind: "host" | "profile"; children: ReactNode }) {
  return (
    <details data-add={kind} className="group/add">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 min-h-10 text-sm text-primary hover:bg-accent focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <Plus aria-hidden="true" className="size-4 group-open/add:rotate-45" />
        Add {kind}
      </summary>
      {children}
    </details>
  );
}
