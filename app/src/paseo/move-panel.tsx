import { data, operation } from "@tinkered/core";
import { useData, useRun } from "@tinkered/react";
import { lazy, Suspense } from "react";

import type { MoveRow } from "./move-contract";

export const moveTitle = "Check a move";

export type MoveStart = { rows: MoveRow[]; project?: string; slug?: string };

const opened = data<MoveStart | null>({ label: "move.opened", initial: null });

export const show = operation({
  label: "move.show",
  depends: { opened: opened.controller },
  run: ({ opened }, { input }: { input: MoveStart | null }) => opened.set(input),
});

const Page = lazy(() => import("./move-page").then((m) => ({ default: m.MovePage })));

export function MovePanel() {
  const start = useData(opened);
  const set = useRun(show);
  return (
    start && (
      <Suspense fallback={null}>
        <Page start={start} close={() => set.run({ input: null })} />
      </Suspense>
    )
  );
}
