import { providerFamily } from "@repo/shared/provider-mode.ts";
import { data, operation } from "@tinkered/core";
import { useData, useResource, useRun } from "@tinkered/react";
import { type FormEvent, type ReactNode, useCallback } from "react";
import { z } from "zod/mini";

import { showDoer } from "@/chats/pair";
import { tap } from "@/components/tap";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent } from "@/paseo/contract";
import { doerOf } from "@/paseo/doer-of";
import { enginesDefaults, readEngines } from "@/paseo/engines";
import { homes } from "@/paseo/homes";
import { permissions } from "@/paseo/permission-rule";
import { loadModels, models, modelBases } from "@/paseo/tune";
import { setChat } from "@/shell/state";

import { askFoot, footAsked } from "./admin";
import { briefMax, type DoerCommand, type Ran } from "./contract";
import { firstHolds, firstViews } from "./first-doer";
import { board } from "./index";
import { editDraft, making, type Draft } from "./new-draft";
import { awaitingDoer, clearDoerWait } from "./new-mission";

// doer-controls (the human, 12-22 15:20: "Options for doer are not on the new dialog"): a mission's doer from its
// Actions menu, as the human. With a doer: open its chat, its mode, model and effort (each with its value now), stop its
// turn, end it (mission doer stop: ask first). With none: start one, from a small form. The CLI routes to the lead’s host.
// The modes are the doer cap's (config doerModes, read
// through Engines); the models and efforts, the composer's list for the doer's own provider.

/** What a doer command takes from the menu: the command line checks the rest (lifecycle.doer). */
export type DoerAsk = {
  command: DoerCommand;
  id?: string;
  brief?: string;
  model?: string;
  effort?: string;
  mode?: string;
};

/**
 * A mission's doer (doerOf: the newest not archived, at rest or not, as the command line counts them), once its chat can be read: here, or on its linked host once homes
 * routes it there (far-homes.ts). None: no current assignment.
 */
export function DoerOf({
  project,
  slug,
  children,
}: {
  project: string;
  slug: string;
  /** known: the doers are read (false: none is not known yet) */
  children: (doer: Agent | undefined, server: string | undefined, known: boolean) => ReactNode;
}) {
  const doers = useResource(doerOf);
  const reach = useData(bridge.live.reach);
  const farDoers = useData(bridge.live.farDoers.where({}));
  const pick = useData(
    agents,
    (list) => doers.of({ project, slug, agents: list, far: farDoers, reach }),
    doers.same,
  );

  const routed = useData(homes);
  const shown = pick.kind === "one" && (pick.server === "" || routed[pick.doer.id] === pick.server);
  // its host, as the terminals' list keys it: none for Mission's own daemon
  return (
    <>
      {children(
        shown ? pick.doer : undefined,
        shown && pick.server ? pick.server : undefined,
        pick.kind === "none" || (shown && !pick.stale),
      )}
    </>
  );
}

/** The Doer group of the Actions menu (DoerMenu, with the doer). */
export function DoerItems(props: {
  project: string;
  slug: string;
  off: string;
  server?: string;
  lead?: string;
  busy: boolean;
  onRun: (ask: DoerAsk) => void;
  onHalt: (agent: string) => void;
}) {
  const waiting = useData(awaitingDoer, (all) => all[props.project + "/" + props.slug]);
  // Closing New mission leaves its assignment running. Actions must not race that start.
  const starting = useData(board.live.firstStarts.of({ project: props.project, slug: props.slug }));
  const setup = useData(making, (now) => {
    if (now?.project !== props.project || now.slug !== props.slug) return "";
    if (now.finish?.check) return "Doer start unconfirmed. Check in New mission.";
    if (now.failed || now.step === "ready") return "";
    return "New mission is setting up the doer.";
  });
  const holds = useResource(firstHolds);
  const first = useData(firstViews, (all) => holds(all[props.project + "/" + props.slug]?.view));
  const hold = () => {
    if (first) return first;
    if (starting) return "New mission is setting up the doer.";
    if (!waiting) return setup;
    return waiting.expired
      ? "No doer seen. Check the server, then try again"
      : "Waiting for confirmation from the doer’s server. No second start will be sent.";
  };

  const release = waiting?.expired ? waiting.since : undefined;

  return (
    <DoerOf project={props.project} slug={props.slug}>
      {(doer, server, known) => {
        const mismatch = doer && server !== props.server;
        const off =
          (!doer && hold()) ||
          props.off ||
          (!known
            ? "The doers are not read yet."
            : mismatch
              ? "The doer and lead are on different servers."
              : "");
        return <DoerMenu {...props} doer={doer} off={off} release={doer ? undefined : release} />;
      }}
    </DoerOf>
  );
}

function DoerMenu(props: {
  release?: number;
  lead?: string;
  project: string;
  slug: string;
  doer: Agent | undefined;
  off: string;
  busy: boolean;
  onRun: (ask: DoerAsk) => void;
  onHalt: (agent: string) => void;
}) {
  const key = `${props.project}/${props.slug}`;
  const ask = useRun(askFoot);
  const clear = useRun(clearDoerWait);
  const since = props.release;

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup data-doer-items>
        <DropdownMenuLabel>{!props.off && !props.doer ? "No doer" : "Doer"}</DropdownMenuLabel>
        {props.off ? (
          <DropdownMenuItem disabled data-doer-off className="max-w-64 whitespace-normal">
            {props.off}
          </DropdownMenuItem>
        ) : props.doer ? (
          <DoerHeld
            {...props}
            doer={props.doer}
            onEnd={(id) => ask.run({ input: { ask: "doer-end", key, id } })}
          />
        ) : (
          <DropdownMenuItem
            disabled={props.busy}
            onClick={() => ask.run({ input: { ask: "doer-start", key, id: props.lead } })}
          >
            Start a doer
          </DropdownMenuItem>
        )}
        {since !== undefined ? (
          <DropdownMenuItem onClick={() => clear.run({ input: { key, since } })}>
            Clear wait
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuGroup>
    </>
  );
}

/** The items for the doer, at work or at rest (closed: a message wakes it): open, its mode, model and effort, stop its turn, end it. */
function DoerHeld(props: {
  project: string;
  slug: string;
  doer: Agent;
  busy: boolean;
  onRun: (ask: DoerAsk) => void;
  onHalt: (agent: string) => void;
  /** asks first, for this doer: its id goes with the question */
  onEnd: (id: string) => void;
}) {
  const { doer } = props;
  const show = useRun(showDoer);
  const toChat = useRun(setChat);
  const set = (change: Omit<DoerAsk, "command">) =>
    props.onRun({ command: "set", id: doer.id, ...change });

  return (
    <>
      {/* the chat shows this same doer (DoerOf): the newest not archived */}
      <DropdownMenuItem
        onClick={() => {
          // as its row: in the lead's chat place, beside the brief when wide, else full screen
          const pane = document.querySelector("[data-chat-pane]");
          const narrow =
            pane instanceof HTMLElement && getComputedStyle(pane).position === "relative";
          show.run({
            input: {
              key: `${props.project}/${props.slug}`,
              id: doer.id,
              how: narrow ? "full" : "main",
            },
          });
          // a phone with the brief up: the full-screen doer lies in the chat pane, so that pane comes back
          if (narrow) toChat.run({ input: true });
        }}
      >
        Open the doer's chat
      </DropdownMenuItem>
      <ModeChoice doer={doer} busy={props.busy} onPick={(mode) => set({ mode })} />
      <ModelChoice doer={doer} busy={props.busy} onPick={(model) => set({ model })} />
      <EffortChoice doer={doer} busy={props.busy} onPick={(effort) => set({ effort })} />
      <DropdownMenuItem disabled={doer.status !== "running"} onClick={() => props.onHalt(doer.id)}>
        Stop its turn
      </DropdownMenuItem>
      <DropdownMenuItem
        variant="destructive"
        disabled={props.busy}
        onClick={() => props.onEnd(doer.id)}
      >
        End the doer
      </DropdownMenuItem>
    </>
  );
}

/** One of a doer's settings, with its value now; a pick of another runs `mission doer set`. */
function Choice(props: {
  title: string;
  value: string;
  shown: string;
  options: readonly { id: string; label: string }[];
  busy: boolean;
  onPick: (id: string) => void;
  /** read what the options need as the item shows (the models of its provider) */
  onSeen?: () => void;
}) {
  const { onSeen } = props;
  // once as it shows: a new callback each draw would read again on each, and a read that keeps failing would loop
  const seen = useCallback(
    (node: HTMLElement | null) => {
      if (node) onSeen?.();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a mount
    [],
  );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        data-doer-choice={props.title}
        disabled={props.busy || props.options.length === 0}
        ref={seen}
      >
        <span className="flex-1">{props.title}</span>
        <span className="ml-3 max-w-32 truncate text-muted-foreground">
          {props.shown || "unknown"}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
        <DropdownMenuRadioGroup
          value={props.value}
          onValueChange={(next: string) => (next === props.value ? undefined : props.onPick(next))}
        >
          {props.options.map((one) => (
            <DropdownMenuRadioItem key={one.id} value={one.id}>
              {one.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The doer's mode: only those of the doer cap (config doerModes, read through Engines). */
function ModeChoice({
  doer,
  busy,
  onPick,
}: {
  doer: Agent;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const cap = useData(enginesDefaults, (read) => (read.kind === "read" ? read.doerModes : noModes));
  const read = useRun(readEngines);
  const mode = doer.mode ?? "";
  const known = doer.modes ?? [];
  const words = useResource(permissions);
  const label = words.label(known.find((one) => one.id === mode) ?? { id: mode });
  // the cap holds modes of more than one provider (auto, auto-review): only those this doer's provider takes, when known
  const offered = cap.flatMap((id) => {
    const its = known.find((one) => one.id === id);
    if (its) return [{ id, label: words.label(its) }];
    return known.length === 0 ? [{ id, label: words.label({ id }) }] : [];
  });

  return (
    <Choice
      title="Permission"
      value={mode}
      shown={label}
      options={offered}
      busy={busy}
      onPick={onPick}
      onSeen={() => read.run({ input: { automatic: true } })}
    />
  );
}

const noModes: readonly string[] = [];

/**
 * The brief typed in a mission's start form, by mission: kept while the form folds (a daemon drop shuts it) or is shut,
 * so a person's typed text does not go away; it goes once the doer is asked to start.
 */
const startBrief = data<Readonly<Record<string, string>>>({
  label: "board.doerStartBrief",
  initial: {},
});

/**
 * Keeps the brief typed in a start form ("" lets it go). With was: only if the brief is still that one, so a brief
 * edited while its start ran is kept.
 */
const keepBrief = operation({
  label: "board.keepDoerBrief",
  input: z.object({ mission: z.string(), text: z.string(), was: z.optional(z.string()) }),
  depends: { briefs: startBrief.controller },
  run: ({ briefs }, { input }) => {
    const { mission, text, was } = input;
    briefs.update((all) =>
      was === undefined || (all[mission] ?? "") === was ? { ...all, [mission]: text } : all,
    );
    return text;
  },
});

/** The model picked in a mission's start form, by mission (""): its efforts are the ones offered. */
type Picks = { model: string; mode?: string; modeBase?: string };

const emptyPicks: Picks = { model: "" };

const startModel = data<Readonly<Record<string, Picks>>>({
  label: "board.doerStartModel",
  initial: {},
});

/** Notes the model picked in a start form. */
const pickStartModel = operation({
  label: "board.pickDoerStartModel",
  input: z.object({
    mission: z.string(),
    model: z.string(),
    mode: z.optional(z.string()),
    modeBase: z.optional(z.string()),
  }),
  depends: { picked: startModel.controller },
  run: ({ picked }, { input }) => {
    const { mission, ...selection } = input;
    picked.update((all) => ({ ...all, [mission]: selection }));
    return input.model;
  },
});

const noRows: readonly {
  id: string;
  label: string;
  thinkingOptions?: readonly { id: string; label: string }[];
}[] = [];

/** The doer's model: only its own provider's (mission doer set takes a model of the doer's provider, no provider/). */
function ModelChoice({
  doer,
  busy,
  onPick,
}: {
  doer: Agent;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const server = useData(homes, (all) => all[doer.id]);
  const catalog = server ? JSON.stringify([server, doer.provider]) : doer.provider;
  const rows = useData(models, (all) => all[catalog] ?? noRows);
  const load = useRun(loadModels);
  const model = doer.model ?? "";

  return (
    <Choice
      title="Model"
      value={model}
      shown={rows.find((one) => one.id === model)?.label ?? model}
      // mission doer set takes a model with no "/" (a provider/ part would go to Paseo as part of its name): an id
      // with one is not offered, so no pick fails for sure
      options={rows.flatMap((one) =>
        one.id.includes("/") ? [] : [{ id: one.id, label: one.label }],
      )}
      busy={busy}
      onPick={onPick}
      onSeen={() =>
        load.run({ input: { provider: doer.provider, server, cwd: doer.cwd, again: true } })
      }
    />
  );
}

/** How hard the doer thinks: its model's options, as the composer lists them. */
function EffortChoice({
  doer,
  busy,
  onPick,
}: {
  doer: Agent;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const server = useData(homes, (all) => all[doer.id]);
  const catalog = server ? JSON.stringify([server, doer.provider]) : doer.provider;
  const options = useData(
    models,
    (all) =>
      (all[catalog] ?? noRows).find((one) => one.id === doer.model)?.thinkingOptions ?? noRows,
  );
  const effort = doer.thinking ?? "";

  return (
    <Choice
      title="Effort"
      value={effort}
      shown={options.find((one) => one.id === effort)?.label ?? effort}
      options={options}
      busy={busy}
      onPick={onPick}
    />
  );
}

/**
 * The questions of the doer items, over the page: End the doer asks first, Keep in focus, as Retire; Start a doer opens
 * its form.
 */
export function DoerAsks(props: {
  host?: string;
  off: string;
  project: string;
  slug: string;
  /** the lead: its provider's models are offered for a new doer, and its folder reads them */
  lead: Agent | undefined;
  onRun: (ask: DoerAsk) => Promise<Ran>;
}) {
  const key = `${props.project}/${props.slug}`;
  const asked = useData(footAsked, (now) => (now.key === key ? now : undefined));
  const ask = useRun(askFoot);
  const shut = (open: boolean) => (open ? undefined : ask.run({ input: { ask: "", key: "" } }));
  const endId = asked?.ask === "doer-end" ? asked.id : undefined;
  const starting = asked?.ask === "doer-start";
  const ready = !props.off && asked?.id === props.lead?.id;

  return (
    <DoerOf project={props.project} slug={props.slug}>
      {(doer, _server, known) => (
        <DoerQuestions
          {...props}
          mission={key}
          known={known}
          endId={endId}
          starting={starting}
          ending={endId !== undefined && endId === doer?.id}
          startOpen={ready && starting && known && doer === undefined}
          onShut={() => shut(false)}
        />
      )}
    </DoerOf>
  );
}

/**
 * The doer's two questions (DoerAsks): End, for the doer it was asked about; Start, while no doer is there (at rest
 * counts; an archived one is gone). A question whose doer is gone, or a Start once another doer is there, is put away, so it does not come back by itself later.
 */
function DoerQuestions(props: {
  host?: string;
  mission: string;
  lead: Agent | undefined;
  known: boolean;
  endId: string | undefined;
  starting: boolean;
  /** End is open: asked for the doer there */
  ending: boolean;
  /** Start is open: asked, and no doer is there */
  startOpen: boolean;
  onRun: (ask: DoerAsk) => Promise<Ran>;
  onShut: () => void;
}) {
  const { endId, ending, startOpen } = props;
  const stale = (endId !== undefined || props.starting) && props.known && !ending && !startOpen;
  const shut = (open: boolean) => (open ? undefined : props.onShut());
  const key = props.mission;

  return (
    <>
      {stale ? <PutAway onPut={props.onShut} /> : null}
      <AlertDialog open={ending} onOpenChange={shut}>
        <EndQuestion
          mission={key}
          onYes={() => {
            // the yes shuts the question: a second click runs no second stop, and a failure shows in its box
            shut(false);
            void props.onRun({ command: "stop", id: endId });
          }}
        />
      </AlertDialog>
      <Dialog open={startOpen} onOpenChange={shut}>
        <StartForm
          mission={key}
          host={props.host}
          lead={props.lead}
          onStart={(start) => {
            shut(false);
            return props.onRun({ command: "start", ...start });
          }}
        />
      </Dialog>
    </>
  );
}

/** Puts a question away as it shows (DoerQuestions): once, as it mounts. */
function PutAway({ onPut }: { onPut: () => void }) {
  const put = useCallback(
    (node: HTMLElement | null) => {
      if (node) onPut();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a mount
    [],
  );
  return <span hidden ref={put} />;
}

/** End the doer? It archives it (mission doer stop); Keep in focus, so a slip runs nothing. */
function EndQuestion({ mission, onYes }: { mission: string; onYes: () => void }) {
  return (
    <AlertDialogContent data-doer-end>
      <AlertDialogHeader>
        <AlertDialogTitle>End the doer of {mission}?</AlertDialogTitle>
        <AlertDialogDescription>
          mission doer stop ends it: each open stream of its legs gets a line, and its agent is
          archived. Its chat stays to read. A new one starts from Actions.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel autoFocus>Keep</AlertDialogCancel>
        <AlertDialogAction variant="danger" onClick={onYes}>
          End the doer
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/**
 * A doer's model, effort and mode, each its default when left (the start form, and the New mission dialog's Doer): the
 * models of its provider, the efforts of the model picked, the modes of the doer cap. Its provider goes with the form.
 */
export function DoerFields(props: {
  draft?: Draft;
  server?: string;
  /** whose picks: a mission's start form, or "new" for the New mission dialog */
  mission: string;
  provider: string;
  cwd: string;
  /** the lead whose provider it is: the modes it takes (none: the cap whole) */
  lead?: Agent;
}) {
  const { provider, cwd } = props;
  const { draft } = props;
  const { model, effort } = draft ?? {};
  const linked = useData(homes, (all) => props.lead && all[props.lead.id]);
  const server = props.server || linked;
  const catalog = server ? JSON.stringify([server, provider]) : provider;
  const rows = useData(models, (all) => all[catalog] ?? noRows);
  const load = useRun(loadModels);
  const read = useRun(readEngines);
  // the efforts of the model picked (none picked: the default model's, so only the default effort)
  const selection = useData(startModel, (all) => draft ?? all[props.mission] ?? emptyPicks);
  const picked = selection.model;
  const edit = useRun(editDraft);
  const choose = (mode: string, modeBase: string) => {
    if (draft) edit.run({ input: { mode, modeBase } });
    else pick.run({ input: { mission: props.mission, model: picked, mode, modeBase } });
  };
  const pick = useRun(pickStartModel);
  const efforts = rows.find((one) => one.id === picked)?.thinkingOptions ?? noRows;

  // as it shows, and again for a new provider: the cap and the provider's models (asked again, as a picker opened by
  // hand: a read that failed once is not kept failed); a reopened submission starts with its previous model
  const seen = useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      if (!draft) pick.run({ input: { mission: props.mission, model: "" } });
      read.run({ input: { automatic: true } });
      if (provider) load.run({ input: { provider, cwd, server, again: true } });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once a showing, or a new provider
    [provider, cwd, server],
  );
  if (!provider) {
    return (
      <>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          The doer starts beside the lead with the server’s defaults.
        </p>
        <ModePick selection={selection} choose={choose} picked="" lead={undefined} />
      </>
    );
  }
  return (
    <div
      ref={seen}
      className="contents"
      onChange={(event) => {
        const field = event.target;
        if (!draft && field instanceof HTMLSelectElement && field.name === "model") {
          pick.run({ input: { ...selection, mission: props.mission, model: field.value } });
        }
      }}
    >
      <input type="hidden" name="provider" value={provider} />
      <Pick
        name="model"
        value={model}
        label="Model"
        options={rows.map((one) => ({ id: one.id, label: one.label }))}
        first="The default"
      />
      {/* keyed by the model: a new model starts on the default effort, so no effort of another model is sent */}
      <Pick
        key={picked}
        value={effort}
        name="effort"
        label="Effort"
        options={efforts}
        first="The default"
      />
      {/* A first model pick must keep a permission already chosen. */}
      <ModePick
        selection={selection}
        choose={choose}
        provider={provider}
        server={server}
        picked={picked}
        lead={props.lead}
      />
    </div>
  );
}

/** A new doer: its brief (needed), and its model, effort and mode (DoerFields). */
function StartForm(props: {
  host?: string;
  mission: string;
  lead: Agent | undefined;
  onStart: (start: Omit<DoerAsk, "command">) => Promise<Ran>;
}) {
  const provider = props.lead?.provider ?? "";
  // the brief as typed before the form folded or shut: read once as it opens (the field keeps it from then on)
  const kept = useData(startBrief, (all) => all[props.mission] ?? "");
  const keep = useRun(keepBrief);
  const press = useResource(tap);
  // as it opens, the brief is checked as if typed: a kept brief is checked before a Start with no edit
  const checkKept = useCallback((field: HTMLTextAreaElement | null) => {
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  }, []);

  return (
    <DialogContent
      data-doer-start
      // a short screen (a phone on its side): the form scrolls, so Start stays in reach
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
    >
      <DialogHeader>
        <DialogTitle>Start a doer</DialogTitle>
        <DialogDescription>
          For {props.mission}
          {props.host ? " on " + props.host : ""}. Its lead sends it its legs.
        </DialogDescription>
      </DialogHeader>
      <form
        id="doer-start"
        className="flex flex-col gap-3"
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const [brief = "", model = "", effort = "", mode = ""] = [
            "brief",
            "model",
            "effort",
            "mode",
          ].map((name) => {
            const value = form.get(name);
            return typeof value === "string" ? value.trim() : "";
          });
          // the brief goes only once the doer started (code 0), and only if not edited while it ran: a refusal or a
          // failure keeps it
          const was = kept;
          void props
            .onStart({
              brief,
              ...(model ? { model: `${provider}/${model}` } : {}),
              ...(effort ? { effort } : {}),
              ...(mode ? { mode } : {}),
            })
            .then((said) => {
              if (said.kind === "ran" && said.code === 0) {
                keep.run({ input: { mission: props.mission, text: "", was } });
              }
            });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Brief
          <textarea
            name="brief"
            required
            maxLength={briefMax}
            rows={4}
            defaultValue={kept}
            ref={checkKept}
            onInput={(event) => {
              const field = event.currentTarget;
              const text = field.value.trim();
              // spaces alone are no brief, nor one that starts with --: the form does not go, and says so
              field.setCustomValidity(
                !text
                  ? "Write the doer's brief."
                  : text.startsWith("--")
                    ? "A brief cannot start with --: mission doer reads it as an option."
                    : "",
              );
              keep.run({ input: { mission: props.mission, text: field.value } });
            }}
            className="rounded-md border bg-background px-2 py-1.5"
          />
        </label>
        <DoerFields
          mission={props.mission}
          provider={provider}
          cwd={props.lead?.cwd ?? ""}
          lead={props.lead}
        />
      </form>
      <DialogFooter>
        <Button ref={press} type="submit" form="doer-start">
          Start
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/** With no explicit flag the command chooses the cap's first permission, resolving Auto on the owning machine. */
function ModePick({
  picked,
  lead,
  selection,
  choose,
  provider,
  server,
}: {
  selection?: Picks;
  choose: (mode: string, base: string) => void;
  picked: string;
  lead: Agent | undefined;
  provider?: string;
  server?: string;
}) {
  const read = useData(enginesDefaults);
  const bases = useData(modelBases, (by) => by[server ?? ""]);
  const words = useResource(permissions);
  const got = read.kind === "read" ? read : null;
  const cap = got ? got.doerModes : noModes;

  const owner = () => (got ? (got.doerProvider ?? got.lead.provider) : "");
  const resolve = () => {
    const own = owner();
    const target = (picked || server) && provider ? provider : own;
    const family = providerFamily(target, bases);

    const same = target === own || (family && family === providerFamily(own, bases));
    return { same, family: family ?? target };
  };
  const { same, family } = resolve();
  const initialMode = () => {
    const first = (same && got?.doerMode) || cap[0] || "";
    return first === "auto" && family === "codex" ? "auto-review" : first;
  };
  const initial = initialMode();
  const taking = () => (picked ? (lead?.modes ?? []) : []);
  const takes = taking();
  const modes = cap.filter((id) => !takes.length || takes.some((one) => one.id === id));

  const label = (id: string) => words.label(takes.find((one) => one.id === id) ?? { id });

  const choice = () =>
    selection?.mode ? { mode: selection.mode, base: selection.modeBase || family } : undefined;
  const offered = modes.map((id) => ({ id, label: label(id) }));
  const requested = choice();
  const resolved = words.resolve(family, offered, initial, requested) ?? "";
  const available = modes.includes(resolved);
  const explicit = !!requested && available;
  const needsChoice = () => !available && (!!requested || !!cap.length);
  const placeholder = () =>
    available ? label(resolved) : modes.length ? "Choose a permission" : "None of the doer cap";
  return (
    <Pick
      name="mode"
      value={explicit ? resolved : ""}
      onPick={(mode) => choose(mode, family)}
      label="Permission"
      options={offered.filter((one) => explicit || one.id !== resolved)}
      first={explicit ? undefined : placeholder()}
      required={needsChoice()}
    />
  );
}

/** One pick of the start form: a native select, its first option the default when there is one. */
function Pick(props: {
  onPick?: (mode: string) => void;
  value?: string;
  name: string;
  label: string;
  options: readonly { id: string; label: string }[];
  first?: string;
  /** a choice is needed: the first, with no value, does not go */
  required?: boolean;
}) {
  const edit = useRun(editDraft);
  const missing =
    props.value && props.name !== "mode" && !props.options.some((one) => one.id === props.value);
  const change = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const value = event.currentTarget.value;
    if (props.onPick) return props.onPick(value);
    edit.run({
      input: props.name === "model" ? { model: value, effort: "" } : { [props.name]: value },
    });
  };
  return (
    <label className="flex flex-col gap-1 text-sm">
      {props.label}
      <select
        name={props.name}
        value={props.value}
        onChange={props.value === undefined ? undefined : change}
        required={props.required}
        className="h-9 rounded-md border bg-background px-2"
      >
        {props.first ? <option value="">{props.first}</option> : null}
        {missing ? <option value={props.value}>{props.value}</option> : null}
        {props.options.map((one) => (
          <option key={one.id} value={one.id}>
            {one.label}
          </option>
        ))}
      </select>
    </label>
  );
}
