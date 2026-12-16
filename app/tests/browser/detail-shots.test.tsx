import { Repeat } from "lucide-react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser } from "vite-plus/test/browser/context";

import { LongRun } from "@/components/long-run";
import { setChat } from "@/shell/state";

import { openDetail } from "./detail-screen";

// Shots of the brief for the human (ux-detail): the brief at desktop and phone width, light and dark, its head close up,
// and the long run's icon beside the one it replaced. Run only with VITE_SHOT set (its value names the shots), into
// .shots/ux-detail/ (gitignored).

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

test.skipIf(!tag)(
  "shots: the brief of a long run with its lead, beside its chat on a computer",
  async () => {
    await shoot(1440, "long", "The lead works");
  },
);

test.skipIf(!tag)(
  "shots: the brief of a long run on the main checkout, no lead, on a phone",
  async () => {
    await shoot(393, "solo", "No lead");
  },
);

type Icon = (props: { className: string }) => ReactNode;

/** The long run's icon beside the one it replaced. */
const candidates: [string, Icon][] = [
  ["was: Repeat", Repeat],
  ["now: LongRun", LongRun],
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

test.skipIf(!tag)("shots: the long run's icon, and the one it replaced", async () => {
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
