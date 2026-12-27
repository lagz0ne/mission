import { makeTestClock } from "@tinkered/core/testing";
import { act } from "react";
import { expect, onTestFinished, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import { firstStarts } from "@/board/contract";
import { making } from "@/board/new-draft";
import { farDoers, farLeads } from "@/paseo/far";

import {
  click,
  leg,
  memoryStore,
  mission,
  named,
  openMission,
  type DoerGiven,
} from "./mission-screen";
import { testCap } from "./paseo-side";

// doer-controls (the human, 12-22 15:20: "Options for doer are not on the new dialog"): the Actions menu has a Doer
// group under the lead's items. With a doer: open its chat, its mode, model and effort, stop its turn, end it (asks
// first). With none: start one from a small form. A mission whose lead runs on another host: the items are off, with
// why. Each runs `mission doer` through the board's doer.run: a stub here, never a real doer.

/** The open menu (one shutting may still be on its way out). */
const menu = () =>
  document.querySelector<HTMLElement>("[role='menu']:not([data-closed])") ?? document.body;

const items = () =>
  [...menu().querySelectorAll("[role='menuitem']")].map((one) => one.textContent?.trim() ?? "");

const actions = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>("[data-admin-spot] button")].find((one) =>
    one.textContent?.includes("Actions"),
  );

const open = (
  doer?: DoerGiven,
  more: {
    clock?: ReturnType<typeof makeTestClock>;
    farDoer?: boolean;
    host?: string;
    refuses?: string;
    calls?: Record<string, () => unknown>;
    farLeads?: Record<string, string>;
    leadProvider?: string;
    leadModes?: { id: string; label: string }[];
  } = {},
) =>
  openMission("/m/mission/pair", {
    missions: [
      {
        ...mission("pair", [leg("build", "now", "Build the text.")]),
        ...(more.host ? { host: more.host } : {}),
      },
    ],
    ...(more.farLeads ? { farLeads: more.farLeads } : { leads: { pair: "idle" } }),
    ...(doer ? { doers: { pair: doer } } : {}),
    ...(more.refuses ? { doerRefuses: more.refuses } : {}),
    ...(more.calls ? { calls: more.calls } : {}),
    leadProvider: more.leadProvider,
    ...(more.leadModes ? { leadModes: more.leadModes } : {}),
    clock: more.clock,
    farDoer: more.farDoer,
    store: memoryStore(),
  });

test("with a doer, Actions has a Doer group: open its chat, mode, model, effort, stop its turn, end it", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({ status: "running", mode: "auto" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect
    .poll(() => menu().querySelector("[data-doer-items]")?.textContent ?? "")
    .toContain("Doer");
  const doerItems = () =>
    [
      ...(menu().querySelector("[data-doer-items]")?.querySelectorAll("[role='menuitem']") ?? []),
    ].map((one) => one.textContent?.trim() ?? "");
  await expect
    .poll(doerItems)
    .toEqual([
      "Open the doer's chat",
      "PermissionAuto",
      "Modelunknown",
      "Effortunknown",
      "Stop its turn",
      "End the doer",
    ]);
  // two names, never one "Stop": the lead's items keep theirs
  expect(items().filter((one) => one === "Stop")).toHaveLength(1);
});

test("a mode pick runs `mission doer set` with the doer's id: only the modes of the doer cap", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open({ status: "running", mode: "auto" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  const mode = () => menu().querySelector<HTMLElement>("[data-doer-choice='Permission']");
  await expect.poll(mode, { timeout: 10_000 }).not.toBeNull();
  await click(mode());
  const radios = () =>
    [...document.querySelectorAll("[role='menuitemradio']")].map((one) => one.textContent?.trim());
  await expect.poll(radios).toEqual(["Auto", "Accept edits", "Auto review"]);
  await click(
    [...document.querySelectorAll<HTMLElement>("[role='menuitemradio']")].find(
      (one) => one.textContent?.trim() === "Accept edits",
    ),
  );
  await expect
    .poll(() => doerRan)
    .toEqual([
      { command: "set", project: "mission", slug: "pair", id: "doer-pair", mode: "acceptEdits" },
    ]);
});

test("a doer whose provider says its modes: only the cap's modes it takes are offered", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open({
    status: "idle",
    mode: "auto",
    modes: [
      { id: "default", label: "Default" },
      { id: "auto", label: "Auto" },
      { id: "acceptEdits", label: "Accept edits" },
    ],
  });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  const mode = () => menu().querySelector<HTMLElement>("[data-doer-choice='Permission']");
  await expect.poll(mode, { timeout: 10_000 }).not.toBeNull();
  await click(mode());
  // auto-review is a codex mode: not this doer's; default is not in the cap
  await expect
    .poll(() =>
      [...document.querySelectorAll("[role='menuitemradio']")].map((one) =>
        one.textContent?.trim(),
      ),
    )
    .toEqual(["Auto", "Accept edits"]);
});

test("End the doer asks first, Keep in focus; Keep runs nothing, End runs mission doer stop", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open({ status: "running" });
  onTestFinished(close);

  const end = async () => {
    await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
    await click(actions(element));
    await expect.poll(() => named(menu(), "End the doer"), { timeout: 10_000 }).toBeDefined();
    await click(named(menu(), "End the doer"));
  };
  const asking = () => document.querySelector<HTMLElement>("[data-doer-end]");

  await end();
  await expect.poll(() => asking()?.textContent ?? "").toContain("End the doer of mission/pair?");
  await expect.poll(() => document.activeElement?.textContent?.trim()).toBe("Keep");
  await click(named(asking() ?? document.body, "Keep"));
  await expect.poll(asking).toBeNull();
  expect(doerRan).toEqual([]);

  await end();
  await expect.poll(asking).not.toBeNull();
  await click(named(asking() ?? document.body, "End the doer"));
  await expect
    .poll(() => doerRan)
    .toEqual([{ command: "stop", project: "mission", slug: "pair", id: "doer-pair" }]);
  // the yes shuts the question, though the doer is still there
  await expect.poll(asking).toBeNull();
});

// B3 (the lead, 12-22; the command line's doer-rest): a doer at rest (closed: its turn ended, Paseo let it go) is the doer
// until it is archived. Actions offer its items, not Start
test("a doer at rest is the doer: Actions offer open, mode, model, effort and End, not Start; a set goes to it", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open({ status: "closed", mode: "auto" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  const doerItems = () => [
    ...(menu().querySelector("[data-doer-items]")?.querySelectorAll("[role='menuitem']") ?? []),
  ];
  await expect
    .poll(() => doerItems().map((one) => one.textContent?.trim() ?? ""), { timeout: 10_000 })
    .toEqual([
      "Open the doer's chat",
      "PermissionAuto",
      "Modelunknown",
      "Effortunknown",
      "Stop its turn",
      "End the doer",
    ]);
  const item = (name: string) => doerItems().find((one) => one.textContent?.trim() === name);
  expect(item("Open the doer's chat")?.hasAttribute("data-disabled")).toBe(false);
  expect(item("Open the doer's chat")?.getAttribute("title")).toBeNull();
  // no turn to stop
  expect(item("Stop its turn")?.hasAttribute("data-disabled")).toBe(true);
  expect(named(menu(), "Start a doer")).toBeUndefined();

  const mode = () => menu().querySelector<HTMLElement>("[data-doer-choice='Permission']");
  await click(mode());
  await expect
    .poll(() => [...document.querySelectorAll("[role='menuitemradio']")].length)
    .toBeGreaterThan(0);
  await click(
    [...document.querySelectorAll<HTMLElement>("[role='menuitemradio']")].find(
      (one) => one.textContent?.trim() === "Accept edits",
    ),
  );
  await expect
    .poll(() => doerRan)
    .toEqual([
      { command: "set", project: "mission", slug: "pair", id: "doer-pair", mode: "acceptEdits" },
    ]);
});

test("End on a doer at rest asks, then runs mission doer stop with its id", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open({ status: "closed", mode: "auto" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "End the doer"), { timeout: 10_000 }).toBeDefined();
  await click(named(menu(), "End the doer"));
  const asking = () => document.querySelector<HTMLElement>("[data-doer-end]");
  await expect.poll(asking).not.toBeNull();
  await click(named(asking() ?? document.body, "End the doer"));
  await expect
    .poll(() => doerRan)
    .toEqual([{ command: "stop", project: "mission", slug: "pair", id: "doer-pair" }]);
});

/** Opens Actions, then Start a doer: its form, once it shows. */
const startForm = async (element: HTMLElement) => {
  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "Start a doer"), { timeout: 10_000 }).toBeDefined();
  await click(named(menu(), "Start a doer"));
  await expect.poll(startShown).not.toBeNull();
};

const startShown = () => document.querySelector<HTMLElement>("[data-doer-start]");

/** Clicks the start form's Start. */
const startGo = () => click(named(startShown() ?? document.body, "Start"));

test("Actions cannot start another doer while New mission still owns setup", async () => {
  const { element, tab, doerRan, close } = await open();
  onTestFinished(close);
  const state = tab.controller(making);
  const key = { project: "mission", slug: "pair" };
  const active = {
    ...key,
    since: 0,
    step: "lead" as const,
    took: [],
    failed: false,
    said: null,
    slow: false,
  };
  await act(async () => state.set(active));
  await expect.poll(() => actions(element)).toBeDefined();
  await click(actions(element));
  await expect.poll(items).toContain("New mission is setting up the doer.");
  expect(items()).not.toContain("Start a doer");

  const finish = {
    ...key,
    lead: "lead-pair",
    workspace: "w1",
    created: "",
    known: [],
    goal: "Build",
    doer: {},
    messageId: "test",
  };
  await act(async () =>
    state.set({ ...active, step: "doer", failed: true, finish: { ...finish, check: true } }),
  );
  await expect.poll(items).toContain("Doer start unconfirmed. Check in New mission.");
  expect(items()).not.toContain("Start a doer");

  await act(async () => state.set(null));
  await expect.poll(items).toContain("Start a doer");
  expect(menu().querySelector("[data-doer-items]")?.textContent).toContain("No doer");
  expect(doerRan).toEqual([]);
});

test("with no doer, Start a doer opens a form: Start runs mission doer start, with the cap's first mode", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open();
  onTestFinished(close);

  await startForm(element);
  const modes = [...(startShown()?.querySelectorAll("select[name='mode'] option") ?? [])].map(
    (one) => one.textContent,
  );
  // the command line's default first: the doer's provider is the config's while no model is picked
  expect(modes[0]).toBe("Auto");

  startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
  await userEvent.keyboard("Build the text.");
  await startGo();
  await expect
    .poll(() => doerRan)
    .toEqual([
      {
        command: "start",
        project: "mission",
        slug: "pair",
        brief: "Build the text.",
      },
    ]);
  await expect.poll(startShown).toBeNull();
});

test("a typed brief stays over a shut start form, checked again as it opens; once started it goes", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open();
  onTestFinished(close);
  const brief = () =>
    startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']") ??
    document.createElement("textarea");

  // a kept brief that starts with -- does not go after a shut, with no edit
  await startForm(element);
  brief().focus();
  await userEvent.keyboard("--x");
  await userEvent.keyboard("{Escape}");
  await expect.poll(startShown).toBeNull();
  await startForm(element);
  expect(brief().value).toBe("--x");
  await startGo();
  expect(brief().validationMessage).toContain("cannot start with --");
  expect(doerRan).toEqual([]);

  brief().focus();
  await userEvent.keyboard("{Control>}a{/Control}Keep this.");

  // shut (as a daemon drop folds it): opened again, the brief is there
  await userEvent.keyboard("{Escape}");
  await expect.poll(startShown).toBeNull();
  await startForm(element);
  expect(startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.value).toBe(
    "Keep this.",
  );

  // started: the next form is blank
  await startGo();
  await expect
    .poll(() => doerRan)
    .toEqual([{ command: "start", project: "mission", slug: "pair", brief: "Keep this." }]);
  await expect.poll(startShown).toBeNull();
  await startForm(element);
  expect(startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.value).toBe(
    "",
  );
});

test("the start form does not go with no brief, spaces alone, or a brief that starts with --", async () => {
  await browser.viewport(1440, 900);
  const { element, doerRan, close } = await open();
  onTestFinished(close);

  await startForm(element);
  await startGo();
  expect(doerRan).toEqual([]);
  const brief = startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']");
  brief?.focus();
  await userEvent.keyboard("   ");
  await startGo();
  expect(doerRan).toEqual([]);
  expect(startShown()).not.toBeNull();
  // mission doer would read it as an option
  await userEvent.keyboard("{Control>}a{/Control}--- a rule");
  await startGo();
  expect(doerRan).toEqual([]);
  expect(brief?.validationMessage).toContain("cannot start with --");
});

test("the start form's efforts are the chosen model's: another model starts on the default effort", async () => {
  await browser.viewport(1440, 900);
  const listed = {
    provider: "claude",
    models: [
      {
        provider: "claude",
        id: "m1",
        label: "Model One",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "high", label: "High" },
        ],
      },
      { provider: "claude", id: "m2", label: "Model Two" },
    ],
    fetchedAt: "t1",
    requestId: "r1",
  };
  const { element, doerRan, close } = await open(undefined, {
    calls: { listProviderModels: () => listed },
    // the lead's provider takes auto and acceptEdits, not codex's auto-review
    leadModes: [
      { id: "auto", label: "Auto" },
      { id: "acceptEdits", label: "Accept edits" },
    ],
  });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "Start a doer"), { timeout: 10_000 }).toBeDefined();
  await click(named(menu(), "Start a doer"));
  const form = () => document.querySelector<HTMLElement>("[data-doer-start]");
  const options = (name: string) =>
    [...(form()?.querySelectorAll(`select[name='${name}'] option`) ?? [])].map(
      (one) => one.textContent,
    );
  const select = (name: string) =>
    form()?.querySelector<HTMLSelectElement>(`select[name='${name}']`) ?? undefined;
  await expect.poll(() => options("model")).toEqual(["The default", "Model One", "Model Two"]);
  // the default model: only the default effort, never another model's
  expect(options("effort")).toEqual(["The default"]);

  await userEvent.selectOptions(select("mode")!, "acceptEdits");
  await userEvent.selectOptions(select("model") ?? document.body, "m1");
  await expect.poll(() => options("effort")).toEqual(["The default", "Low", "High"]);
  // A model pick keeps the permission the person already chose.
  expect(select("mode")!.value).toBe("acceptEdits");
  expect(options("mode")).toEqual(["Auto", "Accept edits"]);
  await userEvent.selectOptions(select("mode") ?? document.body, "acceptEdits");
  await userEvent.selectOptions(select("effort") ?? document.body, "high");
  await userEvent.selectOptions(select("model") ?? document.body, "m2");
  await expect.poll(() => options("effort")).toEqual(["The default"]);

  form()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
  await userEvent.keyboard("Build it.");
  await click(named(form() ?? document.body, "Start"));
  await expect
    .poll(() => doerRan)
    .toEqual([
      {
        command: "start",
        project: "mission",
        slug: "pair",
        brief: "Build it.",
        model: "claude/m2",
        // the mode chosen stays over the change of model: the modes are the provider's
        mode: "acceptEdits",
      },
    ]);
});

test("a refusal says the command's words in the said box, and keeps the brief", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open(undefined, { refuses: "the doer cap says no" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "Start a doer"), { timeout: 10_000 }).toBeDefined();
  await click(named(menu(), "Start a doer"));
  const form = () => document.querySelector<HTMLElement>("[data-doer-start]");
  await expect.poll(form).not.toBeNull();
  form()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
  await userEvent.keyboard("Build it.");
  await click(named(form() ?? document.body, "Start"));
  await expect
    .poll(() => element.querySelector("[data-admin-said]")?.textContent ?? "")
    .toContain("the doer cap says no");

  // refused: the brief is kept, opened again it is there
  await startForm(element);
  expect(form()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.value).toBe(
    "Build it.",
  );
});

test("a mission whose lead runs on another host: the doer items are off, and say why", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open(undefined, { host: "far", farLeads: { pair: "idle" } });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  const off = () => menu().querySelector<HTMLElement>("[data-doer-off]");
  await expect
    .poll(() => off()?.textContent ?? "")
    .toContain("The lead runs on far: mission doer runs a doer at home only for now.");
  expect(
    off()?.getAttribute("aria-disabled") ?? off()?.getAttribute("data-disabled"),
  ).not.toBeNull();
  expect(named(menu(), "Start a doer")).toBeUndefined();
});

test("on a phone, Actions has the Doer group too", async () => {
  await browser.viewport(393, 852);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "Open the doer's chat"), { timeout: 10_000 }).toBeDefined();
  expect(named(menu(), "End the doer")).toBeDefined();
});

test("narrow, with the brief over the chat: Open the doer's chat brings the chat pane back, the doer full screen in it", async () => {
  // below 58rem of mission the chat lies over its brief; the top bar's toggle shows the brief
  await browser.viewport(820, 900);
  const { element, close } = await open({ status: "running" });
  onTestFinished(close);

  const pane = () => element.querySelector<HTMLElement>("[data-chat-pane]");
  await expect
    .poll(() => element.querySelector<HTMLElement>("button[aria-label='The brief']"), {
      timeout: 10_000,
    })
    .not.toBeNull();
  await click(element.querySelector<HTMLElement>("button[aria-label='The brief']"));
  await expect.poll(() => pane()?.hasAttribute("data-aside")).toBe(true);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect.poll(() => named(menu(), "Open the doer's chat"), { timeout: 10_000 }).toBeDefined();
  await click(named(menu(), "Open the doer's chat"));
  await expect.poll(() => pane()?.hasAttribute("data-aside")).toBe(false);
  await expect
    .poll(() => element.querySelector("[data-chat-pane] [data-doer-full]"))
    .not.toBeNull();
});

test("on a short screen the start form scrolls inside the window, so Start stays in reach", async () => {
  // a phone on its side
  await browser.viewport(844, 390);
  const { element, close } = await open();
  onTestFinished(close);

  await startForm(element);
  const box = startShown()?.getBoundingClientRect();
  expect(box?.height ?? Infinity).toBeLessThanOrEqual(390);
  expect(getComputedStyle(startShown() ?? document.body).overflowY).toBe("auto");
});

test("a lead found on a linked host before its ledger names one: the doer items are off, with why", async () => {
  await browser.viewport(1440, 900);
  const { element, close } = await open(undefined, { farLeads: { pair: "idle" } });
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  await expect
    .poll(() => menu().querySelector("[data-doer-off]")?.textContent ?? "", { timeout: 10_000 })
    .toContain("The lead runs on");
  expect(named(menu(), "Start a doer")).toBeUndefined();
});

test("the doer's Model list leaves out an id with a slash: mission doer set refuses it", async () => {
  await browser.viewport(1440, 900);
  const listed = {
    provider: "claude",
    models: [
      { provider: "claude", id: "m1", label: "Model One" },
      { provider: "claude", id: "org/m9", label: "Model Nine" },
    ],
    fetchedAt: "t1",
    requestId: "r1",
  };
  const { element, close } = await open(
    { status: "idle" },
    { calls: { listProviderModels: () => listed } },
  );
  onTestFinished(close);

  await expect.poll(() => actions(element), { timeout: 10_000 }).toBeDefined();
  await click(actions(element));
  const model = () => menu().querySelector<HTMLElement>("[data-doer-choice='Model']");
  await expect
    .poll(() => model()?.hasAttribute("data-disabled") === false, { timeout: 10_000 })
    .toBe(true);
  await click(model());
  await expect
    .poll(() =>
      [...document.querySelectorAll("[role='menuitemradio']")].map((one) =>
        one.textContent?.trim(),
      ),
    )
    .toEqual(["Model One"]);
});

for (const width of [390, 1400]) {
  test("Actions starts one remote doer beside a far lead at " + width, async () => {
    await browser.viewport(width, width === 390 ? 844 : 900);
    const { element, doerRan, close, routed } = await openMission("/m/mission/pair", {
      missions: [{ ...mission("pair", [leg("build", "now", "Review the layout")]), host: "far" }],
      farLeads: { pair: "idle" },
      farDoer: true,
      fill: true,
      timelines: { "far-pair": [] },
      store: memoryStore(),
    });
    onTestFinished(close);
    await startForm(element);

    startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
    await userEvent.keyboard("Review the phone layout.");
    expect(startShown()?.textContent).toContain("mission/pair on far");
    await expect.poll(() => routed).toContain("listProviderModels srv-far");

    if (import.meta.env.VITE_SHOT) {
      await browser.screenshot({ path: `../../.shots/far-actions-${width}.png` });
    }
    await startGo();
    await expect
      .poll(() => doerRan)
      .toEqual([
        { command: "start", project: "mission", slug: "pair", brief: "Review the phone layout." },
      ]);
  });
}

test("an unconfirmed remote doer start leaves Actions watching the roster instead of offering Start again", async () => {
  const { element, close, doerRan, server } = await open(undefined, {
    host: "far",
    farLeads: { pair: "idle" },
    farDoer: true,
    refuses: "reply lost",
  });
  onTestFinished(close);
  await startForm(element);

  startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
  await userEvent.keyboard("Review the layout");
  await startGo();
  await expect.poll(startShown).toBeNull();

  await click(actions(element));
  await expect
    .poll(() => menu().querySelector("[data-doer-off]")?.textContent)
    .toContain("Waiting for confirmation");
  expect(named(menu(), "Start a doer")).toBeUndefined();
  expect(doerRan).toHaveLength(1);

  const far = server.resolve(farLeads.where({})).get()[0];
  if (!far) throw new Error("missing lead");
  const labels = { ...far.agent.labels, role: "doer", "paseo.parent-agent-id": far.agent.id };
  const agent = { ...far.agent, labels, id: "remote-doer" };

  server.controller(farDoers).set({ ...far, agent });
  await expect.poll(items).toContain("End the doer");

  // The lead ends the confirmed doer elsewhere. A fresh start should be available.
  server.controller(farDoers).delete({ id: agent.id });
  await expect.poll(items).toContain("Start a doer");
  expect(doerRan).toHaveLength(1);
});

test("a far lead going offline closes the remote doer form without starting anything", async () => {
  const { element, close, doerRan, farOut } = await open(undefined, {
    host: "far",
    farLeads: { pair: "idle" },
    farDoer: true,
  });
  onTestFinished(close);
  await startForm(element);
  farOut();

  await expect.poll(startShown).toBeNull();
  expect(doerRan).toEqual([]);
});

test("a lost start can be cleared after two minutes without sending another start", async () => {
  const clock = makeTestClock({ now: Date.now() });
  const { element, close, doerRan } = await open(undefined, {
    clock,
    host: "far",
    farLeads: { pair: "idle" },
    farDoer: true,
    refuses: "reply lost",
  });
  onTestFinished(close);
  await startForm(element);
  startShown()?.querySelector<HTMLTextAreaElement>("textarea[name='brief']")?.focus();
  await userEvent.keyboard("Check the server");
  await startGo();
  await expect.poll(startShown).toBeNull();

  await click(actions(element));
  await expect.poll(() => menu().textContent).toContain("Waiting for confirmation");
  await act(async () => clock.advance(119_999));
  expect(items()).not.toContain("Clear wait");
  await act(async () => clock.advance(1));
  await expect.poll(items).toContain("No doer seen. Check the server, then try again");

  expect(items()).not.toContain("Start a doer");
  await click(named(menu(), "Clear wait"));
  await expect.poll(() => named(menu(), "Clear wait")).toBeUndefined();
  await click(actions(element));
  await expect.poll(items).toContain("Start a doer");
  expect(doerRan).toHaveLength(1);
});

test("a reload between the lead and doer leaves manual setup available", async () => {
  const before = await open();
  await act(async () =>
    before.tab.controller(making).set({
      project: "mission",
      slug: "pair",
      since: 0,
      step: "doer",
      took: [],
      failed: false,
      said: null,
      slow: false,
    }),
  );
  await before.close();
  const after = await open();

  onTestFinished(after.close);
  const key = { project: "mission", slug: "pair" };
  after.server.controller(firstStarts).set(key);

  await expect.poll(() => actions(after.element)).toBeDefined();
  await click(actions(after.element));
  await expect.poll(items).toContain("New mission is setting up the doer.");
  expect(items()).not.toContain("Start a doer");

  after.server.controller(firstStarts).delete(key);
  await expect.poll(items).toContain("Start a doer");

  expect(menu().querySelector("[data-doer-items]")?.textContent).toContain("No doer");
  expect(after.doerRan).toEqual([]);
});

test.each([true, false])(
  "permission at start keeps Plan when the model changes to the Codex lead (read-only offered: %s)",
  async (allowed) => {
    const original = testCap.modes;
    testCap.modes = [...original, "plan", ...(allowed ? ["read-only"] : [])];
    onTestFinished(() => {
      testCap.modes = original;
    });
    const { element, doerRan, close } = await open(undefined, {
      leadProvider: "codex",
      leadModes: [
        { id: "auto-review", label: "Auto review" },
        { id: "read-only", label: "Read only" },
      ],
      calls: {
        listProviderModels: () => ({
          provider: "codex",
          models: [{ id: "m1", label: "One", provider: "codex" }],
          fetchedAt: "t1",
          requestId: "r1",
        }),
      },
    });
    onTestFinished(close);

    await startForm(element);
    const form = () => document.querySelector<HTMLElement>("[data-doer-start]")!;
    const field = (name: string) =>
      form().querySelector<HTMLSelectElement>("select[name=" + name + "]")!;
    await expect.poll(() => field("mode").textContent).toContain("plan");
    await userEvent.selectOptions(field("mode"), "plan");
    await userEvent.selectOptions(field("model"), "m1");
    if (!allowed) {
      expect(field("mode").value).toBe("");
      expect(field("mode").validity.valueMissing).toBe(true);
      await userEvent.selectOptions(field("model"), "");
      expect(field("mode").value).toBe("plan");
      return;
    }
    expect(field("mode").value).toBe("read-only");

    form().querySelector<HTMLTextAreaElement>("textarea[name=brief]")!.focus();
    await userEvent.keyboard("Build it.");
    await click(named(form(), "Start"));
    await expect.poll(() => doerRan[0]).toMatchObject({ mode: "read-only", model: "codex/m1" });
  },
);
