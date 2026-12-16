import { Repeat } from "lucide-react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { LongRun } from "@/components/long-run";
import { setChat } from "@/shell/state";

import { openDetail } from "./detail-screen";

// Shots of the brief for the human (ux-detail): the brief at desktop and phone width, light and dark, its head close up,
// and the long run's icon candidates. Saved only with VITE_SHOT set (its value names them), into .shots/ux-detail/
// (gitignored); without it, the tests only draw.

const tag = import.meta.env.VITE_SHOT ?? "";

const shot = async (name: string, element: Element | null) => {
  if (!tag || !(element instanceof HTMLElement)) return;
  await browser.screenshot({ path: `../../.shots/ux-detail/${tag}-${name}.png`, element });
};

/** Each shot of an element, light then dark. */
const both = async (name: string, element: Element | null) => {
  await shot(name, element);
  document.documentElement.classList.add("dark");
  await shot(`${name}-dark`, element);
  document.documentElement.classList.remove("dark");
};

const shoot = async (width: number, slug: string, word: string) => {
  await browser.viewport(width, 1100);
  const screen = await openDetail(`/m/mission/${slug}`);
  await act(() => screen.tab.run(setChat, { input: false }));
  const at = (sel: string) => screen.element.querySelector(sel);

  await expect
    .poll(() => at("[data-brief-foot]")?.textContent, { timeout: 10_000 })
    .toContain(word);
  await expect.poll(() => at("[aria-label='Where it works']")).not.toBeNull();
  await both(`${slug}-${width}`, at("[data-brief-pane]"));
  await both(`${slug}-${width}-head`, at("[data-head]"));

  await screen.close();
  await browser.viewport(414, 896);
};

test("shots: the brief of a long run with its lead, beside its chat on a computer", async () => {
  await shoot(1440, "long", "The lead works");
});

test("shots: the brief of a long run on the main checkout, no lead, on a phone", async () => {
  await shoot(393, "solo", "No lead");
});

const svg = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

type Icon = (props: { className: string }) => ReactNode;

/** The candidates shown to the human: the one picked (A, src/components/long-run.tsx), and two more drawn here. */
const candidates: [string, Icon][] = [
  ["was: Repeat", Repeat],
  ["A orbit (picked)", LongRun],
  [
    "B spiral",
    (props) => (
      <svg {...svg} {...props}>
        <path d="M9.5 13.25a2.5 2.5 0 0 1 5 0a5 5 0 0 1-10 0a7.5 7.5 0 0 1 15 0" />
      </svg>
    ),
  ],
  [
    "C track",
    (props) => (
      <svg {...svg} {...props}>
        <path d="M12 12c2 2.67 4 4 6 4a4 4 0 0 0 0-8c-2 0-4 1.33-6 4s-4 4-6 4a4 4 0 0 1-3.46-6" />
        <circle cx="7.4" cy="8.2" r="1.5" fill="currentColor" />
      </svg>
    ),
  ],
];

const Row = ({ name, icon: Draw }: { name: string; icon: Icon }) => (
  <div className="flex items-center gap-4 text-xs">
    <span className="w-28 text-muted-foreground">{name}</span>
    <Draw className="size-3 text-muted-foreground/70" />
    <Draw className="size-4" />
    <Draw className="size-6" />
    <Draw className="size-12" />
    <span className="flex items-center gap-1 text-muted-foreground">
      <Draw className="size-3" /> Long run
    </span>
  </div>
);

test("shots: the long run's icon, the one picked and the other candidates", async () => {
  const host = document.createElement("div");
  host.className = "inline-flex flex-col gap-3 bg-background p-4 text-foreground";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(candidates.map(([name, icon]) => <Row key={name} name={name} icon={icon} />)),
  );

  expect(host.querySelectorAll("svg").length).toBe(candidates.length * 5);
  await both("long-run-candidates", host);

  await act(async () => root.unmount());
  host.remove();
});
