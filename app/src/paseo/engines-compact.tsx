import { useData, useRun } from "@tinkered/react";

import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import type { CompactRow, EnginesSaved } from "./account-contract";
import { compactRows, saveCompact } from "./engines";

// Engines > Auto compacting: for each Claude account, the window its sessions count and the % of it at which they
// compact. Codex and the other harnesses keep their own settings; Paseo gives no way to set them for each account.

const field = "h-9 w-full min-w-0 rounded-md border bg-transparent px-2 text-sm";

/** The section; a read that failed says why. */
export function CompactSection() {
  const got = useData(compactRows);
  if (got.kind === "loading") return null;

  return (
    <SettingsSection
      title="Auto compacting"
      info="When a Claude session compacts: at a % of the window it counts. A change holds for new sessions of that account."
    >
      <div data-compact className="contents">
        {got.kind === "failed" ? (
          <p role="alert" className="px-1 text-xs text-destructive">
            Could not read the compacting: {got.error}
          </p>
        ) : got.rows.length ? (
          got.rows.map((row) => <CompactCard key={row.id} row={row} />)
        ) : (
          <p className="px-1 text-xs text-muted-foreground">No Claude account is on here.</p>
        )}
      </div>
    </SettingsSection>
  );
}

/** One account: its models' windows, when it compacts now, and a form to change it. */
function CompactCard({ row }: { row: CompactRow }) {
  const save = useRun(saveCompact);
  const biggest = Math.max(0, ...row.models.map((model) => model.max ?? 0));
  const window = row.window ?? biggest;
  const counted = row.models.length;
  return (
    <div data-compact-row={row.id}>
      <SettingsCard>
        <SettingsRow
          label={row.label}
          hint={
            counted +
            " model" +
            (counted === 1 ? "" : "s") +
            (biggest ? `, windows up to ${Math.round(biggest / 1000)}k` : "")
          }
        >
          <CompactSaid row={row} />
        </SettingsRow>
        <form
          aria-label={"Compacting of " + row.id}
          className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            void save.runAsync({
              input: {
                id: row.id,
                window: Number(fields.get("window")) * 1000,
                pct: Number(fields.get("pct")),
              },
            });
          }}
        >
          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            Window (k tokens)
            <input
              name="window"
              type="number"
              min={10}
              max={10000}
              required
              defaultValue={window ? Math.round(window / 1000) : ""}
              className={field}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
            At %
            <input
              name="pct"
              type="number"
              min={1}
              max={100}
              required
              defaultValue={row.pct ?? ""}
              className={field}
            />
          </label>
          <Button type="submit" className="h-9" disabled={row.off || save.status === "pending"}>
            {save.status === "pending" ? <Spinner /> : null}
            Set
          </Button>
          <div className="col-span-3 empty:hidden">
            <Said said={save.data} />
          </div>
        </form>
      </SettingsCard>
    </div>
  );
}

/** When the account compacts now. */
function CompactSaid({ row }: { row: CompactRow }) {
  const of =
    row.window === null ? "Claude Code's window" : `${Math.round(row.window / 1000)}k tokens`;
  const said = row.off
    ? "never by itself (DISABLE_AUTO_COMPACT): a window and % set here wait until that is gone"
    : row.window === null && row.pct === null
      ? "Claude Code's own default"
      : `at ${row.pct ?? "Claude Code's own"}% of ${of}`;
  return <span className="text-sm">Compacts {said}</span>;
}

/** What the last set said. Paseo keeps env by key: a value set here can change, not go back to unset. */
function Said({ said }: { said: EnginesSaved | undefined }) {
  if (said?.kind === "refused") {
    return (
      <p role="alert" className="text-xs text-destructive">
        {said.why}
      </p>
    );
  }

  return said?.kind === "saved" ? (
    <p role="status" className="text-xs text-muted-foreground">
      Set. New sessions of this account use it.
    </p>
  ) : null;
}
