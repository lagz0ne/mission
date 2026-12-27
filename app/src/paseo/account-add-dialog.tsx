import { useNavigate } from "@tanstack/react-router";
import { useData, useResource, useRun } from "@tinkered/react";
import { Check, CircleAlert, KeyRound, Plus, User } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import {
  ADD_STEPS,
  addAccount,
  addDraft,
  type AddCheck,
  checkAdd,
  finishAdd,
  forgetAdd,
  leadsFirst,
  nextAdd,
  openAdd,
  recheckAdd,
  setAdd,
  stepAdd,
} from "./account-add";
import type { AccountAdd, AccountAdded, AccountAddedOn } from "./account-contract";
import { RemoteLogin } from "./account-controls";
import { loginBook } from "./account-logins";
import { natures } from "./harnesses";
import { signInDialog } from "./pair-dialog";
import { profileList } from "./profiles";
import { serverNames } from "./server-names";
import { SignIn } from "./sign-in";

// Accounts > Add an account (docs/research/horrible-account/ux.md 5.1 and 5.8): six steps in a dialog. On a desktop
// the steps sit on the left; on a phone the dialog fills the screen, a bar shows the step, and Back and Next are full
// width at the bottom.

const why = "text-xs text-muted-foreground";

/** The harnesses Mission adds accounts on, by Paseo's id. */
const harnesses = [
  { id: "claude", name: "Claude Code", kinds: ["subscription", "token", "apikey"] },
  { id: "codex", name: "Codex", kinds: ["subscription", "apikey"] },
] as const;

const kindWords: Record<AccountAdd["kind"], string> = {
  subscription: "Subscription",
  token: "Token",
  apikey: "API key",
};

/** The list header's button: "Add an account" on a desktop, "+" on a phone. */
export function AddAccountButton() {
  const open = useRun(openAdd);
  return (
    <Button
      size="sm"
      variant="primary"
      data-add-account
      aria-label="Add an account"
      className="max-lg:size-10 max-lg:px-0"
      onClick={() => open.run({ input: { open: true } })}
    >
      <Plus />
      <span className="max-lg:sr-only">Add an account</span>
    </Button>
  );
}

/** The dialog, while it is open. */
export function AddAccountDialog() {
  const draft = useData(addDraft);
  const open = useRun(openAdd);
  const last = draft.step === ADD_STEPS.length - 1;
  return (
    <Dialog open={draft.open} onOpenChange={(next) => open.run({ input: { open: next } })}>
      <DialogContent
        data-add-dialog
        data-step={draft.step}
        className="grid gap-0 overflow-hidden p-0 sm:max-w-none lg:h-[min(620px,calc(100vh-3rem))] lg:w-[min(880px,calc(100vw-3rem))] lg:grid-cols-[220px_minmax(0,1fr)] max-lg:inset-0 max-lg:h-dvh max-lg:max-w-none max-lg:translate-x-0 max-lg:translate-y-0 max-lg:grid-rows-[auto_minmax(0,1fr)_auto] max-lg:rounded-none"
      >
        <nav aria-label="Steps" className="border-r bg-card px-4 py-5 max-lg:hidden">
          <p className="mb-4 text-sm font-medium">Add an account</p>
          <ol className="flex flex-col gap-1">
            {ADD_STEPS.map((step, index) => (
              <li
                key={step}
                data-step-of={index}
                aria-current={index === draft.step ? "step" : undefined}
                className={
                  "flex min-h-9 items-center gap-2 rounded-md px-2 text-sm " +
                  (index === draft.step
                    ? "bg-accent font-medium"
                    : index < draft.step
                      ? "text-foreground"
                      : "text-muted-foreground")
                }
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px]">
                  {index < draft.step ? <Check className="size-3" /> : index + 1}
                </span>
                {step}
              </li>
            ))}
          </ol>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-col max-lg:contents">
          <div className="flex flex-col gap-2 px-6 pt-5 max-lg:px-4 max-lg:pt-4">
            <p data-step-bar className={why + " lg:hidden"}>
              Add an account · step {draft.step + 1} of {ADD_STEPS.length}
            </p>
            <div className="h-1 overflow-hidden rounded-full bg-muted lg:hidden" aria-hidden="true">
              <span
                className="block h-full bg-foreground"
                style={{ width: Math.round(((draft.step + 1) / ADD_STEPS.length) * 100) + "%" }}
              />
            </div>
            <DialogTitle className="pr-8 text-lg">{ADD_STEPS[draft.step]}</DialogTitle>
            <DialogDescription className="sr-only">
              Add an account: step {draft.step + 1} of {ADD_STEPS.length}
            </DialogDescription>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4 max-lg:px-4">
            <StepBody step={draft.step} />
          </div>
          <Footer step={draft.step} last={last} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The body of the step shown. */
function StepBody({ step }: { step: number }) {
  const bodies = [
    <HarnessStep key="harness" />,
    <KindStep key="kind" />,
    <ServersStep key="servers" />,
    <SignInStep key="signin" />,
    <CheckStep key="check" />,
    <WorkStep key="work" />,
  ];
  return bodies[step] ?? null;
}

/** A choice of a step: a card that says what it is and how it works. */
function Choice({
  on,
  title,
  lines,
  icon,
  pick,
  value,
}: {
  on: boolean;
  title: string;
  lines: readonly string[];
  icon?: "user" | "key";
  pick: () => void;
  value: string;
}) {
  return (
    <button
      type="button"
      data-choice={value}
      aria-pressed={on}
      onClick={pick}
      className="flex min-h-14 flex-col gap-1 rounded-md border bg-card px-3 py-2.5 text-left hover:bg-accent/60 aria-pressed:border-foreground aria-pressed:bg-accent"
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        {icon === "user" ? <User className="size-4" /> : null}
        {icon === "key" ? <KeyRound className="size-4" /> : null}
        {title}
      </span>
      {lines.map((line) => (
        <span key={line} className={why}>
          {line}
        </span>
      ))}
    </button>
  );
}

/** Step 1: the harness (only those Mission adds accounts on). */
function HarnessStep() {
  const draft = useData(addDraft);
  const set = useRun(setAdd);
  const book = useData(loginBook);
  const count = (id: string) =>
    book.kind === "read" ? book.logins.filter((one) => one.harness === id).length : 0;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">Which program runs on this account?</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {harnesses.map((one) => (
          <Choice
            key={one.id}
            value={one.id}
            on={draft.harness === one.id}
            title={one.name}
            lines={[
              count(one.id)
                ? "In use · " + count(one.id) + " account" + (count(one.id) === 1 ? "" : "s")
                : "Off now: turns on with this account",
            ]}
            pick={() => set.run({ input: { harness: one.id } })}
          />
        ))}
      </div>
    </div>
  );
}

/** Step 2: the kind, each with its nature (ux.md section 4). */
function KindStep() {
  const draft = useData(addDraft);
  const set = useRun(setAdd);
  const harness = harnesses.find((one) => one.id === draft.harness) ?? harnesses[0];
  const rows = natures[harness.id] ?? [];
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        How does it sign in? Each kind works its own way.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {harness.kinds.map((kind) => {
          const row = rows.find((one) => one[0] === kindWords[kind]);
          return (
            <Choice
              key={kind}
              value={kind}
              on={draft.kind === kind}
              icon={kind === "subscription" ? "user" : "key"}
              title={kindWords[kind]}
              lines={
                row ? [row[1], "Usage: " + row[2], "Servers: " + row[3], "Ends: " + row[4]] : []
              }
              pick={() => set.run({ input: { kind } })}
            />
          );
        })}
      </div>
    </div>
  );
}

function ServerName({ place }: { place: { server: string; name: string } }) {
  const book = useData(loginBook);
  const names = useResource(serverNames);
  return <>{names.label(book.kind === "read" ? book : undefined, place.server, place.name)}</>;
}

/** Step 3: its servers (a token: one) and its name. */
function ServersStep() {
  const draft = useData(addDraft);
  const set = useRun(setAdd);
  const book = useData(loginBook);

  const names = useResource(serverNames);
  const servers = book.kind === "read" ? book.servers : [];
  const one = draft.kind === "token";
  const here = draft.harness === "codex" && draft.kind === "apikey";
  const noteOf = (server: { server: string; note: string }) =>
    server.note
      ? "offline: add it later"
      : here && book.kind === "read" && server.server !== book.home
        ? "Codex keeps its key on this server only"
        : "online";
  // the profile id the name makes, as the server makes it
  const slug = draft.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (
    <div className="flex max-w-md flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">
          {one ? "Server (a token runs on one)" : "Servers (the same login can sit on many)"}
        </legend>
        <div className="divide-y rounded-md border bg-card">
          {servers.map((server) => (
            <label
              key={server.server}
              data-server-pick={server.server}
              className="flex min-h-12 cursor-pointer items-center gap-3 px-3 py-2 has-disabled:cursor-default has-disabled:opacity-60"
            >
              <input
                type={one ? "radio" : "checkbox"}
                name="servers"
                className="size-4"
                disabled={noteOf(server) !== "online"}
                checked={draft.servers.includes(server.server)}
                onChange={(event) =>
                  set.run({
                    input: {
                      servers: event.currentTarget.checked
                        ? one
                          ? [server.server]
                          : [...draft.servers, server.server]
                        : draft.servers.filter((id) => id !== server.server),
                    },
                  })
                }
              />
              <span className="flex flex-col">
                <span className="text-sm">{server.name}</span>
                <span className={why}>
                  {[
                    names.detail(
                      book.kind === "read" ? book : undefined,
                      server.server,
                      server.name,
                    ),
                    noteOf(server),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Name
        <Input
          name="name"
          autoComplete="off"
          placeholder="Such as research"
          value={draft.name}
          onChange={(event) => set.run({ input: { name: event.currentTarget.value } })}
        />
      </label>
      <ShareRules />
      <p data-id-preview className={why}>
        Its id: <span className="font-mono">{draft.harness + "-" + (slug || "…")}</span>. A server
        that has it already adds a number.
      </p>
    </div>
  );
}

function ShareRules() {
  const draft = useData(addDraft);
  const set = useRun(setAdd);
  if (draft.kind !== "subscription" || draft.harness !== "claude") return null;
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
      <input
        name="sameRules"
        type="checkbox"
        className="size-4 shrink-0"
        checked={draft.sameRules ?? true}
        onChange={(event) => set.run({ input: { sameRules: event.currentTarget.checked } })}
      />
      Same rules, skills and hooks as the first Claude on this server
    </label>
  );
}

/** Step 4: a subscription signs in on each server; a token or a key is pasted. */
function SignInStep() {
  const draft = useData(addDraft);
  return draft.kind === "subscription" ? <SubscriptionSignIn /> : <SecretForm />;
}

/** A subscription: each server it was added on signs in, one after the other. */
function SubscriptionSignIn() {
  const draft = useData(addDraft);
  const list = useData(profileList);
  const flow = useResource(signInDialog);
  const added = draft.added;
  if (added?.kind !== "added" || !added.servers.some((one) => one.state === "added")) {
    return <AddSaid />;
  }

  return (
    <div className="flex max-w-lg flex-col gap-3">
      <p className="text-sm text-muted-foreground">Sign in on each server.</p>
      {added.servers.map((one) => {
        const machine = added.servers.length > 1 ? one.name : undefined;
        const home = () => draft.harness === "claude" && draft.home === one.server;
        const find = () =>
          list.book?.server === one.server
            ? list.profiles.find((profile) => profile.id === one.id)
            : undefined;
        const profile = find();
        return (
          <div
            key={one.server}
            data-sign-on={one.server}
            className="flex flex-col gap-2 rounded-md border bg-card p-3 text-xs"
          >
            <span className="text-sm font-medium">
              <ServerName place={one} />
            </span>
            {one.state === "failed" ? (
              <span className="flex flex-wrap items-center gap-2">
                <span role="alert" className="text-destructive">
                  Not added here: {one.why}
                </span>
                <RetryButton />
              </span>
            ) : home() ? (
              <Button
                variant="plain"
                onClick={() => flow.start({ id: one.id }, draft.name, machine)}
              >
                Sign in
              </Button>
            ) : profile ? (
              <>
                <span className="flex flex-wrap items-center gap-2">
                  <SignIn profile={profile} machine={machine} />
                </span>
              </>
            ) : list.book?.server === one.server ? (
              <span className={why}>Reading the new profile…</span>
            ) : (
              <RemoteLogin server={one.server} id={one.id} label={draft.name} machine={machine} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** What each kind pastes, and what one looks like. */
const pasteWords: Record<"claude" | "codex", Record<"token" | "apikey", [string, string]>> = {
  claude: {
    token: ["A long-term token from claude setup-token.", "sk-ant-oat01-…"],
    apikey: ["An API key from the Claude Console.", "sk-ant-api03-…"],
  },
  codex: {
    token: ["Codex has no long-term token.", ""],
    apikey: ["An OpenAI API key.", "sk-…"],
  },
};

/**
 * A token or a key: pasted, saved with the account, then cleared from the page. A token on another server stops here,
 * with the way to move it.
 */
function SecretForm() {
  const draft = useData(addDraft);
  const add = useRun(addAccount);
  const forget = useRun(forgetAdd);
  const step = useRun(stepAdd);
  const check = useRun(checkAdd);
  const names = useResource(serverNames);
  const server = useData(loginBook, (book) => {
    if (book.kind !== "read") return "";
    const one = book.servers.find((at) => at.server === draft.servers[0]);
    return one && names.label(book, one.server, one.name);
  });

  const [hint, holder] = pasteWords[draft.harness][draft.kind === "token" ? "token" : "apikey"];
  const word = draft.kind === "token" ? "token" : "key";
  const said = draft.added;
  return (
    <form
      aria-label={"Paste the " + word}
      className="flex max-w-lg flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(
          form,
          event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null,
        );
        const secret = fields.get("secret");
        void add
          .runAsync({
            input: {
              secret: typeof secret === "string" ? secret : "",
              move: fields.get("move") === "1",
              back: fields.get("back") === "1",
            },
          })
          .then(async (done) => {
            if (done.kind !== "added") return;
            form.reset();
            step.run({ input: { step: 4 } });
            await check.runAsync({ input: {} });
          });
      }}
    >
      <p className="text-sm text-muted-foreground">
        {hint} It is saved on {draft.servers.length === 1 ? server || "its server" : "each server"}{" "}
        only. Mission keeps a fingerprint, never the {word}.
      </p>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Paste the {word}
        <Input
          name="secret"
          type="password"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={holder}
          onInput={() => (said ? forget.run({ input: {} }) : undefined)}
        />
      </label>
      <SecretSaid said={said} word={word} pending={add.status === "pending"} />
    </form>
  );
}

/** Below the paste: the token guard, a token on no server, or Save with why the last save did not add. */
function SecretSaid({
  said,
  word,
  pending,
}: {
  said: AccountAdded | null;
  word: string;
  pending: boolean;
}) {
  if (said?.kind === "elsewhere") return <TokenGuard server={said.server} pending={pending} />;
  if (said?.kind === "adrift") {
    return <Adrift why={said.why} from={said.from.name} pending={pending} />;
  }
  return <SaveSecret said={said} word={word} pending={pending} />;
}

/** Save, with why the last save did not add; not sure it arrived: no Save (it would write the token again), only Check again. */
function SaveSecret({
  said,
  word,
  pending,
}: {
  said: AccountAdded | null;
  word: string;
  pending: boolean;
}) {
  const unsure =
    said?.kind === "added" ? said.servers.filter((one) => one.state === "unknown") : [];
  if (unsure.length) return <Unsure servers={unsure} />;
  return (
    <span className="flex flex-col items-end gap-2">
      <Button type="submit" variant="primary" data-save-secret disabled={pending}>
        {pending ? <Spinner /> : null}
        Save {word}
      </Button>
      <AddSaid />
    </span>
  );
}

/**
 * An add whose write was not confirmed on some servers: "Not sure it arrived". Check again reads those servers only and
 * writes nothing; until it says, nothing more is written there (no Save, no Try again, no Put it back).
 */
function Unsure({ servers }: { servers: AccountAddedOn[] }) {
  const recheck = useRun(recheckAdd);
  const pending = recheck.status === "pending";
  return (
    <div
      role="alert"
      data-add-unsure
      className="flex flex-col gap-3 rounded-md border border-signal-text/40 bg-card p-3 text-sm"
    >
      {servers.map((one) => (
        <span key={one.server} className="flex items-start gap-2 text-signal-text">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Not sure it arrived on <ServerName place={one} />. Check again.
        </span>
      ))}
      <span className={why}>Check again reads the server again. It writes nothing.</span>
      <span>
        <Button
          type="button"
          variant="primary"
          data-recheck
          disabled={pending}
          onClick={() => recheck.run({ input: {} })}
        >
          {pending ? <Spinner /> : null}
          Check again
        </Button>
      </span>
    </div>
  );
}

/**
 * A move that took the token off its server but could not save it here: it is on no server now. Both choices submit the
 * form again with the token still in its field: here again, or back on the server it left.
 */
function Adrift({ why: text, from, pending }: { why: string; from: string; pending: boolean }) {
  return (
    <div
      role="alert"
      data-adrift
      className="flex flex-col gap-3 rounded-md border border-destructive/40 bg-card p-3 text-sm"
    >
      <span className="flex items-start gap-2 text-destructive">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {text}
      </span>
      <span className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" data-adrift-retry disabled={pending}>
          Try again here
        </Button>
        <Button
          type="submit"
          name="back"
          value="1"
          variant="plain"
          data-adrift-back
          disabled={pending}
        >
          Put it back on {from}
        </Button>
      </span>
    </div>
  );
}

/**
 * The token guard: the token runs on another server. "Move it here" submits the form again with move (the token is
 * read from its field again, never kept); Cancel clears the field and the guard.
 */
function TokenGuard({ server, pending }: { server: string; pending: boolean }) {
  const forget = useRun(forgetAdd);
  return (
    <div
      role="alert"
      data-token-guard
      className="flex flex-col gap-3 rounded-md border border-signal-text/40 bg-card p-3 text-sm"
    >
      <span className="flex items-start gap-2 text-signal-text">
        <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        This token already runs on {server}. A token runs on one server.
      </span>
      <span className={why}>
        Move it here: it is taken off {server} first (its leads there must move to another account
        first), then saved here. If saving here fails, this page still holds it to try again.
      </span>
      <span className="flex flex-wrap gap-2">
        <Button
          type="submit"
          name="move"
          value="1"
          variant="primary"
          data-move-here
          disabled={pending}
        >
          Move it here
        </Button>
        <Button
          type="button"
          variant="plain"
          data-guard-cancel
          onClick={(event) => {
            event.currentTarget.form?.reset();
            forget.run({ input: {} });
          }}
        >
          Cancel
        </Button>
      </span>
    </div>
  );
}

/**
 * What the add said, when it did not add: why; on each server that failed, why there, with Try again; a move refused
 * for its leads, with "Move leads first".
 */
function AddSaid({ small = false }: { small?: boolean }) {
  const said = useData(addDraft, (draft) => draft.added);
  if (!said || said.kind === "elsewhere" || said.kind === "adrift") return null;

  const text = small ? "text-xs" : "text-sm";
  return said.kind === "added" ? (
    <AddedSaid servers={said.servers} text={text} />
  ) : (
    <SaidWhy said={said} text={text} />
  );
}

/** An add with no server added: not sure it arrived on some (Check again), else why on each (Try again). */
function AddedSaid({ servers, text }: { servers: AccountAddedOn[]; text: string }) {
  const unsure = servers.filter((one) => one.state === "unknown");
  return unsure.length ? <Unsure servers={unsure} /> : <FailedAll servers={servers} text={text} />;
}

/** An add that failed on every server: why on each, with Try again (nothing when one has it). */
function FailedAll({ servers, text }: { servers: AccountAddedOn[]; text: string }) {
  if (servers.some((one) => one.state === "added")) return null;

  return (
    <div
      role="alert"
      data-add-said
      className={text + " flex flex-col items-end gap-1 text-destructive"}
    >
      {servers.map((one) => (
        <span key={one.server}>
          Not added on <ServerName place={one} />: {one.why}
        </span>
      ))}
      <RetryButton />
    </div>
  );
}

/** Why the add was refused or failed; a move refused for its leads, with "Move leads first". */
function SaidWhy({
  said,
  text,
}: {
  said: Extract<AccountAdded, { kind: "refused" | "failed" }>;
  text: string;
}) {
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <span role="alert" data-add-said className={text + " text-destructive"}>
        {said.kind === "refused" ? said.why : "Could not add it: " + said.error}
      </span>
      {said.kind === "refused" && said.leads ? <LeadsFirst {...said.leads} /> : null}
    </span>
  );
}

/** Try again on the servers that failed: a subscription adds again; a token or a key is pasted again (step 4). */
function RetryButton() {
  const kind = useData(addDraft, (draft) => draft.kind);
  const busy = useData(addDraft, (draft) => draft.busy);
  const add = useRun(addAccount);
  const step = useRun(stepAdd);
  return (
    <Button
      type="button"
      size="sm"
      variant="plain"
      data-retry
      disabled={busy}
      onClick={() =>
        kind === "subscription" ? add.run({ input: {} }) : step.run({ input: { step: 3 } })
      }
    >
      {kind === "subscription" ? "Try again" : "Paste it again"}
    </Button>
  );
}

/** A move refused while leads run on the token there: their server row, on Turn off (it moves them). */
function LeadsFirst({ server, provider }: { server: string; provider: string }) {
  const first = useRun(leadsFirst);
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      size="sm"
      variant="plain"
      data-leads-first
      onClick={() =>
        void first
          .runAsync({
            input: { server, provider, sheet: matchMedia("(max-width: 1023px)").matches },
          })
          .then((done) =>
            done.kind === "opened"
              ? navigate({ to: "/accounts/$login", params: { login: done.key } })
              : undefined,
          )
      }
    >
      Move leads first
    </Button>
  );
}

const stateWords: Record<AddCheck["state"], string> = {
  signedin: "Signed in",
  signedout: "Signed out",
  unknown: "Sign-in not known",
  missing: "Not seen yet",
  failed: "Not added",
};

/** Step 5: each server's word, its room, or why not. */
function CheckStep() {
  const checks = useData(addDraft, (draft) => draft.checks);
  const check = useRun(checkAdd);
  return (
    <div className="flex max-w-lg flex-col gap-3">
      <div className="divide-y rounded-md border bg-card">
        {checks.length ? (
          checks.map((one) => (
            <div
              key={one.server}
              data-check={one.server}
              data-check-state={one.state}
              className="flex min-h-12 flex-col justify-center gap-0.5 px-3 py-2"
            >
              <span className="flex items-center gap-2 text-sm">
                {one.state === "signedin" ? (
                  <Check aria-hidden="true" className="size-4" />
                ) : (
                  <CircleAlert aria-hidden="true" className="size-4 text-signal-text" />
                )}
                <span className="flex-1 font-medium">
                  <ServerName place={one} />
                </span>
                <span>{stateWords[one.state]}</span>
                {one.room === null ? null : (
                  <span className="tabular-nums text-muted-foreground">
                    {Math.round(one.room)} % room
                  </span>
                )}
              </span>
              {one.why ? <span className={why}>{one.why}</span> : null}
              {one.state === "failed" ? (
                <span>
                  <RetryButton />
                </span>
              ) : null}
            </div>
          ))
        ) : (
          <p className={why + " px-3 py-3"}>
            {check.status === "pending" ? "Checking…" : "Not checked yet."}
          </p>
        )}
      </div>
      <span>
        <Button
          variant="plain"
          size="sm"
          data-check-again
          disabled={check.status === "pending"}
          onClick={() => check.run({ input: {} })}
        >
          {check.status === "pending" ? <Spinner /> : null}
          Check again
        </Button>
      </span>
      <p className={why}>
        A login Paseo already knows (the same person on another server) joins that account in the
        list.
      </p>
    </div>
  );
}

/** Step 6: put work on it (the next slice fills this); for now it opens the new account. */
function WorkStep() {
  const finish = useRun(finishAdd);
  const navigate = useNavigate();
  return (
    <div className="flex max-w-lg flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        The account is ready. Move leads and chats onto it from its page.
      </p>
      <span>
        <Button
          variant="link"
          data-put-work
          onClick={() =>
            void finish
              .runAsync({ input: {} })
              .then((done) =>
                done.kind === "opened"
                  ? navigate({ to: "/accounts/$login", params: { login: done.key } })
                  : undefined,
              )
          }
        >
          Put work on it
        </Button>
      </span>
    </div>
  );
}

/** Back and Next (full width at the bottom on a phone); Next does the step's work first (nextAdd). */
function Footer({ step, last }: { step: number; last: boolean }) {
  const go = useRun(stepAdd);
  const busy = useData(addDraft, (draft) => draft.busy);
  return (
    <div className="flex items-center gap-2 border-t px-6 py-3 max-lg:px-4 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {step > 0 && !last ? (
        <Button
          variant="ghost"
          data-back
          disabled={busy}
          className="max-lg:h-11 max-lg:flex-1"
          onClick={() => go.run({ input: { step: step - 1 } })}
        >
          Back
        </Button>
      ) : null}
      <span className="flex-1 max-lg:hidden" />
      {step === 2 ? <AddSaidInline /> : null}
      <NextButton last={last} />
    </div>
  );
}

/** Next, Done, or Check (a subscription's sign-in); it waits for what its step needs. */
function NextButton({ last }: { last: boolean }) {
  const next = useRun(nextAdd);
  const add = useRun(addAccount);
  const waits = useData(
    addDraft,
    (draft) =>
      (draft.step === 2 && (!draft.servers.length || !/[a-z0-9]/i.test(draft.name))) ||
      (draft.step === 3 &&
        !(
          draft.added?.kind === "added" &&
          draft.added.servers.some((one) => one.state === "added") &&
          !draft.added.servers.some((one) => one.state === "unknown")
        )),
  );
  const word = useData(addDraft, (draft) =>
    draft.step === 3 && draft.kind === "subscription" ? "Check" : "Next",
  );

  const adding = useData(addDraft, (draft) => draft.busy);
  const busy = next.status === "pending" || add.status === "pending" || adding;
  return (
    <Button
      variant="primary"
      data-next
      className="max-lg:h-11 max-lg:flex-[2] max-lg:text-base"
      disabled={waits || busy}
      onClick={() => next.run({ input: {} })}
    >
      {busy ? <Spinner /> : null}
      {last ? "Done" : word}
    </Button>
  );
}

/** On step 3, why the add was refused (or failed on every server), beside Next. */
function AddSaidInline() {
  return <AddSaid small />;
}
