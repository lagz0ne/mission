import { data, operation } from "@tinkered/core";
import { z } from "zod/mini";

import { agents } from "@/paseo/chat";
import { go } from "@/paseo/state";

import { ran, type Ran } from "./contract";
import { board } from "./index";

// A new mission from the app: `mission new <project>/<slug> "<goal>"` on the server. Made, its dialog shuts and the
// app opens the new mission's chat (bug b-create, the human 12-14: the dialog stayed open, and nothing led to it).
// Not at once (bug b-create-menu, the human 12-14: "wait till the state is ready, can show the loading state, and
// exposing the underneath logic to make the progress, so user knows what to expect"): the dialog shows the steps the
// app can see, and opens the mission when the last one is done. `mission new` ran (what it said, when it failed); its
// lead is in Paseo (an agent labelled role lead, with its project and mission, as `mission new` labels it); its ledger
// is on the board (board.missions has it; the menu is made from it). A board slow to show it says so, and the human
// can open it anyway. A shut dialog does not stop it.

/** The steps of a new mission, in order. */
export const makeSteps = ["new", "lead", "board"] as const;

export type MakeStep = (typeof makeSteps)[number];

/** How long a step may wait before the dialog says so, and offers to open the mission anyway. */
export const slowMs = 90_000;

/**
 * How long the app waits for `mission new` to answer: the server stops the command after 120 s (cmds/server.ts), and
 * a margin for the wire. Longer, the step fails, so Start comes back.
 */
export const newMs = 150_000;

/**
 * The new mission being made: its step ("ready" when all are done), when that step began and how long each done one
 * took (ms, the scope's clock), whether `mission new` failed and what it said then (kept until the next Start or a
 * put away, so a failure while the dialog was shut is there when it opens), whether the step waits longer than slowMs.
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
};

/** The new mission being made, or the last one; null for none. */
export const making = data<Making | null>({ label: "board.making", initial: null });

/** The New mission dialog: open or shut. */
export const newOpen = data({ label: "board.newOpen", initial: false });

/**
 * Opens or shuts the New mission dialog, as the dialog asks; it opens blank, unless a new mission is on its way or
 * failed (put away, it goes).
 */
export const setNewOpen = operation({
  label: "board.setNewOpen",
  input: z.boolean(),
  depends: { open: newOpen.controller, making: making.controller },
  run: ({ open, making }, { input }) => {
    open.set(input);
    if (input && making.get()?.step === "ready") making.set(null);
    return input;
  },
});

const mission = z.object({ project: z.string(), slug: z.string() });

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
const waitStep = operation({
  label: "board.makeWait",
  input: z.object({
    project: z.string(),
    slug: z.string(),
    step: z.enum(["lead", "board"]),
    known: z.array(z.string()),
  }),
  depends: {
    agents: agents.controller,
    rows: board.live.missions.where({}),
    making: making.controller,
  },
  run: ({ agents, rows, making }, { input, clock }) => {
    const { project, slug } = input;
    const seen = () =>
      input.step === "lead"
        ? agents
            .get()
            .some(
              (one) =>
                one.labels.role === "lead" &&
                one.labels.project === project &&
                one.labels.mission === slug &&
                !input.known.includes(one.id),
            )
        : rows.get().some((one) => one.project === project && one.slug === slug && !one.retired);
    const mine = () => {
      const now = making.get();
      return now !== null && now.project === project && now.slug === slug;
    };
    const late = new AbortController();
    return new Promise<{ kind: "seen" } | { kind: "let go" }>((done) => {
      const stops: (() => void)[] = [];
      const look = () => {
        const out = !mine()
          ? ({ kind: "let go" } as const)
          : seen()
            ? ({ kind: "seen" } as const)
            : null;
        if (!out || late.signal.aborted) return;
        late.abort();
        stops.forEach((stop) => stop());
        done(out);
      };
      // one at a time: a watch that calls its listener at once may end the wait there, and then nothing more is watched
      for (const source of [agents, rows, making]) {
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
          if (now && mine()) making.set({ ...now, slow: true });
        },
        () => undefined,
      );
      look();
    });
  },
});

/**
 * Runs `mission new`, and says what it said with the mission it made. Then it waits for its lead in Paseo and its
 * ledger on the board; ready, the dialog shuts and its chat opens, if the dialog is still open.
 */
export const newMission = operation({
  label: "board.newMission",
  input: z.object({ project: z.string(), slug: z.string(), goal: z.string() }),
  depends: {
    life: board.api["mission.run"],
    open: newOpen.controller,
    making: making.controller,
    agents: agents.controller,
    stepTo,
    waitStep,
    go,
  },
  run: async ({ life, open, making, agents, stepTo, waitStep, go }, { input, clock }) => {
    const { project, slug } = input;
    // the agents Paseo lists as Start is pressed: the lead step waits for one that is not among them
    const known = agents.get().map((one) => one.id);
    making.set({
      project,
      slug,
      step: "new",
      since: clock.currentTimeMillis(),
      took: [],
      failed: false,
      said: null,
      slow: false,
    });
    // a call that breaks, or no answer in newMs, fails the step too, so Start comes back
    const late = new AbortController();
    const told: Ran = await Promise.race([
      life.run({ input: { ...input, command: "new" } }).catch((error: unknown) => ({
        kind: "failed" as const,
        why: `mission new did not run: ${error instanceof Error ? error.message : String(error)}`,
      })),
      clock.sleep(newMs, late.signal).then(
        () => ({
          kind: "failed" as const,
          why: `The server gave no answer after ${newMs / 1000} s. mission new may have run all the same: look for the mission in the menu before you start it again.`,
        }),
        () => ({ kind: "failed" as const, why: "" }),
      ),
    ]);
    late.abort();
    const answer = { ...told, project, slug };
    if (told.kind !== "ran" || told.code !== 0) {
      stepTo.run({ input: { project, slug, step: "new", failed: true, said: told } });
      return answer;
    }

    for (const step of ["lead", "board"] as const) {
      stepTo.run({ input: { project, slug, step, failed: false } });
      const out = await waitStep.run({ input: { project, slug, step, known } });
      switch (out.kind) {
        case "let go":
          return answer;
        case "seen":
          break;
      }
    }
    stepTo.run({ input: { project, slug, step: "ready", failed: false } });
    if (open.get()) {
      open.set(false);
      go(`/m/${project}/${slug}`);
    }
    return answer;
  },
});

/** Opens the mission being made before the board has it (a slow step): the dialog shuts and lets it go. */
export const openAnyway = operation({
  label: "board.openAnyway",
  input: mission,
  depends: { making: making.controller, open: newOpen.controller, go },
  run: ({ making, open, go }, { input }) => {
    making.set(null);
    open.set(false);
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
