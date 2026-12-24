import { Link, useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowLeftRight,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Cloud,
  GitBranch,
  Monitor,
  Plus,
  Rocket,
  Users,
} from "lucide-react";
import { type ReactNode } from "react";

import { PlacePanes, placeRow } from "@/chats/place-panes";
import { Button } from "@/components/ui/button";

import { cases, defaults, pairs, roles, services, type Snapshot } from "./one-fixtures";
import {
  Check,
  Draft,
  MoveForm,
  Panel,
  RoleForm,
  small,
  type Account,
  type Job,
} from "./one-sheets";

const head =
  "flex items-center justify-between gap-2 border-b bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground";

const row = "flex min-h-12 w-full min-w-0 items-center gap-2 px-4 py-3 text-left text-sm";
const block = "divide-y border-y bg-card";
const inline = "flex flex-wrap items-center gap-2";
type Props = { snapshot: Snapshot; accounts: Account[] };

function Section({
  title,
  children,
  draft,
}: {
  title: string;
  children: ReactNode;
  draft?: boolean;
}) {
  return (
    <section className="space-y-2">
      <h3 className={inline + " px-4 text-sm font-medium"}>
        {title}
        {draft && <Draft />}
      </h3>
      {children}
    </section>
  );
}

export function ReadState({ failed = false }: { failed?: boolean }) {
  return (
    <div
      className="mx-auto flex max-w-md flex-col items-center justify-center gap-4 px-5"
      role={failed ? "alert" : "status"}
    >
      {failed ? (
        <>
          <CircleAlert />
          <p>Couldn’t read accounts.</p>
          <Button onClick={() => location.reload()}>Read again</Button>
        </>
      ) : (
        <>
          <div className="size-5 animate-spin rounded-full border-2 border-muted border-t-foreground" />
          Loading accounts…
        </>
      )}
    </div>
  );
}

export function OnePlace({ snapshot, demo = false }: { snapshot: Snapshot; demo?: boolean }) {
  const selected = useParams({ strict: false }).login;
  const { tools } = snapshot;

  const threshold = snapshot.settings?.sources?.controller?.switchAt ?? 95;

  const accounts: Account[] = snapshot.logins
    .flatMap((login) => {
      const jobs: Job[] = login.places.flatMap((place) =>
        (place.work ?? []).map((job) => ({
          ...job,
          server: place.server,
          key: place.server + "/" + job.id,
          group:
            job.role === "lead"
              ? "Lead"
              : job.role === "doer"
                ? "Doer"
                : job.role === "manager"
                  ? "Project manager"
                  : "Chat",
        })),
      );
      const proven =
        login.kind !== "subscription" ||
        login.room.source === "usage" ||
        login.places.some(
          (p) => p.signedIn === true || p.leads + p.chats > 0 || p.check?.ok === true,
        );
      if (!proven) return [];

      const vendor = () =>
        login.harness === "claude" ? "Claude" : login.harness === "codex" ? "Codex" : login.harness;
      const left = login.room.left;
      const failure = () => {
        const failed = login.places.find((p) => p.check?.ok === false);
        return login.room.failed?.why || (failed ? failed.check?.why || "Check failed" : "");
      };
      const capacity = () => {
        if (left === null) return "Room not known";
        if (left <= 100 - threshold) return "Out of room";
        return left < 25 ? "Low" : "";
      };
      const signIn = () => {
        if (login.places.some((p) => p.signedIn === false)) return "Signed out";
        if (login.places.every((p) => !p.enabled)) return "Paused";
        return login.places.some((p) => p.signedIn === null) ? "Sign-in unknown" : "";
      };

      const problem = () => failure() || signIn() || capacity();
      const issue = problem();
      const priority = () =>
        issue === "Paused" ? 4 : issue === "Low" ? 2 : issue ? (jobs.length ? 0 : 1) : 3;
      const rank = priority();
      return [{ ...login, jobs, rank, issue, vendor: vendor() }];
    })
    .sort((a, b) => a.rank - b.rank || b.jobs.length - a.jobs.length);
  const props = { accounts, snapshot };
  const body = (children: ReactNode) => (
    <div className="min-h-0 flex-1 overflow-y-auto" key={selected}>
      <div className="mx-auto w-full max-w-2xl [overflow-wrap:anywhere] space-y-6 pb-12 pt-4 text-sm sm:pt-8">
        {selected && (
          <Link to="/accounts" className={inline + " px-4 " + small}>
            <ArrowLeft className="size-4" />
            Accounts
          </Link>
        )}
        {children}
      </div>
    </div>
  );
  return (
    <PlacePanes
      title="Accounts"
      list={<Menu {...props} />}
      action={
        <div className="max-sm:flex max-sm:justify-end max-sm:p-2">
          <Panel
            title="Add an account"
            button={
              <>
                <Plus />
                Add
              </>
            }
          >
            <p>
              <Draft /> Available tools · Preview only
            </p>
            {[...new Set([...tools, ...services.map((s) => s.vendor)])].map((tool) => (
              <details key={tool} className="border-b pb-3">
                <summary className="cursor-pointer">{tool}</summary>
                <p className={small}>
                  {tool === "Claude Code"
                    ? "Subscription, long-term token or API key"
                    : tool === "Codex"
                      ? "Subscription or API key"
                      : "Sign in with the provider"}
                  . Sign-in is disabled here.
                </p>
              </details>
            ))}
          </Panel>
        </div>
      }
      overview={body(
        <>
          <Profiles {...props} />
          <Rules {...props} />
          <Machines {...props} />
        </>,
      )}
    >
      {selected ? body(<Selection {...props} selected={selected} demo={demo} />) : null}
    </PlacePanes>
  );
}

function Selection({
  snapshot,
  accounts,
  selected,
  demo,
}: Props & { selected: string; demo: boolean }) {
  const props = { snapshot, accounts };
  const current = accounts.find((a) => a.key === selected);
  const service = services.find((s) => s.key === selected);
  return current ? (
    <Detail {...props} account={current} demo={demo} />
  ) : selected === "roles" ? (
    <Profiles {...props} />
  ) : selected === "rules" ? (
    <Rules {...props} />
  ) : selected === "machines" ? (
    <Machines {...props} />
  ) : service && accounts.length ? (
    <Section title={service.name} draft>
      <div className={block + " px-4"}>
        <p className="py-4">
          {service.vendor} · {service.status}
        </p>
        <p className="py-4">{service.uses.join(" · ")}</p>
        <p className="py-4">{service.detail}</p>
      </div>
      <div className={inline + " px-4"}>
        {["Move its work", "Stop using it"].map((action) => (
          <Panel title={action} key={action} button={action}>
            <p>Example · {service.uses.join(", ")}</p>Waiting for a replacement {service.vendor}{" "}
            login. Keep this connection.
          </Panel>
        ))}
      </div>
    </Section>
  ) : (
    <p className="px-4">Account unavailable.</p>
  );
}

function Summary({ snapshot, accounts }: Props) {
  const { machines, settings } = snapshot;
  const away = machines.find((m) => m.note);
  const active = accounts.filter((a) => a.rank !== 4);
  const first = active[0];

  const warning = () => {
    if (away) return away.name + " is unreachable";
    const issue = first?.issue;
    const partial = snapshot.partial || settings?.sources?.controller === null;
    return issue ? first.name + " · " + issue : partial ? "Some records are unavailable" : "";
  };
  const alert = warning();
  return (
    <div className={row + " min-h-16 border-b"}>
      {alert ? (
        <>
          <CircleAlert className="size-4 shrink-0 text-signal-text" />
          <span className="flex-1 font-medium">{alert}</span>
          <Link
            className="rounded-md border px-3 py-2 text-xs"
            to="/accounts/$login"
            params={{ login: !away && first?.issue ? first.key : "machines" }}
          >
            Review
          </Link>
        </>
      ) : first ? (
        <>
          <CheckCircle2 className="size-4 shrink-0 text-leg-done" />
          All good. {active.length} AI {active.length === 1 ? "account has" : "accounts have"} room.
        </>
      ) : accounts.length ? (
        "All accounts paused."
      ) : (
        "No accounts yet."
      )}
    </div>
  );
}

function Menu({ snapshot, accounts }: Props) {
  const away = snapshot.machines.find((m) => m.note);
  const visible = accounts.filter((a) => a.jobs.length || a.rank < 3);
  const idle = accounts.filter((a) => !visible.includes(a));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Summary snapshot={snapshot} accounts={accounts} />
      <div className={head}>
        AI accounts <span>{accounts.length}</span>
      </div>
      {visible.map((a) => (
        <LoginRow account={a} key={a.key} />
      ))}
      {idle.length > 0 && (
        <details>
          <summary className="cursor-pointer border-b px-4 py-3 text-xs text-muted-foreground">
            Idle · {idle.map((a) => a.name).join(", ")}
          </summary>
          {idle.map((a) => (
            <LoginRow key={a.key} account={a} />
          ))}
        </details>
      )}
      {!accounts.length && <p className={small + " p-4"}>Add an account to start work.</p>}
      {accounts.length > 0 && (
        <>
          <div className={head}>
            Services <Draft />
          </div>
          {services.map((s, i) => (
            <div key={s.key} className={placeRow}>
              <Link className={row} to="/accounts/$login" params={{ login: s.key }}>
                {i ? <Cloud className="size-4" /> : <GitBranch className="size-4" />}
                <span className="flex-1">
                  <b className="font-medium">{s.name}</b>
                  <span className={"block " + small}>
                    {s.vendor} · {s.uses.length} {s.uses.length === 1 ? "project" : "projects"}
                  </span>
                </span>
                <span className={small}>{s.status}</span>
              </Link>
            </div>
          ))}
        </>
      )}
      <div className={head}>Mission settings</div>
      {(
        [
          ["roles", "Who runs on what", Users],
          ["rules", "If an account stops", ArrowLeftRight],
          ["machines", "Machines", Monitor],
        ] as const
      ).map(([key, title, Icon]) => (
        <div key={key} className={placeRow}>
          <Link className={row} to="/accounts/$login" params={{ login: key }}>
            <Icon className="size-4 text-muted-foreground" />
            <span className="flex-1">{title}</span>
            {key === "machines" && away && (
              <span className="text-xs text-signal-text">Offline</span>
            )}
            <ChevronRight className="size-4 text-muted-foreground" />
          </Link>
        </div>
      ))}
    </div>
  );
}

function Room({ account }: { account: Account }) {
  const { room, issue } = account;
  const reset = Date.parse(room.resetsAt);
  const colour = () => (issue === "Low" ? "bg-working" : issue ? "bg-signal" : "bg-leg-done");
  return (
    <div className="space-y-1.5">
      <div className="h-1 overflow-hidden rounded bg-muted">
        {room.left !== null && (
          <div
            className={"h-full rounded " + colour()}
            style={{ width: Math.min(100, room.left) + "%" }}
          />
        )}
      </div>
      <div className={small}>
        {room.left === null ? (
          "Room not known · " +
          (room.failed
            ? "Probe failed"
            : account.kind === "token"
              ? "No probe result"
              : account.kind === "apikey"
                ? "Metered by spend"
                : "No usage reported")
        ) : (
          <>
            {" "}
            {Math.round(room.left)}% left
            {Number.isFinite(reset)
              ? " · Resets " +
                new Date(reset).toLocaleString([], {
                  weekday: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : " · Reset unknown"}
          </>
        )}
      </div>
    </div>
  );
}

function LoginRow({ account: a }: { account: Account }) {
  const counts = [...Map.groupBy(a.jobs, (j) => j.group)].map(
    ([group, jobs]) => jobs.length + " " + group.toLowerCase() + (jobs.length === 1 ? "" : "s"),
  );
  return (
    <div className={placeRow}>
      <Link
        to="/accounts/$login"
        params={{ login: a.key }}
        className="w-full min-w-0 space-y-2 px-4 py-3 text-sm"
      >
        <div className={inline}>
          <span className="truncate font-medium">{a.name}</span>
          <span className={small}>{a.vendor}</span>
          {a.issue && a.issue !== "Room not known" && (
            <span
              className={
                "ml-auto text-xs " + (a.issue === "Low" ? "text-working" : "text-signal-text")
              }
            >
              {a.issue}
            </span>
          )}
        </div>
        <Room account={a} />
        <p className={small}>{counts.join(" · ") || "Idle"}</p>
      </Link>
    </div>
  );
}

function Detail({
  account: a,
  accounts,
  snapshot,
  demo,
}: Props & { account: Account; demo: boolean }) {
  const { machines, settings } = snapshot;
  const kind = () =>
    a.kind === "token" ? "Long-term token" : a.kind === "apikey" ? "API key" : "Subscription";
  return (
    <>
      <div className="space-y-3 px-4">
        <h2 className="text-xl font-medium">
          {a.name} <span className={small}>{a.vendor}</span>
        </h2>
        {a.issue && <p className="text-signal-text">{a.issue}</p>}
        <Room account={a} />
        <div className={inline}>
          {[false, true].map((stop) => {
            const title = stop ? "Stop using it" : "Move its work";
            return (
              <Panel key={title} title={title} button={title} primary={!stop}>
                <MoveForm
                  stop={stop}
                  source={a}
                  accounts={accounts}
                  machines={machines}
                  modes={settings?.doerModes ?? []}
                />
              </Panel>
            );
          })}
        </div>
      </div>
      <Section title={"Work · " + a.jobs.length}>
        <div className={block}>
          {a.jobs.map((job) => {
            const inner = (
              <>
                <span className="min-w-0 flex-1 truncate">{job.name}</span>
                <span className={small}>
                  {job.group}
                  {job.running ? " · Running" : ""}
                </span>
              </>
            );
            return demo ? (
              <div key={job.key} className={row}>
                {inner}
              </div>
            ) : job.group === "Lead" && job.mission && job.project ? (
              <Link
                key={job.key}
                className={row}
                to="/m/$project/$slug"
                params={{ project: job.project, slug: job.mission }}
              >
                {inner}
                <ChevronRight className="size-4" />
              </Link>
            ) : job.server === machines[0]?.server ? (
              <Link key={job.key} className={row} to="/chats/$agent" params={{ agent: job.id }}>
                {inner}
                <ChevronRight className="size-4" />
              </Link>
            ) : (
              <Link
                key={job.key}
                className={row}
                to="/hosts/$server/a/$agent"
                params={{ server: job.server, agent: job.id }}
              >
                {inner}
                <ChevronRight className="size-4" />
              </Link>
            );
          })}
          {!a.jobs.length && <p className={row}>No work</p>}
        </div>
      </Section>
      <Machines accounts={[a]} snapshot={snapshot} />
      <Section title={a.vendor + " · " + kind()}>
        <p className={small + " px-4"}>
          {a.kind === "token"
            ? "One machine. Expiry unknown. A live probe costs tokens and is disabled here."
            : a.kind === "apikey"
              ? "Metered usage. Valid until revoked."
              : "Shared room across machines. Sign in separately on each."}
        </p>
        {a.room.source !== "none" && (
          <p className={small + " px-4"}>
            Source · {a.room.source} {a.room.at && new Date(a.room.at).toLocaleString()}
          </p>
        )}
      </Section>
    </>
  );
}

function Machines({ snapshot, accounts }: Props) {
  return (
    <Section title="Machines">
      <div className="overflow-x-auto border-y bg-card">
        <table className="w-full text-left text-xs max-md:block">
          <thead className="max-md:hidden">
            <tr>
              <th className="px-4 py-3">Account</th>
              {snapshot.machines.map((m) => (
                <th className="whitespace-nowrap px-4 py-3" key={m.server}>
                  {m.name}
                  {m.note && <span className="block text-signal-text">Unreachable</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-md:block">
            {accounts.map((a) => (
              <tr className="border-t max-md:block" key={a.key}>
                <th className="px-4 py-3 font-medium max-md:block max-md:bg-muted/40">{a.name}</th>
                {snapshot.machines.map((m) => {
                  const places = a.places.filter((p) => p.server === m.server);
                  return (
                    <td
                      key={m.server}
                      className="px-4 py-3 max-md:grid max-md:grid-cols-2 max-md:gap-2 max-md:border-t"
                    >
                      <span className="break-words md:hidden">{m.name}</span>
                      <div>
                        {m.note ? (
                          <span className="text-signal-text">Unreachable · Unknown</span>
                        ) : !places.length ? (
                          "Not there"
                        ) : (
                          places.map((p) => (
                            <div key={p.provider}>
                              {places.length > 1 ? p.provider + " · " : ""}
                              {p.signedIn === true
                                ? "Signed in"
                                : p.signedIn === false
                                  ? "Signed out"
                                  : "Unknown"}
                              {!p.enabled ? " · Paused" : ""}
                              <div className={small}>
                                {p.check?.ok != null
                                  ? (p.check.ok ? "Checked " : "Failed ") +
                                    new Date(p.check.at).toLocaleString([], {
                                      month: "short",
                                      day: "numeric",
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })
                                  : "No check recorded"}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={inline + " px-4"}>
        <Check machines={snapshot.machines} />
        <Draft />
        <span className={small}>Free · Compare sign-ins and usage records</span>
      </div>
    </Section>
  );
}

function Profiles({ accounts, snapshot }: Props) {
  const settings = snapshot.settings;
  const sources = settings?.sources;
  const running = accounts.flatMap((a) =>
    a.jobs.filter((job) => job.running && job.group !== "Chat").map((job) => ({ job, a })),
  );
  const differs = running.filter(({ job, a }) => {
    const group = () => (job.group === "Chat" ? ("Lead" as const) : job.group);
    const main = defaults[group()].main;
    return (
      (main.account === "Codex" && a.harness !== "codex") ||
      (job.model && job.model !== main.model) ||
      (job.effort && job.effort !== main.effort) ||
      (job.permission && job.permission !== main.permission)
    );
  });
  return (
    <Section title="Who runs on what" draft>
      <p className={"px-4 " + small}>
        Our defaults · New work only · Running with changes {differs.length}/{running.length}
      </p>
      <div className={block}>
        {roles.map((role) => {
          const profile = defaults[role];
          return (
            <div key={role} className="space-y-2 px-4 py-3">
              <div className="flex items-center justify-between">
                <h4 className="font-medium">{role}</h4>
                <Panel button="Edit" title={role}>
                  <RoleForm
                    role={role}
                    accounts={accounts}
                    modes={settings?.doerModes ?? ["auto", "auto-review"]}
                  />
                </Panel>
              </div>
              {[profile.main, ...profile.fallback].map((p, i) => (
                <div
                  key={i}
                  className="grid grid-cols-[4rem_1fr] items-baseline gap-x-3 gap-y-1 text-xs lg:grid-cols-[4rem_6rem_10rem_1fr]"
                >
                  <span className="w-16 text-muted-foreground">{i ? "Fallback " + i : "Main"}</span>
                  <span>{p.account}</span>
                  <span className="font-mono max-lg:col-start-2">{p.model}</span>
                  <span className="text-muted-foreground max-lg:col-start-2">
                    {p.effort} · {p.permission}
                  </span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {settings && sources ? (
        <details className="px-4 text-xs">
          <summary className="cursor-pointer py-2 font-medium">
            Current app defaults · {sources.appOverride ? "App override" : "config.json"}
          </summary>
          <p>
            Lead · {sources.appRolling ? "Most room" : settings.lead.provider} ·{" "}
            {settings.lead.model || "Provider default"} · {settings.thinking} · {settings.mode}
          </p>
          <p>
            Doer · {sources.doer || "Follows lead"} · Allowed {settings.doerModes.join(", ")}
          </p>
          <p>Reporter effort · {sources.reporterThinking}</p>
        </details>
      ) : (
        <p className={"px-4 " + small}>Current defaults unavailable.</p>
      )}
      <div className="px-4">
        <p>Same as all missions</p>
        <details className={small}>
          <summary className="cursor-pointer py-2">
            Change for this mission <Draft />
          </summary>
          Only edited fields would differ. Everything else follows the shared profile.
        </details>
      </div>
    </Section>
  );
}

function Rules({ accounts, snapshot }: Props) {
  const source = snapshot.settings?.sources;
  const controller = source?.controller;
  const fallback = () => controller?.fallback.map(name).join(" → ") || "None";

  const config = () =>
    controller ? (
      <div className="space-y-2 p-4">
        <div className={inline}>
          <Rocket className="size-4" />
          Controller · config.json
          <span className={"ml-auto " + small}>
            {controller.accounts.length
              ? "Rolling at " + controller.switchAt + "% used"
              : "Rolling off"}
          </span>
        </div>
        <p>
          {controller.accounts.map(name).join(" → ") || "No rolling accounts"}
          {controller.accounts.length > 0 && <span className={small}> · Most room first</span>}
        </p>
        <p className={small}>Fallback · {fallback()}</p>
        <p className={small}>
          Command lead · {controller.lead} · {controller.thinking} · {controller.mode}
        </p>
        {source.appOverride && (
          <p className="text-xs text-signal-text">
            App launches use another file · Rolling {source.appRolling ? "on" : "off"}
          </p>
        )}
      </div>
    ) : (
      <p className={row}>Controller settings unavailable.</p>
    );

  const name = (provider: string) =>
    accounts.find((a) =>
      a.places.some((p) => p.server === snapshot.machines[0]?.server && p.provider === provider),
    )?.name ?? provider;
  return (
    <Section title="If an account stops">
      <div className={block}>
        {config()}
        <div className="space-y-3 p-4">
          <div className={inline}>
            <span>Model map</span>
            <Draft />
          </div>
          {pairs.map(([a, b]) => (
            <div className={inline + " font-mono text-xs"} key={a}>
              {a}
              <ArrowLeftRight className="size-3" />
              {b}
            </div>
          ))}
          <p className={small}>
            Keep effort and permission within the role’s cap. Sol is the faster everyday coding
            choice.
          </p>
        </div>
        <div className="p-4">
          <div className={inline}>
            <span>Move by itself</span>
            <Draft />
            <Panel title="Move by itself" button="Rehearse">
              <div className="group">
                <label className={inline}>
                  <input
                    type="checkbox"
                    role="switch"
                    defaultChecked={Boolean(controller?.accounts.length)}
                  />
                  Move by itself
                </label>
                <p className="mt-3 hidden group-has-checked:block">
                  Example · After a limit, the lead would switch to its next profile and tell you.
                </p>
                <p className="mt-3 group-has-checked:hidden">
                  Example · After a limit, the lead would wait for you.
                </p>
              </div>
            </Panel>
          </div>
          <p className={small + " mt-2"}>
            Proposed for all roles. Every move would appear in the mission.
          </p>
          {cases.map(([title, text]) => (
            <div
              key={title}
              className="mt-3 grid gap-1 border-t pt-3 text-xs sm:grid-cols-[11rem_1fr]"
            >
              <p className="font-medium">{title}</p>
              <p className={small}>{text}</p>
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}
