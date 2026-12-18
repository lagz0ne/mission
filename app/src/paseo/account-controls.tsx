import { useNavigate } from "@tanstack/react-router";
import { useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";

import type { AccountBook, AccountEntry } from "./account-contract";
import { changeAccount, signInProfile } from "./profiles";

const field = "h-10 min-w-0 w-full rounded-md border bg-background px-2 text-base sm:text-sm";
type Target = { book: AccountBook; entry: AccountEntry };

function DefaultsForm({ book, entry }: Target) {
  const save = useRun(changeAccount);
  const levels = [
    ...new Set(
      entry.models.flatMap((model) => model.thinkingOptions?.map((level) => level.id) ?? []),
    ),
  ];
  return (
    <form
      className="grid min-w-0 gap-2 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const value = (name: string) => {
          const selected = fields.get(name);
          return typeof selected === "string" ? selected : "";
        };
        save.run({
          input: {
            action: "defaults",
            server: book.server,
            id: entry.id,
            model: value("model"),
            thinking: value("thinking"),
          },
        });
      }}
    >
      <label className="min-w-0">
        Default model
        <select
          className={field}
          name="model"
          defaultValue={entry.model ?? ""}
          onChange={(event) => {
            const thinking = event.currentTarget.form?.querySelector("select[name=thinking]");
            if (thinking instanceof HTMLSelectElement) {
              const model = entry.models.find((one) => one.id === event.currentTarget.value);
              thinking.value = "";
              for (const option of thinking.options) {
                option.hidden =
                  Boolean(option.value) &&
                  !model?.thinkingOptions?.some((level) => level.id === option.value);
              }
            }
          }}
        >
          <option value="">Provider default</option>
          {entry.models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.id}
            </option>
          ))}
        </select>
      </label>
      <label className="min-w-0">
        Thinking
        <select className={field} name="thinking" defaultValue={entry.thinkingOptionId ?? ""}>
          <option value="">Model default</option>
          {levels.map((level) => (
            <option
              key={level}
              value={level}
              hidden={
                !entry.models
                  .find((one) => one.id === entry.model)
                  ?.thinkingOptions?.some((one) => one.id === level)
              }
            >
              {level}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <Button variant="plain" type="submit" disabled={save.status === "pending"}>
          Save defaults
        </Button>
        <span className="text-muted-foreground">
          For new work on this server. Explicit model choices take priority.
        </span>
      </div>
      {save.data ? <p role={save.data.ok ? "status" : "alert"}>{save.data.message}</p> : null}
    </form>
  );
}

function MoveLeads({ entry, candidates }: { entry: AccountEntry; candidates: AccountEntry[] }) {
  return (
    <>
      <strong>
        Move {entry.leads.length} mission {entry.leads.length === 1 ? "lead" : "leads"} before
        disabling
      </strong>
      <ul>
        {entry.leads.map((one) => (
          <li key={one.id}>
            {one.name}
            {one.background ? " · background" : ""}
          </li>
        ))}
      </ul>
      <label>
        Replacement on this server
        <select required className={field} name="replacement" defaultValue="">
          <option value="">
            {candidates.length ? "Choose a profile" : "No other ready profile for this provider"}
          </option>
          {candidates.map((one) => (
            <option key={one.id} value={one.id}>
              {one.label} · {one.id}
            </option>
          ))}
        </select>
      </label>
      <p>
        Mission will check login and quota, then queue a switch in each existing lead. The old
        profile stays enabled until every move is verified. Moves already made will stay in place.
      </p>
    </>
  );
}

function Availability({ book, entry }: Target) {
  const apply = useRun(changeAccount);
  const candidates = book.entries.filter(
    (one) =>
      one.enabled &&
      one.status === "ready" &&
      one.base === entry.base &&
      one.id !== entry.id &&
      !entry.shared.includes(one.id),
  );
  const move = entry.enabled && entry.leads.length > 0;

  const blocked = () => apply.status === "pending" || (move && !candidates.length);
  const label = () =>
    move ? "Move leads and disable" : entry.enabled ? "Disable profile" : "Enable profile";
  return (
    <div className="border-t pt-3">
      <form
        key={JSON.stringify([entry.enabled, entry.leads])}
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const replacement = new FormData(event.currentTarget).get("replacement");
          const target = { id: entry.id, server: book.server };
          apply.run({
            input: entry.enabled
              ? {
                  ...target,
                  action: "disable",
                  replacement: typeof replacement === "string" ? replacement : "",
                  leads: entry.leads.map((one) => one.id),
                }
              : { ...target, action: "enable" },
          });
        }}
      >
        {move ? <MoveLeads entry={entry} candidates={candidates} /> : null}
        {entry.enabled ? (
          <label className="flex min-h-10 items-center gap-2">
            <input required type="checkbox" className="size-4 shrink-0" />
            Disable {entry.label} on this server. Chats stay assigned. Enabling again keeps the new
            assignments.
          </label>
        ) : null}
        <Button type="submit" className="justify-self-start" variant="plain" disabled={blocked()}>
          {label()}
        </Button>
      </form>
      {apply.data ? (
        <p className="mt-2" role={apply.data.ok ? "status" : "alert"}>
          {apply.data.message}
        </p>
      ) : null}
    </div>
  );
}

function AccountInfo({ entry, unchecked }: { entry: AccountEntry; unchecked: boolean }) {
  return (
    <>
      {" "}
      <p className="text-muted-foreground">
        {entry.id} · {entry.enabled ? entry.status : "disabled"} · {entry.leads.length} leads
        {unchecked ? " · check login below" : ""}
        {entry.model ? " · " + entry.model : ""}
      </p>
      {entry.shared.length ? (
        <p>Shares a login with {entry.shared.join(", ")}. Disabling affects only this profile.</p>
      ) : null}
    </>
  );
}

export function AccountControls({
  book,
  id,
  remote = false,
}: {
  book?: AccountBook;
  id: string;
  remote?: boolean;
}) {
  const entry = book?.entries.find((one) => one.id === id);
  if (!book || !entry) return null;
  return (
    <div className="mt-1 space-y-1 px-3 text-xs">
      <AccountInfo entry={entry} unchecked={remote} />
      <details>
        <summary className="cursor-pointer py-3 font-medium hover:underline">
          Manage profile
        </summary>
        <div className="grid min-w-0 gap-4 rounded-lg bg-muted/40 p-3">
          {["claude", "codex"].includes(entry.base) ? (
            <CheckLogin entry={entry} book={book} remote={remote} />
          ) : null}
          <DefaultsForm
            book={book}
            entry={entry}
            key={JSON.stringify([entry.model, entry.thinkingOptionId])}
          />
          <Availability entry={entry} book={book} />
        </div>
      </details>
    </div>
  );
}

function CheckLogin({ book, entry, remote }: Target & { remote: boolean }) {
  const check = useRun(changeAccount);
  const id = entry.id;
  return (
    <div className="space-y-2">
      <Button
        variant="plain"
        disabled={check.status === "pending"}
        onClick={() => check.run({ input: { action: "check", server: book.server, id } })}
      >
        Check login
      </Button>
      {remote ? (
        <>
          <p className="text-muted-foreground">
            Runs a temporary CLI status check on this host. Only the result is shown.
          </p>
          <RemoteLogin server={book.server} id={id} />
        </>
      ) : null}
      {check.data ? <p role={check.data.ok ? "status" : "alert"}>{check.data.message}</p> : null}
    </div>
  );
}

function RemoteLogin({ server, id }: { server: string; id: string }) {
  const login = useRun(signInProfile);
  const navigate = useNavigate();
  const result = login.data;
  return (
    <>
      <Button
        variant="plain"
        disabled={login.status === "pending"}
        onClick={() =>
          void login.runAsync({ input: { server, id } }).then((done) => {
            if (done.kind === "opened") {
              void navigate({
                to: "/terminals/$terminal",
                params: { terminal: done.terminal },
                search: { space: "", host: server },
              });
            }
          })
        }
      >
        Sign in on host
      </Button>
      <p>
        Approve in the provider browser or follow the terminal prompt, then return here and check
        login.
      </p>
      {result && result.kind !== "opened" ? (
        <p role="alert">{result.kind === "failed" ? result.error : result.why}</p>
      ) : null}
    </>
  );
}
