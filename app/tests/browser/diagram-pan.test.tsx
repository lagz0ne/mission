import { expect, onTestFinished, test } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import type {} from "vite-plus/test/browser-playwright";

import "@/style.css";
import { fence, open, reply } from "./genui-mount";
import { genuis, type Genui } from "./genui/bundles";

type Point = { x: number; y: number };

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

function leaf(scope: HTMLElement, name: string) {
  const found = [...scope.querySelectorAll<HTMLElement>("*")].find(
    (el) => !el.children.length && el.textContent?.trim() === name,
  );
  if (!found) throw new Error("Missing " + name);
  return found;
}

function middle(el: Element): Point {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

async function move(touch: boolean, start: Point, dx = 0, dy = 0) {
  const device = cdp();
  const steps = Math.hypot(dx, dy) ? 4 : 0;

  if (touch) {
    await device.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  } else {
    await device.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...start,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
  }

  let at = start;
  for (let i = 1; i <= steps; i++) {
    at = { x: start.x + (dx * i) / steps, y: start.y + (dy * i) / steps };
    if (touch) {
      await device.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at] });
    } else {
      await device.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        ...at,
        button: "left",
        buttons: 1,
      });
    }
  }

  if (touch) await device.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  else {
    await device.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      ...at,
      button: "left",
      clickCount: 1,
    });
  }
  await frame();
}

const flow =
  "flowchart LR\nA[Plan] --> B[Draft] --> C[Build] --> D[Review] --> E[Test] --> F[Merge] --> G[Ship] --> H[Done]";

async function draw(genui: Genui, width: number, large: boolean, source = flow) {
  await page.viewport(width, 844);
  const touch = width === 390;
  if (touch) {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    onTestFinished(async () => {
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    });
  }

  const chat = await open(genui);
  onTestFinished(chat.close);
  chat.host.style.cssText = "max-width:760px;margin:auto;padding:16px;height:800px;overflow-y:auto";
  const body = `Card("Release", [Diagram(${JSON.stringify(source)}, details: { A: "Choose the work", D: "Read the changes" })])`;
  chat.write(reply("complete", [fence + "ui", body, fence].join("\n")));
  const expand = () => chat.host.querySelector(".lucide-maximize-2");
  await expect.poll(expand, { timeout: 15000 }).toBeTruthy();
  await frame();

  if (large) {
    const button = expand()?.closest<HTMLElement>("[role=button],button");
    if (!button) throw new Error("Missing expand");
    await userEvent.click(button);
    await expect.poll(() => document.querySelector("[role=dialog]")?.textContent).toContain("Plan");
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    );
  }

  const scope = large ? document.querySelector<HTMLElement>("[role=dialog]") : chat.host;
  if (!scope) throw new Error("Missing diagram");
  const tap = async (name: string) => {
    await move(touch, middle(leaf(scope, name)));
    await frame();
  };
  await document.fonts.ready;
  await frame();
  return { scope, touch, tap, chat };
}

const branched =
  "flowchart LR\n A[Plan] --> B[Draft]\n C[Build] --> D[Review]\n E[Test] --> F[Merge]\n G[Ship] --> H[Done]";

const wide =
  "flowchart LR\n A[Plan] --> B[Draft] --> C[Build]\n D[Review] --> E[Test] --> F[Merge]\n G[Ship] --> H[Done]";

function surface(scope: HTMLElement) {
  const stage = scope.querySelector<HTMLElement>("[data-diagram]");
  const canvas = stage?.firstElementChild;
  if (!stage || !canvas) throw new Error("Missing drawing");
  return { stage, canvas };
}

async function corners(stage: HTMLElement, canvas: Element, touch: boolean) {
  const mid = middle(stage);
  const box = stage.getBoundingClientRect();
  const distance = Math.min(box.height, box.width) * 0.4;
  expect(canvas.getBoundingClientRect().height).toBeGreaterThan(box.height);
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      await move(
        touch,
        { x: mid.x - distance * sign, y: mid.y - distance * sign * 0.7 },
        sign * distance * 2,
        sign * distance * 1.4,
      );
    }

    const rect = canvas.getBoundingClientRect();
    const row = sign === 1 ? "top" : "bottom";
    const col = sign === 1 ? "left" : "right";
    expect(rect[row]).toBeCloseTo(box[row], 0);
    expect(rect[col]).toBeCloseTo(box[col], 0);
  }
}

const pageScale = () => (window.top ?? window).visualViewport?.scale;

for (const width of [390, 1400]) {
  for (const large of [false, true]) {
    test.each(genuis)(
      `$version: ${large ? "full" : "inline"} keeps the middle and pans at ${width}`,
      async (genui) => {
        const { scope, touch, tap } = await draw(genui, width, large);
        const node = (name: string) => middle(leaf(scope, name));
        const center = () => (node("Plan").x + node("Done").x) / 2;
        const size = () => node("Done").x - node("Plan").x;
        const before = size();
        for (let i = 0; i < 6; i++) await tap("+");
        const y = node("Plan").y,
          x = width / 2;

        const prior = center();
        await move(touch, { x, y }, -120);
        expect(size() / before).toBeCloseTo(2.5, 1);
        expect(Math.abs(prior - x)).toBeLessThan(8);
        expect(prior - center()).toBeGreaterThan(60);

        const { stage, canvas } = surface(scope);
        const anchor = () => (x - node("Plan").x) / size();
        const offset = anchor();

        await tap("−");
        expect(scope.textContent).toContain("225%");
        expect(anchor()).toBeCloseTo(offset, 2);
        await tap("+");
        expect(anchor()).toBeCloseTo(offset, 2);

        const half = stage.clientWidth / 2 - 12;
        for (const direction of [-1, 1]) {
          for (let i = 0; i < 3; i++) {
            await move(touch, { x: x - direction * half, y }, direction * half * 2);
          }
          const edge = direction === 1 ? "left" : "right";
          expect(canvas.getBoundingClientRect()[edge]).toBeCloseTo(
            stage.getBoundingClientRect()[edge],
            0,
          );
        }

        expect(scope.textContent).not.toContain("Choose the work");

        await tap("Plan");
        await expect.poll(() => scope.textContent).toContain("Choose the work");
        await tap("250%");
        expect(size() / before).toBeCloseTo(1, 1);
        expect(Math.abs(center() - x)).toBeLessThan(8);
        expect(pageScale()).toBe(1);
      },
    );
    test.each(genuis)(
      `$version: ${large ? "full" : "inline"} reaches opposite corners at ${width}`,
      async (genui) => {
        const { scope, touch, tap } = await draw(
          genui,
          width,
          large,
          width === 390 ? branched : wide,
        );

        const { stage, canvas } = surface(scope);
        for (let i = 0; i < 6; i++) await tap("+");
        const mid = middle(stage);
        expect(middle(canvas).y).toBeCloseTo(mid.y, 0);

        await corners(stage, canvas, touch);

        if (import.meta.env.VITE_SHOT) {
          await page.screenshot({
            path: `../../.shots/diagram-${genui.version}-${large ? "full" : "inline"}-${width}.png`,
          });
        }
        if (touch && !large) {
          const space = document.createElement("div");
          space.style.height = "1500px";
          scope.append(space);
          await move(true, mid, 0, -100);
          await expect.poll(() => scope.scrollTop).toBeGreaterThan(20);
        }
        expect(pageScale()).toBe(1);
      },
    );
  }
}

test.each(genuis)("$version: Ctrl-wheel holds the point under the pointer", async (genui) => {
  const { scope, tap } = await draw(genui, 1400, false);
  await tap("+");
  const pivot = middle(leaf(scope, "Review"));
  const { canvas } = surface(scope);
  const before = canvas.getBoundingClientRect().width;

  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseWheel",
    ...pivot,
    modifiers: 2,
    deltaX: 0,
    deltaY: -25,
  });
  await expect.poll(() => canvas.getBoundingClientRect().width).toBeGreaterThan(before);
  expect(middle(leaf(scope, "Review")).x).toBeCloseTo(pivot.x, 0);
});

const touchPoints = (
  type: "touchStart" | "touchMove" | "touchEnd",
  points: (Point & { id: number })[],
) => cdp().send("Input.dispatchTouchEvent", { type, touchPoints: points });

// A pinch starts 20px left and 12px below centre. Triple the gap and
// finish at (+8, +24), so the drawing's centre ends at (+68, -12).
for (const large of [false, true]) {
  const mode = large ? "full" : "inline";
  test.each(genuis)(`$version: pinch and continue with one finger ${mode}`, async (genui) => {
    const { scope } = await draw(genui, 390, large, branched);
    const { stage, canvas } = surface(scope);
    const mid = middle(stage);
    const before = canvas.getBoundingClientRect();
    const fingers = (i: number) =>
      [
        { id: 1, x: mid.x - 50 - 4 * i, y: mid.y + 12 + 1.5 * i },
        { id: 2, x: mid.x + 10 + 11 * i, y: mid.y + 12 + 1.5 * i },
      ] as const;

    await touchPoints("touchStart", [...fingers(0)]);
    for (let i = 1; i <= 8; i++) {
      await touchPoints("touchMove", [...fingers(i)]);
      expect(pageScale()).toBe(1);
    }
    await frame();
    expect(canvas.getBoundingClientRect().width / before.width).toBeCloseTo(3, 1);
    expect(middle(canvas).x - mid.x).toBeCloseTo(68, 0);
    expect(middle(canvas).y - mid.y).toBeCloseTo(-12, 0);

    const [first, second] = fingers(8);
    await touchPoints("touchEnd", [first]);
    await touchPoints("touchMove", [{ ...second, x: second.x - 22, y: second.y + 30 }]);
    await touchPoints("touchEnd", []);
    await frame();
    expect(middle(canvas).x - mid.x).toBeCloseTo(46, 0);
    expect(middle(canvas).y - mid.y).toBeCloseTo(18, 0);
    expect(pageScale()).toBe(1);
  });

  test.each(genuis)(
    `$version: a pinch across the ${mode} diagram edge leaves page scale at one`,
    async (genui) => {
      const { scope } = await draw(genui, 390, large, branched);
      const { y } = middle(surface(scope).stage);
      for (const outsideFirst of [true, false]) {
        const points = (x: number) => {
          const outside = { x: 5, y, id: outsideFirst ? 1 : 2 };
          const inside = { x, y, id: outsideFirst ? 2 : 1 };
          return outsideFirst ? [outside, inside] : [inside, outside];
        };

        await touchPoints("touchStart", points(85));
        for (let x = 115; x < 360; x += 30) {
          await touchPoints("touchMove", points(x));
          expect(pageScale()).toBe(1);
        }
        await touchPoints("touchEnd", []);
        await frame();
        expect(pageScale()).toBe(1);
      }
    },
  );
}

for (const large of [false, true]) {
  test.each(genuis)(
    `$version: forty boxes can reach twice natural size ${large ? "full" : "inline"}`,
    async (genui) => {
      const source =
        "flowchart LR\n" +
        Array.from(
          { length: 40 },
          (_, i) => "N" + i + "[" + (i === 0 ? "Plan" : "Step " + i) + "]",
        ).join(" --> ");
      const { scope } = await draw(genui, 390, large, source);
      const { stage, canvas } = surface(scope);
      const fitted = canvas.getBoundingClientRect().width;
      const width = canvas instanceof HTMLElement ? canvas.offsetWidth : 0;
      expect(width).toBeGreaterThan(fitted * 4);

      await cdp().send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...middle(stage),
        modifiers: 2,
        deltaX: 0,
        deltaY: -1600,
      });
      await expect.poll(() => canvas.getBoundingClientRect().width).toBeGreaterThan(fitted);
      expect(canvas.getBoundingClientRect().width).toBeGreaterThanOrEqual(width * 2 - 0.5);
      expect(pageScale()).toBe(1);
    },
  );
}
