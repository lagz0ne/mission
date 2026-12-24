import { Plus } from "lucide-react";
import { useId, useRef } from "react";

import { Button } from "@/components/ui/button";

import { sampleCode, type Account } from "./one-fixtures";
import type { Panel, Pick } from "./one-missions";
import { Service } from "./one-service";

const choice = "flex min-h-12 w-full items-center px-4 text-left hover:bg-muted/60";

export function SignInStep({
  panel,
  pick,
  tools,
  source,
}: {
  panel: Panel;
  pick: Pick;
  tools?: string[];
  source?: Account;
}) {
  const token = useRef<HTMLInputElement>(null);
  const { step, vendor = "", message } = panel;
  const paste = vendor === "Cloudflare";
  const cancel = <Button onClick={() => pick("Cancel", source)}>Cancel</Button>;

  const methods = () => {
    const method = paste ? "Paste an API token" : "Sign in";
    return (
      <>
        {step === "add" && (
          <div className="divide-y border-y">
            {tools?.map((tool) => (
              <button
                key={tool}
                className={choice}
                onClick={() => pick("Service", undefined, tool)}
              >
                <Service name={tool} />
              </button>
            ))}
          </div>
        )}
        {step === "service" && (
          <div className="border-y">
            <button
              className={choice}
              onClick={() => pick(paste ? "Token" : "Sign in", source, vendor)}
            >
              {method}
            </button>
            {vendor === "Claude" && (
              <button
                className={choice + " text-muted-foreground"}
                onClick={() => pick("Token", source, vendor)}
              >
                Use a long-term token
              </button>
            )}
          </div>
        )}
      </>
    );
  };

  const waiting = () => {
    const code = vendor === "Codex" || vendor === "GitHub";
    return (
      <>
        {step === "waiting" && (
          <div
            className="px-4 pb-2"
            ref={(node) => {
              if (!node) return;
              const timer = setTimeout(() => pick("Expired", source, vendor), 300_000);
              return () => clearTimeout(timer);
            }}
          >
            <p>
              {code
                ? "Enter this code on the " + vendor + " sign-in page."
                : "Approve sign-in on the Claude page."}
            </p>
            {code && (
              <div className="mt-3 flex items-center gap-3">
                <strong className="select-all font-mono text-xl tracking-wide">{sampleCode}</strong>
                <Button
                  onClick={async (event) => {
                    const button = event.currentTarget;
                    try {
                      await navigator.clipboard.writeText(sampleCode);
                      button.textContent = "Copied";
                    } catch {
                      button.textContent = "Select code";
                      window
                        .getSelection()
                        ?.selectAllChildren(button.previousElementSibling ?? button);
                    }
                  }}
                >
                  Copy
                </Button>
              </div>
            )}
          </div>
        )}
      </>
    );
  };

  const submit = () => (
    <>
      {step === "token" ? (
        <form
          className="grid gap-3 p-4"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const field = token.current;
            if (!field) return;

            // A synthetic length check only. Nothing typed enters the operation, a URL or storage.
            const valid = field.value.trim().length >= 8;
            field.value = "";
            pick(valid ? "Finish" : "Wrong", source, valid && !paste ? "token" : vendor);
          }}
        >
          <label>
            {paste ? "Cloudflare API token" : "Claude long-term token"}
            <input
              type="password"
              ref={token}
              onInput={() => {
                if (message) pick("Token", source, vendor);
              }}
              required
              autoComplete="off"
              spellCheck={false}
              className="mt-2 h-11 w-full rounded-md border bg-card px-3 text-base"
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit" variant="primary">
              Add
            </Button>
            {cancel}
          </div>
        </form>
      ) : (
        <div className="flex gap-2 p-3">
          {step === "waiting" && (
            <Button variant="primary" onClick={() => pick("Finish", source, vendor)}>
              I approved it
            </Button>
          )}
          {cancel}
        </div>
      )}
    </>
  );

  return (
    <div
      key={step}
      className="mx-3 mb-3 rounded-lg border bg-background text-sm"
      ref={(node) => {
        if (!node) return;
        node.querySelector<HTMLElement>("input, h3")?.focus({ preventScroll: true });
        node.scrollIntoView({ block: "nearest" });
      }}
    >
      {step !== "token" && (
        <h3 tabIndex={-1} className="px-4 py-3 font-medium outline-none">
          {step === "add" ? "Which service?" : <Service name={vendor} />}
        </h3>
      )}
      {message && (
        <p role="alert" className="px-4 pt-3 text-signal-text">
          {message}
        </p>
      )}
      {methods()}
      {waiting()}
      {submit()}
    </div>
  );
}

export function Add({ tools, panel, pick }: { tools: string[]; panel?: Panel; pick: Pick }) {
  const id = useId();
  const open = panel?.key === "" && panel.step !== "closed";
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className={choice + " gap-3 text-sm"}
        onClick={() => pick(open ? "Close" : "Add")}
      >
        <Plus className="size-5" aria-hidden />
        Add
      </button>
      <div id={id} hidden={!open}>
        {open && <SignInStep panel={panel} pick={pick} tools={tools} />}
      </div>
    </>
  );
}
