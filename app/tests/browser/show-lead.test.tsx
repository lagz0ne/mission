import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import { errorKeeper } from "@/inspect/errors";
import { paseo } from "@/paseo";
import { ChatActions, ChatBody } from "@/paseo/chat-screen";
import type { Daemon } from "@/paseo/daemon";
import { shown } from "@/paseo/show";

import { click, leg, memoryStore, mission, named, openMission } from "./mission-screen";
import { drawNow, fakeLink, joined } from "./paseo-side";

import "@/style.css";

// Show the lead (12-25, the human: "making use of that to detect/taking images etc from the client side"): from a
// chat's menu, a picture of the view and a few facts, for the human to look at; then they wait in that chat's message
// box, and only the human sends them. The server's drawing is a stand-in here (tests/draw.test.ts draws for real).

/** A PNG of one red point. */
const point =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

const dialog = () => document.querySelector<HTMLElement>("[data-show]:not([data-closed])");

const menu = () => document.querySelector<HTMLElement>("[role='menu']:not([data-closed])");

/** What the server draws in this test. */
const draws = (answer: typeof drawNow.answer) => {
  const before = drawNow.answer;
  drawNow.answer = answer;
  onTestFinished(() => {
    drawNow.answer = before;
  });
};

const openLead = async (slug = "show") => {
  const screen = await openMission("/m/mission/" + slug, {
    missions: [mission(slug, [leg("build", "now", "Build the text.")])],
    leads: { [slug]: "idle" },
    timelines: {},
    store: memoryStore(),
    fill: true,
  });
  onTestFinished(() => screen.close());

  const box = () => screen.element.querySelector<HTMLTextAreaElement>("[data-composer] textarea");
  await expect.poll(box).not.toBeNull();
  const actions = () => named(screen.element, "Actions");
  await expect.poll(actions, { timeout: 10_000 }).toBeTruthy();
  /** From the Actions menu, as a person picks it. */
  const show = async () => {
    await click(actions());
    await expect.poll(() => menu()?.textContent).toContain("Show the lead");
    await click(named(menu() ?? document.body, "Show the lead"));
    await expect.poll(dialog).not.toBeNull();
  };
  return {
    ...screen,
    box,
    show,
    pictures: () => screen.element.querySelectorAll("[data-picture]"),
  };
};

test("Show the lead: the human sees the picture and the facts first; then they wait in the message box, unsent", async () => {
  await page.viewport(1280, 800);
  const drawing = Promise.withResolvers<void>();
  draws(async () => {
    await drawing.promise;
    return { kind: "drawn", png: point };
  });
  const { tab, box, show, pictures, sends } = await openLead();
  const keeper = await tab.resolve(errorKeeper);
  keeper.keep("rejection", [new Error("the read failed " + "x".repeat(400))]);

  await show();
  // the menu it was picked from, and the dialog, are no part of the view; the page under them is
  const copied = JSON.stringify(drawNow.lines);
  expect(copied).toContain("data-composer");
  expect(copied).not.toContain("Show the lead");
  expect(copied).not.toContain("data-show");

  // the server is still at it: nothing can be added yet
  const add = () => named(dialog() ?? document.body, "Add to the message");
  expect(add()).toHaveProperty("disabled", true);
  drawing.resolve();
  await expect
    .poll(() => dialog()?.querySelector("img")?.src)
    .toBe("data:image/png;base64," + point);
  const text = dialog()?.querySelector("pre")?.textContent ?? "";
  expect(text).toContain("What I see: ");
  expect(text).toContain("1280x800@");
  expect(text).toMatch(/rejection: the read failed x{280,}…$/);

  await click(add());
  await expect.poll(dialog).toBeNull();
  await expect.poll(() => box()?.value).toBe(text);
  await expect.poll(() => pictures().length).toBe(1);
  expect(sends).toEqual([]);

  // another one goes after what is in the box
  await show();
  await expect.poll(() => add()).toHaveProperty("disabled", false);
  await click(add());
  await expect.poll(() => pictures().length).toBe(2);
  expect(box()?.value.split("What I see: ")).toHaveLength(3);
  expect(sends).toEqual([]);
});

test("no picture: it says why, and the facts still go in; shut, nothing goes in", async () => {
  await page.viewport(390, 844);
  const { box, show, pictures } = await openLead("none");

  await show();
  await expect
    .poll(() => dialog()?.querySelector("[role=alert]")?.textContent)
    .toBe("No picture: There is no Chrome on the server to draw it.");
  await click(named(dialog() ?? document.body, "Close"));
  await expect.poll(dialog).toBeNull();
  expect(box()?.value).toBe("");

  // the link drops under the drawing
  draws(() => Promise.reject(new Error("the link dropped")));
  await show();
  await expect
    .poll(() => dialog()?.textContent)
    .toContain("No picture: The server did not answer.");
  await click(named(dialog() ?? document.body, "Add to the message"));
  await expect
    .poll(() => box()?.value)
    .toMatch(/^What I see: .*\nNo picture: The server did not answer\.$/);
  expect(pictures().length).toBe(0);
});

test("shut while the server draws: the late picture opens nothing; two quick presses add it once", async () => {
  await page.viewport(1280, 800);
  const drawing = Promise.withResolvers<void>();
  draws(async () => {
    await drawing.promise;
    return { kind: "drawn", png: point };
  });
  const { tab, box, show, pictures } = await openLead("late");

  await show();
  await click(named(dialog() ?? document.body, "Close"));
  await expect.poll(dialog).toBeNull();
  drawing.resolve();
  // the picture came: what it answers says the human had shut it
  const exit = () => JSON.parse(localStorage.getItem("tinker.exits") ?? "{}");
  await expect.poll(() => exit()["paseo.show.take\tdropped"]).toBeGreaterThan(0);
  expect(tab.resolve(shown)).toBeNull();
  expect(dialog()).toBeNull();
  expect(box()?.value).toBe("");

  await show();
  const add = () => named(dialog() ?? document.body, "Add to the message");
  await expect.poll(() => add()).toHaveProperty("disabled", false);
  const button = add();
  await act(async () => {
    button?.click();
    button?.click();
  });
  await expect.poll(dialog).toBeNull();
  await expect.poll(() => pictures().length).toBe(1);
  expect(box()?.value.split("What I see: ")).toHaveLength(2);
});

test("a chat on no mission shows its agent the same way, from its own menu", async () => {
  await page.viewport(390, 844);
  draws(() => ({ kind: "drawn", png: point }));
  const agent = {
    id: "a1",
    title: "A chat",
    status: "idle",
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: {},
    pendingPermissions: [],
  };
  const entries = JSON.parse(JSON.stringify([{ agent, project: { projectName: "mission" } }]));
  const daemon: Daemon = {
    catalog: async () => [],
    plugins: async () => [],
    invoke: async () => undefined,
    subscribe: () => () => {
      throw new Error("no subscriptions in this test");
    },
    api: () =>
      JSON.parse(JSON.stringify({ workspaces: {}, agents: {}, projects: {}, terminals: {} })),
  };
  const backend = paseo({ store: memoryStore(), go: () => undefined });
  const live = await joined(fakeLink(entries).link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;display:flex;flex-direction:column";
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <div className="flex justify-end">
          <ChatActions agent="a1" />
        </div>
        <ChatBody agent="a1" />
      </ScopeProvider>,
    ),
  );

  await click(host.querySelector<HTMLElement>("summary[aria-label=Agent]") ?? undefined);
  await click(named(host, "Show the agent"));
  await expect.poll(() => dialog()?.querySelector("img")).toBeTruthy();
  expect(host.querySelector("details[open]")).toBeNull();
  await click(named(dialog() ?? document.body, "Add to the message"));
  const box = () => host.querySelector<HTMLTextAreaElement>("[data-composer] textarea")?.value;
  await expect.poll(box).toContain("What I see: ");
  await expect.poll(() => host.querySelectorAll("[data-picture]").length).toBe(1);

  await act(async () => root.unmount());
  host.remove();
  await live.close();
});
