import { useNavigate } from "@tanstack/react-router";
import { useRun } from "@tinkered/react";

import { Button } from "@/components/ui/button";

import type { AccountBook, AccountEntry } from "./account-contract";
import { changeAccount, signInProfile } from "./profiles";

const field = "mt-1 block w-full border bg-background";
type Target = { book: AccountBook; entry: AccountEntry };

/** An account's default model and thinking on one server. */
export function DefaultsForm({ book, entry }: Target) {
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

/** Signs a profile in on a linked server: its CLI's login runs in a terminal there, which opens. */
export function RemoteLogin({ server, id }: { server: string; id: string }) {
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
