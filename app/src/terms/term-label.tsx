import { useData, useResource } from "@tinkered/react";
import { type ComponentProps, createContext, type ReactNode, use, useCallback } from "react";

import { CopyButton } from "@/components/copy";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { terminalList } from "@/paseo/terminals";

import { terms } from "./contract";
import { termNames, type TermNames } from "./name";
import { liveTerms } from "./terms";

// A terminal's one name (termNames) and its quiet line, as every place that shows a terminal draws them: the Terminals
// list, a workspace's terminals, the terminal's head and tab title, a mission's own terminals, a lead's wait in one.

/** The names a terminal has: its owner record's, its lead's note of it (mission term), and Paseo's; and its title. */
type Named = { id: string; name?: string | null; title?: string | null };

type Owner = { owner?: string; name?: string; handedTo?: string } | undefined;

/** What Paseo lists for a terminal: its name and its title (every terminal's read, else its workspace's). */
type Listed = { name?: string | null; title?: string | null } | undefined;

/**
 * What the app knows of a terminal: its owner record; the note of a lead that waits in it, a lead of this daemon or a
 * far one (a lead or a doer on a linked host, as the server watches it: src/paseo/far.ts); and what Paseo lists for
 * it, so a place that has only its id (a lead's wait in a chat) names it as every other place does.
 */
export function Notes({
  id,
  list,
  children,
}: {
  id: string;
  /** Whether to look its listing up: only a place that has no name or title of its own (a lead's wait). */
  list?: boolean;
  children: (owner: Owner, noted: string | undefined, listed: Listed) => ReactNode;
}) {
  const owner = useData(terms.live.termOwners.of({ id }));
  const here = useData(
    agents,
    (list) => list.find((one) => one.terminal?.id === id)?.terminal?.name,
  );
  const farLead = [...useData(bridge.live.farLeads.where({}))].find(
    (one) => one.agent.terminal?.id === id,
  );
  const farDoer = [...useData(bridge.live.farDoers.where({}))].find(
    (one) => one.agent.terminal?.id === id,
  );
  const all = useData(liveTerms, (read) =>
    list ? read.terms.find((one) => one.id === id) : undefined,
  );
  const spaces = useData(terminalList, (read) =>
    list
      ? Object.values(read.terms)
          .flat()
          .find((one) => one.id === id)
      : undefined,
  );

  return <>{children(owner, here ?? (farLead ?? farDoer)?.agent.terminal?.name, all ?? spaces)}</>;
}

const Pieces = createContext<ReadonlyMap<string, string>>(new Map());

/** Only the two terminal lists compare the visible names. Match the owner and note priority in Notes. */
export function TermRows({ list, ...props }: ComponentProps<"ul"> & { list: readonly Named[] }) {
  const kit = useResource(termNames);
  const owners = useData(terms.live.termOwners.where({}));
  const here = useData(agents);
  const far = [
    ...useData(bridge.live.farLeads.where({})),
    ...useData(bridge.live.farDoers.where({})),
  ];

  const pieces = kit.pieces(
    list.map(({ id, name }) => ({
      id,
      names: [
        owners.find((one) => one.id === id)?.name,
        here.find((one) => one.terminal?.id === id)?.terminal?.name ??
          far.find((one) => one.agent.terminal?.id === id)?.agent.terminal?.name,
      ],
      paseo: name,
    })),
  );

  return (
    <Pieces value={pieces}>
      <ul {...props} />
    </Pieces>
  );
}

/**
 * A terminal's one name: the name given (its owner record's, its lead's note), Paseo's when it is not the command, else
 * its two words. `tab`: the tab's title says it too, while it shows (a terminal's own page).
 */
export function TermName({
  id,
  name,
  title,
  className,
  tab,
}: Named & { className?: string; tab?: boolean }) {
  const piece = use(Pieces).get(id);
  const kit = useResource(termNames);

  const label = (
    <Notes id={id} list={name === undefined}>
      {(owner, noted, listed) => (
        <Called
          called={kit.of({
            id,
            names: [owner?.name, noted],
            paseo: name ?? listed?.name,
            title: title ?? listed?.title,
          })}
          className={piece ? "text-sm" : className}
          tab={tab}
        />
      )}
    </Notes>
  );
  if (!piece) return label;

  return (
    <span className="flex flex-1 items-baseline gap-1 whitespace-nowrap">
      {label}
      <span data-term-piece className="font-mono text-xs text-muted-foreground">
        {piece}
      </span>
    </span>
  );
}

/** The name as it shows; on a terminal's own page the tab's title too. */
function Called({ called, className, tab }: { called: string; className?: string; tab?: boolean }) {
  const titled = useCallback(
    (span: HTMLSpanElement | null) => {
      if (tab) document.title = span ? `${called} · Terminal` : "mission";
    },
    [called, tab],
  );

  return (
    <span data-term-name ref={titled} className={className}>
      {called}
    </span>
  );
}

/**
 * Under a terminal's name, one quiet line: whose it is (its owner, a mission or a project), a lead waiting there, and
 * what runs there, cut in the middle so its start and its end show (`whole`: shown whole, with Copy, on its own page).
 * `bare`: the row shows whose it is and a lead's wait as its own tags (the Terminals list): the command alone.
 */
export function TermAbout({
  id,
  name,
  title,
  whole,
  bare,
}: Named & { whole?: boolean; bare?: boolean }) {
  return (
    <Notes id={id} list={name === undefined}>
      {(owner, noted, listed) => (
        <AboutLine
          named={{
            id,
            names: [owner?.name, noted],
            paseo: name ?? listed?.name,
            title: title ?? listed?.title,
          }}
          whose={bare ? undefined : { owner, waits: noted !== undefined }}
          whole={whole}
        />
      )}
    </Notes>
  );
}

/** The quiet line itself: whose it is, then the command (the shell's title whole, else a "For you:" preview). */
function AboutLine({
  named,
  whose,
  whole,
}: {
  named: TermNames;
  whose?: { owner: Owner; waits: boolean };
  whole?: boolean;
}) {
  const kit = useResource(termNames);
  const exact = kit.command(named);
  const command = exact || kit.made(named);
  const parts = whose ? kit.about(whose.owner, whose.waits) : "";

  return (
    <span
      data-term-about
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
    >
      {parts ? <span className="min-w-0 break-all">{parts}</span> : null}
      {parts && command ? <span className="shrink-0">·</span> : null}
      <CommandOf command={command} whole={whole && exact !== ""} />
    </span>
  );
}

/**
 * The command in a quiet line: cut in the middle, its whole in a hover; on its own page (`whole`, and the shell's title
 * says it whole) a tap shows it whole.
 */
function CommandOf({ command, whole }: { command: string; whole?: boolean }) {
  const kit = useResource(termNames);
  if (!command) return null;

  return whole ? (
    <TermCommand command={command} />
  ) : (
    <span data-term-command title={command} className="min-w-0 truncate font-mono">
      {kit.cut(command, 48)}
    </span>
  );
}

/** The command on a terminal's own page: cut in the middle, a tap shows it whole, with Copy. */
function TermCommand({ command }: { command: string }) {
  const kit = useResource(termNames);
  return (
    <details data-term-command className="group min-w-0">
      {/* the summary stays when it is open: a tap on it again folds the command away */}
      <summary className="cursor-pointer list-none truncate font-mono [&::-webkit-details-marker]:hidden">
        {kit.cut(command, 48)}
      </summary>
      <span className="flex min-w-0 items-start gap-1.5">
        <code
          data-term-command-whole
          className="max-h-24 min-w-0 overflow-y-auto break-all whitespace-pre-wrap"
        >
          {command}
        </code>
        <CopyButton label="Copy the command" text={() => command} />
      </span>
    </details>
  );
}
