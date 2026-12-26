import { Plus } from "lucide-react";
import type { ReactNode } from "react";

import { group, rowBox, rowTap, SectionTitle } from "@/paseo/one-row";

// Settings rows, one look for Mission's own settings and a plugin's (the kit's `Settings*`).

type SectionProps = { title: string; info?: string; trailing?: ReactNode; children?: ReactNode };

/** A titled group of settings. */
export function SettingsSection({ title, info, trailing, children }: SectionProps) {
  return (
    <section data-settings-section className="min-w-0 wrap-anywhere">
      <SectionTitle trailing={trailing}>{title}</SectionTitle>
      {info ? <p className="mb-3 text-sm text-muted-foreground">{info}</p> : null}
      {children}
    </section>
  );
}

/** The rows of a group, in one bordered list. */
export function SettingsCard({ children }: { children?: ReactNode }) {
  return (
    <div data-settings-card className={group}>
      {children}
    </div>
  );
}

export type SettingsRowProps = {
  label: string;
  mark?: ReactNode;
  inline?: boolean;
  hint?: ReactNode;
  error?: string;
  children?: ReactNode;
};

/** Let wider controls move below the label when there isn't room to read both. */
export function SettingsRow({ label, mark, hint, error, children, inline }: SettingsRowProps) {
  return (
    <div
      data-settings-row
      data-inline={inline ? "" : undefined}
      data-row
      className={rowBox + " flex-wrap gap-y-1 py-1.5! wrap-anywhere max-sm:[&>input]:max-w-full"}
    >
      {mark}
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
export function AddSetting({ kind, children }: { kind: "host"; children: ReactNode }) {
  return (
    <details data-add={kind} className="group/add">
      <summary
        data-row
        className={rowTap + " cursor-pointer list-none [&::-webkit-details-marker]:hidden"}
      >
        <Plus
          aria-hidden="true"
          className="size-5 text-muted-foreground group-open/add:rotate-45"
        />
        Add a server
      </summary>
      {children}
    </details>
  );
}
