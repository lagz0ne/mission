import { exits } from "@tinkered/cli/test";
import { preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import { paseo } from "@/paseo";
import { Fork, AgentMenu } from "@/paseo/agent-menu";
import { Composer } from "@/paseo/composer";
import type { Daemon } from "@/paseo/daemon";
import { ImportSession } from "@/paseo/resume-screen";

import { fakeLink, joined } from "./paseo-side";

import "@/style.css";

// b-model-touch (the human, 12-23: "The modal selection is actually super slow on touching, and awkward to see it
// react, and the modal doesn't go away when things go touched outside"). On touch, at phone and tablet width, with a
// daemon that takes 2 s to answer a set: a pick shows at once, quiet until the daemon takes it; a refusal goes back
// and says why; a tap outside a popup shuts it and presses nothing under it.

/** An agent as the daemon lists it. */
const entry = (id: string, provider: string, agent: object = {}) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id,
        title: "m: mission/app",
        status: "idle",
        provider,
        workspaceId: "w1",
        cwd: "/repo",
        model: "m1",
        currentModeId: "default",
        availableModes: [
          { id: "default", label: "Default" },
          { id: "plan", label: "Plan" },
        ],
        thinkingOptionId: "high",
        createdAt: "2026-12-11T10:00:00Z",
        updatedAt: "2026-12-11T12:00:00Z",
        requiresAttention: false,
        labels: {},
        pendingPermissions: [],
        ...agent,
      },
      project: { projectName: "mission" },
    }),
  );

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

// each tab opened here closes after its test, also when the test failed: a panel left open would cover the next one
const opens: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of opens.splice(0)) await close();
});

/** A tap with a finger at a point: on what is there (as a finger lands), touch pointer events, then the click. */
async function tapAt(x: number, y: number) {
  const target = document.elementFromPoint(x, y);
  if (!target) throw new Error(`nothing at ${x},${y}`);

  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
  };
  await act(async () => {
    target.dispatchEvent(new PointerEvent("pointerdown", at));
    target.dispatchEvent(new PointerEvent("pointerup", at));
    target.dispatchEvent(new MouseEvent("click", at));
  });
}

/** A tap on the middle of `one`. */
async function tap(one: Element | null | undefined) {
  if (!one) throw new Error("nothing to tap");

  // a sheet that rises, or a panel that grows, is tapped where it comes to rest
  // (not the pending look's pulse, which never ends)
  await Promise.all(
    document
      .getAnimations()
      .filter((each) => each.effect?.getComputedTiming().endTime !== Infinity)
      .map((each) => each.finished.catch(() => undefined)),
  );
  one.scrollIntoView({ block: "nearest" });
  const box = one.getBoundingClientRect();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const there = document.elementFromPoint(x, y);
  if (!there || !(one === there || one.contains(there))) {
    throw new Error(
      `a tap on ${one.outerHTML.slice(0, 80)} lands on ${there?.outerHTML.slice(0, 120)} at ${x},${y} (view ${innerWidth}x${innerHeight})`,
    );
  }
  await tapAt(x, y);
}

/** A tap outside every panel: at the top of the view, where the outside button lies (a backdrop over it on a phone). */
const tapOutside = () => tapAt(innerWidth / 2, 48);

/** The words of `one`; none when it is not there. */
const words = (one: Element | null | undefined) => one?.textContent ?? null;

/** Whether `one` has the quiet pending look. */
const quiet = (one: Element | null | undefined) => one?.hasAttribute("data-pending") ?? false;

/** The model picker, when it is open. */
const picker = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Model"]');

/** The button in `host` whose words are `label`. */
function button(host: Element, label: string) {
  const found = [...host.querySelectorAll("button")].find((one) => one.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

/** An agent's controls on the stand-in daemon, as it says them in the agent's entry. */
type Controls = { model: string; thinkingOptionId: string; currentModeId: string; fast: boolean };

/**
 * A tab with the composers of a1 and a2 and a button outside them, on a daemon that can hold its replies
 * (refusing with `refuse` when it is set) and then tells the agent's new controls, as Paseo's does.
 */
async function opened() {
  const calls: string[] = [];
  const said: Record<string, Controls> = {
    a1: { model: "m1", thinkingOptionId: "high", currentModeId: "default", fast: false },
    a2: { model: "m1", thinkingOptionId: "high", currentModeId: "default", fast: false },
  };
  // late: the daemon takes a set, and its word on the agent waits until the test tells it
  const state = { refuse: "", pressed: 0, late: false };

  const entryOf = (id: string) => {
    const now = said[id] ?? said.a1;
    return entry(id, "claude", {
      model: now?.model,
      thinkingOptionId: now?.thinkingOptionId,
      currentModeId: now?.currentModeId,
      features: [{ type: "toggle", id: "fast", label: "Fast", value: now?.fast ?? false }],
    });
  };

  // each set, as the daemon keeps it: (the agent's controls, the call's args)
  const apply: Record<string, (now: Controls, args: readonly unknown[]) => void> = {
    setAgentModel: (now, args) => Object.assign(now, { model: String(args[1]) }),
    setAgentThinkingOption: (now, args) =>
      Object.assign(now, { thinkingOptionId: String(args[1]) }),
    setAgentMode: (now, args) => Object.assign(now, { currentModeId: String(args[1]) }),
    setAgentFeature: (now, args) => Object.assign(now, { fast: args[2] === true }),
  };
  // Keep sets pending until the test has made the next tap or checked the optimistic state.
  let reply: PromiseWithResolvers<void> | undefined;
  const hold = () => {
    reply = Promise.withResolvers<void>();
    return reply.resolve;
  };

  // A set is refused or kept, then the agent's new controls are told.
  const answer = async (method: string, args: readonly unknown[]) => {
    await reply?.promise;
    if (state.refuse) throw new Error(state.refuse);

    const id = String(args[0]);
    const now = said[id];
    if (now) apply[method]?.(now, args);
    calls.push(`answered ${method}`);
    if (!state.late) fake.tell({ kind: "upsert", entry: entryOf(id) });
    return null;
  };
  const fake = fakeLink([entryOf("a1"), entryOf("a2")], false, {
    call: async (method, args) => {
      if (method === "listProviderSubagents") return { subagents: [] };
      if (method === "listAgentBackgroundWork") return [];

      calls.push(`${method} ${JSON.stringify(args.slice(0, 3))}`);
      if (method === "listProviderModels") return listed;
      return method.startsWith("setAgent") ? answer(method, args) : null;
    },
  });

  // a message the chat sends, in the same line as the calls, so the order shows
  const keep = fake.sent.push.bind(fake.sent);
  fake.sent.push = (...items: string[]) => {
    calls.push(...items.map((one) => `sent ${one}`));
    return keep(...items);
  };
  const backend = paseo({ store: localStorage, go: () => undefined });
  const live = await joined(fake.link, {
    first: () => exits({ store: localStorage }),
    capsules: [backend],
    presets: [preset(backend.daemon, async () => daemon)],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <ScopeProvider scope={live}>
        <button
          type="button"
          data-outside
          className="fixed top-0 right-0 left-0 h-24"
          onClick={() => {
            state.pressed += 1;
          }}
        >
          outside
        </button>
        <div className="flex flex-col gap-4 pt-[75vh] pb-[20vh]">
          <div data-chat="a1">
            <Composer agent="a1" />
          </div>
          <div data-chat="a2">
            <Composer agent="a2" />
          </div>
          <div data-others className="flex justify-center gap-40">
            <Fork agent="a1" message="m-1" />
            <AgentMenu agent="a1" />
            <ImportSession />
          </div>
        </div>
      </ScopeProvider>,
    ),
  );
  const chat = (id: string) => {
    const found = host.querySelector(`[data-chat="${id}"]`);
    if (!(found instanceof HTMLElement)) throw new Error(`no chat ${id}`);
    return found;
  };
  const summary = (id: string) => chat(id).querySelector("[data-controls] > summary");
  const sheet = (id: string) =>
    chat(id).querySelector<HTMLElement>('[data-controls] [role="dialog"]');
  let closed = false;
  const close = async () => {
    if (closed) return;

    closed = true;
    reply?.resolve();
    await act(async () => root.unmount());
    host.remove();
    await live.close();
  };
  opens.push(close);
  return { calls, state, said, hold, host, chat, summary, sheet, close, fake, entryOf };
}

for (const [view, width, height] of [
  ["phone", 390, 844],
  ["tablet", 820, 1180],
] as const) {
  test(`${view}: a tap on a model shows it at once, quiet until the daemon takes it; a second pick wins; an update on the way does not flash the old one; a send goes after the pick`, async () => {
    await page.viewport(width, height);
    const t = await opened();
    const release = t.hold();
    const chip = () => t.summary("a1")?.textContent;
    const pending = () => t.summary("a1")?.hasAttribute("data-pending");
    await expect.poll(chip).toBe("m1");
    await tap(t.summary("a1"));
    await expect.poll(chip).toBe("Model One High");
    const sheet = t.sheet("a1");
    if (!sheet) throw new Error("no settings");

    // a tap on a model: the picker shuts, and the chip and the Model row say the new model at once, quietly
    await tap(sheet.querySelector('button[aria-label="Model"]'));
    await expect.poll(picker).not.toBeNull();
    expect(
      picker()!.querySelector<HTMLSelectElement>('select[aria-label="Permission"]')!.value,
    ).toBe("default");
    await tap(button(picker() ?? document.body, "Model Two"));
    expect(chip()).toBe("Model Two");
    await expect.poll(picker).toBeNull();
    expect(pending()).toBe(true);
    expect(sheet.querySelector('button[aria-label="Model"] [data-pending]')?.textContent).toBe(
      "Model Two",
    );

    await expect.poll(() => t.calls.some((one) => one.startsWith("setAgentModel "))).toBe(true);
    // the daemon says the old model while the pick is on its way: no flash of it
    t.fake.tell({ kind: "upsert", entry: t.entryOf("a1") });
    await new Promise((done) => setTimeout(done, 300));
    expect(chip()).toBe("Model Two");

    // a second pick while the first is on its way: the check is on the first already; it ends on the second
    await tap(sheet.querySelector('button[aria-label="Model"]'));
    await expect.poll(picker).not.toBeNull();
    expect(
      picker()
        ?.querySelector('[data-model] > button[aria-current="true"]')
        ?.getAttribute("aria-label"),
    ).toBe("Model Two");
    await tap(picker()?.querySelector('[role="radio"][aria-label="Model One Low"]'));
    expect(chip()).toBe("Model One Low");
    await expect.poll(picker).toBeNull();

    // a message sent right after it goes once the daemon has the pick (the settings shut first: a tap outside)
    await tapOutside();
    await expect
      .poll(() => t.chat("a1").querySelector<HTMLDetailsElement>("[data-controls]")?.open)
      .toBe(false);
    const box = t.chat("a1").querySelector("textarea");
    if (!box) throw new Error("no box");
    await userEvent.fill(box, "go on");
    await tap(t.chat("a1").querySelector('button[aria-label="Send"]'));
    expect(t.fake.sent).toHaveLength(0);
    release();
    await expect
      .poll(() => t.calls.filter((one) => !one.startsWith("get") && !one.startsWith("list")), {
        timeout: 15_000,
      })
      .toEqual([
        'setAgentModel ["a1","m2",{"expectedProvider":"claude"}]',
        "answered setAgentModel",
        'setAgentModel ["a1","m1",{"expectedProvider":"claude"}]',
        "answered setAgentModel",
        'setAgentThinkingOption ["a1","low",{"expectedProvider":"claude"}]',
        "answered setAgentThinkingOption",
        "sent a1: go on",
      ]);
    // taken: the quiet look goes, the second pick stays
    await expect.poll(pending, { timeout: 5000 }).toBe(false);
    expect(chip()).toBe("Model One Low");

    await t.close();
  });
}

test("thinking, a mode and a feature show at once on a tap; a refusal puts the old one back and says why", async () => {
  await page.viewport(390, 844);
  const t = await opened();
  const accept = t.hold();
  await tap(t.summary("a1"));
  await expect.poll(() => words(t.summary("a1"))).toBe("Model One High");
  const sheet = t.sheet("a1");
  if (!sheet) throw new Error("no settings");

  // each shows at once, quietly, before the daemon answers
  await tap(sheet.querySelector('[role="radio"][aria-label="Low"]'));
  expect(words(sheet.querySelector("[data-thinking] [data-pending]"))).toBe("Low");
  await tap(button(sheet, "Plan"));
  expect(button(sheet, "Plan").getAttribute("aria-pressed")).toBe("true");
  expect(button(sheet, "Plan").hasAttribute("data-pending")).toBe(true);
  const fast = () =>
    sheet.querySelector<HTMLInputElement>('[data-settings-row] input[role="switch"]');
  await tap(fast());
  expect(fast()?.checked).toBe(true);
  expect(quiet(sheet.querySelector("[data-settings-row]"))).toBe(true);
  accept();
  await expect.poll(() => quiet(t.summary("a1")), { timeout: 8000 }).toBe(false);
  expect(t.said.a1).toEqual({
    model: "m1",
    thinkingOptionId: "low",
    currentModeId: "plan",
    fast: true,
  });

  // refused: each goes back to what the agent runs, and says why where the human looks
  t.state.refuse = "the agent moved to another provider";
  const refuseMode = t.hold();
  await tap(button(sheet, "Default"));
  expect(button(sheet, "Default").getAttribute("aria-pressed")).toBe("true");
  refuseMode();
  await expect.poll(() => button(sheet, "Plan").getAttribute("aria-pressed")).toBe("true");
  expect(sheet.textContent).toContain("Not changed: the agent moved to another provider");
  const refuseModel = t.hold();
  await tap(sheet.querySelector('button[aria-label="Model"]'));
  await expect.poll(picker).not.toBeNull();
  await tap(button(picker() ?? document.body, "Model Two"));
  expect(words(t.summary("a1"))).toBe("Model Two");
  refuseModel();
  await expect.poll(() => words(t.summary("a1"))).toBe("Model One Low");
  await expect
    .poll(() => sheet.querySelector('button[aria-label="Model"]')?.nextElementSibling?.textContent)
    .toContain("Not changed:");

  await t.close();
});

test("a mode the daemon took stays pressed while its word on the agent is late: the old one never comes back for a moment", async () => {
  await page.viewport(390, 844);
  const t = await opened();
  t.state.late = true;
  await tap(t.summary("a1"));
  const sheet = t.sheet("a1");
  if (!sheet) throw new Error("no settings");

  const pressed = () =>
    ["Default", "Plan"].filter((one) => button(sheet, one).getAttribute("aria-pressed") === "true");
  await tap(button(sheet, "Plan"));
  await expect.poll(() => t.calls).toContain("answered setAgentMode");
  await expect.poll(() => quiet(t.summary("a1"))).toBe(false);

  // each mode the settings show, from the daemon's answer to well after its word: over the short while a pick is held
  const seen = new Set<string>();
  const look = setInterval(() => seen.add(pressed().join()), 20);
  try {
    await new Promise((done) => setTimeout(done, 2_500));
    t.fake.tell({ kind: "upsert", entry: t.entryOf("a1") });
    await new Promise((done) => setTimeout(done, 1_000));
  } finally {
    clearInterval(look);
  }
  expect([...seen]).toEqual(["Plan"]);
  await t.close();
});

test("a pick made while another is on its way ends on the newer one: a Thinking tap over a model picked with thinking", async () => {
  await page.viewport(390, 844);
  const t = await opened();
  const release = t.hold();

  await tap(t.summary("a1"));
  await expect.poll(() => words(t.summary("a1"))).toBe("Model One High");
  const sheet = t.sheet("a1");
  if (!sheet) throw new Error("no settings");

  // Model One Low (the model, then thinking Low), then High on the Thinking track while the first is on its way
  await tap(sheet.querySelector('button[aria-label="Model"]'));
  await expect.poll(picker).not.toBeNull();
  try {
    await tap(picker()?.querySelector('[role="radio"][aria-label="Model One Low"]'));
    await expect.poll(picker).toBeNull();
    await expect.poll(() => t.calls.some((one) => one.startsWith("setAgentModel "))).toBe(true);
    await tap(sheet.querySelector('[role="radio"][aria-label="High"]'));
    expect(words(t.summary("a1"))).toBe("Model One High");
  } finally {
    release();
  }

  // the daemon ends on High: the older pick's Low is not sent after it
  await expect.poll(() => quiet(t.summary("a1")), { timeout: 8000 }).toBe(false);
  expect(t.said.a1?.thinkingOptionId).toBe("high");
  expect(words(t.summary("a1"))).toBe("Model One High");
  expect(t.calls.filter((one) => one.startsWith("setAgent"))).toEqual([
    'setAgentModel ["a1","m1",{"expectedProvider":"claude"}]',
    'setAgentThinkingOption ["a1","high",{"expectedProvider":"claude"}]',
  ]);
});

for (const [view, width, height] of [
  ["phone", 390, 844],
  ["tablet", 820, 1180],
] as const) {
  test(`${view}: a tap outside shuts the settings and presses nothing under it; a tap inside, or in the model picker over it, does not; each chat's panel sets its own agent`, async () => {
    await page.viewport(width, height);
    const t = await opened();
    const open = (id: string) =>
      t.chat(id).querySelector<HTMLDetailsElement>("[data-controls]")?.open ?? false;
    await tap(t.summary("a1"));
    await expect.poll(() => open("a1")).toBe(true);

    // inside: it stays
    await tap(t.sheet("a1")?.querySelector("h2"));
    expect(open("a1")).toBe(true);
    // the model picker over it: a tap in it, and a tap outside it, are the picker's; the settings stay
    await tap(t.sheet("a1")?.querySelector('button[aria-label="Model"]'));
    await expect.poll(picker).not.toBeNull();
    await tap(picker()?.querySelector('input[aria-label="Search models"]'));
    expect(picker()).not.toBeNull();
    await tapAt(width / 2, 10);
    await expect.poll(picker).toBeNull();
    expect(open("a1")).toBe(true);
    expect(t.state.pressed).toBe(0);

    // outside: it shuts, and the button under the tap is not pressed
    await new Promise((done) => setTimeout(done, 400));
    await tapOutside();
    expect(open("a1")).toBe(false);
    expect(t.state.pressed).toBe(0);
    // shut, a tap outside presses what it lands on again
    await tapOutside();
    expect(t.state.pressed).toBe(1);

    // two chats: each panel sets its own agent
    for (const id of ["a1", "a2"]) {
      await tap(t.summary(id));
      await expect.poll(() => open(id)).toBe(true);
      await tap(button(t.sheet(id) ?? document.body, "Plan"));
      await tapOutside();
      expect(open(id)).toBe(false);
    }
    await expect
      .poll(() => t.calls.filter((one) => one.startsWith("setAgentMode")))
      .toEqual([
        'setAgentMode ["a1","plan",{"expectedProvider":"claude"}]',
        'setAgentMode ["a2","plan",{"expectedProvider":"claude"}]',
      ]);
    expect(t.state.pressed).toBe(1);

    await t.close();
  });
}

test("the other popups made of details shut on a tap outside, and press nothing under it", async () => {
  await page.viewport(820, 1180);
  const t = await opened();
  const others = t.host.querySelector("[data-others]");
  if (!others) throw new Error("no others");

  for (const label of ["Fork from here", "Agent", "Import session"]) {
    const details = others.querySelector(`summary[aria-label="${label}"]`)?.closest("details");
    if (!details) throw new Error(`no ${label}`);

    await tap(details.querySelector("summary"));
    expect(details.open).toBe(true);
    // a tap inside keeps it
    await tap(details.querySelector("summary ~ div, summary ~ form"));
    expect(details.open).toBe(true);
    await tapOutside();
    expect([label, details.open]).toEqual([label, false]);
  }
  expect(t.state.pressed).toBe(0);

  await t.close();
});
