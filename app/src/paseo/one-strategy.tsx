import { data, operation } from "@tinkered/core";
import { useData, useRun } from "@tinkered/react";
import { ChevronDown, ArrowRightLeft, RotateCcw, Route, SlidersHorizontal } from "lucide-react";
import { useId } from "react";

import type { StrategyBook, StrategyChange } from "./account-contract";
import { bridge } from "./bridge";
import { RowText } from "./one-row";
import { readTurns } from "./read-turns";

const card = "mt-3 overflow-hidden rounded-xl border bg-card";

const questions = [
  {
    key: "fallback",
    icon: Route,
    title: "Where does the work go when its account runs out?",
    choices: [
      ["configured", "The account with the most room, from my list", "Most room"],
      ["same-family-first", "Same kind of account first, then my list", "Same kind first"],
      ["same-family-only", "Same kind only, else wait", "Same kind only"],
      ["ask", "Ask me", "Ask me"],
    ],
  },
  {
    key: "running",
    icon: ArrowRightLeft,
    title: "What happens to the work that runs at that moment?",
    choices: [
      ["after-turn", "Finish this turn, then move", "finish this turn"],
      ["interrupt", "Stop and move at once", "move at once"],
    ],
  },
  {
    key: "recover",
    icon: RotateCcw,
    title: "What happens when the old account has tokens again?",
    choices: [
      ["stay", "Stay until the work is done", "stay"],
      ["return-after-turn", "Go back after this turn", "go back"],
    ],
  },
] as const;

type Choices = StrategyBook["current"];

type Key = StrategyChange["key"];

// Only the static Accounts sample owns this selection. No config or account calls.
export const strategy = operation({
  label: "accounts.preview.strategy",
  run: (_, { input }: { input: Choices }) => input,
});

export function Strategy({
  value = { fallback: "same-family-first", running: "interrupt", recover: "stay" },
  change,
  row,
}: {
  value?: Choices;
  change: (next: Choices) => void;
  row: string;
}) {
  return (
    <div className={card}>
      <Questions
        row={row}
        value={value}
        choose={(key, option) => change({ ...value, [key]: option })}
      />
    </div>
  );
}

const answers = data<StrategyBook | null | undefined>({
  label: "accounts.strategy.answers",
  initial: undefined,
});

/** The row and Read again share one answer. A lost read clears it and a late read cannot bring it back. */
export const readStrategy = operation({
  label: "accounts.strategy.read",
  depends: { read: bridge.api["strategy.read"], shown: answers.controller, turns: readTurns },
  run: async ({ read, shown, turns }, { input }: { input: { opening?: boolean } }) => {
    const turn = turns.start("strategy");
    if (input.opening) shown.set(undefined);
    const next = await read.run({ input: {} }).catch(() => null);
    if (turn.newest()) shown.set(next);
    turn.end();
  },
});

export function TokenStrategy() {
  const book = useData(answers);
  const read = useRun(readStrategy);
  const save = useRun(bridge.api["strategy.set"], { onSettled: () => read.run({ input: {} }) });
  const choose = (key: StrategyChange["key"], value: string) =>
    save.run({ input: { key, value, was: book?.current[key] ?? null } });
  const busy = () => save.isPending || read.isPending || read.isError;
  const error = save.isError
    ? "Couldn’t save this choice."
    : save.data?.kind === "refused"
      ? save.data.why
      : "";

  return (
    // Reserve the closed row while reading so Back can restore the project below it.
    <div className={card}>
      <div
        className="min-h-14"
        ref={(node) => {
          if (node && read.isIdle) read.run({ input: { opening: true } });
        }}
      >
        {book ? (
          <Questions
            row="flex min-h-14 cursor-pointer items-center gap-3 px-4 py-2 hover:bg-muted/60"
            value={book.current}
            offered={book.offered}
            busy={busy()}
            choose={choose}
          />
        ) : null}
        {read.isError || book === null ? (
          <p role="alert" className="px-4 py-2 text-sm">
            Couldn’t read what happens when tokens run out. Try Read again.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="px-4 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Questions({
  value,
  choose,
  row,
  offered,
  busy,
}: {
  value: Choices;
  choose: (key: Key, value: string) => void;
  row: string;
  offered?: StrategyBook["offered"];
  busy?: boolean;
}) {
  const id = useId();
  const words = questions.map(({ key, choices }) => {
    const selected = value[key] ?? choices[0][0];
    if (value[key] !== undefined && offered && !offered[key].includes(selected)) return selected;
    return choices.find(([option]) => option === selected)?.[2] ?? selected;
  });
  const defaults = questions.every(({ key }) => value[key] === undefined);
  return (
    <details
      data-strategy
      className="group/strategy divide-y text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
      }}
    >
      <summary className={row + " list-none [&::-webkit-details-marker]:hidden"}>
        <SlidersHorizontal className="size-5 shrink-0 text-muted-foreground" aria-hidden />
        <RowText
          name="When tokens run out"
          detail={(defaults ? "Default · " : "") + words.join(" · ")}
        />
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-open/strategy:rotate-180"
        />
      </summary>
      {questions.map(({ key, title, icon: Icon, choices }) => {
        const selected = value[key] ?? choices[0][0];
        const canPick = (option: string) => !offered || offered[key].includes(option);
        const options: (readonly [string, string])[] = choices
          .filter(([option]) => canPick(option))
          .map(([option, label]) => [option, label]);
        if (!canPick(selected)) options.unshift([selected, value[key] ?? choices[0][1]]);

        return (
          <fieldset key={key} className="min-w-0" disabled={busy}>
            <legend className="float-left flex min-h-12 w-full items-center gap-3 px-4 py-2 font-medium">
              <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
              {title}
            </legend>
            {options.map(([option, label]) => (
              <label key={option} className={row + " clear-left pl-12"}>
                <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
                {value[key] === undefined && option === selected ? (
                  <span className="text-xs text-muted-foreground">Default</span>
                ) : null}
                <input
                  type="radio"
                  className="size-4 shrink-0 accent-foreground"
                  name={id + key}
                  value={option}
                  checked={selected === option}
                  disabled={!canPick(option)}
                  onChange={() => choose(key, option)}
                />
              </label>
            ))}
          </fieldset>
        );
      })}
    </details>
  );
}
