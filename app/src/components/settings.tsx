import type { ReactNode } from "react";

// Settings rows, one look for Mission's own settings and a plugin's (the kit's `Settings*`).

type SectionProps = { title: string; info?: string; trailing?: ReactNode; children?: ReactNode };

/** A titled group of settings. */
export function SettingsSection({ title, info, trailing, children }: SectionProps) {
  return (
    <section className="flex min-w-0 flex-col gap-2 wrap-anywhere">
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
  return <div className="divide-y rounded-md border bg-card">{children}</div>;
}

export type SettingsRowProps = {
  label: string;
  hint?: string;
  error?: string;
  children?: ReactNode;
};

/** Let wider controls move below the label when there isn't room to read both. */
export function SettingsRow({ label, hint, error, children }: SettingsRowProps) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2 wrap-anywhere [&>select]:max-w-full max-sm:[&>input]:h-10 max-sm:[&>input]:max-w-full max-sm:[&>select]:h-10 max-sm:[&>select]:text-base max-sm:[&>button[data-slot=button]]:min-h-10 max-sm:[&_[data-slot=switch]]:after:-inset-y-3">
      <div className="min-w-0 flex-[1_1_10rem]">
        <div className="text-sm">{label}</div>
        {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </div>
      {children}
    </div>
  );
}
