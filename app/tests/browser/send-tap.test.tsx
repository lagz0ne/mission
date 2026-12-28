import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, onTestFinished, test } from "vite-plus/test";
import type {} from "vite-plus/test/browser-playwright";
import { cdp, page, userEvent } from "vite-plus/test/browser/context";

import { CreateDialog } from "@/components/create-dialog";
import { Dialog } from "@/components/ui/dialog";
import { Fork } from "@/paseo/agent-menu";

import { click, leg, memoryStore, mission, named, openMission } from "./mission-screen";

// One tap on Send sends once (the human, 12-28: "touching in the send button, the loose focus win over the click, so
// the keyboard retached before the send took"). A real finger, sent by the browser's own protocol. The keyboard is a
// stand-in: the screen takes --app-h, as the frame does (cmds/browser.tsx sets it from the visual viewport), so the
// button moves away from the finger as it goes. Safari cannot run here: how iOS picks a tap's target is not tested.

type Point = { x: number; y: number };

const finger = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at: Point[] = []) =>
  cdp().send("Input.dispatchTouchEvent", {
    type,
    touchPoints: at.map((one, id) => ({ ...one, id })),
  });

const full = 844;
const withKeyboard = 460;

const keyboard = (up: boolean) =>
  document.documentElement.style.setProperty("--app-h", (up ? withKeyboard : full) + "px");

const until = (ms: number) => new Promise((done) => setTimeout(done, ms));

const one = <T extends Element = HTMLElement>(within: ParentNode, selector: string) => {
  const found = [...within.querySelectorAll<T>(selector)].find((each) => each.checkVisibility());
  if (!found) throw new Error("no " + selector);
  return found;
};

const middle = (button: Element): Point => {
  const { x, y, width, height } = button.getBoundingClientRect();
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
};

/** A phone with the mission's chat open, the text written in the box and the keyboard up. */
async function open(place: Place, text = "Ship it", far = false) {
  // a message to an agent at work goes with what to do about its turn: another call than one at rest
  const midTurn: string[] = [];
  const screen = await openMission("/m/mission/app", {
    calls: {
      sendAgentMessage: ([agent, words, how], server) => {
        const turn = String(Reflect.get(Object(how), "activeTurnBehavior"));
        midTurn.push(`${String(agent)} ${turn}${server ? " " + server : ""}: ${String(words)}`);
        return true;
      },
    },
    missions: [mission("app", [leg("logo", "ask", "Which logo?")])],
    ...(far ? { farLeads: { app: place.status } } : { leads: { app: place.status } }),
    fill: true,
    store: memoryStore(),
  });
  onTestFinished(screen.close);
  const { element } = screen;
  element.style.cssText = "position:fixed;inset:0 0 auto;height:var(--app-h)";
  await expect.poll(() => element.querySelector("[data-composer]")).not.toBeNull();
  if (place.sheet) {
    await expect.poll(() => element.querySelector("[data-ask='logo'] button")).not.toBeNull();
    await click(element.querySelector<HTMLElement>("[data-ask='logo'] button"));
  }

  const field = one<HTMLTextAreaElement>(element, place.field);
  await userEvent.click(field);
  await userEvent.keyboard(text);
  keyboard(true);
  const button = one<HTMLButtonElement>(element, place.send);
  // still: the sheet's own way in is over
  await expect
    .poll(async () => {
      const was = middle(button);
      await until(60);
      return JSON.stringify(was) === JSON.stringify(middle(button)) && was.y < withKeyboard;
    })
    .toBe(true);

  const presses: (string | null | undefined)[] = [];
  const blurs: string[] = [];
  element.addEventListener("submit", (event) => presses.push(event.submitter?.ariaLabel), true);
  field.addEventListener("blur", () => blurs.push(presses.length ? "after" : "before"));
  const sent = () => (place.sheet ? screen.answers : [...screen.sends, ...midTurn]);
  const said = (words: string) => `${place.to}: ${words}`;
  return { ...screen, field, button, presses, blurs, sent, said };
}

type Place = {
  name: string;
  status: "idle" | "running";
  field: string;
  send: string;
  /** who gets it, and how, as the server is asked */
  to: string;
  sheet?: boolean;
};

const places: Place[] = [
  {
    name: "the message box, the agent at rest",
    status: "idle",
    field: "[data-composer] textarea",
    send: "[data-composer] [aria-label='Send']",
    to: "lead-app home",
  },
  {
    name: "the message box, the agent at work: Send",
    status: "running",
    field: "[data-composer] textarea",
    send: "[data-composer] [aria-label='Send']",
    to: "lead-app steer",
  },
  {
    name: "the message box, the agent at work: Send after this turn",
    status: "running",
    field: "[data-composer] textarea",
    send: "[data-composer] [aria-label='Send after this turn']",
    to: "lead-app queue",
  },
  {
    name: "an ask's answer box in the sheet",
    status: "idle",
    field: "[data-ask-panel='logo'] textarea",
    send: "[data-ask-panel='logo'] [aria-label='Send']",
    to: "logo",
    sheet: true,
  },
];

const [atRest] = places;
if (!atRest) throw new Error("no places");

beforeEach(async () => {
  await page.viewport(390, full);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
});

afterEach(async () => {
  // a test that failed can leave a finger down; with none down the browser refuses this
  await finger("touchCancel").catch(() => undefined);
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
  document.documentElement.style.removeProperty("--app-h");
  await page.viewport(1024, 768);
});

describe.each(places)("$name", (place) => {
  test("the focus and the keyboard go in the middle of a tap: it sends once", async () => {
    const { field, button, presses, sent, said } = await open(place);
    const at = middle(button);

    await finger("touchStart", [at]);
    field.blur();
    keyboard(false);
    // the button is no longer under the finger
    await expect.poll(() => button.getBoundingClientRect().top).toBeGreaterThan(at.y);
    await finger("touchEnd");

    await expect.poll(sent).toEqual([said("Ship it")]);
    await until(400);
    expect(sent()).toEqual([said("Ship it")]);
    expect(presses).toEqual([button.ariaLabel]);
    expect(field.value).toBe("");
  });

  test("a plain tap sends once, and the field has the focus until it went", async () => {
    const { field, button, blurs, sent, said } = await open(place);
    const at = middle(button);

    await finger("touchStart", [at]);
    await finger("touchEnd");

    await expect.poll(sent).toEqual([said("Ship it")]);
    await until(400);
    expect(sent()).toEqual([said("Ship it")]);
    expect(blurs).not.toContain("before");
    // the sheet shuts on an answer; the message box stays, with the keyboard, for the next one
    if (!place.sheet) expect(document.activeElement).toBe(field);
  });

  test("two fast taps send once; a second message typed after the first goes too", async () => {
    const { element, field, button, sent, said } = await open(place);
    const at = middle(button);

    await finger("touchStart", [at]);
    await finger("touchEnd");
    await finger("touchStart", [at]);
    await finger("touchEnd");
    await expect.poll(sent).toEqual([said("Ship it")]);
    await until(400);
    expect(sent()).toEqual([said("Ship it")]);

    if (place.sheet) return;
    // the button for after the turn goes with the text, so the second tap can open what stands there now: not clicked
    field.focus();
    await userEvent.keyboard("Ship it");
    const again = middle(one(element, place.send));
    await finger("touchStart", [again]);
    await finger("touchEnd");
    await expect.poll(sent).toEqual([said("Ship it"), said("Ship it")]);
  });

  test("a finger that slides off, a second finger or a tap the system takes sends nothing", async () => {
    const { field, button, presses, sent } = await open(place);
    const at = middle(button);

    await finger("touchStart", [at]);
    for (const by of [12, 40, 90]) await finger("touchMove", [{ x: at.x, y: at.y - by }]);
    await finger("touchEnd");

    await finger("touchStart", [at]);
    await finger("touchCancel");

    await finger("touchStart", [at]);
    await finger("touchStart", [at, { x: 60, y: 200 }]);
    await finger("touchEnd");

    await until(400);
    expect(presses).toEqual([]);
    expect(sent()).toEqual([]);
    expect(field.value).toBe("Ship it");
  });

  test("a finger that slides away and comes back sends nothing", async () => {
    const { field, button, presses, sent } = await open(place);
    const at = middle(button);

    await finger("touchStart", [at]);
    for (const by of [20, 59, 30, 0]) await finger("touchMove", [{ x: at.x, y: at.y - by }]);
    await finger("touchEnd");
    await until(400);
    expect(presses).toEqual([]);
    expect(sent()).toEqual([]);
    expect(field.value).toBe("Ship it");
  });

  test("a slide that comes back, a long press or one whose times make no sense is left to the browser", async () => {
    const { button, presses } = await open(place);
    const at = middle(button);
    const taken: boolean[] = [];
    // last to hear it: whether the button took the lift from the browser
    const hear = (event: TouchEvent) => void taken.push(event.defaultPrevented);
    window.addEventListener("touchend", hear);
    onTestFinished(() => window.removeEventListener("touchend", hear));

    // made-up events: a real slide that comes back sends nothing in Chromium, whatever the button does
    const say = (type: string, time: number, up = 0) => {
      const spot = { screenX: at.x, screenY: at.y - up, clientX: 0, clientY: 0 };
      const touch = new Touch({ identifier: 1, target: button, ...spot });

      const touches = type === "touchend" ? [] : [touch];
      const init = { bubbles: true, cancelable: true, touches, changedTouches: [touch] };
      const event = new TouchEvent(type, init);
      button.dispatchEvent(Object.defineProperty(event, "timeStamp", { value: time }));
    };
    say("touchstart", 5000);
    for (const up of [20, 59, 30, 0]) say("touchmove", 5100, up);
    say("touchend", 5200);
    expect(taken).toEqual([false]);

    say("touchstart", 5000);
    say("touchend", 4000);
    expect(taken).toEqual([false, false]);
    expect(presses).toEqual([]);

    // a hold: Chromium makes a click of it, another browser can open a menu
    await finger("touchStart", [at]);
    await until(1000);
    await finger("touchEnd");
    await expect.poll(() => taken).toEqual([false, false, false]);
    await until(400);
    expect(presses.length).toBeLessThanOrEqual(1);
  });

  test("a button that is off sends nothing", async () => {
    const { button, sent } = await open(place);
    const at = middle(button);

    button.disabled = true;
    await finger("touchStart", [at]);
    await finger("touchEnd");
    button.disabled = false;
    await finger("touchStart", [at]);
    button.disabled = true;
    await finger("touchEnd");
    await until(400);
    expect(sent()).toEqual([]);
  });
});

describe.each(places)("$name, with a mouse and a keyboard", (place) => {
  test("a click sends once, and a submit from the field sends once", async () => {
    await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    const { element, field, button, sent, said } = await open(place);

    await userEvent.click(button);
    await expect.poll(sent).toEqual([said("Ship it")]);
    if (place.sheet && !field.checkVisibility()) {
      await click(element.querySelector<HTMLElement>("[data-ask='logo'] button"));
    }

    await userEvent.click(field);
    await userEvent.keyboard("And this");
    field.form?.requestSubmit();
    // a submit from the field is a plain Send, also beside the button for after the turn
    const plain = said("And this").replace(" queue:", " steer:");
    await expect.poll(sent).toEqual([said("Ship it"), plain]);
    await until(200);
    expect(sent()).toHaveLength(2);
  });
});

describe.each([
  { where: "here", far: false, to: "lead-app queue" },
  { where: "on a linked host", far: true, to: "far-app queue srv-far" },
])("the turn ends under the finger on Send after this turn, $where", ({ far, to }) => {
  test.each([
    { then: "no other turn starts", again: false },
    { then: "another turn starts before the lift", again: true },
  ])("$then: the message goes once, and never into a turn", async ({ again }) => {
    const place = places.find((each) => each.send.includes("after this turn"));
    if (!place) throw new Error("no such place");
    const { element, field, button, sent, leadsNow, farNow } = await open(place, "Ship it", far);
    const now = far ? farNow : leadsNow;

    await finger("touchStart", [middle(button)]);
    now({ app: "idle" });
    await expect.poll(() => button.isConnected).toBe(false);
    if (again) {
      now({ app: "running" });
      await expect.poll(() => element.querySelector(place.send)).not.toBeNull();
    }
    await finger("touchEnd");
    await expect.poll(sent).toEqual([to + ": Ship it"]);
    await until(400);
    expect(sent()).toHaveLength(1);
    expect(field.value).toBe("");
    // the copy that sent it is gone
    expect(field.form?.querySelectorAll("button[hidden]")).toHaveLength(0);
  });
});

test("a second finger that came and went in the middle of the tap: it sends nothing", async () => {
  const { field, button, sent } = await open(atRest);
  const at = { ...middle(button), id: 0 };
  const other = { x: 60, y: 200, id: 1 };
  const send = (type: "touchStart" | "touchEnd", touchPoints: object[]) =>
    cdp().send("Input.dispatchTouchEvent", {
      type,
      touchPoints: JSON.parse(JSON.stringify(touchPoints)),
    });

  await send("touchStart", [at]);
  await send("touchStart", [at, other]);
  await send("touchEnd", [at]);
  await send("touchEnd", []);
  await until(400);
  expect(sent()).toEqual([]);
  expect(field.value).toBe("Ship it");
});

/** A part of the page alone, on a phone's screen that the keyboard leaves. */
async function draw(part: ReactNode) {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;inset:0 0 auto;height:var(--app-h);display:flex;flex-direction:column-reverse";
  document.body.append(host);

  const root = createRoot(host);
  await act(async () => root.render(<ScopeProvider scope={scope}>{part}</ScopeProvider>));

  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    await scope.close();
  });
}

/** The start form of a doer, as Actions opens it. */
async function doerForm() {
  const screen = await openMission("/m/mission/pair", {
    missions: [mission("pair", [leg("build", "now")])],
    leads: { pair: "idle" },
    store: memoryStore(),
  });
  onTestFinished(screen.close);

  const actions = () =>
    [...screen.element.querySelectorAll<HTMLElement>("[data-admin-spot] button")].find((each) =>
      each.textContent?.includes("Actions"),
    );

  await expect.poll(actions, { timeout: 10_000 }).toBeDefined();
  await click(actions());

  await expect.poll(() => named(document.body, "Start a doer"), { timeout: 10_000 }).toBeDefined();
  await click(named(document.body, "Start a doer"));
}

test.each([
  {
    name: "a form of New chat, New agent or New mission",
    action: "Start",
    show: () =>
      draw(
        <Dialog defaultOpen>
          <CreateDialog title="New chat" description="" form="new" action="Start" busy={false}>
            <form id="new">
              <textarea name="prompt" />
            </form>
          </CreateDialog>
        </Dialog>,
      ),
  },
  {
    name: "Fork",
    action: "Fork",
    show: async () => {
      await draw(
        <div style={{ height: 260 }}>
          <Fork agent="a1" message="m1" />
        </div>,
      );
      await click(document.querySelector<HTMLElement>("[aria-label='Fork from here']"));
    },
  },
  { name: "Start a doer", action: "Start", show: doerForm },
])(
  "$name: the focus and the keyboard go in the middle of a tap, and it goes once",
  async ({ action, show }) => {
    keyboard(true);
    await show();
    const field = () =>
      document.querySelector<HTMLTextAreaElement>("textarea[name=prompt], textarea[name=brief]");
    await expect.poll(field).not.toBeNull();
    const text = field();
    if (!text) throw new Error("no field");
    await userEvent.click(text);
    await userEvent.keyboard("Ship it");
    await until(300);

    const went: string[] = [];
    const count = (event: SubmitEvent) => {
      event.preventDefault();
      event.stopPropagation();
      went.push(event.submitter?.textContent?.trim() ?? "");
    };
    window.addEventListener("submit", count, true);
    onTestFinished(() => window.removeEventListener("submit", count, true));
    const button = [...document.querySelectorAll("button")].find(
      (each) => each.type === "submit" && each.textContent?.trim() === action,
    );
    if (!button) throw new Error("no " + action);

    const at = middle(button);
    await finger("touchStart", [at]);
    text.blur();
    keyboard(false);
    // the doer's form stands in the middle of the window: there the window itself grows, as on Android
    if (text.name === "brief") {
      button.closest<HTMLElement>("[role=dialog]")?.style.setProperty("top", "75%");
    }
    await expect.poll(() => button.getBoundingClientRect().top).toBeGreaterThan(at.y);
    await finger("touchEnd");
    await expect.poll(() => went).toEqual([action]);
    await until(400);
    expect(went).toEqual([action]);
  },
);
