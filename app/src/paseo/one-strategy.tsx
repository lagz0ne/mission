import { operation } from "@tinkered/core";
import { ArrowRightLeft, RotateCcw, Route, SlidersHorizontal } from "lucide-react";
import { useId } from "react";

const questions = [
  {
    key: "fallback",
    icon: Route,
    title: "Where should work go?",
    choices: [
      ["configured", "Most room, from my list", "Most room"],
      ["same-family-first", "Same kind first, then my list", "Same kind first"],
      ["same-family-only", "Same kind only, otherwise wait", "Same kind only"],
      ["ask", "Ask me", "Ask me"],
    ],
  },
  {
    key: "running",
    icon: ArrowRightLeft,
    title: "What about the current turn?",
    choices: [
      ["after-turn", "Finish this turn, then move"],
      ["interrupt", "Stop and move at once"],
    ],
  },
  {
    key: "recover",
    icon: RotateCcw,
    title: "Go back when tokens return?",
    choices: [
      ["stay", "Stay until the work is done"],
      ["return-after-turn", "Go back after this turn"],
    ],
  },
] as const;

type Choices = Partial<Record<(typeof questions)[number]["key"], string>>;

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
  const id = useId();
  const options = questions[0].choices;
  const selected = options.find(([key]) => key === value.fallback) ?? options[0];
  return (
    <details
      className="mt-3 divide-y overflow-hidden rounded-xl border bg-card text-sm"
      onToggle={(event) => {
        if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
      }}
    >
      <summary className={row + " list-none [&::-webkit-details-marker]:hidden"}>
        <SlidersHorizontal className="size-5 shrink-0" aria-hidden />
        <span className="flex-1">When tokens run out</span>
        <span className="text-right text-muted-foreground">{selected[2]}</span>
      </summary>
      {questions.map(({ key, title, icon: Icon, choices }) => (
        <fieldset key={key} className="min-w-0">
          <legend className="float-left flex min-h-12 w-full items-center gap-3 px-4 py-2 font-medium">
            <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            {title}
          </legend>
          {choices.map(([option, label]) => (
            <label key={option} className={row + " clear-left pl-12"}>
              <span className="flex-1">{label}</span>
              <input
                type="radio"
                className="size-4 shrink-0 accent-foreground"
                name={id + key}
                value={option}
                checked={(value[key] ?? choices[0][0]) === option}
                onChange={() => change({ ...value, [key]: option })}
              />
            </label>
          ))}
        </fieldset>
      ))}
    </details>
  );
}
