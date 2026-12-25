import { operation } from "@tinkered/core";

import { boardApi, type FirstView } from "@/board/contract";

type Moved = { move: string; request: string; revision: number };

/** The board's two calls on Mission's own first doer: what a read gives for a mission, and what a move came to. */
export const firstSide = (
  read: (slug: string) => FirstView,
  move: (asked: Moved) => string = () => "not here",
) => ({
  "first.read": operation({
    label: "test.first.read",
    input: boardApi["first.read"].input,
    run: (_, { input }) => read(input.slug),
  }),
  "first.move": operation({
    label: "test.first.move",
    input: boardApi["first.move"].input,
    run: (_, { input: { move: made, request, revision } }) => ({
      why: move({ move: made, request, revision }),
    }),
  }),
});

type FirstSide = ReturnType<typeof firstSide>;

/** For a test that has none of Mission's own: nothing to show, no move. */
export const noFirst = firstSide(() => ({ kind: "none" }));

export const firstOr = (given: FirstSide | undefined): FirstSide => given ?? noFirst;
