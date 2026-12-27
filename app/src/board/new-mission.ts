import { data, operation, resource, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Agent, Called } from "@/paseo/contract";
import { leadOf } from "@/paseo/lead-of";
import { go } from "@/paseo/state";

import {
  type Notice,
  firstWords,
  ownerUnknown,
  missionRun,
  doerRun,
  ran,
  runCapSeconds,
  type Ran,
} from "./contract";
import { readFirstDoer } from "./first-doer";
import { handOver } from "./hand-over";
import { board } from "./index";
import { machineReady, recentMachines } from "./machine-ready";
import { making, newDraft, completeDraft } from "./new-draft";
import { placement } from "./placement";

// A new mission from the app: `mission new <project>/<slug> "<goal>" [--long] [--main]` on the server. Made, its dialog shuts and the
// app opens the new mission's chat (bug b-create, the human 12-14: the dialog stayed open, and nothing led to it).
// Not at once (bug b-create-menu, the human 12-14: "wait till the state is ready, can show the loading state, and
// exposing the underneath logic to make the progress, so user knows what to expect"): the dialog shows the steps the
// app can see, and opens the mission when the last one is done. `mission new` ran (what it said, when it failed); its
// lead is in Paseo (an agent labelled role lead, with its project and mission, as `mission new` labels it); its ledger
// is on the board (board.missions has it; the menu is made from it). A board slow to show it says so, and the human
// can open it anyway. A shut dialog does not stop it.

/** Every new mission waits for its lead, doer and board entry. */
export const makeSteps = ["new", "lead", "doer", "board"] as const;

export type MakeStep = (typeof makeSteps)[number];

/** How long a step may wait before the dialog explains the delay. */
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
  /** Mission itself starts the doer and tells the lead (contract v1): this tab starts none, and sends no message. */
  owner?: "mission";
  finish?: Finish;
  first?: Ran;
  notice?: Notice;
  /** Clear only the draft that Start sent. Later edits belong to the next Start. */
  revision?: number;
  deliveryFailed?: boolean;
  pick?: {
    home?: boolean;
    project: string;
    slug: string;
    goal: string;
    from?: string;
    known: string[];
    doer: Record<string, string>;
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
};

export const newOpen = data({ label: "board.newOpen", initial: false });
const mission = z.object({ project: z.string(), slug: z.string() });

export const setNewOpen = operation({
  label: "board.setNewOpen",
  input: z.boolean(),
  depends: { open: newOpen.controller, making: making.controller },
  run: ({ open, making }, { input }) => {
    const now = making.get();
    if (input && now?.step === "ready" && !now.failed) making.set(null);
    open.set(input);
    return input;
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
  /** Older tabs omitted the picks when the switch was off. Use defaults then. */
  doer: z.optional(z.union([doerAsk, z.literal(false)])),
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
  depends: { making: making.controller, completeDraft },
  run: ({ making, completeDraft }, { input, clock }) => {
    const now = making.get();
    if (!now || now.project !== input.project || now.slug !== input.slug) return now;

    const at = clock.currentTimeMillis();
    const moved = now.step !== input.step;
    const completed = () => input.step === "ready" && !input.failed;
    if (completed()) completeDraft.run({});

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
    return new Promise<{ kind: "seen"; lead?: Agent } | { kind: "dropped" }>((done) => {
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
          ? ({ kind: "dropped" } as const)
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
 * failed run too, with creation unconfirmed.
 */
const runNew = operation({
  label: "board.runNew",
  input: asked,
  depends: { life: board.api["mission.run"], doerArgs },
  run: async ({ life, doerArgs }, { input, clock }): Promise<Ran> => {
    const command = {
      ...input,
      command: "new" as const,
      doer: doerArgs.run({ input: input.doer || {} }),
    };
    const why = (error: unknown) => {
      if (input.least || input.host) return "The server did not confirm creation.";
      if (!missionRun.safeParse(command).success) {
        return `mission new did not run: ${error instanceof Error ? error.message : String(error)}`;
      }
      return "The server did not confirm creation. The mission may exist: look in the menu first.";
    };

    const late = new AbortController();
    const told = await Promise.race([
      life
        .run({ input: command })
        .catch((error: unknown) => ({ kind: "failed" as const, why: why(error) })),
      clock.sleep(newMs, late.signal).then(
        () => ({
          kind: "failed" as const,
          why: `The server gave no answer after ${newMs / 1000} s. mission new may have run all the same: the menu shows the mission once its lead writes its first line, which can take a minute.`,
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
  first?: Ran;
  notice?: Notice;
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

// startRefusal (shared/doer-slots.ts) without a place flag. The app may run an older command, which says "at most 3",
// or a newer one, which says "at most 5" and names the next place up to the fifth: both are matched whole.

/** A start beside two, three or four doers: whether it names the right next place; undefined for another line. */
const nextPlace = operation({
  label: "board.doerNextPlace",
  input: z.string(),
  run: (_, { input: reason }) => {
    const next = /^(two|three|four) doers: start a (third|fourth|fifth) with --(\w+) "<why>"$/.exec(
      reason,
    );
    if (!next) return undefined;
    const place = ["third", "fourth", "fifth"][["two", "three", "four"].indexOf(next[1] ?? "")];
    return next[2] === place && next[3] === place;
  },
});

/** The refusal at the limit, 3 or 5: both occurrences of the mission key, and a count that is the ids listed. */
const atMost = operation({
  label: "board.doerAtMost",
  input: z.object({ reason: z.string(), key: z.string() }),
  run: (_, { input: { reason, key } }) => {
    const full =
      /^(\d+) doers \(([\w-]{1,7}(?:, [\w-]{1,7})*)\): at most (3|5)\. Stop one first: mission doer stop (\S+) --id <id>$/.exec(
        reason,
      );
    const [, count = "", ids = "", most = "", of = ""] = full ?? [];
    return of === key && count === String(ids.split(", ").length) && Number(count) >= Number(most);
  },
});

const doerRefused = operation({
  label: "board.doerRefused",
  input: z.object({ key: z.string(), result: ran }),
  depends: { nextPlace, atMost },
  run: ({ nextPlace, atMost }, { input: { key, result } }) => {
    // A nonzero exit can follow creation. Only explicit preflight refusals allow another attempt.
    const slotRefusal = (reason: string) => {
      const one =
        /^a doer \([\w-]{1,7}\): stop it first: mission doer stop (\S+), or start a second with --second "<why>"$/.exec(
          reason,
        );
      return (
        nextPlace.run({ input: reason }) ??
        (one ? one[1] === key : atMost.run({ input: { reason, key } }))
      );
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
  depends: { firstWords, run: doerCommand, doerArgs, roster, doerRefused },
  run: async (
    { firstWords, run, doerArgs, roster, doerRefused },
    { input, clock }: Operation.Ctx<Finish>,
  ) => {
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
    const brief = firstWords.brief(key, goal);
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
          why: `${result.err.trim()}\nThe mission is made. No doer started. Retry here or start a doer in Actions.`,
          retry: true,
        };
      }
      return undefined;
    };
    const late = new AbortController();

    const launch = (): Promise<Ran> =>
      input.first
        ? Promise.resolve(input.first)
        : run
            .run({
              input: {
                server: input.server,
                lead: input.lead,
                request: {
                  command: "start",
                  project,
                  slug,
                  brief,
                  ...doerArgs.run({ input: doer }),
                },
              },
            })
            .catch((error: unknown) => ({
              kind: "failed",
              why: error instanceof Error ? error.message : String(error),
            }));

    const command = launch();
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
    firstWords,
    tell: bridge.api["daemon.call"],
    stepTo,
    readFirstDoer,
  },
  run: async (
    { making, roster, assignment, firstWords, tell, stepTo, readFirstDoer },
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
    // Who starts the doer was settled by mission new. With its reply lost, only the server knows: a request of
    // Mission's own, in any state, is never started or told of from here.
    const owner = async () => {
      if (making.get()?.owner) return "mission";
      if (finish.first || finish.id) return "app";
      const view = await readFirstDoer.run({ input: { project, slug } });
      if (!view) return "";
      return view.kind === "none" ? "app" : "mission";
    };
    const who = await owner();
    if (who === "") {
      return fail("Could not check who starts the doer. Nothing was sent. Check again.", finish);
    }
    if (who === "mission") {
      making.update((now) => now && { ...now, owner: "mission" });
      return true;
    }
    if (!roster.original(finish)) {
      return fail(
        finish.server
          ? "The original lead or its server is unavailable. Reconnect and check again."
          : "The original lead is unavailable. No message was sent.",
        finish,
      );
    }

    const result = finish.id ? { id: finish.id } : await assignment.run({ input: finish });
    if ("why" in result) {
      return fail(result.why, { ...finish, first: undefined, check: !result.retry });
    }
    const { id } = result;
    const notify = async () => {
      const text = firstWords.tell(id);
      const note = finish.notice;
      const changed = () => note && (note.lead !== finish.lead || note.id !== id);
      if (changed()) {
        return fail("The lead or doer changed. Check the mission before sending anything.", {
          ...finish,
          check: true,
        });
      }

      if (!roster.safe(finish, id)) {
        return fail(
          "The original doer is no longer the only active assignment. No message was sent.",
          { ...finish, id },
        );
      }

      if (note?.sent) return true;
      const unconfirmed = () => note && !finish.id;
      if (unconfirmed()) {
        return fail("The doer started, but the server could not confirm its message to the lead.", {
          ...finish,
          id,
        });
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
    };

    return notify();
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
    doer: doerAsk,
    from: z.optional(z.string()),
  }),
  depends: {
    open: newOpen.controller,
    stepTo,
    waitStep,
    startDoer,
    go,
    handOver,
    making: making.controller,
    roster,
  },
  run: async (
    { open, stepTo, waitStep, startDoer, go, handOver, making, roster },
    { input, random },
  ) => {
    const { project, slug, known, doer } = input;
    const wait = (step: "lead" | "board") => {
      stepTo.run({ input: { project, slug, step, failed: false } });
      return waitStep.run({ input: { project, slug, step, known, host: input.host } });
    };
    const prepare = (lead: Pick<Agent, "id" | "workspaceId" | "createdAt">): Finish => {
      const first = making.get()?.first;
      const notice = making.get()?.notice;
      return {
        first,
        project,
        slug,
        goal: input.goal,
        doer,
        from: input.from,
        lead: lead.id,
        server: input.host,
        workspace: lead.workspaceId,
        created: lead.createdAt,
        known: first ? known : [...new Set([...known, ...roster.known()])],
        notice,
        messageId: notice?.messageId ?? random.uuid(),
      };
    };

    const saved = () => making.get()?.finish;
    let finish = saved();
    if (!finish) {
      const out = await wait("lead");
      if (out.kind === "dropped" || !out.lead) return;
      finish = prepare(out.lead);
    }

    stepTo.run({ input: { project, slug, step: "doer", failed: false } });
    if (!(await startDoer.run({ input: finish }))) return;

    const listed = await wait("board");
    const deliver = async (finish: Finish) => {
      if (input.from) {
        const sent = await handOver
          .run({
            input: { project, slug, from: input.from, host: input.host, expected: finish.lead },
          })
          .catch(() => undefined);
        if (sent?.kind !== "handed" && listed.kind === "seen") {
          const now = making.get();
          if (!now || now.project !== project || now.slug !== slug) return false;
          making.set({
            ...now,
            finish: undefined,
            deliveryFailed: true,
            pick: { ...finish, home: true },
          });
          const why =
            "Could not confirm delivery of the scratch chat. Check the mission before sending again.";

          stepTo.run({
            input: { project, slug, step: "board", failed: true, said: { kind: "failed", why } },
          });
          return false;
        }
      }
      return true;
    };
    if (!(await deliver(finish))) return;
    if (listed.kind === "dropped") return;

    stepTo.run({ input: { project, slug, step: "ready", failed: false } });
    if (open.get()) {
      open.set(false);
      go(`/m/${project}/${slug}`);
    }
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
    go,
    handOver,
    stepTo,
    making: making.controller,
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
      return sent?.kind === "handed";
    };
    const assign = async (lead: Agent, server?: string) => {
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
        first: now.first,
        known: now.first ? pick.known : [...new Set([...pick.known, ...d.roster.known()])],
        notice: now.notice,
        messageId: now.notice?.messageId ?? random.uuid(),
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

      if (d.open.get()) {
        d.open.set(false);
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

/** The server's own refusals: it ran no `mission new`. */
const notMade = [
  ownerUnknown,
  "This server cannot start a doer. Choose Home.",
  "Least busy server is off. Choose Home or a named server.",
];

/** One more of them, with the server's name in it (lifecycle.server.ts): the least busy pick can land on it. */
const switchedOff =
  /^.+ was switched off, but Mission can still pick it\. Choose Home or a server\.$/;

/** Like the doer preflight, accept only complete refusals before any launch.
 * lead.taken writes pairs to stdout. Worktree creation and tagging failures print two lines to stderr. */
export const newRefused = operation({
  label: "board.newRefused",
  input: z.object({ project: z.string(), slug: z.string(), result: ran }),
  run: (_, { input: { project, slug, result } }) => {
    const key = `${project}/${slug}`;
    // a lead on a host that a retire keeps: it may still run there, or it is archived and its doer or its reviewer is not
    const kept = (line: string, advice?: string) => {
      const crew =
        /^(\S+) has a lead on host (.+) that is archived \([\w-]{1,7}\), but a doer or a reviewer of it may still run there\.$/.exec(
          line,
        );
      if (crew) {
        return (
          crew[1] === key &&
          advice ===
            `Run mission retire ${key} first: it archives them there. When it says that it cannot, archive them on host ${crew[2]} by hand, then retire again.`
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

      return kept(line, advice);
    };
    // agents.wsFind and lead.worktree run before spawnLead. Never match only the last line.
    const workspace = (line: string) => {
      const many = /^mission: (\S+) has ([1-9]\d*) workspaces: (.+)\. Run: mission doctor$/.exec(
        line,
      );
      if (many) {
        const rows = (many[3] ?? "").split(/(?<=\)), /);
        return (
          many[1] === key &&
          rows.length > 1 &&
          rows.length === Number(many[2]) &&
          rows.every((row) => /^.* \([\w.-]+\)$/.test(row))
        );
      }

      const existing =
        /^mission: (\S+) has a workspace already: ".*" \(([\w.-]+)\) in .+\. A worktree needs a workspace of its own\. Archive that one when nothing in it is needed \(paseo workspace archive \2; for a worktree this deletes its folder\), then start again\.$/.exec(
          line,
        );
      return existing?.[1] === key;
    };
    const worktree = (line: string) => {
      const occupied =
        /^mission: the worktree .+ on m-([\w.-]+) has the workspace of ([\w.-]+\/[\w.-]+)\. Retire that, or move the worktree, then start again\.$/.exec(
          line,
        );
      if (occupied) return occupied[1] === slug && occupied[2] !== key;

      const make = /^Error: .+\r?\nmission: could not make the worktree of (\S+)$/.exec(line);
      const tag =
        /^mission-meta: .+\r?\nmission: could not tag workspace [\w.-]+ of .+ with (\S+)\. Start again: it takes that worktree\.$/.exec(
          line,
        );
      return make?.[1] === key || tag?.[1] === key;
    };

    // mission new --first-doer refuses these before it changes anything (shared/first-doer.ts)
    const first = (line: string) =>
      /^mission: (the first doer needs the controller, and none that can start it runs here|mode \S+ is above the doer cap) \([^()]*\)(\. Start it: mission daemon start\. Or leave out --first-doer)?$/.test(
        line,
      ) ||
      /^mission: (give a value after --doer-\w+|--doer-\w+ takes one word, not ".*")$/.test(line) ||
      (line.startsWith(`mission: the first doer record of ${key} cannot be read (`) &&
        line.endsWith("): nothing starts until it is mended"));

    const guard = (line: string) => {
      if (
        [
          "mission: give the goal",
          "mission: give the host after --host",
          `mission: unknown project: ${project}`,
          `mission: another start of ${key} runs now. Wait a minute, then: mission status ${key}`,
          `mission: ${key} works in a worktree, its ledger says; --main does not move it`,
        ].includes(line) ||
        first(line)
      ) {
        return true;
      }
      const linked =
        /^mission: (\S+) reaches the ledger of ([\w.-]+\/[\w.-]+)\. Give its exact name: \2$/.exec(
          line,
        );
      if (linked) return linked[1] === key;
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
      if (notMade.includes(result.why) || switchedOff.test(result.why)) return true;
      return (
        slug === "reporter" && result.why === "The reporter name is reserved for Project chat."
      );
    }
    if (result.code !== 1) return false;
    const preflight = (line: string) => guard(line) || workspace(line) || worktree(line);
    const out = result.out.replace(/\r?\n$/, "");
    if (!out) return preflight(result.err.replace(/\r?\n$/, ""));
    if (result.err) return false;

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
    ready: machineReady.controller,
    recentMachines,
  },
  run: async (
    {
      making,
      far,
      runNew,
      roster,
      newRefused,
      checkLead,
      stepTo,
      waitReady,
      failWords,
      draft,
      ready,
      recentMachines,
    },
    { input, clock },
  ) => {
    // the scratch chat it is for stays here: mission new is asked only for the mission
    const { from, doer: picks, ...asking } = input;
    const doer = picks || {};
    const { project, slug } = asking;
    const pendingSetup = () => {
      const now = making.get();
      return now && (now.pick || now.finish || (!now.failed && now.step !== "ready"));
    };

    if (pendingSetup()) {
      return { project, slug, kind: "failed" as const, why: "Check the existing request first." };
    }

    ready.set(null);
    // the agents Paseo lists as Start is pressed: the lead step waits for one that is not among them. A Start before
    // the tab has Paseo's list (just after the app opens) notes none, so an old lead could pass the step then.
    const known = [...roster.known(), ...[...far.get()].map((one) => one.agent.id)];
    const checking = () => asking.least || asking.host;
    const pending = { project, slug, known, from, goal: asking.goal, doer, server: asking.host };
    making.set({
      project,
      slug,
      step: "new",
      since: clock.currentTimeMillis(),
      took: [],
      failed: false,
      said: null,
      slow: false,
      revision: draft.get().revision,
      pick: checking() ? pending : undefined,
    });

    // The command knows more than the earlier look. Keep its refusal for
    // this pair even if the person picked a different server during Start.
    const notReady = (result: Ran) => {
      if (result.kind !== "failed" || !result.notReady?.length || !asking.host) return false;
      const host = asking.host;
      const value = result.notReady;
      recentMachines.set(JSON.stringify([project, host]), {
        since: clock.currentTimeMillis(),
        answer: Promise.resolve(value),
      });

      const current = draft.get();
      if (current.host === host && current.project === project) {
        ready.set({ host, project, value });
      }
      making.set(null);
      return true;
    };
    const refused = (result: Ran) => {
      if (notReady(result)) return;
      // Home can still be registering the first lead after the command releases its lock.
      const local = !missionRun.safeParse({ ...asking, command: "new" }).success;
      const pick =
        local || newRefused.run({ input: { project, slug, result } })
          ? undefined
          : { ...pending, home: !asking.least && !asking.host };
      making.update((now) => (now ? { ...now, pick } : now));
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
      const told = await runNew.run({ input: { ...asking, doer } });
      if (told.kind !== "ran" || told.code !== 0) {
        refused(told);
        return { ...told, project, slug };
      }

      made = true;
      const { first, notice, owner } = told;
      making.update((now) => now && { ...now, first, notice, owner });
      if (checking()) {
        stepTo.run({ input: { project, slug, step: "lead", failed: false } });
        await checkLead.run({ input: { project, slug } });
        return { ...told, project, slug };
      }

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
  depends: { making: making.controller, open: newOpen.controller, completeDraft, go },
  run: ({ making, open, completeDraft, go }, { input }) => {
    const now = making.get();
    if (now?.project !== input.project || now.slug !== input.slug) return;
    const failed = () => now.step === "doer" && now.failed && now.finish && !now.finish.check;
    if (now.step !== "board" && !failed()) return;

    completeDraft.run({});
    making.set(null);
    open.set(false);
    go(`/m/${input.project}/${input.slug}`);
    return input;
  },
});
