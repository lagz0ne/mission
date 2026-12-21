import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { LeadName } from "@/board/mission-row";
import { AgentName } from "@/components/agent-name";

import "@/style.css";

// A lead's or an agent's state in the menus, by its name's colour and weight, not a dot (the human, 12-16: "get loose
// of dot (for example the leads work), most of the time it is the wrong thing to do, and it should be implicit using
// color and typography"): at work, the foreground in semibold; waiting on you, the red as text (--signal-text, AA on
// every row ground); failed, that red; at rest, muted. A screen reader still hears the state. Light and dark.

/** The colour and weight a class gives, as the browser computes them. */
const styleOf = (className: string) => {
  const probe = document.createElement("span");
  probe.className = className;
  document.body.append(probe);

  const { color, fontWeight } = getComputedStyle(probe);
  probe.remove();
  return { color, fontWeight };
};

const render = async (children: React.ReactNode) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(children));

  const close = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, close };
};

/** A colour's relative luminance (WCAG 2), read through a canvas so any CSS colour form works; a see-through colour
 * lies on the ones before it. */
const luminance = (...colours: string[]) => {
  const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!paint) throw new Error("no canvas");

  // a colour the canvas cannot parse leaves the last fill: a sentinel before it shows that
  for (const colour of colours) {
    paint.fillStyle = "#010203";
    paint.fillStyle = colour;
    if (paint.fillStyle === "#010203") throw new Error(`not a colour: ${colour}`);
    paint.fillRect(0, 0, 1, 1);
  }

  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  const linear = (c: number) =>
    c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};

/** The contrast of a text colour on a ground (WCAG 2): 1 to 21. */
const contrast = (text: string, ground: readonly string[]) => {
  const [hi, lo] = [luminance(text), luminance(...ground)].toSorted((a, b) => b - a);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
};

/**
 * The grounds a menu's row lies on: the page, the wide menu (card), a hovered row (muted), a picked chat (accent), the
 * open one (the project head's faded primary, on the page or the menu).
 */
const grounds = [
  ["bg-background"],
  ["bg-card"],
  ["bg-muted"],
  ["bg-accent"],
  ["bg-background", "bg-primary/5"],
  ["bg-card", "bg-primary/5"],
];

/** The lowest contrast of a line's colour on every row ground, in the current look. */
const worst = (host: Element, selector: string) => {
  const text = getComputedStyle(host.querySelector(selector) ?? document.body).color;
  return Math.min(
    ...grounds.map((layers) => {
      const colours = layers.map((ground) => {
        const probe = document.createElement("div");
        probe.className = ground;
        document.body.append(probe);

        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      });
      return contrast(text, colours);
    }),
  );
};

/** What a named line looks like: its colour and weight, and what a reader hears. */
const seen = (host: Element, selector: string) => {
  const one = host.querySelector(selector) ?? document.body;
  const { color, fontWeight } = getComputedStyle(one);
  return { color, fontWeight, said: one.textContent };
};

test("a mission's key says its lead's state by colour and weight, with no dot; a reader hears it", async () => {
  const { host, close } = await render(
    <>
      <LeadName slug="build" status="running" state="now" />
      <LeadName slug="review" status="idle" state="ask" />
      <LeadName slug="docs" status="idle" state="done" />
      <LeadName slug="broken" status="error" state="now" />
      <LeadName slug="plain" status="" state="now" />
      <LeadName slug="stuck" status="error" state="ask" />
      <LeadName slug="booting" status="initializing" state="now" />
    </>,
  );

  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);

    expect(seen(host, "[data-lead='running']")).toEqual({
      ...styleOf("text-foreground font-semibold"),
      said: "build, lead running",
    });
    expect(seen(host, "[data-lead-of='review']")).toEqual({
      ...styleOf("text-signal-text font-medium"),
      said: "review, waits on you",
    });

    expect(seen(host, "[data-lead-of='docs']")).toEqual({
      ...styleOf("text-muted-foreground font-normal"),
      said: "docs",
    });
    expect(seen(host, "[data-lead='error']")).toEqual({
      ...styleOf("text-signal-text font-normal"),
      said: "broken, lead error",
    });

    expect(seen(host, "[data-lead-of='plain']")).toEqual({
      ...styleOf("text-foreground font-normal"),
      said: "plain, no lead",
    });

    // a failed lead on an asking mission says both; a lead starting looks at work
    expect(seen(host, "[data-lead-of='stuck']").said).toBe("stuck, waits on you, lead error");
    expect(seen(host, "[data-lead-of='booting']")).toEqual({
      ...styleOf("text-foreground font-semibold"),
      said: "booting, lead starting",
    });
  }
  document.documentElement.classList.remove("dark");

  // no lead is in italics, unlike a lead at rest
  const slant = (slug: string) =>
    getComputedStyle(host.querySelector(`[data-lead-of='${slug}']`) ?? document.body).fontStyle;
  expect([slant("plain"), slant("docs")]).toEqual(["italic", "normal"]);

  // the reds read as text: WCAG AA (4.5:1) on every row ground, light and dark
  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);

    expect(worst(host, "[data-lead-of='review']")).toBeGreaterThanOrEqual(4.5);
    expect(worst(host, "[data-lead='error']")).toBeGreaterThanOrEqual(4.5);
    // a lead at rest, muted, reads as text too
    expect(worst(host, "[data-lead-of='docs']")).toBeGreaterThanOrEqual(4.5);
  }
  document.documentElement.classList.remove("dark");

  // no dot, no turning ring; failed alone has a mark that is not colour, so it parts from an ask in dark (one red)
  expect(host.querySelector(".rounded-full")).toBeNull();
  expect(
    [...host.querySelectorAll("svg")].map((one) =>
      one.closest("[data-lead-of]")?.getAttribute("data-lead-of"),
    ),
  ).toEqual(["broken", "stuck"]);
  await close();
});

test("an agent's name in the chats and agents lists says its state by colour and weight, with no dot", async () => {
  const { host, close } = await render(
    <>
      <AgentName agent={{ title: "works", status: "running", attention: false }} />
      <AgentName agent={{ title: "asks", status: "idle", attention: true }} />
      <AgentName agent={{ title: "rests", status: "idle", attention: false }} />
      <AgentName agent={{ title: "", status: "error", attention: false }} />
      <AgentName agent={{ title: "boots", status: "initializing", attention: false }} />
    </>,
  );

  expect(seen(host, "[data-agent-state='running']")).toEqual({
    ...styleOf("text-foreground font-semibold"),
    said: "works, working",
  });
  expect(seen(host, "[data-agent-state='attention']")).toEqual({
    ...styleOf("text-signal-text font-medium"),
    said: "asks, waits on you",
  });
  expect(seen(host, "[data-agent-state='idle']")).toEqual({
    ...styleOf("text-muted-foreground font-normal"),
    said: "rests",
  });
  expect(seen(host, "[data-agent-state='error']")).toEqual({
    ...styleOf("text-signal-text font-normal"),
    said: "Untitled, failed",
  });
  // starting has the at-work look, as a lead starting has in the missions menu
  expect(seen(host, "[data-agent-state='initializing']")).toEqual({
    ...styleOf("text-foreground font-semibold"),
    said: "boots, starting",
  });
  expect(host.querySelector(".rounded-full")).toBeNull();
  expect(
    [...host.querySelectorAll("svg")].map((one) =>
      one.closest("[data-agent-state]")?.getAttribute("data-agent-state"),
    ),
  ).toEqual(["error"]);

  for (const dark of [false, true]) {
    document.documentElement.classList.toggle("dark", dark);

    expect(worst(host, "[data-agent-state='attention']")).toBeGreaterThanOrEqual(4.5);
    expect(worst(host, "[data-agent-state='error']")).toBeGreaterThanOrEqual(4.5);
  }
  document.documentElement.classList.remove("dark");
  await close();
});

test("a lead not known yet (Paseo out of reach, agents not read) is not marked as no lead", async () => {
  const { host, close } = await render(<LeadName slug="unseen" status="unknown" state="now" />);
  const one = host.querySelector("[data-lead-of='unseen']") ?? document.body;

  expect([one.textContent, getComputedStyle(one).fontStyle, one.hasAttribute("data-lead")]).toEqual(
    ["unseen", "normal", false],
  );
  await close();
});

test("a failed lead's mark stays whole beside a long slug that is cut short", async () => {
  // the key's link as the menu draws it (mission-row.tsx Key: `whole`, truncate), in a narrow row
  const { host, close } = await render(
    <a href="/m/mission/x" className="block w-32 truncate text-sm">
      <LeadName slug="a-mission-slug-far-too-long-for-the-room-it-has" status="error" state="now" />
    </a>,
  );
  const link = (host.querySelector("a") ?? document.body).getBoundingClientRect();
  const mark = host.querySelector("svg");
  const box = (mark ?? document.body).getBoundingClientRect();

  expect(mark?.checkVisibility()).toBe(true);
  expect([box.width > 0, box.left >= link.left, box.right <= link.right]).toEqual([
    true,
    true,
    true,
  ]);
  await close();
});
