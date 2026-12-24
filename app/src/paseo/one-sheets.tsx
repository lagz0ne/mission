import { operation } from "@tinkered/core";
import { useRun } from "@tinkered/react";
import { type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

import type { Login, LoginPlace } from "./account-contract";
import { defaults, demoCheck, pairs, type Role, type Snapshot } from "./one-fixtures";

export type Job = NonNullable<LoginPlace["work"]>[number] & {
  server: string;
  key: string;
  group: Role | "Chat";
};

export type Account = Login & { jobs: Job[]; issue: string; vendor: string; rank: number };
export const small = "text-xs text-muted-foreground";
export const field = "min-h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm";

export function Draft() {
  return (
    <span className="inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground">
      Draft
    </span>
  );
}

// Draft. A pure local calculation over a copy. No RPC, credential, or persisted state.
type Trial = {
  lines: { name: string; target: string; busy: boolean; away: boolean }[];
  left: number;
  action: string;
  offline: string[];
};

export const rehearse = operation({
  label: "accounts.rehearse",
  run: (_, { input }: { input: Trial }) => {
    const lines = input.lines.map((job) => ({
      name: job.name,
      outcome:
        input.action === "Save"
          ? job.target
          : job.away
            ? "Failed · Reconnect the machine first."
            : !job.target
              ? "Failed · Choose an eligible account."
              : job.busy
                ? "Waiting · After this turn"
                : "Moved → " + job.target,
    }));
    const held = input.left > 0 || input.lines.some((job) => job.busy || job.away || !job.target);
    const stop = input.action === "Remove" || input.action === "Pause";
    const summary = stop
      ? held
        ? "Keep sign-in until all work moves."
        : input.action + " would be possible on reachable machines."
      : "";
    return {
      lines,
      summary,
      offline: input.offline.map(
        (name) => name + (input.action === "Remove" ? " · Left to remove" : " · Unreachable"),
      ),
    };
  },
});

export function Panel({
  button,
  title,
  children,
  primary = false,
}: {
  button: ReactNode;
  title: string;
  children: ReactNode;
  primary?: boolean;
}) {
  return (
    <Sheet>
      <SheetTrigger render={<Button variant={primary ? "primary" : "plain"} />}>
        {button}
      </SheetTrigger>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full sm:data-[side=right]:max-w-[32rem]">
        <SheetHeader className="border-b p-5">
          <SheetTitle>{title}</SheetTitle>
          <p className={small}>Rehearsal · Nothing changes</p>
        </SheetHeader>
        <div className="flex flex-col gap-4 p-5">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

export function Check({ machines }: { machines: Snapshot["machines"] }) {
  return (
    <Panel title="Check all" button="Check all">
      <Draft />
      <p>{demoCheck.summary}</p>
      {machines.map((m) => (
        <div key={m.server} className="flex justify-between border-b pb-3">
          <span>{m.name}</span>
          <span>{m.note ? demoCheck.away : demoCheck.reachable}</span>
        </div>
      ))}
    </Panel>
  );
}

export function MoveForm({
  source,
  accounts,
  machines,
  stop,
  modes,
}: {
  source: Account;
  accounts: Account[];
  machines: Snapshot["machines"];
  stop: boolean;
  modes: readonly string[];
}) {
  const trial = useRun(rehearse);
  const result = trial.data;
  const offline = machines.filter((m) => m.note).map((m) => m.name);

  if (result) {
    return (
      <section role="status" className="space-y-4">
        <h3 className="font-medium">Simulated result</h3>
        {result.lines.map((line, i) => (
          <div key={i} className="border-b pb-3">
            <p>{line.name}</p>
            <p className={small}>{line.outcome}</p>
          </div>
        ))}
        {result.summary && <p>{result.summary}</p>}
        {result.offline.map((name) => (
          <p key={name} className="text-signal-text">
            {name}
          </p>
        ))}
        <p className={small}>No work or sign-ins changed.</p>
      </section>
    );
  }

  const groups = Map.groupBy(source.jobs, (job) => job.group);
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const read = (key: string) => {
          const value = values.get(key);
          return typeof value === "string" ? value : "";
        };
        const lines = source.jobs.flatMap((job) =>
          values.has("job:" + job.key)
            ? [
                {
                  name: job.name,
                  busy: job.running,
                  away: machines.some((m) => m.server === job.server && m.note),
                  target: read("to:" + job.key),
                },
              ]
            : [],
        );
        trial.run({
          input: {
            lines,
            left: source.jobs.length - lines.length,
            action: read("action") || "Move",
            offline,
          },
        });
      }}
    >
      <div className="flex items-center gap-2">
        <Draft />
        <span className={small}>Simulated moves from {source.name}</span>
      </div>
      {!source.jobs.length && <p>No work on this account.</p>}
      {[...groups].map(([group, jobs]) => (
        <fieldset key={group} className="space-y-3">
          <legend className="mb-2 font-medium">
            {group} · {jobs.length}
          </legend>
          {jobs.map((job) => {
            const role = group === "Chat" ? "Lead" : group;
            const current = job.model || defaults[role].main.model;
            const pair = pairs.find(([a, b]) => a === current || b === current);

            const targets = accounts
              .filter(
                (a) =>
                  a.key !== source.key &&
                  a.rank === 3 &&
                  a.room.left !== null &&
                  a.places.some(
                    (p) => p.server === job.server && p.enabled && p.signedIn !== false,
                  ),
              )
              .sort(
                (a, b) =>
                  Number(b.harness === source.harness) - Number(a.harness === source.harness) ||
                  (b.room.left ?? 0) - (a.room.left ?? 0),
              )
              .flatMap((a) => {
                const same = a.harness === source.harness;
                const match = () =>
                  same
                    ? current
                    : a.harness === "codex"
                      ? pair?.[1]
                      : a.harness === "claude"
                        ? pair?.[0]
                        : undefined;
                const model = match();
                const profile = defaults[role];

                const fields =
                  [profile.main, ...profile.fallback].find((p) => p.model === model) ??
                  profile.main;
                const permission = fields.permission;
                if (!model || (role === "Doer" && !modes.includes(permission))) return [];
                return [
                  {
                    label: a.name + " · " + model,
                    policy: fields.effort + " · " + permission,
                    name: a.name + " · " + model + " · " + fields.effort + " · " + permission,
                    why:
                      (same ? "Same family" : "Model map") +
                      " · " +
                      Math.round(a.room.left ?? 0) +
                      "% left",
                  },
                ];
              });
            const away = machines.some((m) => m.server === job.server && m.note);
            return (
              <Assignment
                key={job.key}
                job={job}
                stop={stop}
                targets={away ? [] : targets}
                empty={away ? "Machine away" : "No eligible account here"}
              />
            );
          })}
        </fieldset>
      ))}
      {stop && (
        <fieldset className="space-y-2 border-t pt-4">
          <legend className="font-medium">After all work moves</legend>
          <label className="flex gap-2">
            <input type="radio" name="action" value="Pause" defaultChecked />
            Pause and keep sign-in
          </label>
          <label className="flex gap-2">
            <input type="radio" name="action" value="Remove" />
            Remove sign-in and settings everywhere
          </label>
        </fieldset>
      )}
      {offline.map((name) => (
        <p key={name} className="text-signal-text">
          {name} is unreachable. {stop ? "Removal would wait." : "Check there first."}
        </p>
      ))}
      {source.jobs.length > 0 && (
        <p className={small}>
          Running work waits for its turn to end. Each move reads the context again and can use
          tokens. This rehearsal is free.
        </p>
      )}
      <Button type="submit" className="w-full" variant="primary">
        Rehearse {stop ? "stop" : "move"}
      </Button>
    </form>
  );
}

export function RoleForm({
  role,
  accounts,
  modes,
}: {
  role: Role;
  accounts: Account[];
  modes: readonly string[];
}) {
  const profile = defaults[role];
  const summary = useRun(rehearse);
  if (summary.data) {
    return (
      <div role="status" className="space-y-3">
        <h3>Rehearsal · No settings saved</h3>
        {summary.data.lines.map((row) => (
          <p key={row.name}>
            {row.name} · {row.outcome}
          </p>
        ))}
      </div>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const read = (key: string) => {
          const value = values.get(key);
          return typeof value === "string" ? value : "";
        };
        const lines = [profile.main, ...profile.fallback].map((_, i) => ({
          name: i ? "Fallback " + i : "Main",
          target: ["account", "model", "effort", "permission"].map((k) => read(k + i)).join(" · "),
          busy: false,
          away: false,
        }));
        summary.run({ input: { action: "Save", lines, left: 0, offline: [] } });
      }}
    >
      <p>
        <Draft /> Mission defaults · New work only
      </p>
      {[profile.main, ...profile.fallback].map((item, i) => (
        <fieldset key={i} className="grid min-w-0 grid-cols-2 gap-3 border-t pt-3">
          <legend className="pr-2 font-medium">{i ? "Fallback " + i : "Main"}</legend>
          {Object.entries({
            account: ["Most room", "Codex", ...accounts.map((a) => a.name)],
            model: pairs.flat(),
            effort: ["low", "medium", "high"],
            permission: role === "Doer" ? modes : ["auto", "auto-review", "plan"],
          }).map(([name, items]) => (
            <label
              key={name}
              className={small + " " + (name === "model" ? "col-span-2 row-start-2" : "")}
            >
              {name}
              <select
                name={name + i}
                className={field + " text-foreground"}
                required
                defaultValue={Object.entries(item).find(([key]) => key === name)?.[1]}
              >
                {[...new Set(items)].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
          ))}
        </fieldset>
      ))}
      <div className="flex justify-between">
        <Button type="reset">Reset to our default</Button>
        <Button type="submit" variant="primary">
          Rehearse save
        </Button>
      </div>
    </form>
  );
}

function Assignment({
  job,
  stop,
  targets,
  empty,
}: {
  job: Job;
  stop: boolean;
  targets: { label: string; policy: string; name: string; why: string }[];
  empty: string;
}) {
  const first = targets[0];
  return (
    <div className="space-y-1.5 border-t pt-2">
      <label className="flex min-h-8 items-center gap-2">
        <input
          type="checkbox"
          className="size-4"
          name={"job:" + job.key}
          defaultChecked
          disabled={stop}
        />
        {stop && <input type="hidden" name={"job:" + job.key} value="on" />}
        {job.name}
        {job.running && <span className={"ml-auto " + small}>After turn</span>}
      </label>
      <select
        className={field}
        name={"to:" + job.key}
        aria-label={"Move " + job.name + " to"}
        onChange={(event) => {
          const note = event.currentTarget.nextElementSibling;
          const target = targets[event.currentTarget.selectedIndex];
          if (note && target) note.textContent = target.why + " · " + target.policy;
        }}
      >
        {!first ? (
          <option value="">{empty}</option>
        ) : (
          targets.map((t, i) => (
            <option key={i} value={t.name}>
              {t.label}
            </option>
          ))
        )}
      </select>
      {first && (
        <p className={small}>
          {first.why} · {first.policy}
        </p>
      )}
    </div>
  );
}
