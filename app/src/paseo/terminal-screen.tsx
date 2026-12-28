import { Link, useNavigate } from "@tanstack/react-router";

import "@xterm/xterm/css/xterm.css";
import { useData, useResource, useRun } from "@tinkered/react";
import { Plus, SquareTerminal, Trash2 } from "lucide-react";

import { tap } from "@/components/tap";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { PlaceTitle, TopBar } from "@/shell/top-bar";
import { TermAbout, TermName, TermRows } from "@/terms/term-label";
import { liveTerms } from "@/terms/terms";

import { bridge } from "./bridge";
import { hostList } from "./hosts";
import { Heading } from "./screens";
import { holdTerminal, terminalHeld } from "./term-keys";
import { pasteBox, terminalNote } from "./term-send";
import {
  killTerminal,
  newTerminal,
  terminalKit,
  terminalList,
  terminalState,
  type Term,
} from "./terminals";

// A workspace's terminals and one terminal whole on the screen, as Paseo's app has them (terminals.ts). The page loads
// with the route: xterm.js and its style come only here.

/**
 * The keys a phone's keyboard lacks, as Paseo's key bar has them (Esc, Tab, Ctrl and Alt held for the next key,
 * arrows, Enter, Paste), with ^C and the keys a pager or an editor wants. Each goes as the screen reads keys (term-keys.ts).
 */
const keys: readonly ({ label: string; name: string } & (
  | { key: string; ctrl?: boolean }
  | { hold: "ctrl" | "alt" }
  | { paste: true }
))[] = [
  { label: "Esc", name: "Escape", key: "Escape" },
  { label: "Tab", name: "Tab", key: "Tab" },
  { label: "Ctrl", name: "Control", hold: "ctrl" },
  { label: "Alt", name: "Alt", hold: "alt" },
  { label: "^C", name: "Control C", key: "c", ctrl: true },
  { label: "⏎", name: "Enter", key: "Enter" },
  { label: "↑", name: "Up", key: "ArrowUp" },
  { label: "↓", name: "Down", key: "ArrowDown" },
  { label: "←", name: "Left", key: "ArrowLeft" },
  { label: "→", name: "Right", key: "ArrowRight" },
  { label: "Paste", name: "Paste", paste: true },
  { label: "^D", name: "Control D", key: "d", ctrl: true },
  { label: "Home", name: "Home", key: "Home" },
  { label: "End", name: "End", key: "End" },
  { label: "PgUp", name: "Page up", key: "PageUp" },
  { label: "PgDn", name: "Page down", key: "PageDown" },
];

/** A workspace's terminals: each opens whole; a new one opens at once. */
export function TerminalsScreen({ space }: { space: string }) {
  const workspace = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const list = useData(terminalList);
  const kit = useResource(terminalKit);
  const make = useRun(newTerminal);
  const navigate = useNavigate();

  const terms = list.terms[space] ?? [];
  const dir = workspace?.dir ?? "";
  const made = make.data?.kind === "failed" ? make.data.error : "";
  const onMake = () =>
    void make
      .runAsync({ input: { workspace: space, dir, name: `Terminal ${terms.length + 1}` } })
      .then((done) =>
        done.kind === "made"
          ? navigate({
              to: "/terminals/$terminal",
              params: { terminal: done.id },
              search: { space },
            })
          : undefined,
      );

  return (
    <>
      <TopBar
        actions={<NewTerminal dir={dir} pending={make.status === "pending"} onMake={onMake} />}
      >
        <Heading>Terminals{workspace ? ` · ${workspace.name}` : ""}</Heading>
      </TopBar>
      <div className="min-h-0 flex-1 overflow-auto pb-6" ref={kit.list(space, dir)}>
        <TerminalRows space={space} terms={terms} problem={made || list.error} />
      </div>
    </>
  );
}

/** Opens a new terminal in the workspace's folder; it waits for the folder and for the one it opens. */
function NewTerminal({
  dir,
  pending,
  onMake,
}: {
  dir: string;
  pending: boolean;
  onMake: () => void;
}) {
  return (
    <Button size="sm" variant="plain" disabled={dir === "" || pending} onClick={onMake}>
      <Plus /> New terminal
    </Button>
  );
}

/** The list itself: what went wrong, that there are none, or each terminal as a link. */
function TerminalRows({
  space,
  terms,
  problem,
}: {
  space: string;
  terms: readonly Term[];
  problem: string;
}) {
  return (
    <>
      {problem ? (
        <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : null}
      {terms.length ? null : (
        <p className="px-6 py-8 text-sm text-muted-foreground max-sm:px-4">
          No terminals in this workspace.
        </p>
      )}
      <TermRows list={terms} className="divide-y border-y bg-card">
        {terms.map((one) => (
          <li key={one.id} data-terminal={one.id}>
            <Link
              to="/terminals/$terminal"
              params={{ terminal: one.id }}
              search={{ space }}
              className="flex items-center gap-3 px-6 py-2.5 hover:bg-muted max-sm:px-4"
            >
              <SquareTerminal className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-1 flex-col">
                <TermName
                  id={one.id}
                  name={one.name}
                  title={one.title}
                  className="truncate text-sm"
                />
                <TermAbout id={one.id} name={one.name} title={one.title} />
              </span>
            </Link>
          </li>
        ))}
      </TermRows>
    </>
  );
}

/**
 * A terminal's way back and its name: its workspace's terminals when it was opened from there, else every terminal
 * (src/terms); its name as either list read it.
 */
function TermTitle({
  terminal,
  space,
  local,
}: {
  terminal: string;
  space: string;
  local: boolean;
}) {
  const name = useData(terminalList, (list) =>
    list.terms[space]?.find((one) => one.id === terminal),
  );
  const listed = useData(liveTerms, (list) => list.terms.find((one) => one.id === terminal));
  // the page's own read of every terminal is the newer one: its title says what runs now
  const shown = listed ?? name;

  return (
    <>
      {space && local ? (
        <Link
          to="/workspaces/$space/terminals"
          params={{ space }}
          className="text-muted-foreground hover:text-foreground max-sm:hidden"
        >
          Terminals
        </Link>
      ) : (
        <Link to="/terminals" className="text-muted-foreground hover:text-foreground max-sm:hidden">
          Terminals
        </Link>
      )}
      <span className="text-muted-foreground max-sm:hidden">/</span>
      <TermName id={terminal} name={shown?.name} title={shown?.title} className="truncate" tab />
    </>
  );
}

/** Under a terminal's head, its quiet line: whose it is, a lead's wait, and the command whole on a tap (TermAbout). */
function TermHeadAbout({ terminal, space }: { terminal: string; space: string }) {
  const name = useData(terminalList, (list) =>
    list.terms[space]?.find((one) => one.id === terminal),
  );
  const listed = useData(liveTerms, (list) => list.terms.find((one) => one.id === terminal));
  const shown = listed ?? name;

  return (
    <div className="min-w-0 border-b px-6 py-1 max-sm:px-3">
      <TermAbout id={terminal} name={shown?.name} title={shown?.title} whole />
    </div>
  );
}

/** One terminal, whole: its screen live, the keys a phone lacks, and a way to end it. */
export function TerminalScreen({
  terminal,
  space,
  host,
}: {
  terminal: string;
  space: string;
  /** The linked host it is on (a far lead's), as its link says; none: this daemon's. */
  host?: string;
}) {
  const kit = useResource(terminalKit);
  // Workspace links include even this daemon's id. Until it is known, keep the all-terminals route.
  const selfId = useData(hostList, (list) => list.selfId);
  const local = !host || host === selfId;
  const state = useData(terminalState, (all) => all[terminal] ?? "opening");
  const workspace = [...useData(bridge.live.workspaces.where({}))].find((one) => one.id === space);
  const kill = useRun(killTerminal);
  const navigate = useNavigate();

  // the daemon's words when it cannot end it, or why the terminal ended (an exit of its own says nothing)
  const problem =
    kill.data?.kind === "failed"
      ? kill.data.error
      : ["opening", "live", "exited"].includes(state)
        ? ""
        : state;
  return (
    <>
      <div data-terminal-head className="min-w-0 shrink-0">
        <PlaceTitle
          actions={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="End this terminal"
              disabled={kill.status === "pending"}
              onClick={() =>
                void kill
                  .runAsync({
                    input: {
                      workspace: workspace?.id ?? "",
                      dir: workspace?.dir ?? "",
                      terminal,
                      server: kit.host(terminal) ?? host,
                    },
                  })
                  .then((done) =>
                    done.kind !== "killed"
                      ? undefined
                      : workspace && local
                        ? navigate({
                            to: "/workspaces/$space/terminals",
                            params: { space },
                            replace: true,
                          })
                        : navigate({ to: "/terminals", replace: true }),
                  )
              }
            >
              <Trash2 />
            </Button>
          }
        >
          <Heading>
            <TermTitle terminal={terminal} space={space} local={local} />
            <span
              data-terminal-state={state}
              className="shrink-0 font-mono text-xs text-muted-foreground"
            >
              {state}
            </span>
          </Heading>
        </PlaceTitle>
        <TermHeadAbout terminal={terminal} space={space} />
      </div>
      {problem ? (
        <Alert className="mx-6 mt-4 w-auto max-sm:mx-4" role="alert">
          <AlertDescription>{problem}</AlertDescription>
        </Alert>
      ) : null}
      {/* FitAddon measures its parent's full height and width, including any padding. */}
      <div className="relative min-h-0 flex-1 bg-terminal p-2">
        <div
          data-terminal-screen={terminal}
          className="h-full overflow-auto bg-terminal font-mono text-terminal-foreground"
          ref={kit.screen(terminal, host)}
        />
        <KeysNote terminal={terminal} />
        <PasteHere terminal={terminal} />
      </div>
      <KeyBar terminal={terminal} live={state === "live"} />
    </>
  );
}

/** The keys a phone's keyboard lacks. One tap is one key, also when the keyboard goes in the middle of it (tap). */
function KeyBar({ terminal, live }: { terminal: string; live: boolean }) {
  const kit = useResource(terminalKit);
  const press = useResource(tap);
  const hold = useRun(holdTerminal);
  const held = useData(terminalHeld, (all) => all[terminal]);
  return (
    <div
      role="toolbar"
      aria-label="Keys"
      className="flex shrink-0 gap-1 overflow-x-auto border-t bg-card px-2 py-1.5"
    >
      {keys.map((key) => (
        <Button
          key={key.name}
          ref={press}
          size="sm"
          variant="plain"
          aria-label={key.name}
          aria-pressed={"hold" in key ? !!held?.[key.hold] : undefined}
          className="font-mono aria-pressed:bg-primary aria-pressed:text-primary-foreground"
          disabled={!live}
          // the terminal keeps the focus, so a phone's keyboard stays up
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if ("hold" in key) {
              void hold.runAsync({ input: { terminal, change: key.hold } });
              kit.finishWord(terminal, key.hold);
            } else if ("paste" in key) kit.paste(terminal);
            else kit.press(terminal, key);
          }}
        >
          {key.label}
        </Button>
      ))}
    </div>
  );
}

/** What became of the keys: a paste's length, a send that waits or failed. On the half without the cursor. */
function KeysNote({ terminal }: { terminal: string }) {
  const note = useData(terminalNote, (all) => all[terminal]);
  const kit = useResource(terminalKit);
  return (
    <div
      role="status"
      className={`pointer-events-none absolute inset-x-2 z-10 flex justify-center ${kit.low(terminal) ? "top-2" : "bottom-2"}`}
    >
      {note ? (
        <p
          data-terminal-note={note.kind}
          className={`rounded-lg border bg-popover px-3 py-1.5 text-sm shadow-md ${note.kind === "failed" ? "text-destructive" : "text-popover-foreground"}`}
        >
          {note.text}
        </p>
      ) : null}
    </div>
  );
}

/** A box to paste into, when the Paste key got no text. A paste goes at once; the field keeps nothing of it. */
function PasteHere({ terminal }: { terminal: string }) {
  const why = useData(pasteBox, (all) => all[terminal]);
  const kit = useResource(terminalKit);
  const press = useResource(tap);
  const go = (text: string) => {
    kit.shutPaste(terminal);
    if (text) kit.given(terminal, text);
  };
  return why === undefined ? null : (
    <form
      data-terminal-paste
      aria-label="Paste into the terminal"
      className="absolute inset-x-2 bottom-2 z-10 flex flex-col gap-2 rounded-lg border bg-popover p-3 text-sm text-popover-foreground shadow-md"
      onSubmit={(event) => {
        event.preventDefault();
        const text = new FormData(event.currentTarget).get("paste");
        go(typeof text === "string" ? text : "");
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") go("");
      }}
    >
      <p role="status">{why} Hold a finger on this box and paste:</p>
      <Textarea
        ref={(field: HTMLTextAreaElement | null) => field?.focus()}
        name="paste"
        aria-label="Paste here"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className="max-h-24 min-h-11"
        onPaste={(event) => {
          const text = event.clipboardData?.getData("text/plain");
          if (!text) return;

          event.preventDefault();
          go(text);
        }}
      />
      <div className="flex justify-end gap-2">
        <Button ref={press} type="submit" size="sm">
          Send to the terminal
        </Button>
        <Button type="button" size="sm" variant="plain" onClick={() => go("")}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
