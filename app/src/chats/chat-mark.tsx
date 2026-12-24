import { data, operation, resource } from "@tinkered/core";
import { useData, useResource } from "@tinkered/react";
import { cn } from "cn";
import { z } from "zod/mini";

import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import { homes } from "@/paseo/homes";

import { type ChatState, chatStates } from "./project-chat";

// The Project chat's mark beside a project's name (the human, 12-24: "indicator whether the main chat is running or
// not"; then "I like those to be random actually ... constraint in size so between those random, the space needed is
// the same"). Running, one of three drawings, picked at random as a run starts and kept for that run; idle, a quiet
// ring; not known, a short dash. All in one 20 px place, so nothing beside it moves. Their colours and size are the
// --run-* tokens in style.css: another colour, or size, is one edit there.

/** What a reader hears of a Project chat, in the row link's name (menu-groups.tsx). */
export const chatSaid: Record<ChatState, string> = {
  runs: "Project chat runs",
  idle: "Project chat is idle",
  unknown: "Project chat state not known",
};

/** The running marks: a star with three dots round it, a grid in a ripple, a loop that turns. */
const kinds = ["orbit", "ripple", "loop"] as const;

export type MarkKind = (typeof kinds)[number];

/** Each project's mark for its run now, in this tab: a reload may pick again. */
export const runMarks = data<Readonly<Record<string, MarkKind>>>({
  label: "chats.runMarks",
  initial: {},
});

/**
 * A Project chat's state as it changes: it starts to run, a mark at random (Tinker's random, which a test fixes); it
 * runs on, or is not known for a moment (a reconnect), the mark stays; it rests, the mark goes, so a new run picks again.
 */
export const markRun = operation({
  label: "chats.markRun",
  input: z.object({ project: z.string(), state: z.enum(["runs", "idle", "unknown"]) }),
  depends: { marks: runMarks.controller },
  run: ({ marks }, { input: { project, state }, random }) => {
    const now = marks.get();
    const has = Object.hasOwn(now, project);
    if (state === "idle" && has) {
      marks.set(Object.fromEntries(Object.entries(now).filter(([one]) => one !== project)));
      return { kind: "ended" as const };
    }
    if (state !== "runs" || has) return { kind: "kept" as const };

    const mark = kinds[Math.floor(random.next() * kinds.length)] ?? "orbit";
    marks.set({ ...now, [project]: mark });
    return { kind: "picked" as const, mark };
  },
});

/**
 * Follows each Project chat the tab holds (its agents and Paseo's reach), and keeps its run's mark (markRun). It reads
 * the tab's own cells only: no call, no poll.
 */
export const runMarker = resource({
  label: "chats.runMarker",
  depends: {
    agents: agents.controller,
    reach: bridge.live.reach,
    routes: homes.controller,
    spaces: bridge.live.workspaces.where({}),
    chatStates,
    marks: runMarks.controller,
    markRun,
  },
  factory: ({ agents, reach, routes, spaces, chatStates, marks, markRun }, { defer }) => {
    const look = () => {
      const chats = agents
        .get()
        .filter((one) => one.labels.mission === "reporter")
        .map((one) => one.labels.project ?? "");
      for (const project of new Set([...chats, ...Object.keys(marks.get())])) {
        if (project !== "") markRun.run({ input: { project, state: chatStates.of(project) } });
      }
    };
    look();

    defer(agents.watch(look));
    defer(reach.watch(look));
    defer(routes.watch(look));
    defer(spaces.watch(look));

    return "following";
  },
});

/** Orbit: a four-point star, a little twinkle, and three dots that go round it on a faint ring. */
function Orbit() {
  return (
    <>
      <circle
        cx="10"
        cy="10"
        r="7"
        fill="none"
        className="stroke-run-1"
        strokeWidth="0.8"
        opacity="0.35"
      />
      <path
        d="M10 5.4 Q10.9 9.1 14.6 10 Q10.9 10.9 10 14.6 Q9.1 10.9 5.4 10 Q9.1 9.1 10 5.4Z"
        className="run-move run-twinkle fill-run-star"
      />
      <g className="run-move run-turn">
        <circle cx="10" cy="3" r="1.5" className="fill-run-1" />
        <circle cx="16.06" cy="13.5" r="1.5" className="fill-run-2" />
        <circle cx="3.94" cy="13.5" r="1.5" className="fill-run-3" />
      </g>
    </>
  );
}

/** Ripple: a grid of small squares, a wave of light going over it corner to corner. */
function Ripple() {
  const tones = ["fill-run-1", "fill-run-2", "fill-run-3"];
  return (
    <>
      {[0, 1, 2, 3].flatMap((row) =>
        [0, 1, 2, 3].map((column) => (
          <rect
            key={`${row}-${column}`}
            x={2.5 + column * 4}
            y={2.5 + row * 4}
            width="3"
            height="3"
            rx="0.8"
            className={cn("run-move run-ripple", tones[(row + column) % 3])}
            // one after another, corner to corner, in the one 2.4 s turn
            style={{ animationDelay: `${(row + column) * 0.34 - 2.4}s` }}
          />
        )),
      )}
    </>
  );
}

/** Loop: an infinity that turns over and back, its two halves in two tones, on its faint shadow. */
function Loop() {
  const left = "M10 10 C7.6 6.6 3 6.6 3 10 C3 13.4 7.6 13.4 10 10";
  const right = "M10 10 C12.4 6.6 17 6.6 17 10 C17 13.4 12.4 13.4 10 10";
  return (
    <>
      <path
        d={left + right.slice(7)}
        fill="none"
        className="stroke-run-1"
        strokeWidth="1.8"
        opacity="0.25"
      />
      <g className="run-move run-flip" fill="none" strokeWidth="2.2" strokeLinecap="round">
        <path d={left} className="stroke-run-3" />
        <path d={right} className="stroke-run-1" />
      </g>
      <circle cx="10" cy="10" r="1.2" className="run-move run-twinkle fill-run-2" />
    </>
  );
}

/** The drawings, by kind. */
const drawings = { orbit: Orbit, ripple: Ripple, loop: Loop };

/**
 * The mark in its place: one 20 px box in every state, its drawing (--run-mark, 18 px) in the middle. Running and not
 * picked yet (the frame before markRun), the box stands empty. The row's link says the state in words.
 */
export function ChatMark({ project, state }: { project: string; state: ChatState }) {
  useResource(runMarker);
  const mark = useData(runMarks, (all) => (Object.hasOwn(all, project) ? all[project] : undefined));
  const Drawing = mark ? drawings[mark] : undefined;

  // the dash and the ring by key: one node for both would count as a layout shift as it grows from one to the other
  return (
    <span
      aria-hidden="true"
      data-chat-dot={state}
      data-run-mark={state === "runs" ? mark : undefined}
      title={chatSaid[state]}
      className="grid size-5 shrink-0 place-items-center"
    >
      {state === "runs" ? (
        Drawing ? (
          <svg viewBox="0 0 20 20" className="size-(--run-mark)">
            <Drawing />
          </svg>
        ) : null
      ) : state === "unknown" ? (
        <span key="dash" className="h-px w-2 bg-current opacity-50" />
      ) : (
        <span key="ring" className="size-2 rounded-full border-[1.5px] border-current opacity-70" />
      )}
    </span>
  );
}
