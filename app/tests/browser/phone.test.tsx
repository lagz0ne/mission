import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider, useResource } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { swipe } from "@/chats/swipe";
import { Markdown } from "@/components/markdown";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { forceUpdate } from "@/shell/update";

import "@/style.css";
import { leg, mission, openMission } from "./mission-screen";

// A mission's chat on a phone: a swipe from the left goes back to all missions, one from the right opens its detail;
// a mission's screen goes to no other mission. The chat follows the finger by its transform. A move up or down, a short one, or one that starts in code is not a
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
      <div data-composer>
        <textarea data-message />
      </div>
      <div data-find>
        <input data-search />
      </div>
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

/** A panel that is a dialog itself, as a sheet from the right: a swipe to the right takes it off. */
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

/**
 * A mission's screen: back, toward the menu, it follows the finger and the menu shows under it; the other way nothing
 * comes, so it gives only a little. A lift nothing else takes brings it back.
 */
function Screen() {
  const swiper = useResource(swipe);
  return (
    <div
      data-screen
      style={{ width: "390px", height: "200px" }}
      onTouchStart={swiper.begin}
      onTouchMove={(event) => swiper.drag(event, true)}
      onTouchEnd={swiper.spring}
    >
      <p data-screen-text>A mission</p>
    </div>
  );
}

const finger = (target: Element, x: number, y: number) =>
  new Touch({ identifier: 1, target, clientX: x, clientY: y });

/** A finger from (x0, y0) to (x1, y1) in four steps 40 ms apart (a calm move, not a flick), then up. */
const drag = async (
  target: Element,
  [x0, y0]: [number, number],
  [x1, y1]: [number, number],
  end = "touchend",
) => {
  target.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [finger(target, x0, y0)] }),
  );
  for (const step of [0.25, 0.5, 0.75, 1]) {
    const at = finger(target, x0 + (x1 - x0) * step, y0 + (y1 - y0) * step);
    await new Promise((done) => setTimeout(done, 40));
    target.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at] }));
  }
  target.dispatchEvent(new TouchEvent(end, { bubbles: true, touches: [] }));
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
        <Screen />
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

test("a mission's screen pages nowhere: back it follows the finger, on it gives a little; a lift brings it back", async () => {
  const { part, close } = await open();
  const screen = part("screen");
  const text = part("screen-text");
  if (!(screen instanceof HTMLElement)) throw new Error("no screen");

  /** A finger from x0 to x1, held there; then up. */
  const hold = async (x0: number, x1: number) => {
    text.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, touches: [finger(text, x0, 100)] }),
    );
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await new Promise((done) => setTimeout(done, 40));
      const at = finger(text, x0 + (x1 - x0) * step, 100);
      text.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [at] }));
    }
  };
  const lift = () => text.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));

  // to the left: a quarter of the move, and nothing under it
  await hold(370, 170);
  expect(screen.style.transform).toBe("translate3d(-50px, 0px, 0px)");
  expect(screen.hasAttribute("data-moved")).toBe(false);
  lift();
  expect(screen.style.transform).toBe("");

  // to the right: the whole move, the menu under it; a lift nothing takes brings it back, and the menu hides again
  await hold(10, 210);
  expect(screen.style.transform).toBe("translate3d(200px, 0px, 0px)");
  expect(screen.hasAttribute("data-moved")).toBe(true);
  lift();
  expect(screen.style.transform).toBe("");
  await expect.poll(() => screen.hasAttribute("data-moved")).toBe(false);

  await close();
});

test.each([
  { destination: "menu", start: 20, finish: 310, opened: "[data-swipe][data-menu]" },
  { destination: "brief", start: 310, finish: 20, opened: "[data-chat-pane][data-aside]" },
])(
  "only a completed swipe to the $destination releases the keyboard and keeps the draft",
  async ({ start, finish, opened }) => {
    await page.viewport(390, 820);
    const { element, close } = await openMission("/m/mission/app", {
      missions: [mission("app", [leg("build", "now")])],
      leads: { app: "idle" },
      timelines: { "lead-app": [] },
      fill: true,
    });
    try {
      const input = () => element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
      await expect.poll(input).not.toBeNull();
      const box = input();
      const chat = element.querySelector("[data-chat-pane] [data-scroller]");
      if (!box || !chat) throw new Error("no chat");

      await userEvent.fill(box, "draft");
      box.focus();
      await drag(chat, [20, 300], [21, 100]);
      await drag(chat, [20, 100], [48, 100]);
      await drag(chat, [start, 100], [finish, 100], "touchcancel");
      expect(document.activeElement).toBe(box);

      await drag(chat, [start, 100], [finish, 100]);
      await expect.poll(() => element.querySelector(opened)).not.toBeNull();
      expect(document.activeElement).not.toBe(box);
      expect(box.value).toBe("draft");
    } finally {
      await close();
      await page.viewport(1024, 768);
    }
  },
);

test.each(["message", "search"])(
  "a linked chat only releases its %s field on a swipe back",
  async (field) => {
    const { part, close } = await open();
    try {
      const box = part(field);
      if (!(box instanceof HTMLElement)) throw new Error("no chat field");
      box.focus();

      await drag(part("text"), [310, 100], [20, 100]);
      expect(document.activeElement).toBe(box);

      await drag(part("text"), [20, 100], [310, 100]);
      expect(document.activeElement).not.toBe(box);
    } finally {
      await close();
      said.length = 0;
    }
  },
);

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
  // its size is read as the reply comes (b-chat-scroll-shift); no server here, so it stands as a broken one: a small
  // square in its 1px border
  await expect.poll(() => kept?.getBoundingClientRect().height).toBe(42);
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
