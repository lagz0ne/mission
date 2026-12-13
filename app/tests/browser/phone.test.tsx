import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider, useResource } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { swipe } from "@/chats/swipe";
import { Markdown } from "@/components/markdown";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { forceUpdate } from "@/shell/update";

import "@/style.css";

// A mission's chat on a phone: a swipe from the left goes back to all missions, one from the right opens its detail;
// the chat follows the finger by its transform. A move up or down, a short one, or one that starts in code is not a
// swipe. Settings' Update now drops the app's cache and workers. A reply's code fence is coloured by its language.

const said: string[] = [];

function Surface() {
  const swiper = useResource(swipe);
  return (
    <div
      data-surface
      style={{ width: "390px", height: "600px" }}
      onTouchStart={swiper.begin}
      onTouchMove={swiper.move}
      onTouchEnd={(event) =>
        swiper.end(
          event,
          () => said.push("back"),
          () => said.push("detail"),
        )
      }
    >
      <p data-text>Hello</p>
      <pre data-code>wide code</pre>
      {/* a carousel of pictures, as the Generative UI plugin draws one: it scrolls sideways itself */}
      <div data-slides style={{ width: "200px", overflowX: "auto" }}>
        <div data-slide style={{ width: "800px", height: "40px" }} />
      </div>
      <div data-fits style={{ width: "200px", overflowX: "auto" }}>
        <div data-fit style={{ width: "100px", height: "40px" }} />
      </div>
      <div role="dialog" data-inner>
        a sheet over the chat
      </div>
    </div>
  );
}

/** A panel that is a dialog itself, as the progress panel: a swipe to the right takes it off. */
function Panel() {
  const swiper = useResource(swipe);
  return (
    <div
      role="dialog"
      data-panel
      style={{ width: "390px", height: "300px" }}
      onTouchStart={swiper.begin}
      onTouchMove={swiper.move}
      onTouchEnd={(event) =>
        swiper.end(
          event,
          () => said.push("panel off"),
          () => said.push("panel detail"),
        )
      }
    >
      <p data-panel-text>Progress</p>
    </div>
  );
}

const paged: string[] = [];

/**
 * A mission's screen that pages: in the middle, a mission before it and one after; the last, Home before it (shown
 * under the screen as it moves) and none after.
 */
function Pages({ at }: { at: "middle" | "last" }) {
  const swiper = useResource(swipe);
  const last = at === "last";
  return (
    <div
      data-pages={at}
      style={{ width: "390px", height: "200px" }}
      onTouchStart={swiper.begin}
      onTouchMove={(event) => swiper.drag(event, last)}
      onTouchEnd={(event) =>
        swiper.page(
          event,
          () => paged.push(`${at} right`),
          last ? null : () => paged.push(`${at} left`),
        )
      }
    >
      <p data-text={at}>A mission</p>
    </div>
  );
}

const finger = (target: Element, x: number, y: number) =>
  new Touch({ identifier: 1, target, clientX: x, clientY: y });

/** A finger from (x0, y0) to (x1, y1) in four steps 40 ms apart (a calm move, not a flick), then up. */
const drag = async (target: Element, [x0, y0]: [number, number], [x1, y1]: [number, number]) => {
  target.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [finger(target, x0, y0)] }),
  );
  for (const step of [0.25, 0.5, 0.75, 1]) {
    const at = finger(target, x0 + (x1 - x0) * step, y0 + (y1 - y0) * step);
    await new Promise((done) => setTimeout(done, 40));
    target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at] }));
  }
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
};

const open = async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={scope}>
        <Surface />
        <Panel />
        <Pages at="middle" />
        <Pages at="last" />
      </ScopeProvider>,
    ),
  );
  const part = (name: string) => {
    const found = host.querySelector(`[data-${name}]`);
    if (!found) throw new Error(`no ${name}`);
    return found;
  };

  return {
    scope,
    part,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      await scope.close();
    },
  };
};

test("a swipe from the left goes back, one from the right opens the detail; scrolls and code are left alone", async () => {
  const { part, close } = await open();
  const surface = part("surface");
  if (!(surface instanceof HTMLElement)) throw new Error("no surface");

  // up and down is the scroll's
  await drag(part("text"), [200, 400], [210, 100]);
  expect(said).toEqual([]);
  expect(surface.style.transform).toBe("");

  // a short sideways move springs back; the list under it hides again once the chat is back
  await drag(part("text"), [100, 300], [130, 302]);
  expect(said).toEqual([]);
  expect(surface.style.transform).toBe("");
  await expect.poll(() => surface.hasAttribute("data-moved")).toBe(false);

  // in code, a sideways move scrolls the code
  await drag(part("code"), [20, 300], [300, 300]);
  expect(said).toEqual([]);

  // in a carousel, it moves the carousel; in a box that fits, there is nothing to scroll, so it stays a swipe
  await drag(part("slide"), [370, 300], [120, 305]);
  expect(said).toEqual([]);
  expect(surface.style.transform).toBe("");
  await drag(part("fit"), [370, 300], [120, 305]);
  expect(said).toEqual(["detail"]);
  said.length = 0;

  // from the left: the chat goes with the finger, then back
  await drag(part("text"), [10, 300], [250, 310]);
  expect(surface.style.transform).toBe("translate3d(390px, 0px, 0px)");
  expect(surface.hasAttribute("data-moved")).toBe(true);
  await expect.poll(() => said).toEqual(["back"]);

  // from the right: the detail
  surface.style.transform = "";
  await drag(part("text"), [370, 300], [120, 305]);
  expect(said).toEqual(["back", "detail"]);
  expect(surface.style.transform).toBe("");
  expect(surface.hasAttribute("data-moved")).toBe(false);

  // a sheet over the chat (the agent's settings) is not the chat's to swipe
  await drag(part("inner"), [10, 300], [250, 300]);
  expect(said).toEqual(["back", "detail"]);

  // the panel, a dialog itself, goes off with a swipe to the right
  await drag(part("panel-text"), [10, 100], [250, 100]);
  await expect.poll(() => said).toEqual(["back", "detail", "panel off"]);

  await close();
});

test("a mission's screen pages either way: it follows the finger, goes, and the next comes in from the other side", async () => {
  const { close } = await open();
  const screen = (at: string) => {
    const found = document.querySelector(`[data-pages="${at}"]`);
    if (!(found instanceof HTMLElement)) throw new Error(`no ${at}`);
    return found;
  };
  const text = (at: string) => screen(at).querySelector("p") ?? screen(at);

  // to the left: the mission after it; the screen comes back in from the right and settles
  await drag(text("middle"), [370, 100], [120, 100]);
  await expect.poll(() => paged).toEqual(["middle left"]);
  await expect.poll(() => screen("middle").style.transform).toBe("");

  // to the right: the mission before it; Home is not what comes, so it does not show under the screen
  await drag(text("middle"), [10, 100], [250, 100]);
  expect(screen("middle").hasAttribute("data-moved")).toBe(false);
  await expect.poll(() => paged).toEqual(["middle left", "middle right"]);

  // the last: nothing after it, so it comes back; Home before it shows under the screen as it goes
  await drag(text("last"), [370, 100], [120, 100]);
  expect(paged).toEqual(["middle left", "middle right"]);
  expect(screen("last").style.transform).toBe("");
  await drag(text("last"), [10, 100], [250, 100]);
  expect(screen("last").hasAttribute("data-moved")).toBe(true);
  await expect.poll(() => paged).toEqual(["middle left", "middle right", "last right"]);

  await close();
});

test("Update now drops the app's caches and workers on this device", async () => {
  const { scope, close } = await open();
  await caches.open("mission-shell-v1").then((cache) => cache.put("/x", new Response("x")));

  const answer = await scope.run(forceUpdate, {});
  expect(answer).toMatchObject({ kind: "cleared", workers: 0 });
  expect(answer.caches).toBeGreaterThanOrEqual(1);
  expect(await caches.keys()).toEqual([]);

  await close();
});

test("a reply's code fence is coloured by the language it names; an unnamed one stays plain", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const text = ["```ts", "const x: number = 1;", "```", "", "```", "plain words", "```"].join("\n");
  await act(async () => root.render(<Markdown>{text}</Markdown>));

  const [named, plain] = [...host.querySelectorAll("pre code")];
  const keyword = named?.querySelector(".hljs-keyword");
  if (!named || !plain || !keyword) throw new Error("no code");
  expect(named.className).toContain("language-ts");
  expect(keyword.textContent).toBe("const");
  expect(named.querySelector(".hljs-number")?.textContent).toBe("1");
  expect(getComputedStyle(keyword).color).not.toBe(getComputedStyle(named).color);
  expect(plain.querySelector("span")).toBeNull();

  await act(async () => root.unmount());
  host.remove();
});

test("a reply's picture that Paseo keeps comes through Mission's server; one on the web stays as it is; a tap shows it over the whole screen", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const sha = "c".repeat(64);
  const text = `![Image](file:///srv/paseo/paseo-attachments/${sha}.png)\n\n![Web](https://example.com/a.png)`;
  await act(async () => root.render(<Markdown>{text}</Markdown>));

  const [kept, web] = [...host.querySelectorAll("img")];
  expect(kept?.getAttribute("src")).toBe(
    `/api/attachment?path=${encodeURIComponent(`/srv/paseo/paseo-attachments/${sha}.png`)}`,
  );
  expect(kept?.getAttribute("loading")).toBe("lazy");
  expect(web?.getAttribute("src")).toBe("https://example.com/a.png");

  // a tap opens it over the screen, whole, with a link to the full size
  await act(async () => host.querySelector<HTMLElement>("[aria-label='Open Image']")?.click());
  await expect
    .poll(() => document.querySelector("[data-picture] img")?.getAttribute("src"))
    .toBe(kept?.getAttribute("src"));
  expect(document.querySelector("[data-picture] a")?.textContent).toBe("Full size");

  await act(async () => root.unmount());
  host.remove();
});

test("a picture over the screen: two fingers zoom it, a double tap zooms back, a pull down lets it go", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Markdown>{"![Web](https://example.com/a.png)"}</Markdown>));
  await act(async () => host.querySelector<HTMLElement>("[aria-label='Open Web']")?.click());

  // the stage takes every touch, so the page under it never zooms
  const stage = document.querySelector<HTMLElement>("[data-picture] [data-stage]");
  if (!stage) throw new Error("no stage");
  expect(getComputedStyle(stage).touchAction).toBe("none");
  const picture = stage.querySelector("img");
  const finger = (type: string, id: number, x: number, y: number) =>
    stage.dispatchEvent(
      new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true }),
    );

  // two fingers go twice as far apart: twice the size; it stays so when they lift
  finger("pointerdown", 1, 100, 300);
  finger("pointerdown", 2, 200, 300);
  finger("pointermove", 2, 300, 300);
  await expect.poll(() => picture?.style.transform).toMatch(/scale\(2\)$/);
  finger("pointerup", 2, 300, 300);
  finger("pointerup", 1, 100, 300);
  await expect.poll(() => picture?.style.transition).toContain("transform");
  expect(picture?.style.transform).toMatch(/scale\(2\)$/);

  // a double tap zooms back to fit
  for (const _ of [1, 2]) {
    finger("pointerdown", 3, 150, 300);
    finger("pointerup", 3, 150, 300);
  }
  await expect.poll(() => picture?.style.transform).toBe("translate3d(0px, 0px, 0px) scale(1)");

  // a pull down lets it go
  finger("pointerdown", 4, 150, 300);
  finger("pointermove", 4, 150, 500);
  finger("pointerup", 4, 150, 500);
  await expect.poll(() => document.querySelector("[data-picture]")).toBeNull();

  await act(async () => root.unmount());
  host.remove();
});

test("a sheet that opens takes the focus itself, not its first field: no keyboard comes up on a phone", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <Sheet open>
        <SheetContent data-sheet>
          <SheetTitle>Progress</SheetTitle>
          <textarea aria-label="Answer" />
        </SheetContent>
      </Sheet>,
    ),
  );

  await expect.poll(() => document.activeElement?.hasAttribute("data-sheet")).toBe(true);
  expect(document.activeElement?.tagName).not.toBe("TEXTAREA");

  await act(async () => root.unmount());
  host.remove();
});
