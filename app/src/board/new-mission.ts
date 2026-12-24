import { data, operation, resource, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent, Called } from "@/paseo/contract";
import { leadOf } from "@/paseo/lead-of";
import { go } from "@/paseo/state";

import { doerRun, ran, runCapSeconds, type Ran } from "./contract";
import { handOver } from "./hand-over";
import { board } from "./index";
import { newFor, newFrom } from "./new-for";
import { placement } from "./placement";

// A new mission from the app: `mission new <project>/<slug> "<goal>" [--long] [--main]` on the server. Made, its dialog shuts and the
// app opens the new mission's chat (bug b-create, the human 12-14: the dialog stayed open, and nothing led to it).
// Not at once (bug b-create-menu, the human 12-14: "wait till the state is ready, can show the loading state, and
// exposing the underneath logic to make the progress, so user knows what to expect"): the dialog shows the steps the
// app can see, and opens the mission when the last one is done. `mission new` ran (what it said, when it failed); its
// lead is in Paseo (an agent labelled role lead, with its project and mission, as `mission new` labels it); its ledger
// is on the board (board.missions has it; the menu is made from it). A board slow to show it says so, and the human
// can open it anyway. A shut dialog does not stop it.

/** The steps of a new mission, in order; "doer" only when the dialog's Doer is on (doer-controls D). */
export const makeSteps = ["new", "lead", "doer", "board"] as const;

export type MakeStep = (typeof makeSteps)[number];

/** How long a step may wait before the dialog says so, and offers to open the mission anyway. */
export const slowMs = 90_000;

/**
 * How long the app waits for `mission new` to answer: the server stops the command when it goes quiet for its item
 * time, and in any case after its cap (runCapSeconds), so a run that makes progress is never cut here; and a margin for
 * the wire. Longer, the server or the wire is lost: the step fails, so Start comes back.
 */
export const newMs = (runCapSeconds + 30) * 1000;

/**
 * The new mission being made: its step ("ready" when all are done), when that step began and how long each done one
 * took (ms, the scope's clock), whether it failed and what was said then: `mission new` failed (what it said), or a
 * throw on the way once it made the mission, or as the app opened it when ready (what happened). Kept until the next
 * Start or a put away, so a failure while the dialog was shut is there when it opens. And whether the step waits longer
 * than slowMs.
 */
export type Making = {
  finish?: Finish;
  submitted?: {
    goal: string;
    host: string;
    long?: boolean;
    main?: boolean;
    from?: string;
    doer?: Record<string, string>;
  };
  deliveryFailed?: boolean;
  pick?: {
    project: string;
    slug: string;
    goal: string;
    from?: string;
    known: string[];
    doer?: Record<string, string>;
    server?: string;
    lead?: string;
    name?: string;
  };
  placed?: { lead: string; name: string };
  project: string;
  slug: string;
  step: MakeStep | "ready";
  since: number;
  took: readonly number[];
  failed: boolean;
  said: Ran | null;
  slow: boolean;
  /** the dialog's Doer was on: a doer starts once its lead is there (its step shows) */
  doer: boolean;
};

/** The new mission being made, or the last one; null for none. */
export const making = data<Making | null>({ label: "board.making", initial: null });

/** The New mission dialog: open or shut. */
export const newOpen = data({ label: "board.newOpen", initial: false });

/**
 * The slug and goal typed in the New mission dialog: kept while it folds or is shut, so a person's typed text does not
 * go away; they go once mission new made the mission.
 */
export const newDraft = data<{ from: string; slug: string; goal: string | null }>({
  label: "board.newDraft",
  // goal null: not typed (a scratch chat's name shows); "" is a goal put away
  initial: { from: "", slug: "", goal: null },
});

/** Keeps a field typed in the New mission dialog. */
export const keepNewDraft = operation({
  label: "board.keepNewDraft",
  input: z.object({ from: z.string(), field: z.enum(["slug", "goal"]), text: z.string() }),
  depends: { draft: newDraft.controller },
  run: ({ draft }, { input }) => {
    // a draft is for one scratch chat ("" none): typed for another, the old one goes
    const { from, field, text } = input;
    draft.update((now) =>
      now.from === from ? { ...now, [field]: text } : { from, slug: "", goal: null, [field]: text },
    );
    return input.text;
  },
});

export const leastBusy = ":least";

/** The Paseo server the New mission dialog picked ("": Home, ":least": automatic placement). */
export const newHost = data({ label: "board.newHost", initial: "" });

/** Notes the server the New mission dialog picked. */
export const pickNewHost = operation({
  label: "board.pickNewHost",
  input: z.string(),
  depends: { host: newHost.controller },
  run: ({ host }, { input }) => {
    host.set(input);
    return input;
  },
});

const mission = z.object({ project: z.string(), slug: z.string() });

/** Remount the uncontrolled form when the human discards a submission. */
export const newForm = data({ label: "board.newForm", initial: 0 });

// Only reopening the same submitted project/slug restores its choices. Fresh entries discard
// the whole form, including scratch ownership, unless an unresolved Start still owns the dialog.
export const freshNew = operation({
  label: "board.freshNew",
  input: z.object({
    project: z.optional(z.string()),
    from: z.optional(z.string()),
    discard: z.optional(mission),
  }),
  depends: {
    making: making.controller,
    draft: newDraft.controller,
    from: newFrom.controller,
    host: newHost.controller,
    form: newForm.controller,
    project: newFor.controller,
  },
  run: ({ making, draft, from, host, form, project }, { input }) => {
    const now = making.get();
    const refused = () => now?.failed && !now.pick && !now.finish;
    const canLeave = () => {
      if (input.discard) {
        return (
          now?.failed && now.project === input.discard.project && now.slug === input.discard.slug
        );
      }
      return !now || now.step === "ready" || refused();
    };
    if (!canLeave()) return false;

    making.set(null);
    draft.set({ from: "", slug: "", goal: null });
    project.set(input.project ?? "");

    from.set(input.from ?? "");
    host.set("");
    form.update((key) => key + 1);
    return true;
  },
});

export const letGo = operation({
  label: "board.letGo",
  input: mission,
  depends: { freshNew },
  run: ({ freshNew }, { input }) => {
    freshNew.run({ input: { discard: input } });
    return input;
  },
});

export const setNewOpen = operation({
  label: "board.setNewOpen",
  input: z.boolean(),
  depends: {
    freshNew,
    draft: newDraft.controller,
    open: newOpen.controller,
    making: making.controller,
    newFor: newFor.controller,
    newFrom: newFrom.controller,
    host: newHost.controller,
  },
  run: ({ open, making, newFor, newFrom, host, freshNew, draft }, { input }) => {
    open.set(input);
    if (!input) {
      newFor.set("");
      newFrom.set("");
      host.set("");
      return false;
    }

    const now = making.get();
    const project = newFor.get();
    const fresh = () => project !== "" || (now?.step === "ready" && !now.failed);
    if (fresh() && freshNew.run({ input: { project: project ?? "" } })) return true;

    if (now?.submitted) {
      const from = now.submitted.from ?? "";
      draft.set({ from, slug: now.slug, goal: now.submitted.goal });
      newFor.set(now.project);
      newFrom.set(from);
      host.set(now.submitted.host);
    }
    return true;
  },
});

/** The Doer's provider, model, effort and mode as submitted. */
const doerAsk = z.record(z.string(), z.string());

/** The Doer's picks as mission doer start takes them: the model as provider/model; each default left out. */
const doerArgs = operation({
  label: "board.makeDoerArgs",
  input: doerAsk,
  run: (_, { input }) =>
    Object.fromEntries(
      Object.entries({
        model: input.model && `${input.provider}/${input.model}`,
        effort: input.effort,
        mode: input.mode,
      }).filter(([, value]) => value),
    ),
});

/** What the dialog asks for: the mission, its goal, and how it runs (new-new): a long run, in the main checkout. */
const asked = z.object({
  least: z.optional(z.boolean()),
  project: z.string(),
  slug: z.string(),
  goal: z.string(),
  long: z.optional(z.boolean()),
  main: z.optional(z.boolean()),
  host: z.optional(z.string()),
  /** The scratch chat it is for: its lead gets that chat once it is up (hand-over.ts). */
  from: z.optional(z.string()),
  /** A doer to start once the lead is there (doer-controls D); none: no doer. */
  doer: z.optional(doerAsk),
});

/** Moves the mission being made on to a step, if it is still the one being made: the last step's time is kept. */
const stepTo = operation({
  label: "board.makeStep",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    step: z.enum([...makeSteps, "ready"]),
    failed: z.boolean(),
    said: z.optional(ran),
  }),
  depends: { making: making.controller },
  run: ({ making }, { input, clock }) => {
    const now = making.get();
    if (!now || now.project !== input.project || now.slug !== input.slug) return now;

    const at = clock.currentTimeMillis();
    const moved = now.step !== input.step;
    making.set({
      ...now,
      step: input.step,
      since: moved ? at : now.since,
      took: moved ? [...now.took, at - now.since] : now.took,
      failed: input.failed,
      said: input.said ?? now.said,
      slow: false,
    });
    return making.get();
  },
});

/**
 * Waits until the step is seen: the mission's lead in Paseo (one not `known`: not in the list when Start was pressed,
 * so an old lead of the same mission does not pass it), or its ledger on the board. After slowMs it says the step
 * is slow, and waits on. Let go when another mission is being made, or none (Open anyway).
 */
export const waitStep = operation({
  label: "board.makeWait",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    step: z.enum(["lead", "board"]),
    known: z.array(z.string()),
    host: z.optional(z.string()),
  }),
  depends: {
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    rows: board.live.missions.where({}),
    making: making.controller,
  },
  run: ({ agents, far, rows, making }, { input, clock }) => {
    const { project, slug } = input;
    const late = new AbortController();
    return new Promise<{ kind: "seen"; lead?: Agent } | { kind: "let go" }>((done) => {
      const stops: (() => void)[] = [];
      const candidates = () =>
        input.host
          ? [...far.get()]
              .filter((one) => one.server === input.host && !one.stale)
              .map((one) => one.agent)
          : agents.get();

      const look = () => {
        const now = making.get();
        // still the mission being made, and the step seen
        const mine = now?.project === project && now.slug === slug;
        const seen =
          input.step === "lead"
            ? candidates().find(
                (one) =>
                  one.labels.role === "lead" &&
                  one.labels.project === project &&
                  one.labels.mission === slug &&
                  // an open one: an old closed lead of the same mission never passes (a Start before Paseo's list)
                  one.status !== "closed" &&
                  !input.known.includes(one.id),
              )
            : rows
                .get()
                .some((one) => one.project === project && one.slug === slug && !one.retired);
        const seenLead = () => (typeof seen === "object" ? seen : undefined);
        const out = !mine
          ? ({ kind: "let go" } as const)
          : seen
            ? ({ kind: "seen", lead: seenLead() } as const)
            : null;
        if (!out || late.signal.aborted) return;

        late.abort();
        stops.forEach((stop) => stop());
        done(out);
      };
      // one at a time: a watch that calls its listener at once may end the wait there, and then nothing more is watched
      for (const source of [agents, far, rows, making]) {
        const stop = source.watch(look);
        if (late.signal.aborted) {
          stop();
          return;
        }
        stops.push(stop);
      }
      clock.sleep(slowMs, late.signal).then(
        () => {
          const now = making.get();
          if (now && now.project === project && now.slug === slug) {
            making.set({ ...now, slow: true });
          }
        },
        () => undefined,
      );
      look();
    });
  },
});

/**
 * Runs `mission new` and says what it said; a call that breaks, or no answer in newMs (past the server's cap), is a
 * failed run too, so Start comes back.
 */
const runNew = operation({
  label: "board.runNew",
  input: asked,
  depends: { life: board.api["mission.run"] },
  run: async ({ life }, { input, clock }): Promise<Ran> => {
    const late = new AbortController();
    const told = await Promise.race([
      life.run({ input: { ...input, command: "new" } }).catch((error: unknown) => ({
        kind: "failed" as const,
        why:
          input.least || input.host
            ? "The server did not confirm creation."
            : `mission new did not run: ${error instanceof Error ? error.message : String(error)}`,
      })),
      clock.sleep(newMs, late.signal).then(
        () => ({
          kind: "failed" as const,
          why: `The server gave no answer after ${newMs / 1000} s. mission new may have run all the same: the menu shows the mission once its lead writes its first line, which can take a minute, and a second Start says the slug is taken if it ran.`,
        }),
        () => ({ kind: "failed" as const, why: "" }),
      ),
    ]);
    late.abort();
    return told;
  },
});

/** An unfinished first assignment belongs to one lead and one create, even across dialog closes. */
type Finish = {
  project: string;
  slug: string;
  lead: string;
  server?: string;
  workspace: string;
  created: string;
  known: string[];
  goal: string;
  doer: Record<string, string>;
  messageId: string;
  from?: string;
  check?: boolean;
  id?: string;
};

/** Assignments on the confirmed server only. Recheck both ends of the handoff after each async boundary. */
const roster = resource({
  label: "board.makeRoster",
  depends: {
    agents: agents.controller,
    pick: leadOf,
    far: bridge.live.farLeads.where({}),
    doers: bridge.live.farDoers.where({}),
    hosts: bridge.live.farReach,
    reach: bridge.live.reach,
  },
  factory: ({ agents, pick, far, doers, hosts, reach }) => {
    const assigned = (server?: string) =>
      server
        ? [...doers.get()]
            .filter((one) => one.server === server && !one.stale)
            .map((one) => one.agent)
        : agents.get();
    const known = () => [
      ...agents.get().map((one) => one.id),
      ...[...doers.get()].map((one) => one.agent.id),
    ];
    const matches = (task: Finish) =>
      new Set(
        assigned(task.server)
          .filter((one) => !task.server || one.labels["paseo.parent-agent-id"] === task.lead)
          .filter(
            (one) =>
              one.labels.role === "doer" &&
              one.labels.project === task.project &&
              one.labels.mission === task.slug &&
              one.workspaceId === task.workspace &&
              one.status !== "closed" &&
              task.workspace !== "" &&
              !task.known.includes(one.id) &&
              Date.parse(one.createdAt) >= Date.parse(task.created),
          )
          .map((one) => one.id),
      );
    return {
      matches,
      known,
      watch: (look: () => void) => {
        const stops = [agents.watch(look), doers.watch(look)];
        return () => stops.forEach((stop) => stop());
      },
      original: (task: Finish) => {
        const selected = pick.of({
          project: task.project,
          slug: task.slug,
          agents: agents.get(),
          far: far.get(),
          reach: reach.get(),
        });
        if (
          selected.kind !== "one" ||
          selected.lead.stale ||
          selected.lead.server !== (task.server ?? "")
        ) {
          return false;
        }
        const one = selected.lead.agent;
        const connected = () =>
          !task.server ||
          (reach.get() === "on" &&
            Object.values(hosts.get()).some(
              (host) => host.server === task.server && host.reach === "on",
            ));
        return (
          connected() &&
          one.id === task.lead &&
          one.workspaceId === task.workspace &&
          one.status !== "closed"
        );
      },
      safe: (task: Finish, id: string) => {
        const listed = assigned(task.server).find((one) => one.id === id);
        const candidates = matches(task);
        return listed ? candidates.size === 1 && candidates.has(id) : candidates.size === 0;
      },
    };
  },
});

const doerRefused = operation({
  label: "board.doerRefused",
  input: z.object({ key: z.string(), result: ran }),
  run: (_, { input: { key, result } }) => {
    // A nonzero exit can follow creation. Only explicit preflight refusals allow another attempt.
    // startRefusal (shared/doer-slots.ts) without --second or --third. Match the entire
    // diagnostic, including both occurrences of the mission key and the reported count.
    const slotRefusal = (reason: string) => {
      if (reason === 'two doers: start a third with --third "<why>"') return true;

      const one =
        /^a doer \([\w-]{1,7}\): stop it first: mission doer stop (\S+), or start a second with --second "<why>"$/.exec(
          reason,
        );
      if (one) return one[1] === key;
      const full =
        /^(\d+) doers \(([\w-]{1,7}(?:, [\w-]{1,7}){2,})\): at most 3\. Stop one first: mission doer stop (\S+) --id <id>$/.exec(
          reason,
        );
      return full?.[3] === key && full[1] === String(full[2]?.split(", ").length);
    };
    const preflight = (err: string) => {
      const line = err.trim();
      const gone =
        /^mission: host (.+) does not list a workspace of (\S+): it is offline, or its lead was not started there \(mission start \2 --host \1\)$/.exec(
          line,
        );
      if (gone) return gone[2] === key;

      if (/^mission: cannot check the doer mode for \S+$/.test(line)) return true;
      const mode =
        /^mission: mode (\S+) is above the doer cap \([^()\r\n]*\): it is the human's\. Add an ask leg: mission leg (\S+) ask-mode ask "doer mode \1: <why>"$/.exec(
          line,
        );
      if (mode) return mode[2] === key;

      const refusal = /^mission: (\S+) has (.+)$/.exec(line);
      return refusal?.[1] === key && slotRefusal(refusal[2] ?? "");
    };
    return (
      result.kind === "ran" && result.code !== 0 && !result.out.trim() && preflight(result.err)
    );
  },
});

/** An unconfirmed remote start stays check-only across dialog and menu closes. */
type PendingDoer = {
  server: string;
  lead?: string;
  known: string[];
  since: number;
  expired?: boolean;
};

export const awaitingDoer = data<Readonly<Record<string, PendingDoer | undefined>>>({
  label: "board.awaitingDoer",
  initial: {},
});

// A reply may be lost even when the lead receives its doer. Remember that confirmation
// past an archive elsewhere, without treating an empty roster on reconnect as a refusal.
const remoteStarts = resource({
  label: "board.remoteStarts",
  depends: {
    waiting: awaitingDoer.controller,
    doers: bridge.live.farDoers.where({}),
  },
  factory: ({ waiting, doers }, { defer, clock, closing }) => {
    const confirm = () => {
      for (const { agent, server, stale } of doers.get()) {
        const key = agent.labels.project + "/" + agent.labels.mission;
        const held = waiting.get()[key];
        if (!held || stale || held.server !== server || held.known.includes(agent.id)) continue;
        if (!held.lead || agent.labels["paseo.parent-agent-id"] !== held.lead) continue;

        waiting.update((now) => ({ ...now, [key]: undefined }));
      }
    };
    defer(doers.watch(confirm));
    return (key: string, server: string, lead?: string) => {
      const known = [...doers.get()].map((one) => one.agent.id);
      const held = { server, lead, known, since: clock.currentTimeMillis() };
      waiting.update((now) => ({ ...now, [key]: held }));

      // Unlock only the manual escape. A timeout is never a reason to send another command.
      void clock.sleep(120_000, closing).then(
        () => {
          if (waiting.get()[key] === held) {
            waiting.update((now) => ({ ...now, [key]: { ...held, expired: true } }));
          }
        },
        () => undefined,
      );
    };
  },
});

export const clearDoerWait = operation({
  label: "board.clearDoerWait",
  input: z.object({ key: z.string(), since: z.number() }),
  depends: { waiting: awaitingDoer.controller },
  run: ({ waiting }, { input: { key, since } }) => {
    const held = waiting.get()[key];
    if (held?.expired && held.since === since) {
      waiting.update((now) => ({ ...now, [key]: undefined }));
    }
  },
});

export const doerCommand = operation({
  label: "board.doerCommand",
  input: z.object({
    request: doerRun,
    server: z.optional(z.string()),
    lead: z.optional(z.string()),
  }),
  depends: {
    run: board.api["doer.run"],
    waiting: awaitingDoer.controller,
    doerRefused,
    remoteStarts,
  },
  run: async (
    { run, waiting, doerRefused, remoteStarts },
    { input: { request, server, lead } },
  ): Promise<Ran> => {
    const key = request.project + "/" + request.slug;
    const starting = server && request.command === "start";
    if (starting && waiting.get()[key]) {
      return { kind: "failed", why: "Waiting for the original doer. No second start was sent." };
    }
    if (starting) remoteStarts(key, server, lead);
    const held = waiting.get()[key];

    const result = await run.run({ input: request }).catch((error: unknown) => ({
      kind: "failed" as const,
      why: error instanceof Error ? error.message : String(error),
    }));
    const clear = () => {
      if (held && waiting.get()[key]?.since === held.since) {
        waiting.update((now) => ({ ...now, [key]: undefined }));
      }
    };
    const confirmed = () => {
      if (!server || result.kind !== "ran" || result.code !== 0) return false;
      if (request.command === "stop") return true;
      return starting && /^doer \S+ of (\S+): /m.exec(result.out)?.[1] === key;
    };
    if (confirmed() || (starting && doerRefused.run({ input: { key, result } }))) {
      clear();
    }
    return result;
  },
});

/** A start is acknowledged by its CLI receipt or by a new assignment on the lead’s server while the reply is in flight. */
const assignment = operation({
  label: "board.makeAssignment",
  depends: { run: doerCommand, doerArgs, roster, doerRefused },
  run: async ({ run, doerArgs, roster, doerRefused }, { input, clock }: Operation.Ctx<Finish>) => {
    const { project, slug, known, goal, doer } = input;
    const unknown = {
      why: "The mission is made. The doer start is unconfirmed. Check again without starting another.",
      retry: false,
    };
    const current = roster.matches(input);
    if (current.size > 0 || input.check) {
      const [id] = current;
      return current.size === 1 && id ? { id } : unknown;
    }

    const key = `${project}/${slug}`;
    const brief = `The goal of ${key}: "${goal}". Your lead writes the mission page first, at the top of docs/handoff/${slug}.md. Do not change files until your lead sends you the first leg.`;
    const receiptOf = (
      result: Ran,
    ): { id: string } | { why: string; retry: boolean } | undefined => {
      if (result.kind !== "ran") return undefined;
      const receipt = /^doer (\S+) of (\S+): /m.exec(result.out);
      const id = receipt?.[1];
      if (result.code === 0 && id && receipt[2] === key && !known.includes(id)) return { id };

      const refused = () => doerRefused.run({ input: { key, result } });
      if (refused()) {
        return {
          why: `${result.err.trim()}\nThe mission is made: Actions can start a doer.`,
          retry: true,
        };
      }
      return undefined;
    };
    const late = new AbortController();
    const command: Promise<Ran> = run
      .run({
        input: {
          server: input.server,
          lead: input.lead,
          request: { command: "start", project, slug, brief, ...doerArgs.run({ input: doer }) },
        },
      })
      .catch((error: unknown) => ({
        kind: "failed",
        why: error instanceof Error ? error.message : String(error),
      }));

    // Register after dispatch, then read once to cover synchronous updates. A delayed CLI reply has no send side effect.
    const visible = Promise.withResolvers<{ id: string }>();
    const look = () => {
      const ids = roster.matches(input);
      const [id] = ids;
      if (ids.size === 1 && id) visible.resolve({ id });
    };
    const stop = roster.watch(look);
    look();
    try {
      const timeout = clock.sleep(slowMs, late.signal).then(
        () => unknown,
        () => unknown,
      );
      const result = await Promise.race([command, visible.promise, timeout]);
      if (!("kind" in result)) return result;
      const confirmed = receiptOf(result);
      if (confirmed) return confirmed;

      const words = result.kind === "failed" ? result.why : (result.err + result.out).trim();
      return await Promise.race([
        visible.promise,
        clock.sleep(5000, late.signal).then(
          () => ({ ...unknown, why: `${words}\n${unknown.why}`.trim() }),
          () => unknown,
        ),
      ]);
    } finally {
      stop();
      late.abort();
    }
  },
});

/** Keep the original lead and the message id across retries. Never redirect a notification to a replacement. */
const startDoer = operation({
  label: "board.makeDoer",
  depends: {
    making: making.controller,
    roster,
    assignment,
    tell: bridge.api["daemon.call"],
    stepTo,
  },
  run: async (
    { making, roster, assignment, tell, stepTo },
    { input: finish }: Operation.Ctx<Finish>,
  ) => {
    const { project, slug } = finish;
    const fail = (why: string, saved: Finish) => {
      const now = making.get();
      if (now?.project === project && now.slug === slug) {
        making.set({ ...now, finish: saved });
        stepTo.run({
          input: { project, slug, step: "doer", failed: true, said: { kind: "failed", why } },
        });
      }
      return false;
    };
    if (!roster.original(finish)) {
      return fail(
        finish.server
          ? "The original lead or its server is unavailable. Reconnect and check again."
          : "The original lead is unavailable. No message was sent.",
        finish,
      );
    }

    const result = finish.id ? { id: finish.id } : await assignment.run({ input: finish });
    if ("why" in result) return fail(result.why, { ...finish, check: !result.retry });
    const { id } = result;
    const text = `The human started a doer for this mission: ${id}. Work as mediator: write Mode and Doer on the page, and send the doer its first leg when the page is ready.`;
    if (!roster.safe(finish, id)) {
      return fail(
        "The original doer is no longer the only active assignment. No message was sent.",
        { ...finish, id },
      );
    }

    const told: Called = roster.original(finish)
      ? await tell
          .run({
            input: {
              server: finish.server,
              method: "sendAgentMessage",
              args: [
                finish.lead,
                text,
                { activeTurnBehavior: "queue", messageId: finish.messageId },
              ],
            },
          })
          .catch((error: unknown) => ({
            kind: "failed",
            error: error instanceof Error ? error.message : String(error),
          }))
      : { kind: "failed", error: "the original lead is unavailable" };
    if (told.kind === "done") return true;
    return fail(
      `The doer ${id} started, but the app could not tell its lead (${told.error}). Tell it: ${text}`,
      { ...finish, id },
    );
  },
});

/**
 * After `mission new` ran: waits for its lead in Paseo, then its ledger on the board. Ready, the dialog shuts and its
 * chat opens, if the dialog is still open; let go (Open anyway, or another create) it stops there.
 */
const waitReady = operation({
  label: "board.waitReady",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    known: z.array(z.string()),
    host: z.optional(z.string()),
    goal: z.string(),
    doer: z.optional(doerAsk),
    from: z.optional(z.string()),
  }),
  depends: {
    open: newOpen.controller,
    newFor: newFor.controller,
    stepTo,
    waitStep,
    startDoer,
    go,
    handOver,
    newFrom: newFrom.controller,
    making: making.controller,
    roster,
  },
  run: async (
    { open, newFor, stepTo, waitStep, startDoer, go, handOver, newFrom, making, roster },
    { input, random },
  ) => {
    const { project, slug, known, doer } = input;
    // Open anyway keeps the original scratch behavior. A failed Doer step must leave the source intact.
    const complete = async () => {
      if (!input.from) return;
      await handOver.run({ input: { project, slug, from: input.from, host: input.host } });
      if (newFrom.get() === input.from) newFrom.set("");
    };
    const wait = (step: "lead" | "board") => {
      stepTo.run({ input: { project, slug, step, failed: false } });
      return waitStep.run({ input: { project, slug, step, known, host: input.host } });
    };
    const prepare = (
      lead?: Pick<Agent, "id" | "workspaceId" | "createdAt">,
    ): Finish | undefined => {
      if (!doer || !lead) return;
      return {
        project,
        slug,
        goal: input.goal,
        doer,
        from: input.from,
        lead: lead.id,
        server: input.host,
        workspace: lead.workspaceId,
        created: lead.createdAt,
        known: [...new Set([...known, ...roster.known()])],
        messageId: random.uuid(),
      };
    };

    let finish = making.get()?.finish;
    if (!finish) {
      const out = await wait("lead");
      if (out.kind === "let go") return complete();
      finish = prepare(out.lead);
    }

    if (finish) {
      stepTo.run({ input: { project, slug, step: "doer", failed: false } });
      if (!(await startDoer.run({ input: finish }))) return;
    }
    const listed = await wait("board");
    if (listed.kind === "let go") return complete();

    stepTo.run({ input: { project, slug, step: "ready", failed: false } });
    if (open.get()) {
      open.set(false);
      newFor.set("");
      go(`/m/${project}/${slug}`);
    }
    return complete();
  },
});

/**
 * What a throw in a create says, by how far it got: ready (it came as the app opened the mission), made (on the way to
 * ready: the mission is there), or before `mission new` ran.
 */
export const failWords = operation({
  label: "board.failWords",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    step: z.enum([...makeSteps, "ready"]),
    made: z.boolean(),
    what: z.string(),
  }),
  run: (_, { input }) => {
    const { project, slug, step, made, what } = input;
    if (step === "ready") {
      return `${project}/${slug} is ready, but the app could not open it: ${what}. Open it from the menu.`;
    }

    return made
      ? `${project}/${slug} is made, but the app stopped waiting for it: ${what}. The mission is there: find it in the menu once its lead writes its first line.`
      : `The create stopped: ${what}`;
  },
});

/** Check the completed create against the ledger and the same live routes the chat uses.
 * Recheck placement before resuming a pending doer. Never repeat mission new. */
export const checkLead = operation({
  label: "board.checkLead",
  input: mission,
  depends: {
    read: board.api["mission.read"],
    placement,
    startDoer,
    roster,
    open: newOpen.controller,
    newFor: newFor.controller,
    newFrom: newFrom.controller,
    go,
    handOver,
    stepTo,
    making: making.controller,
    draft: newDraft.controller,
  },
  run: async (d, { input, clock, random }) => {
    const now = d.making.get();
    const { project, slug } = input;
    const pick = now && now.pick;
    if (!pick) return;
    const matches = () =>
      now.step !== "new" && !now.deliveryFailed && pick.project === project && pick.slug === slug;
    if (!matches()) return;
    const late = new AbortController();
    const failed = (why: string) =>
      d.stepTo.run({
        input: {
          ...input,
          step: d.making.get()?.step ?? "lead",
          failed: true,
          said: { kind: "failed", why },
        },
      });
    const wait = async () => {
      const detail = await d.read.run({ input });
      if (late.signal.aborted) return;
      // No file yet is distinct from a ledger with no linked host. The live board
      // publishes its first ledger row even when no second command is run.
      const record = detail.kind === "found" ? detail : await d.placement.first(input, late.signal);
      if (!record || late.signal.aborted) return;
      const host = record.host;
      const name = host ?? "Home";
      if (pick.name && pick.name !== name) {
        throw new Error("The recorded server changed. Check the mission in the menu.");
      }
      let next = { ...pick, name };
      d.making.set({ ...now, pick: next, failed: false, said: null });

      const result = Promise.withResolvers<{ lead: Agent; server?: string }>();
      const look = () => {
        const seen = d.placement.check({ ...next, host });
        if (seen.error) return result.reject(new Error(seen.error));
        if (!seen.agent) return;
        if (!next.lead) {
          next = { ...next, lead: seen.agent.id };
          d.making.set({ ...now, pick: next, failed: false, said: null });
          if (!pick.doer) d.stepTo.run({ input: { ...input, step: "board", failed: false } });
        }
        if (seen.ready) result.resolve({ lead: seen.agent, server: seen.server });
      };
      const stop = d.placement.watch(look);
      late.signal.addEventListener("abort", stop, { once: true });
      look();
      return result.promise;
    };
    const deliver = async (from: string, expected: string, host?: string) => {
      const sent = await d.handOver
        .run({ input: { ...input, from, host, expected } })
        .catch(() => undefined);
      if (sent?.kind !== "handed") return false;

      if (d.newFrom.get() === from) d.newFrom.set("");
      return true;
    };
    const assign = async (lead: Agent, server?: string) => {
      if (!pick.doer) return true;
      const finish = now.finish ?? {
        project,
        slug,
        goal: pick.goal,
        doer: pick.doer,
        from: pick.from,
        lead: lead.id,
        server,
        workspace: lead.workspaceId,
        created: lead.createdAt,
        known: [...new Set([...pick.known, ...d.roster.known()])],
        messageId: random.uuid(),
      };
      d.stepTo.run({ input: { ...input, step: "doer", failed: false } });
      return d.startDoer.run({ input: finish });
    };
    const complete = async (lead: Agent, server?: string) => {
      if (!(await assign(lead, server))) return;
      const current = d.making.get();
      if (!current?.pick) return;
      if (pick.from && !(await deliver(pick.from, lead.id, server))) {
        d.making.set({ ...current, finish: undefined, deliveryFailed: true });
        failed(
          "Could not confirm delivery of the scratch chat. The mission exists. Check its chat before sending anything again.",
        );
        return;
      }

      d.making.set({
        ...current,
        pick: undefined,
        finish: undefined,
        placed: { lead: lead.id, name: current.pick.name ?? "Home" },
      });
      d.stepTo.run({ input: { ...input, step: "ready", failed: false } });
      d.draft.set({ from: "", slug: "", goal: null });

      if (d.open.get()) {
        d.open.set(false);
        d.newFor.set("");
        d.go(`/m/${project}/${slug}`);
      }
    };

    d.making.set({ ...now, failed: false, said: null });
    try {
      const result = await Promise.race([
        wait(),
        clock.sleep(slowMs, late.signal).then(() => undefined),
      ]);
      late.abort();
      if (!result) {
        failed(
          "Could not confirm the new lead on its server. Check again when the connection is back.",
        );
        return;
      }
      await complete(result.lead, result.server || undefined);
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    } finally {
      late.abort();
    }
  },
});

/** Like the doer preflight, accept only complete refusals before any launch.
 * lead.taken writes pairs to stdout. Die writes one diagnostic to stderr. */
export const newRefused = operation({
  label: "board.newRefused",
  input: z.object({ project: z.string(), slug: z.string(), result: ran }),
  run: (_, { input: { project, slug, result } }) => {
    const key = `${project}/${slug}`;
    const held = (line: string, advice?: string) => {
      const local = /^(\S+) has a lead: [\w-]{1,7} \([\w-]+\) in workspace ".*"\.$/.exec(line);
      if (local) {
        return (
          local[1] === key &&
          advice === `Talk to it: mission send ${key} "...". Do not start a second lead.`
        );
      }
      const far =
        /^(\S+) has a lead on host .+: [\w-]{1,7}\. Its lead may be live there, also when that host is offline\.$/.exec(
          line,
        );
      if (far) {
        return (
          far[1] === key &&
          advice ===
            `Talk to it: mission send ${key} "...". Or retire it: mission retire ${key}. Do not start a second lead.`
        );
      }

      const parked =
        /^(\S+) has a lead on host (.+) that a retire could not archive: [\w-]{1,7}\.$/.exec(line);
      return (
        parked?.[1] === key &&
        advice ===
          `Run mission retire ${key} when host ${parked[2]} answers: it archives it there. Do not start a second lead.`
      );
    };
    const guard = (line: string) => {
      if (
        [
          "mission: give the goal",
          "mission: give the host after --host",
          `mission: unknown project: ${project}`,
          `mission: another start of ${key} runs now. Wait a minute, then: mission status ${key}`,
          `mission: ${key} works in a worktree, its ledger says; --main does not move it`,
        ].includes(line)
      ) {
        return true;
      }
      const alias =
        /^mission: (\S+) is a name of [\w.-]+\/[\w.-]+ \(names\.json\)\. Pick another name\.$/.exec(
          line,
        );
      if (alias) return alias[1] === key;

      const other = /^mission: (\S+) is a mission of (\S+), not (\S+)\. Use: \2\/\1$/.exec(line);
      if (other) return other[1] === slug && other[3] === project;
      return /^mission: unknown flag: --.+ \(new takes --main, --long and --host\)$/.test(line);
    };

    if (result.kind === "failed") {
      if (result.why === "Least busy server is off. Choose Home or a named server.") return true;
      return (
        slug === "reporter" && result.why === "The reporter name is reserved for Project chat."
      );
    }
    if (result.code !== 1) return false;
    const out = result.out.trim();
    if (!out) return guard(result.err.trim());
    if (result.err.trim()) return false;

    const lines = out.split(/\r?\n/);
    return lines.every((line, i) => i % 2 === 1 || held(line, lines[i + 1]));
  },
});

/**
 * Runs `mission new`, and says what it said with the mission it made; then waits until it is ready (waitReady).
 * Anything that throws on the way fails the step it was on, with what happened, so Start comes back.
 */
export const newMission = operation({
  label: "board.newMission",
  input: asked,
  depends: {
    making: making.controller,
    far: bridge.live.farLeads.where({}),
    runNew,
    roster,
    newRefused,
    checkLead,
    stepTo,
    waitReady,
    failWords,
    draft: newDraft.controller,
  },
  run: async (
    { making, far, runNew, roster, newRefused, checkLead, stepTo, waitReady, failWords, draft },
    { input, clock },
  ) => {
    // the scratch chat it is for stays here: mission new is asked only for the mission
    const { from, doer, ...asking } = input;
    const { project, slug } = asking;
    if (making.get()?.pick) {
      return { project, slug, kind: "failed" as const, why: "Check the existing request first." };
    }

    // the agents Paseo lists as Start is pressed: the lead step waits for one that is not among them. A Start before
    // the tab has Paseo's list (just after the app opens) notes none, so an old lead could pass the step then.
    const known = [...roster.known(), ...[...far.get()].map((one) => one.agent.id)];
    const checking = () => asking.least || (asking.host && doer);
    const pending = { project, slug, known, from, goal: asking.goal, doer, server: asking.host };
    const host = asking.least ? leastBusy : asking.host;
    const setup = () => ({
      doer: doer !== undefined,
      submitted: {
        goal: asking.goal,
        host: host ?? "",
        long: asking.long,
        main: asking.main,
        from,
        doer,
      },
      pick: checking() ? pending : undefined,
    });
    making.set({
      project,
      slug,
      step: "new",
      since: clock.currentTimeMillis(),
      took: [],
      failed: false,
      said: null,
      slow: false,
      ...setup(),
    });

    const refused = (result: Ran) => {
      // Even without a doer, a named host may have launched before its reply was lost.
      if (asking.least || asking.host) {
        const pick = newRefused.run({ input: { project, slug, result } }) ? undefined : pending;
        making.update((now) => (now ? { ...now, pick } : now));
      }
      stepTo.run({ input: { project, slug, step: "new", failed: true, said: result } });
    };

    // A throw after creation says the mission is there, and where to find it.
    let made = false;
    const failed = (error: unknown) => {
      const what = error instanceof Error ? error.message : String(error);
      const step = making.get()?.step ?? "new";
      const why = failWords.run({ input: { project, slug, step, made, what } });

      const said = { kind: "failed", why } as const;
      stepTo.run({ input: { project, slug, step, failed: true, said } });
      return { ...said, project, slug };
    };

    try {
      const sent = draft.get();
      const told = await runNew.run({ input: asking });
      if (told.kind !== "ran" || told.code !== 0) {
        refused(told);
        return { ...told, project, slug };
      }

      made = true;
      if (checking()) {
        stepTo.run({ input: { project, slug, step: "lead", failed: false } });
        await checkLead.run({ input: { project, slug } });
        return { ...told, project, slug };
      }

      // made: what was typed for it goes, so the next New mission is blank
      // only the draft it was made of: one edited while mission new ran is kept (each edit is a new draft)
      draft.update((now) => (now === sent ? { from: "", slug: "", goal: null } : now));
      await waitReady.run({
        input: { project, slug, known, host: asking.host, goal: asking.goal, doer, from },
      });
      return { ...told, project, slug };
    } catch (error) {
      return failed(error);
    }
  },
});

/** Resume just the unfinished Doer step, using the saved brief and identity even after reopening. */
export const resumeDoer = operation({
  label: "board.resumeDoer",
  input: mission,
  depends: { making: making.controller, waitReady, checkLead },
  run: async ({ making, waitReady, checkLead }, { input }) => {
    const now = making.get();
    if (!now?.failed || !now.finish || now.project !== input.project || now.slug !== input.slug) {
      return;
    }

    const { goal, doer, from, known, server } = now.finish;
    making.set({ ...now, failed: false, said: null });
    if (now.pick) return checkLead.run({ input });
    await waitReady.run({ input: { ...input, known, goal, doer, from, host: server } });
  },
});

/** Opens the mission being made before the board has it (a slow step): the dialog shuts and lets it go. */
export const openAnyway = operation({
  label: "board.openAnyway",
  input: mission,
  depends: { making: making.controller, open: newOpen.controller, freshNew, go },
  run: ({ making, open, freshNew, go }, { input }) => {
    making.set(null);
    open.set(false);
    freshNew.run({ input: {} });
    go(`/m/${input.project}/${input.slug}`);
    return input;
  },
});
