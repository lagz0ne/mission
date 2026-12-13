import type { ReactNode } from "react";

// Settings rows, one look for Mission's own settings and a plugin's (the kit's `Settings*`).

type SectionProps = { title: string; info?: string; trailing?: ReactNode; children?: ReactNode };

/** A titled group of settings. */
export function SettingsSection({ title, info, trailing, children }: SectionProps) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4">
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

/** One setting: its label, a hint or an error under it, its control on the right. */
export function SettingsRow({ label, hint, error, children }: SettingsRowProps) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-4 px-3 py-2">
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </div>
      {children}
    </div>
  );
}
