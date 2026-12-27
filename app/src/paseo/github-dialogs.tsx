import { useNavigate, useParams } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { Check, CircleAlert, Clock, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

import { CopyButton } from "@/components/copy";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

import { githubNow } from "./github";
import {
  githubFollowed,
  githubUses,
  githubWords,
  githubWorking,
  openRemove,
  removeDraft,
  type RemoveRow,
  runRemove,
  setRemove,
  shutSign,
  signDraft,
  startSign,
} from "./github-acts";
import type { GithubRemoved, GithubSignIn } from "./github-contract";
import { ages, serviceMinute } from "./one-read";
import { serverNames } from "./server-names";

// The two dialogs of a GitHub login: sign in (again), and remove (services-accounts/step-2.md). On a phone each fills
// the screen, with its one button at the foot, as Hand-over does (account-retire-dialog.tsx).

const quiet = "text-xs text-muted-foreground";
const wide = "max-sm:h-11 max-sm:w-full max-sm:text-base";
const box = "divide-y overflow-hidden rounded-md border bg-card";
const line = "flex min-h-12 w-full items-center gap-3 px-3 py-1.5 text-left text-sm";

export function GithubDialogs() {
  return (
    <>
      <SignSheet />
      <RemoveDialog />
    </>
  );
}

function Sheet({
  open,
  shut,
  title,
  about,
  foot,
  children,
}: {
  open: boolean;
  shut: () => void;
  title: string;
  about: string;
  foot: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : shut())}>
      <DialogContent className="flex max-h-[min(720px,calc(100vh-3rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none">
        <div className="px-6 pt-5 max-sm:px-4 max-sm:pt-4">
          <DialogTitle className="truncate pr-8 text-lg">{title}</DialogTitle>
          <DialogDescription className="sr-only">{about}</DialogDescription>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4 text-sm max-sm:px-4">
          {children}
        </div>
        <div className="flex justify-end empty:hidden gap-2 border-t px-6 py-3 max-sm:flex-col-reverse max-sm:px-4 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {foot}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** What waits, with its mark. */
function Waits({ children }: { children: ReactNode }) {
  return (
    <p role="status" className={quiet + " flex items-center gap-2"}>
      <Spinner /> <span>{children}</span>
    </p>
  );
}

/** Sign in, on one machine: its code, how long it lives, then who signed in. */
function SignSheet() {
  const draft = useData(signDraft);
  const words = useResource(githubWords);
  const followed = useData(githubFollowed);
  const shut = useRun(shutSign);
  const uses = useData(githubUses);
  const rows = useData(githubNow);

  const names = useResource(serverNames);
  const options = words.picks(draft.login, uses, rows);
  const picks = options.map((one) => ({
    ...one,
    role: names.role({ home: "", servers: options }, one.server, one.name),
  }));
  const name = words.nameOf(draft.server, uses, rows);
  const role = picks.find((one) => one.server === draft.server)?.role;
  const machine = role ? name + " · " + role : name;
  const title = () => {
    if (draft.server !== null) return "Sign in on " + machine;
    return draft.login ? "Sign in again as " + draft.login : "Add a GitHub account";
  };
  const failed = draft.why || words.signFault(followed);
  return (
    <Sheet
      open={draft.open}
      shut={() => shut.run()}
      title={title()}
      about="GitHub's own sign-in, with a code"
      foot={<SignFoot failed={Boolean(failed)} />}
    >
      {draft.server === null ? <Pick picks={picks} /> : null}
      {failed ? (
        <p role="alert" className="text-destructive">
          {failed}
        </p>
      ) : null}
      {draft.server !== null && !failed ? <Signing machine={machine} /> : null}
    </Sheet>
  );
}

/** Which machine to sign in on; one that did not answer cannot be picked. */
function Pick({
  picks,
}: {
  picks: { server: string; name: string; silent: boolean; role: string }[];
}) {
  const start = useRun(startSign);
  if (!picks.length) return <Waits>Reading the machines…</Waits>;

  return (
    <div className={box}>
      {picks.map(({ server, name, silent, role }) => (
        <button
          key={server}
          type="button"
          data-sign-on={server}
          disabled={silent}
          className={
            line +
            " outline-none hover:bg-muted/60 focus-visible:inset-ring-2 focus-visible:inset-ring-primary active:bg-muted disabled:opacity-60"
          }
          onClick={() => start.run({ input: { server } })}
        >
          <span className="min-w-0 flex-1 text-left wrap-anywhere">
            {name}
            {role && <span className={"block " + quiet}>{role}</span>}
          </span>
          {silent ? <span className={quiet}>Did not answer</span> : null}
        </button>
      ))}
    </div>
  );
}

/** The sign-in as it runs. */
function Signing({ machine }: { machine: string }) {
  const { login } = useData(signDraft);
  const words = useResource(githubWords);
  const followed = useData(githubFollowed);
  const job = words.signOf(followed);
  if (job?.state === "done") return <Signed job={job} />;
  if (job?.state !== "code") return <Waits>Asks for a code on {machine}…</Waits>;

  return (
    <>
      <div>
        <h3 className="mb-2 font-medium">Copy this code</h3>
        <div className="flex min-h-14 items-center gap-3 rounded-md border bg-card py-1 pr-2 pl-4">
          <strong
            data-code
            className="min-w-0 flex-1 font-mono text-2xl font-semibold tracking-wide select-all"
          >
            {job.code}
          </strong>
          <CopyButton
            label="Copy the code"
            text={() => job.code}
            className="border px-2.5 text-foreground max-sm:h-11 max-sm:px-3 max-sm:text-sm sm:h-8"
          >
            Copy
          </CopyButton>
        </div>
      </div>
      <p>Then open GitHub, sign in there{login ? " as " + login : ""}, and paste it.</p>
      {followed?.state === "lost" ? (
        <Waits>Connection lost. The sign-in goes on on {machine}.</Waits>
      ) : (
        <Waits>
          Waits for GitHub
          <Left until={job.until} />
        </Waits>
      )}
    </>
  );
}

/** " · 14 min left", true while the sheet stays open. */
function Left({ until }: { until: number }) {
  const { each } = useResource(ages);
  return (
    <span
      key={until}
      ref={(node) => {
        if (!node) return;

        return each(() => {
          const minutes = Math.min(15, Math.max(1, Math.ceil((until - Date.now()) / 60_000)));
          node.textContent = " · " + minutes + " min left";
        });
      }}
    />
  );
}

/** Who signed in, by GitHub's word, and as whom Git pushes there: as before. */
function Signed({ job }: { job: Extract<GithubSignIn, { state: "done" }> }) {
  const { login, want, active, serverName } = job;
  const other = want !== "" && login.toLowerCase() !== want.toLowerCase();
  return (
    <div className="flex flex-col gap-1">
      <p
        role="status"
        className={"flex items-center gap-2 font-medium " + (other ? "text-signal-text" : "")}
      >
        {other ? (
          <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
        ) : (
          <Check aria-hidden="true" className="size-4 shrink-0" />
        )}
        <span>
          Signed in as @{login}
          {other ? ", not @" + want : ""}.
        </span>
      </p>
      {active ? (
        <p className={quiet}>
          Git on {serverName} pushes as @{active}.
        </p>
      ) : null}
    </div>
  );
}

function SignFoot({ failed }: { failed: boolean }) {
  const { server, busy } = useData(signDraft);
  const words = useResource(githubWords);
  const job = useData(githubFollowed, words.signOf);

  const start = useRun(startSign);
  const shut = useRun(shutSign);
  if (failed && server !== null) {
    return (
      <Button
        variant="primary"
        className={wide}
        onClick={() => start.run({ input: { server, ...(busy ? { stop: busy } : {}) } })}
      >
        {busy ? "Stop it and start this one" : "Try again"}
      </Button>
    );
  }
  if (job?.state === "code") {
    return (
      <a
        href="https://github.com/login/device"
        target="_blank"
        rel="noreferrer noopener"
        className={buttonVariants({
          variant: "primary",
          className: wide + " sm:h-7 sm:px-2 sm:text-xs",
        })}
      >
        <ExternalLink aria-hidden="true" />
        Open GitHub
      </a>
    );
  }
  return job?.state === "done" ? (
    <Button variant="primary" className={wide} onClick={() => shut.run()}>
      Close
    </Button>
  ) : null;
}

/** Remove: the machines, who pushes with it there, and who takes over; then what was done on each. */
function RemoveDialog() {
  useData(serviceMinute);
  const draft = useData(removeDraft);
  const words = useResource(githubWords);
  const open = useRun(openRemove);
  const rows = useData(githubNow);
  const plan = words.plan(draft, useData(githubUses), rows);
  const navigate = useNavigate();
  const at = useParams({ strict: false }).login;

  const shut = () => {
    open.run({ input: { login: null } });
    // signed out everywhere: its page is no more
    const gone = !rows?.some((one) => one.name === draft.login);
    if (draft.began && gone && at === draft.login) void navigate({ to: "/accounts" });
  };
  return (
    <Sheet
      open={draft.open}
      shut={shut}
      title={"Remove " + draft.login}
      about="Where it is signed out, and who pushes after that"
      foot={draft.began ? <DoneFoot shut={shut} /> : <PlanFoot plan={plan} />}
    >
      {draft.began ? <Done /> : <Plan plan={plan} />}
    </Sheet>
  );
}

function Plan({ plan }: { plan: readonly RemoveRow[] }) {
  const why = useData(removeDraft, (draft) => draft.why);
  return (
    <>
      {why ? (
        <p role="alert" className="text-destructive">
          {why}
        </p>
      ) : null}
      <section>
        <h3 className="mb-2 font-medium">Sign out on</h3>
        <div className={box}>
          {plan.map((one) => (
            <Tick key={one.server} row={one} plan={plan} />
          ))}
        </div>
      </section>
      {plan
        .filter((one) => one.ticked && one.uses)
        .map((one) => (
          <After key={one.server} row={one} />
        ))}
      <p className={quiet}>GitHub keeps this sign-in open until you end it there.</p>
    </>
  );
}

/** One machine to sign out on, with whom Git pushes as there now. */
function Tick({ row, plan }: { row: RemoveRow; plan: readonly RemoveRow[] }) {
  const set = useRun(setRemove);
  const role = useResource(serverNames).github(plan, row);
  const { server, serverName, state, active, ticked } = row;
  const word = () => {
    if (state === "silent") return "Did not answer";
    if (active) return "Git pushes as @" + active;
    return state === "reading" ? "Reading…" : "Git pushes as nobody";
  };
  return (
    <label data-sign-out={server} className={line}>
      <input
        type="checkbox"
        className="size-4 shrink-0"
        checked={ticked}
        disabled={state === "silent"}
        onChange={(event) => {
          const on = event.currentTarget.checked;
          const kept = plan.filter((one) => one.ticked && one.server !== server);
          set.run({
            input: { ticks: [...kept.map((one) => one.server), ...(on ? [server] : [])] },
          });
        }}
      />
      <span className="min-w-0 flex-1 wrap-anywhere">
        {serverName}
        <span className={"block " + quiet}>
          {role && role + " · "}
          {word()}
        </span>
      </span>
    </label>
  );
}

/** A machine where Git pushes as the login that goes: its projects, what works there now, and who takes over. */
function After({ row }: { row: RemoveRow }) {
  const words = useResource(githubWords);
  const set = useRun(setRemove);
  const working = useData(githubWorking);

  const { server, serverName, also, pushes, others, next } = row;
  const projects = pushes.map((name) => ({ name, ...working(name, [server, ...also]) }));
  const warn = words.warning(row, {
    slugs: [...new Set(projects.flatMap((one) => one.slugs))],
    known: projects.every((one) => one.known),
  });
  return (
    <section data-pushes-on={server} className="flex flex-col gap-3">
      <div>
        <h3 className="mb-2 font-medium">Pushes with it on {serverName}</h3>
        <div className={box}>
          {projects.map(({ name, slugs, known }) => (
            <div key={name} className={line}>
              <span className="min-w-0 flex-1 wrap-anywhere">
                {name}
                <span
                  className={
                    "block text-xs " + (slugs.length ? "text-working" : "text-muted-foreground")
                  }
                >
                  {slugs.length ? words.list(slugs) + " · Working now" : words.noneOf(known)}
                </span>
              </span>
            </div>
          ))}
          {projects.length ? null : (
            <p className={line + " text-muted-foreground"}>No project of Mission</p>
          )}
        </div>
      </div>
      {others.length ? (
        <label className="flex items-center gap-3">
          Then push as
          <select
            data-next={server}
            aria-label={"Then push on " + serverName + " as"}
            className="h-11 min-w-0 flex-1 rounded-md border bg-background px-2"
            value={next}
            onChange={(event) =>
              set.run({ input: { next: { server, login: event.currentTarget.value } } })
            }
          >
            {next ? null : <option value="">Pick a login</option>}
            {others.map((one) => (
              <option key={one.login} value={one.login} disabled={one.works === false}>
                {"@" + one.login + (one.works ? "" : " · " + words.state(one))}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {others.length && others.every((one) => one.works === false) ? (
        <p role="status">Sign in again with another login on {serverName} first.</p>
      ) : null}
      {warn ? (
        <p role="status" data-warn={server} className="text-signal-text">
          {warn}
        </p>
      ) : null}
    </section>
  );
}

/** The one button, that says what it does. */
function PlanFoot({ plan }: { plan: readonly RemoveRow[] }) {
  const words = useResource(githubWords);
  const run = useRun(runRemove);
  const servers = useResource(serverNames);
  const names = words.list(
    plan
      .filter((one) => one.ticked)
      .map((one) => [one.serverName, servers.github(plan, one)].filter(Boolean).join(" · ")),
  );
  return (
    <Button
      variant="primary"
      className={wide}
      disabled={words.held(plan) !== ""}
      onClick={() => run.run()}
    >
      <span className="truncate">{"Remove" + (names ? " from " + names : "")}</span>
    </Button>
  );
}

const marks: Record<GithubRemoved["state"], ReactNode> = {
  waits: <Clock aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />,
  running: <Spinner />,
  done: <Check aria-hidden="true" className="size-4 shrink-0" />,
  failed: <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />,
  unsure: <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-signal-text" />,
};

const ends: Record<GithubRemoved["state"], string> = {
  waits: "Waits",
  running: "Signs out",
  done: "Signed out",
  failed: "Not signed out",
  unsure: "Not sure",
};

function DoneRow({ one }: { one: GithubRemoved }) {
  const { server, serverName, state, active, why } = one;
  return (
    <div
      data-removed={server}
      data-state={state}
      className="flex min-h-12 flex-col justify-center gap-0.5 px-3 py-2"
    >
      <span className="flex items-center gap-2">
        {marks[state]}
        <span className="min-w-0 flex-1 truncate">{serverName}</span>
        <span className={quiet}>{ends[state]}</span>
      </span>
      {why ? <span className="text-xs text-destructive">{why}</span> : null}
      {active ? <span className={quiet}>Git pushes as @{active}</span> : null}
    </div>
  );
}

/** Each machine's end: what is done, what is not, and why. */
function Done() {
  const words = useResource(githubWords);
  const followed = useData(githubFollowed);
  const job = words.removeOf(followed);
  const state = followed?.state;
  if (!job && state !== "gone") return <Waits>Starts…</Waits>;

  return (
    <>
      {job ? (
        <div className={box}>
          {job.machines.map((one) => (
            <DoneRow key={one.server} one={one} />
          ))}
        </div>
      ) : null}
      {state === "lost" ? <Waits>Connection lost. It goes on on the server.</Waits> : null}
      {state === "gone" ? (
        <p role="alert" className="text-signal-text">
          The app started again, so the rest is not known. Look again.
        </p>
      ) : null}
    </>
  );
}

/** Close, at any time: it goes on; Look again when a machine is not done. */
function DoneFoot({ shut }: { shut: () => void }) {
  const words = useResource(githubWords);
  const followed = useData(githubFollowed);
  const login = useData(removeDraft, (draft) => draft.login);
  const again = useRun(openRemove);
  return (
    <>
      {words.unfinished(followed) ? (
        <Button className={wide} onClick={() => again.run({ input: { login } })}>
          Look again
        </Button>
      ) : null}
      <Button variant="primary" className={wide} onClick={shut}>
        Close
      </Button>
    </>
  );
}
