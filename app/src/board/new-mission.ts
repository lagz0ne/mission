import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Called } from "@/paseo/contract";
import { leadOf } from "@/paseo/lead-of";
import { go } from "@/paseo/state";

import { ran, runCapSeconds, type Ran } from "./contract";
import { handOver } from "./hand-over";
import { board } from "./index";
import { newFor, newFrom } from "./new-for";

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

/** The Paseo server the New mission dialog picked ("": home): a doer starts at home only (its Doer is off there). */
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

/**
 * Opens or shuts the New mission dialog, as the dialog asks; it opens blank, unless a new mission is on its way or
 * failed (put away, it goes). A failure after the mission was ready stays too: what happened is kept and shown. Shut,
 * the project a + on a project's head picked goes (newFor).
 */
export const setNewOpen = operation({
  label: "board.setNewOpen",
  input: z.boolean(),
  depends: {
    open: newOpen.controller,
    making: making.controller,
    newFor: newFor.controller,
    newFrom: newFrom.controller,
    host: newHost.controller,
  },
  run: ({ open, making, newFor, newFrom, host }, { input }) => {
    open.set(input);
    // each opening's form starts on home, as its server field does
    host.set("");
    if (!input) newFor.set("");
    if (!input) newFrom.set("");

    const now = making.get();
    if (input && now?.step === "ready" && !now.failed) making.set(null);
    return input;
  },
});

const mission = z.object({ project: z.string(), slug: z.string() });

/**
 * The dialog's Doer, on: its fields as the form has them: provider, and model, effort and mode as picked (none or "":
 * the command line's default).
 */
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
    return new Promise<{ kind: "seen" } | { kind: "let go" }>((done) => {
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
        const mine = now !== null && now.project === project && now.slug === slug;
        const seen =
          input.step === "lead"
            ? candidates().some(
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
        const out = !mine
          ? ({ kind: "let go" } as const)
          : seen
            ? ({ kind: "seen" } as const)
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
        why: `mission new did not run: ${error instanceof Error ? error.message : String(error)}`,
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

/**
 * Tells the new mission's lead that a doer started (startDoer), by the app's own send: its one open lead (lead-of.ts),
 * as handOver picks it, and one that came after Start, so an old closed lead of the same mission is never woken.
 * Failed: the doer's step says so, with the words to tell it.
 */
const tellLead = operation({
  label: "board.makeDoerTell",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    known: z.array(z.string()),
    id: z.string(),
  }),
  depends: { tell: bridge.api["daemon.call"], agents: agents.controller, pick: leadOf, stepTo },
  run: async ({ tell, agents, pick, stepTo }, { input: { project, slug, known, id } }) => {
    const found = pick.agentOf(
      pick.of({ project, slug, agents: agents.get(), far: [], reach: "on" }),
    );
    // an open one that came after Start: leadOf falls back to the newest closed lead, which is never woken here
    const lead =
      found?.status !== "closed" && found && !known.includes(found.id) ? found : undefined;
    const text = `The human started a doer for this mission: ${id}. Work as mediator: write Mode and Doer on the page, and send the doer its first leg when the page is ready.`;
    const told: Called = lead
      ? await tell
          .run({
            input: {
              method: "sendAgentMessage",
              args: [lead.id, text, { activeTurnBehavior: "queue" }],
            },
          })
          .catch((error: unknown) => ({
            kind: "failed",
            error: error instanceof Error ? error.message : String(error),
          }))
      : { kind: "failed", error: "its lead is not in Paseo's list" };
    if (told.kind === "done") return { kind: "started", id } as const;

    const why = `The doer ${id} started, but the app could not tell its lead (${told.error}). Tell it: ${text}`;
    stepTo.run({
      input: { project, slug, step: "doer", failed: true, said: { kind: "failed", why } },
    });
    return { kind: "failed" } as const;
  },
});

/**
 * Starts the new mission's doer once its lead is there: `mission doer start` with the brief the lead's page comes
 * first in; then its lead hears of it (tellLead). Failed: what the command said, and that the mission is made and
 * Actions can start a doer.
 */
const startDoer = operation({
  label: "board.makeDoer",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    goal: z.string(),
    known: z.array(z.string()),
    doer: doerAsk,
  }),
  depends: { run: board.api["doer.run"], doerArgs, stepTo, tellLead },
  run: async ({ run, doerArgs, stepTo, tellLead }, { input }) => {
    const { project, slug, goal } = input;
    const key = `${project}/${slug}`;
    const brief = `The goal of ${key}: "${goal}". Your lead writes the mission page first, at the top of docs/handoff/${slug}.md. Do not change files until your lead sends you the first leg.`;
    const ran: Ran = await run
      .run({
        input: { command: "start", project, slug, brief, ...doerArgs.run({ input: input.doer }) },
      })
      .catch((error: unknown) => ({
        kind: "failed",
        why: error instanceof Error ? error.message : String(error),
      }));
    // the command line's first line: "doer <id> of <key>: model ..."
    const id =
      ran.kind === "ran" && ran.code === 0 ? /^doer (\S+) of /m.exec(ran.out)?.[1] : undefined;
    if (id) return tellLead.run({ input: { project, slug, known: input.known, id } });

    const words = ran.kind === "failed" ? ran.why : `${ran.err}${ran.out}`.trim();
    const said = {
      kind: "failed",
      why: `${words}\nThe mission is made: Actions can start a doer.`,
    } as const;
    stepTo.run({ input: { project, slug, step: "doer", failed: true, said } });
    return { kind: "failed" } as const;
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
  }),
  depends: { open: newOpen.controller, newFor: newFor.controller, stepTo, waitStep, startDoer, go },
  run: async ({ open, newFor, stepTo, waitStep, startDoer, go }, { input }) => {
    const { project, slug, known, doer } = input;
    // the doer's step only when its Doer is on
    const steps = (["lead", "doer", "board"] as const).filter((one) => one !== "doer" || doer);
    for (const step of steps) {
      stepTo.run({ input: { project, slug, step, failed: false } });
      // the doer, once its lead is there: one that does not start stops here (its step says what was said); the
      // mission stays
      if (step === "doer") {
        const started = await startDoer.run({
          input: { project, slug, goal: input.goal, known, doer: doer ?? {} },
        });
        if (started.kind === "failed") return { kind: "let go" } as const;
        continue;
      }

      const out = await waitStep.run({ input: { project, slug, step, known, host: input.host } });
      switch (out.kind) {
        case "let go":
          return out;
        case "seen":
          break;
      }
    }

    stepTo.run({ input: { project, slug, step: "ready", failed: false } });
    if (open.get()) {
      open.set(false);
      newFor.set("");
      go(`/m/${project}/${slug}`);
    }
    return { kind: "ready" } as const;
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

/**
 * Runs `mission new`, and says what it said with the mission it made; then waits until it is ready (waitReady).
 * Anything that throws on the way fails the step it was on, with what happened, so Start comes back.
 */
export const newMission = operation({
  label: "board.newMission",
  input: asked,
  depends: {
    making: making.controller,
    agents: agents.controller,
    far: bridge.live.farLeads.where({}),
    runNew,
    stepTo,
    waitReady,
    failWords,
    handOver,
    newFrom: newFrom.controller,
    draft: newDraft.controller,
  },
  run: async (
    { making, agents, far, runNew, stepTo, waitReady, failWords, handOver, newFrom, draft },
    { input, clock },
  ) => {
    // the scratch chat it is for stays here: mission new is asked only for the mission
    const { from, doer, ...asking } = input;
    const { project, slug } = asking;
    // the agents Paseo lists as Start is pressed: the lead step waits for one that is not among them. A Start before
    // the tab has Paseo's list (just after the app opens) notes none, so an old lead could pass the step then.
    const known = [
      ...agents.get().map((one) => one.id),
      ...[...far.get()].map((one) => one.agent.id),
    ];
    making.set({
      project,
      slug,
      step: "new",
      since: clock.currentTimeMillis(),
      took: [],
      failed: false,
      said: null,
      slow: false,
      doer: doer !== undefined,
    });

    // mission new made the mission: a throw after that says it is there, and where to find it
    let made = false;
    try {
      const sent = draft.get();
      const told = await runNew.run({ input: asking });
      if (told.kind !== "ran" || told.code !== 0) {
        stepTo.run({ input: { project, slug, step: "new", failed: true, said: told } });
        return { ...told, project, slug };
      }

      made = true;
      // made: what was typed for it goes, so the next New mission is blank
      // only the draft it was made of: one edited while mission new ran is kept (each edit is a new draft)
      draft.update((now) => (now === sent ? { from: "", slug: "", goal: null } : now));
      await waitReady.run({
        input: { project, slug, known, host: asking.host, goal: asking.goal, doer },
      });
      // from a scratch chat: its lead gets that chat, and the next New mission is for none
      if (from) {
        await handOver.run({ input: { project, slug, from, host: asking.host } });
        newFrom.set("");
      }
      return { ...told, project, slug };
    } catch (error) {
      const what = error instanceof Error ? error.message : String(error);
      const step = making.get()?.step ?? "new";
      const why = failWords.run({ input: { project, slug, step, made, what } });

      const said = { kind: "failed", why } as const;
      stepTo.run({ input: { project, slug, step, failed: true, said } });
      return { ...said, project, slug };
    }
  },
});

/** Opens the mission being made before the board has it (a slow step): the dialog shuts and lets it go. */
export const openAnyway = operation({
  label: "board.openAnyway",
  input: mission,
  depends: { making: making.controller, open: newOpen.controller, newFor: newFor.controller, go },
  run: ({ making, open, newFor, go }, { input }) => {
    making.set(null);
    open.set(false);
    newFor.set("");
    go(`/m/${input.project}/${input.slug}`);
    return input;
  },
});

/** Puts away the mission being made, as it is: a failure the human has read. The create, if it goes on, is let go. */
export const letGo = operation({
  label: "board.letGo",
  input: mission,
  depends: { making: making.controller },
  run: ({ making }, { input }) => {
    const now = making.get();
    if (now && now.project === input.project && now.slug === input.slug) making.set(null);
    return input;
  },
});
