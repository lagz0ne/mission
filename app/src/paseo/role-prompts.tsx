import { data, operation, resource } from "@tinkered/core";
import { useData, useRun } from "@tinkered/react";
import { z } from "zod/mini";
import { ChevronRight } from "lucide-react";
import { useRef } from "react";

import { CopyButton } from "@/components/copy";
import { SettingsCard } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Loading } from "@/shell/loading";

import { bridge } from "./bridge";
import { Column, PageTitle } from "./one-row";
import {
  rolePromptRoles,
  type RolePrompt,
  type RolePromptRole,
  type RolePromptsRead,
} from "./role-prompts-contract";


/** The prompts read once for the page: loading until the server answers, then read, old, or failed. */
export const rolePromptsBook = data<RolePromptsRead | { kind: "loading" }>({
  label: "paseo.rolePrompts.book",
  initial: { kind: "loading" },
});

/** One prompts read on its way is shared by every mount and Try again; a new read starts only when none runs. */
const promptsReader = resource({
  label: "paseo.rolePrompts.reader",
  depends: { read: bridge.api["rolePrompts.read"], book: rolePromptsBook.controller },
  factory: ({ read, book }) => {
    let pending: Promise<RolePromptsRead> | undefined;
    const start = (): Promise<RolePromptsRead> => {
      if (pending) return pending;
      book.set({ kind: "loading" });
      pending = read
        .run({ input: {} })
        .catch(() => ({ kind: "failed" }) as const)
        .then((answer) => {
          pending = undefined;
          book.set(answer);
          return answer;
        });
      return pending;
    };
    return { start };
  },
});

/** Reads the prompts from the server, with loading shown while the command runs. */
export const readRolePrompts = operation({
  label: "paseo.rolePrompts.read",
  input: z.object({}),
  depends: { reader: promptsReader },
  run: ({ reader }) => reader.start(),
});

/** Which role prompts are open, by role. Closed at first. */
export const rolePromptsOpen = data<Record<string, boolean | undefined>>({
  label: "paseo.rolePrompts.open",
  initial: {},
});

export const setRolePromptOpen = operation({
  label: "paseo.rolePrompts.open.set",
  input: z.object({ role: z.string(), open: z.boolean() }),
  depends: { open: rolePromptsOpen.controller },
  run: ({ open }, { input: { role, open: on } }) => {
    open.set({ ...open.get(), [role]: on });
    return on;
  },
});

const names: Record<RolePromptRole, string> = {
  manager: "Project manager",
  lead: "Lead",
  doer: "Doer",
  reviewer: "Reviewer",
};

const givens = { system: "System prompt", "first-message": "First message" } as const;

function RoleRow({ role }: { role: RolePrompt }) {
  const open = !!useData(rolePromptsOpen, (all) => all[role.role]);
  const setOpen = useRun(setRolePromptOpen);
  const name = names[role.role];
  const panel = `role-prompt-${role.role}`;

  return (
    <section data-role-prompt={role.role} className="min-w-0">
      <div className="flex min-h-14 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2">
        <h2 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => setOpen.run({ input: { role: role.role, open: !open } })}
            className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-sm text-left text-sm font-medium outline-none hover:bg-muted/60 active:bg-muted focus-visible:inset-ring-2 focus-visible:inset-ring-primary"
          >
            <ChevronRight
              aria-hidden="true"
              className={"size-4 shrink-0 text-muted-foreground transition-transform " + (open ? "rotate-90" : "")}
            />
            <span className="min-w-0 wrap-anywhere">{name}</span>
          </button>
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground">{givens[role.given]}</span>
        <CopyButton
          label={"Copy " + name + " prompt"}
          text={() => role.text}
          className="min-h-11 min-w-11 justify-center"
        >
          Copy
        </CopyButton>
      </div>
      {open ? (
        <pre
          id={panel}
          data-role-text
          className="min-w-0 overflow-hidden border-t bg-muted/30 px-4 py-3 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap"
        >
          {role.text}
        </pre>
      ) : null}
    </section>
  );
}

function Prompts({ command, roles }: { command: string; roles: readonly RolePrompt[] }) {
  const ordered = rolePromptRoles
    .map((role) => roles.find((one) => one.role === role))
    .filter((one): one is RolePrompt => one !== undefined);

  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground wrap-anywhere">
        These are the texts a new chat gets now; a chat that already runs keeps the text of its
        start. Command{" "}
        <span data-role-command className="font-mono">
          {command.slice(0, 8)}
        </span>
        .
      </p>
      <SettingsCard>
        <div data-role-prompts className="min-w-0 divide-y">
          {ordered.map((role) => (
            <RoleRow key={role.role} role={role} />
          ))}
        </div>
      </SettingsCard>
    </>
  );
}

/** Settings > Role prompts: the real text each role starts with, read only. */
export function RolePromptsScreen() {
  const got = useData(rolePromptsBook);
  const read = useRun(readRolePrompts);
  const asked = useRef(false);

  return (
    <Column>
      <PageTitle name="Role prompts" back="/settings" />
      <div
        ref={(box) => {
          if (!box || asked.current) return;
          asked.current = true;
          void read.runAsync({ input: {} }).catch(() => undefined);
        }}
      >
        {got.kind === "loading" ? (
          <Loading label="Loading role prompts…" />
        ) : got.kind === "old" ? (
          <p role="status" data-role-old className="text-sm text-muted-foreground wrap-anywhere">
            This version of the mission command cannot show the prompts yet.
          </p>
        ) : got.kind === "failed" ? (
          <div data-role-failed className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive wrap-anywhere">
              Could not read the role prompts.
            </p>
            <Button
              className="min-h-11"
              variant="plain"
              disabled={read.status === "pending"}
              onClick={() => read.run({ input: {} })}
            >
              Try again
            </Button>
          </div>
        ) : (
          <Prompts command={got.command} roles={got.roles} />
        )}
      </div>
    </Column>
  );
}

