import { act } from "react";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import "@/style.css";

import { daemon, fence, open, reply } from "./genui-mount";
import { genuis, type Genui } from "./genui/bundles";

// The parts of a ui block that need more of react-native than a box and a text, on a phone and on a desktop: a table
// that scrolls, a select, a dialog (the kit's Modal), and a picture and a diagram that open over the whole window
// (react-native's Modal, portaled out of the chat).

const picture = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 1600;
  canvas.height = 900;
  const draw = canvas.getContext("2d");
  if (!draw) throw new Error("No canvas");

  draw.fillStyle = "steelblue";
  draw.fillRect(0, 0, 1600, 900);
  return canvas.toDataURL();
};

const drawn = async (genui: Genui, width: number, body: string) => {
  await page.viewport(width, 844);
  const image = { ok: true, dataUrl: picture(), width: 1600, height: 900 };
  const chat = await open(genui, { ...daemon, invoke: async () => image });
  chat.write(reply("complete", [`${fence}ui`, body, fence].join("\n")));
  await expect
    .poll(() => chat.host.querySelector("[data-genui]"), { timeout: 15_000 })
    .toBeTruthy();

  const shot = async (name: string) => {
    if (!import.meta.env.VITE_SHOT) return;
    const path = `../../.shots/genui-${genui.version}-${name}-${width}.png`;
    await page.screenshot({ path });
  };
  return { ...chat, shot };
};

const labeled = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);

const press = async (find: () => HTMLElement | null | undefined) => {
  await expect.poll(find).toBeTruthy();
  await act(async () => find()?.click());
};

const says = (words: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="button"], button, [tabindex]')].find(
    (one) => one.textContent?.trim() === words,
  );

for (const width of [390, 1280]) {
  test.each(genuis)(
    "$version: a table with many columns scrolls in its card, and the page does not, at " + width,
    async (genui) => {
      const columns = Array.from({ length: 24 }, (_, at) => `Column ${at + 1}`);
      const row = columns.map((_, at) => `value ${at + 1}`);
      const table = `Table(${JSON.stringify(columns)}, [${JSON.stringify(row)}])`;
      const chat = await drawn(genui, width, `Card("Wide", [${table}])`);
      try {
        const scroller = () =>
          [...chat.host.querySelectorAll<HTMLElement>("*")].find(
            (one) =>
              one.scrollWidth > one.clientWidth + 1 &&
              /auto|scroll/.test(getComputedStyle(one).overflowX),
          );
        await expect
          .poll(() => scroller()?.textContent ?? "", { timeout: 15_000 })
          .toContain("value 24");
        expect(document.documentElement.scrollWidth).toBe(width);
        await chat.shot("table");

        const last = () =>
          [...chat.host.querySelectorAll("*")].findLast((one) => one.textContent === "value 24");
        expect(last()?.getBoundingClientRect().right).toBeGreaterThan(width);
        // the table mounts its scroller again once it knows its width: scroll the one it has now
        const end = () => {
          const one = scroller();
          if (one) one.scrollLeft = 9999;
          return last()?.getBoundingClientRect().right;
        };
        await expect.poll(end).toBeLessThanOrEqual(width);
        await chat.shot("table-end");
      } finally {
        await chat.close();
      }
    },
  );

  test.each(genuis)("$version: a select changes its value at " + width, async (genui) => {
    const body =
      '$x = "Ada"\nCard("Pick", [Select($x, ["Ada", "Bob"], label: "Who"), Text("Got " + $x)])';
    const chat = await drawn(genui, width, body);
    try {
      await expect.poll(() => chat.host.textContent).toContain("Got Ada");
      await chat.shot("select");

      const native = chat.host.querySelector("select");
      if (native) await userEvent.selectOptions(native, "Bob");
      else await press(() => says("Bob"));
      await expect.poll(() => chat.host.textContent).toContain("Got Bob");
    } finally {
      await chat.close();
    }
  });

  test.each(genuis)("$version: a card's dialog opens and closes at " + width, async (genui) => {
    const facts = "{Price: 10, Size: 7, Weight: 3, Color: 4, Stock: 9}";
    const chat = await drawn(
      genui,
      width,
      `Card("Shop", [Entity("Lamp", "product", facts: ${facts})])`,
    );
    try {
      expect(document.querySelector("[role=dialog]")).toBeNull();
      await press(() => says("View all 5 facts"));

      const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
      await expect.poll(() => dialog()?.textContent).toContain("Stock");
      const box = dialog()?.getBoundingClientRect();
      expect(box?.left).toBeGreaterThanOrEqual(0);
      expect(box?.right).toBeLessThanOrEqual(width);
      await chat.shot("dialog");

      await userEvent.keyboard("{Escape}");
      await expect.poll(dialog).toBeNull();
    } finally {
      await chat.close();
    }
  });

  test.each(genuis)(
    "$version: a picture opens large, zooms and closes at " + width,
    async (genui) => {
      const chat = await drawn(genui, width, 'Card("Shot", [Image("shot.png", "The shot")])');
      try {
        await press(() => labeled("View The shot full size"));

        const wide = () =>
          document.querySelector('[role=dialog] [aria-label="The shot"]')?.getBoundingClientRect()
            .width;
        await expect.poll(wide).toBeGreaterThan(width * 0.8);
        expect(wide()).toBeLessThanOrEqual(width);
        await chat.shot("image");

        // a wheel zooms it: the plugin listens on the stage's own element, through the ref Mission's View hands on
        const fit = wide() ?? 0;
        document.querySelector('[role=dialog] [aria-label="The shot"]')?.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -400,
            bubbles: true,
            cancelable: true,
            clientX: 100,
            clientY: 400,
          }),
        );
        await expect.poll(wide).toBeGreaterThan(fit);

        await userEvent.keyboard("{Escape}");
        await expect.poll(() => document.querySelector("[role=dialog]")).toBeNull();
      } finally {
        await chat.close();
      }
    },
  );

  test.each(genuis)(
    "$version: a diagram's button to open it large shows its icon at " + width,
    async (genui) => {
      const chat = await drawn(
        genui,
        width,
        'Card("Flow", [Diagram("flowchart LR\\n A[Start] --> B[End]")])',
      );
      try {
        const expand = () => chat.host.querySelector<SVGElement>(".lucide-maximize-2");
        await expect.poll(expand).toBeTruthy();
        await chat.shot("diagram");

        await press(() => expand()?.closest<HTMLElement>('[role="button"]'));
        const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
        await expect.poll(() => dialog()?.textContent).toContain("Start");
        await chat.shot("diagram-large");
        await userEvent.keyboard("{Escape}");
        await expect.poll(dialog).toBeNull();
      } finally {
        await chat.close();
      }
    },
  );
}
