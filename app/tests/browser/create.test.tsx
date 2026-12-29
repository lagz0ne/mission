import { startRefusal } from "@repo/shared/doer-slots.ts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { makeTestClock, memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";

import "@/style.css";

import { board } from "@/board";
import { boardApi, missions, type FirstView, type Mission, type Ran } from "@/board/contract";
import { NewMission } from "@/board/life";
import {
  completeDraft,
  making,
  blankDraft,
  newDraft,
  editDraft,
  freshNew,
} from "@/board/new-draft";
import {
  awaitingDoer,
  failWords,
  newMission,
  newRefused,
  openAnyway,
  setNewOpen,
  waitStep,
} from "@/board/new-mission";
import { moveToMission } from "@/chats/scratch-move";
import { paseo } from "@/paseo";
import { bridge } from "@/paseo/bridge";
import { agents } from "@/paseo/chat";
import type { Daemon } from "@/paseo/daemon";
import { farDoers, farLeads, farReach } from "@/paseo/far";
import { loadHosts } from "@/paseo/hosts";
import { shell } from "@/shell";
import { Desk } from "@/shell/keys";

import { firstSide } from "./first-doer";
import { optionOf } from "./option";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

// Bug b-create (the human, 12-14): "the menu to create will be very stubborn till I fed up and close that myself. And
// actually, without the dialog, I can't even navigate to the newly created mission." A mission made goes: the dialog
// shuts and the app opens its chat; the dialog opens again blank.
// Bug b-create-menu (the human, 12-14): "wait till the state is ready, can show the loading state, and exposing the
// underneath logic to make the progress, so user knows what to expect". The dialog stays with the steps it can see:
// mission new ran, its lead is in Paseo, its ledger is on the board; then it opens the mission.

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

/** What the server says when the least busy pick can still land on a server that is switched off. */
const switchedOff =
  "Old Mac was switched off, but Mission can still pick it. Choose Home or a server.";

const asked: string[] = [];

/** What the doer commands were asked (doer.run, a stub). */
const doerAsked: object[] = [];

/** The daemon calls a test made that the fake takes (a message to an agent), as "<method> <args>". */
const daemonCalls: string[] = [];
const routes: (string | undefined)[] = [];

/** The answers `mission new` holds back, by slug: a slug that starts "held-" waits until the test answers it. */
const held = new Map<string, (ran: Ran) => void>();

/** A lead as the daemon lists it. */
const lead = (slug: string) =>
  JSON.parse(
    JSON.stringify({
      agent: {
        id: `lead-${slug}`,
        title: `m: mission/${slug}`,
        status: "running",
        provider: "claude",
        workspaceId: "w1",
        cwd: "/repo",
        createdAt: "2026-12-14T10:00:00Z",
        updatedAt: "2026-12-14T10:00:00Z",
        labels: { role: "lead", project: "mission", mission: slug, gen: "1" },
        pendingPermissions: [],
      },
      project: { projectName: "mission" },
    }),
  );

/** A mission as the board has it once its ledger has a line: no road yet. */
const row = (slug: string): Mission => ({
  project: "mission",
  slug,
  legs: [],
  state: "next",
  last: "2026-12-14T10:00:00Z",
  focus: { leg: "", text: "", more: 0 },
});

// Generate real first-doer refusals from the CLI. Extra text is not a confirmed preflight failure.
function refusal(slug: string) {
  // the older command the app may be pinned to: three doers at most, in its own words
  if (slug === "auto-far-cap") {
    return `mission: mission/${slug} has 3 doers (ab01234, cd56789, ef01234): at most 3. Stop one first: mission doer stop mission/${slug} --id <id>\n`;
  }
  const counts: Record<string, number> = {
    "retry-start": 1,
    "retry-start-two": 2,
    "auto-far-cap-four": 4,
    "auto-far-cap-five": 5,
  };
  const live = ["ab01234", "cd56789", "ef01234", "gh56789", "ij01234"]
    .slice(0, counts[slug] ?? 3)
    .map((id) => ({ id, createdAt: "" }));
  const extra = slug === "nodoer-unknown" ? " (outcome unknown)" : "";
  return `mission: ${startRefusal("mission/" + slug, live)}${extra}\n`;
}

/** Each command's own words at the doer limit, shown plainly: the older "at most 3", the newer next place or "at most 5". */
const capSaid: Record<string, string> = {
  "auto-far-cap": "has 3 doers (ab01234, cd56789, ef01234): at most 3.",
  "auto-far-cap-four": 'has four doers: start a fifth with --fifth "<why>"',
  "auto-far-cap-five": "has 5 doers (ab01234, cd56789, ef01234, gh56789, ij01234): at most 5.",
};

let enableLeast = true;
let enableFarDoer = true;
let buildStatus = "online";
let lastTarget: string | undefined;

/** What the server reads of Mission's own first doer, by slug; "down": it does not answer. None: there is none. */
const firsts = new Map<string, FirstView | "down">();

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.create.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.create.detail",
      input: boardApi["mission.read"].input,
      run: (_, { input }) =>
        input.slug.startsWith("auto-far")
          ? ({ kind: "found", ...input, legs: [], host: "Build Mac" } as const)
          : ["auto-locked", "auto-corrected"].includes(input.slug)
            ? ({ kind: "found", ...input, legs: [] } as const)
            : ({ kind: "missing" } as const),
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.create.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    "mission.page": operation({
      label: "test.create.page",
      input: boardApi["mission.page"].input,
      run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
    }),
    "projects.read": operation({
      label: "test.create.projects",
      input: boardApi["projects.read"].input,
      run: () => ({
        projects: [{ name: "mission", dir: "/dev/mission" }],
        parent: "/dev",
        least: enableLeast,
        farDoer: enableFarDoer,
      }),
    }),
    "project.add": operation({
      label: "test.create.addProject",
      input: boardApi["project.add"].input,
      run: (_, { input }) => ({ kind: "added", name: input.name, dir: input.dir }) as const,
    }),
    // as `mission doer start` answers (a stub: no real doer); a slug that starts "nodoer-" is refused
    ...firstSide((slug) => {
      const view = firsts.get(slug) ?? { kind: "none" };
      if (view === "down") throw new Error("the server is down");
      return view;
    }),
    "doer.run": operation({
      label: "test.create.doer",
      input: boardApi["doer.run"].input,
      run: (_, { input }) => {
        doerAsked.push(input);
        if (input.slug === "empty-reply") {
          return { kind: "ran", code: 0, out: "", err: "" } as const;
        }

        if (input.slug === "late-reply") {
          return new Promise<Ran>((done) => held.set(input.slug, done));
        }
        if (["unknown-start", "auto-far-lost"].includes(input.slug)) {
          return { kind: "failed", why: "wire lost" } as const;
        }

        if (
          /^(nodoer-|auto-far-cap)/.test(input.slug) ||
          (input.slug.startsWith("retry-start") && doerAsked.length === 1)
        ) {
          return { kind: "ran", code: 1, out: "", err: refusal(input.slug) } as const;
        }
        return {
          kind: "ran",
          code: 0,
          out: `doer doer-${input.slug} of ${input.project}/${input.slug}: model claude, effort high, mode auto\n`,
          err: "",
        } as const;
      },
    }),
    "mission.run": operation({
      label: "test.create.run",
      input: boardApi["mission.run"].input,
      run: async (_, { input }) => {
        lastTarget = input.host;
        const flags = () => `${input.long ? " --long" : ""}${input.main ? " --main" : ""}`;
        asked.push(
          `${input.command} ${input.project}/${input.slug} ${JSON.stringify(input.goal)}${flags()}${input.least ? " automatic" : ""}`,
        );

        if (input.slug.startsWith("held-")) {
          return new Promise<Ran>((done) => held.set(input.slug, done));
        }
        if (input.slug === "preassigned") {
          return {
            kind: "ran",
            code: 0,
            out: "lead",
            err: "",
            first: { kind: "ran", code: 0, out: "doer d1 of mission/preassigned: ok", err: "" },
          } as const;
        }
        if (input.slug === "auto-taken") {
          return {
            kind: "ran",
            code: 1,
            err: "",
            out: 'mission/auto-taken has a lead: abc1234 (idle) in workspace "Roadmap".\nTalk to it: mission send mission/auto-taken "...". Do not start a second lead.\n',
          } as const;
        }
        if (input.slug === "auto-off") return { kind: "failed", why: switchedOff } as const;
        if (input.slug === "boom") throw new Error("the server fell over");

        if (input.least) {
          return {
            kind: "ran",
            code: 0,
            out: "",
            err: "host: Wrong server (progress only)",
          } as const;
        }
        const answer: Ran = { kind: "ran", code: 0, out: "lead-9\n", err: "Using workspace w1\n" };
        return answer;
      },
    }),
  },
});

/** The stand-in server with one mission, and a tab with the New mission button at "/"; its clock is the test's. */
async function mount(
  more: ReturnType<typeof preset>[] = [],
  go: (href: string, history: ReturnType<typeof createMemoryHistory>) => void = (href, history) =>
    history.push(href),
  keys = false,
  farModel = "m1",
) {
  // the daemon's calls: a message to an agent is kept (sendAgentMessage); any other call is refused, as before
  const modelOf = (via?: string) => (via ? farModel : "m1");
  const fake = fakeLink([], false, {
    call: async (method, args, via) => {
      if (method === "listHosts") {
        return {
          self: { label: "home" },
          hosts: [
            {
              registrationId: "build",
              serverId: "far-id",
              label: "Build Mac",
              status: buildStatus,
            },
          ],
        };
      }
      if (method === "listProviderModels") {
        return {
          provider: "claude",
          models: [
            {
              provider: "claude",
              id: modelOf(via),
              label: "One",
              thinkingOptions: [{ id: "high", label: "High" }],
            },
          ],
          fetchedAt: "t1",
          requestId: "r1",
        };
      }
      if (method === "buildAgentForkContext") {
        daemonCalls.push(method);
        return { attachment: { name: "original.txt" } };
      }
      if (method === "archiveAgent") {
        daemonCalls.push(`${method} ${JSON.stringify(args)}`);
        return;
      }

      const other = () => {
        if (method === "createProjectDirectory") return { directoryPath: "/dev/journal" };
        throw new Error("no calls in this test");
      };
      if (method !== "sendAgentMessage") return other();
      const target = () => (via ? via + " " + String(args[0]) : JSON.stringify(args));
      daemonCalls.push(`${method} ${target()}`);
      routes.push(via);
      // a lead of a slug that starts "untold-" does not take the message, as one Paseo cannot reach
      const drops = (id: unknown) =>
        daemonCalls.length === 1 &&
        typeof id === "string" &&
        ["lead-retry-tell", "lead-scratch", "lead-closed"].includes(id);
      if (drops(args[0])) {
        throw new Error("connection lost");
      }
      const unavailable = () =>
        String(args[0]).startsWith("lead-untold-") ||
        (args[0] === "lead-auto-far-drop" && daemonCalls.includes("buildAgentForkContext"));
      if (unavailable()) throw new Error("Paseo is down");
      return undefined;
    },
  });
  const paseoSide = serverSide(fake.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  server.controller(missions).set({
    project: "mission",
    slug: "app",
    legs: [],
    state: "next",
    last: "2026-12-11T12:00:00Z",
    focus: { leg: "", text: "", more: 0 },
  });

  const history = createMemoryHistory({ initialEntries: ["/"] });
  const backend = paseo({ store: localStorage, go: (href) => go(href, history) });
  const clock = makeTestClock({ now: Date.now() });
  const tab = await createScope({
    clock,
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...tabSide(),
      board.api({ remote: memory.client }),
      shell(),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon), ...more],
  }).ready;

  const root = createRootRoute({
    component: keys
      ? () => (
          <Desk>
            <NewMission />
          </Desk>
        )
      : NewMission,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
    ]),
    history,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () =>
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    ),
  );
  return { server, tab, router, element, page, fake, clock };
}

const open = async (element: HTMLElement) => {
  const trigger = element.querySelector<HTMLElement>('[aria-label="New mission"]');
  if (!trigger) throw new Error("no New mission button");
  await act(async () => trigger.click());
};

// the mission's form (the New project form sits above it once it loads)
const form = () =>
  document.querySelector<HTMLFormElement>('[data-slot="dialog-content"] form:has([name="slug"])');

const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]');

/** Each step the dialog shows, as `<step> <state>`. */
const steps = () =>
  [...(dialog()?.querySelectorAll<HTMLElement>("[data-step]") ?? [])].map(
    (one) => `${one.dataset.step} ${one.dataset.state}`,
  );

/** A button of the dialog by its words. */
const button = (name: string) =>
  [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (one) => one.textContent?.trim() === name,
  );

const click = async (one: HTMLElement | null | undefined) => {
  if (!one) throw new Error("nothing to click");
  await act(async () => one.click());
};

// Base UI marks the popup closed before waiting for its exit animations to unmount it.
const dialogGone = async () => {
  await expect.poll(() => dialog()?.hasAttribute("data-closed") ?? true).toBe(true);
  const popup = dialog();
  if (popup) {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(popup.getAnimations().map((animation) => animation.finished));
  }
  await expect.poll(dialog).toBeNull();
};

const closeDialog = async () => {
  await click(button("Close"));
  await dialogGone();
};

async function fill(box: HTMLFormElement | null, slug: string, goal: string) {
  const goalBox = box?.querySelector<HTMLTextAreaElement>('[name="goal"]');
  if (!box || !goalBox) throw new Error("no fields");

  await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
  await userEvent.fill(goalBox, goal);

  await act(async () => box.requestSubmit());
}

test("a mission made: the dialog shows each step, waits for its lead and the board, then opens its chat; again blank", async () => {
  const { server, tab, router, element, page, fake } = await mount();

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect
    .poll(() => form()?.querySelector("select")?.value, { timeout: 10_000 })
    .toBe("mission");
  await fill(form(), "fresh", "a goal");

  // mission new ran; the dialog stays and says what it waits for, the time on the one it waits for, no second Start
  await expect.poll(steps).toEqual(["new done", "lead waiting", "doer later", "board later"]);
  expect(asked).toEqual(['new mission/fresh "a goal"']);
  expect(router.state.location.pathname).toBe("/");
  expect(dialog()?.querySelector('[data-step="lead"] [data-elapsed]')).not.toBeNull();
  expect(button("Start")?.disabled).toBe(true);

  // With the lead and doer up, the board is next.
  fake.tell({ kind: "upsert", entry: lead("fresh") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);
  expect(dialog()?.querySelector('[data-step="board"]')?.textContent).toContain(
    "The lead writes its first line (the menu lists a mission from its ledger)",
  );
  expect(router.state.location.pathname).toBe("/");

  // its ledger is on the board: the dialog goes and the app is on the new mission's chat
  server.controller(missions).set(row("fresh"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/fresh");
  await dialogGone();

  // again: a blank form, with Start and no word or step from the last one
  await open(element);
  await expect.poll(() => form()?.querySelector<HTMLInputElement>('[name="slug"]')?.value).toBe("");
  expect(form()?.querySelector("[data-said]")).toBeNull();
  expect(steps()).toEqual([]);
  expect(button("Start")?.disabled).toBe(false);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a typed slug and goal stay over a shut dialog; once the mission is made the form is blank", async () => {
  const { server, tab, router, element, page, fake } = await mount();
  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect
    .poll(() => form()?.querySelector("select")?.value, { timeout: 10_000 })
    .toBe("mission");
  const field = (name: string) => form()?.querySelector<HTMLInputElement>(`[name="${name}"]`);
  field("slug")?.focus();
  await userEvent.keyboard("kept");
  field("goal")?.focus();
  await userEvent.keyboard("a kept goal");

  // shut (as a daemon drop folds it): opened again, the text is there
  await act(async () => expect(tab.run(setNewOpen, { input: false })).toBe(false));
  await dialogGone();
  await open(element);
  await expect.poll(() => field("slug")?.value).toBe("kept");
  expect(field("goal")?.value).toBe("a kept goal");

  // made: the next form is blank
  const { projectRevision } = tab.controller(newDraft).get();
  await act(async () => form()?.requestSubmit());
  await expect.poll(() => asked.at(-1)).toBe('new mission/kept "a kept goal"');
  fake.tell({ kind: "upsert", entry: lead("kept") });
  server.controller(missions).set(row("kept"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/kept");
  expect(tab.controller(newDraft).get()).toEqual({
    ...blankDraft,
    projectRevision: projectRevision + 1,
  });
  await dialogGone();
  await open(element);
  await expect.poll(() => field("slug")?.value).toBe("");
  expect(field("goal")?.value).toBe("");

  // a draft is for one scratch chat: typed for another, the old one goes
  tab.run(freshNew, { input: { from: "scratch-a", goal: "for a" } });
  tab.run(freshNew, { input: { from: "scratch-b" } });
  tab.run(editDraft, { input: { slug: "b-slug" } });
  expect(tab.controller(newDraft).get()).toMatchObject({
    from: "scratch-b",
    slug: "b-slug",
    goal: "",
  });

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

/** The options picked in the mission's form: how it runs, where it works. */
const picked = () =>
  [...(form()?.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked') ?? [])].map(
    (one) => one.value,
  );

// new-new (the human, 12-15): "the sidebar menu of the mission, per project should instead have a + button, and that one
// will trigger the new mission for the corresponding project; ... mission can be long run ... and mission can be onto
// main or onto worktree, by default wt."
test("a + on a project's head opens the dialog on that project; until done in a worktree is picked; a long run in the main checkout says so to mission new; reopened, the submission stays", async () => {
  const { server, tab, router, element, page, fake } = await mount();
  server.controller(missions).set({ ...row("other"), project: "zeta" });
  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();

  // what the + does: it picks its project, then opens the dialog
  await act(async () => expect(tab.run(freshNew, { input: { project: "zeta" } })).toBe(true));
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("zeta");
  expect(picked()).toEqual(["done", "worktree"]);
  expect(form()?.textContent).toContain("RunsUntil doneLong run");
  expect(form()?.textContent).toContain("WhereWorktreeMain checkout");

  for (const value of ["long", "main"]) {
    const one = form()?.querySelector<HTMLInputElement>(`input[value="${value}"]`);
    if (!one) throw new Error(`no ${value} option`);
    await click(one);
  }
  expect(picked()).toEqual(["long", "main"]);
  await fill(form(), "held-long", "a goal");
  await expect.poll(() => asked.at(-1)).toBe('new zeta/held-long "a goal" --long --main');

  // Closing keeps the pending draft, including its project.
  await act(async () => expect(tab.run(setNewOpen, { input: false })).toBe(false));
  expect(tab.controller(newDraft).get().project).toBe("zeta");
  await dialogGone();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("zeta");
  expect(picked()).toEqual(["long", "main"]);

  held.get("held-long")?.({
    kind: "ran",
    code: 1,
    out: "",
    err: "mission: unknown project: zeta\n",
  });
  await expect.poll(steps).toEqual(["new failed", "lead later", "doer later", "board later"]);

  // the dialog shuts by itself once the mission is ready: the pick goes too
  await act(async () => expect(tab.run(freshNew, { input: { project: "mission" } })).toBe(true));
  await fill(form(), "fresh-p", "a goal");
  fake.tell({ kind: "upsert", entry: lead("fresh-p") });
  server.controller(missions).set(row("fresh-p"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/fresh-p");
  expect(tab.controller(newDraft).get().project).toBe("");

  // stale Open anyway must not discard a fresh entry
  await act(async () => expect(tab.run(freshNew, { input: { project: "zeta" } })).toBe(true));
  const anyway = tab.run(openAnyway, { input: { project: "zeta", slug: "other" } });
  expect(anyway).toBeUndefined();
  expect(tab.controller(newDraft).get().project).toBe("zeta");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a board slow to show the mission: the dialog says so and opens it anyway; a shut dialog does not stop a create", async () => {
  const { server, tab, router, element, page, fake, clock } = await mount();

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "slow", "a goal");
  await expect.poll(steps).toContain("lead waiting");
  await act(async () => clock.advance(90_000));
  await expect.poll(() => dialog()?.querySelector("[data-slow]")?.textContent).toContain("90 s");
  expect(button("Open anyway")).toBeUndefined();
  fake.tell({ kind: "upsert", entry: lead("slow") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);

  // shut while it waits: it goes on; opened again, it shows the steps still, with Start off
  await closeDialog();
  await open(element);
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);
  expect(button("Start")?.disabled).toBe(true);
  expect(button("Open anyway")).toBeUndefined();

  // 90 s and no ledger on the board: it says so, and opens the mission anyway
  await act(async () => clock.advance(90_000));
  await expect.poll(() => dialog()?.querySelector("[data-slow]")?.textContent).toContain("90 s");
  await click(button("Open anyway"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/slow");
  await dialogGone();

  // let go: it opens blank, and the board that comes later moves nothing
  await open(element);
  await expect.poll(() => button("Start")?.disabled).toBe(false);
  expect(steps()).toEqual([]);
  server.controller(missions).set(row("slow"));
  await closeDialog();

  // one made with the dialog shut: ready, it stays where the human is, and the dialog opens blank
  await router.navigate({ to: "/" });
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "later", "a goal");
  await expect.poll(steps).toEqual(["new done", "lead waiting", "doer later", "board later"]);
  await closeDialog();
  fake.tell({ kind: "upsert", entry: lead("later") });
  server.controller(missions).set(row("later"));
  await expect.poll(() => tab.controller(making).get()?.step).toBe("ready");
  await open(element);
  await expect.poll(() => button("Start")?.disabled).toBe(false);
  expect(steps()).toEqual([]);
  expect(router.state.location.pathname).toBe("/");
  expect(asked.slice(-2)).toEqual(['new mission/slow "a goal"', 'new mission/later "a goal"']);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a create that fails with the dialog shut: opened again, the failed step and what mission new said stay until put away", async () => {
  const { server, tab, element, page } = await mount();

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "held-fail", "a goal");
  await expect.poll(steps).toEqual(["new waiting", "lead later", "doer later", "board later"]);
  await closeDialog();

  // mission new says no while the dialog is shut
  held.get("held-fail")?.({
    kind: "ran",
    code: 1,
    out: "",
    err: "mission: unknown project: mission\n",
  });
  await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);

  // opened again: the failed step and its words, with Start back
  await open(element);
  await expect.poll(steps).toEqual(["new failed", "lead later", "doer later", "board later"]);
  expect(dialog()?.querySelector("[data-said]")?.textContent).toContain("unknown project: mission");
  expect(button("Start")?.disabled).toBe(false);

  // shut and opened again: still there, until it is put away
  await closeDialog();
  await open(element);
  await expect.poll(steps).toEqual(["new failed", "lead later", "doer later", "board later"]);
  await click(button("Put it away"));
  await expect.poll(steps).toEqual([]);
  expect(dialog()?.querySelector("[data-said]")).toBeNull();

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("Home stays locked if the watchdog stopped the command before the daemon listed its lead", async () => {
  const { server, tab, element, page } = await mount();
  try {
    await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
    await open(element);
    await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");

    const slug = "held-quiet";
    const goal = "Keep this goal\nwith its second line";
    await fill(form(), slug, goal);
    await expect.poll(() => held.has(slug)).toBe(true);
    held.get(slug)?.({
      kind: "failed",
      why: "mission new went quiet for 120 s after: Using workspace wks_a000000000000001",
    });

    await expect.poll(steps).toEqual(["new failed", "lead later", "doer later", "board later"]);
    expect(button("Start")).toBeUndefined();
    await closeDialog();
    await open(element);
    await expect.poll(() => button("Check lead")?.disabled).toBe(true);
    expect(dialog()?.querySelector('form [role="status"]')?.textContent).toBe("Home");
    const submitted = dialog()?.querySelector("[data-submitted-goal]");
    if (!submitted) throw new Error("Missing submitted goal");
    expect(submitted.textContent).toBe(goal);
    expect(getComputedStyle(submitted).userSelect).toBe("text");

    expect(tab.run(freshNew, { input: { project: "zeta" } })).toBe(false);
    const count = asked.length;
    await tab.run(newMission, { input: { project: "mission", slug, goal: "a goal" } });
    expect(asked).toHaveLength(count);
    await click(button("Put it away"));
    await expect.poll(() => button("Start")?.disabled).toBe(false);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("mission new with no answer: still waiting while the server may work on its items; a timeout or lost Home reply locks Start until put away", async () => {
  const { server, tab, router, element, page, clock } = await mount();

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "held-stuck", "a goal");
  await expect.poll(steps).toEqual(["new waiting", "lead later", "doer later", "board later"]);

  // 150 s with no answer: the server stops a command only when it goes quiet, so a slow setup is still working
  await act(async () => clock.advance(150_000));
  await act(async () => new Promise((done) => setTimeout(done, 100)));
  expect(steps()).toEqual(["new waiting", "lead later", "doer later", "board later"]);

  // the server's cap of 15 min and a margin, with no answer: failed, with the request still locked
  await act(async () => clock.advance(930_000 - 150_000));
  await expect.poll(steps).toEqual(["new failed", "lead later", "doer later", "board later"]);
  expect(dialog()?.querySelector("[data-said]")?.textContent).toContain("no answer after 930 s");
  expect(button("Start")).toBeUndefined();
  expect(button("Check lead")?.disabled).toBe(true);
  await click(button("Put it away"));

  // a lost Home reply keeps the draft and warns that creation may have succeeded
  await fill(form(), "boom", "a goal");
  await expect
    .poll(() => dialog()?.querySelector("[data-said]")?.textContent)
    .toContain(
      "The server did not confirm creation. The mission may exist: look in the menu first.",
    );
  expect(tab.controller(newDraft).get()).toMatchObject({
    project: "mission",
    slug: "boom",
    goal: "a goal",
    host: "",
  });
  expect(steps()).toEqual(["new failed", "lead later", "doer later", "board later"]);
  expect(button("Start")).toBeUndefined();
  expect(button("Check lead")?.disabled).toBe(true);

  // the late answer to the first one changes nothing: the create stays as it is, and the app where it is
  const before = tab.controller(making).get();
  held.get("held-stuck")?.({ kind: "ran", code: 0, out: "lead-9\n", err: "" });
  await act(async () => new Promise((done) => setTimeout(done, 200)));
  expect(tab.controller(making).get()).toEqual(before);
  expect(router.state.location.pathname).toBe("/");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("an old lead of the same mission in Paseo's list does not pass the lead step: only one that comes after Start", async () => {
  const { server, tab, router, element, page, fake } = await mount();
  const old = lead("again");
  old.agent.id = "lead-again-old";
  old.agent.status = "closed";
  fake.tell({ kind: "upsert", entry: old });

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "again", "a goal");
  await expect.poll(steps).toEqual(["new done", "lead waiting", "doer later", "board later"]);

  // the board has it, and the old lead changes: still the new lead it waits for
  server.controller(missions).set(row("again"));
  fake.tell({
    kind: "upsert",
    entry: { ...old, agent: { ...old.agent, updatedAt: "2026-12-14T11:00:00Z" } },
  });
  await expect.poll(() => tab.controller(making).get()?.step).toBe("lead");
  expect(router.state.location.pathname).toBe("/");

  // the new lead: both steps pass, and the mission opens
  fake.tell({ kind: "upsert", entry: lead("again") });
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/again");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a create that throws after it starts fails its step with what happened, and Start comes back", async () => {
  // the wait for a step breaks
  const { server, tab, element, page } = await mount([
    preset(waitStep, () => Promise.reject(new Error("the wait broke"))),
  ]);
  const why = () => {
    const said = tab.controller(making).get()?.said;
    return said?.kind === "failed" ? said.why : "";
  };

  // a slug the contract refuses: the call fails before it goes out
  const refused = await tab.run(newMission, {
    input: { project: "mission", slug: "Bad Slug", goal: "a goal" },
  });
  expect(refused.kind).toBe("failed");
  expect(why()).toContain("mission new did not run");

  // mission new ran, and the wait for its lead throws: that step fails, with what happened
  const out = await tab.run(newMission, {
    input: { project: "mission", slug: "broke", goal: "a goal" },
  });
  expect(out.kind).toBe("failed");
  expect(tab.controller(making).get()?.failed).toBe(true);
  // mission new made it: the words say it is there and where to find it, not that nothing happened
  expect(why()).toContain("mission/broke is made");
  expect(why()).toContain("the wait broke");
  expect(why()).toContain("the menu");

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(steps).toEqual(["new done", "lead failed", "doer later", "board later"]);
  expect(button("Start")?.disabled).toBe(false);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a create that throws once the mission is ready keeps what happened: opened again, it is shown until put away", async () => {
  // the app cannot open the new mission's chat
  const { server, tab, element, page, fake } = await mount([], () => {
    throw new Error("the router fell");
  });
  const why = () => {
    const said = tab.controller(making).get()?.said;
    return said?.kind === "failed" ? said.why : "";
  };

  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
  await fill(form(), "late-throw", "a goal");
  fake.tell({ kind: "upsert", entry: lead("late-throw") });
  server.controller(missions).set(row("late-throw"));

  // ready, then the throw: kept as a failure
  await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);
  expect(why()).toContain(
    "mission/late-throw is ready, but the app could not open it: the router fell",
  );
  await dialogGone();

  // opened again: the steps and what happened stay, with Start back, until put away
  await open(element);
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board done"]);
  expect(dialog()?.querySelector("[data-said]")?.textContent).toContain("the router fell");
  expect(button("Start")?.disabled).toBe(false);
  await click(button("Put it away"));
  await expect.poll(steps).toEqual([]);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("what a throw in a create says, by how far it got: before mission new ran, once it made the mission, once ready", async () => {
  const scope = await createScope({ capsules: [exits({ store: localStorage })] }).ready;
  const words = (step: "new" | "lead" | "board" | "ready", made: boolean) =>
    scope.run(failWords, {
      input: { project: "mission", slug: "fresh", step, made, what: "it broke" },
    });

  expect(words("new", false)).toBe("The create stopped: it broke");
  expect(words("lead", true)).toBe(
    "mission/fresh is made, but the app stopped waiting for it: it broke. The mission is there: find it in the menu once its lead writes its first line.",
  );
  expect(words("ready", true)).toBe(
    "mission/fresh is ready, but the app could not open it: it broke. Open it from the menu.",
  );

  await scope.close();
});

const checkCompact = (body: HTMLElement, start: HTMLElement) => {
  expect(start.offsetHeight).toBe(28);
  expect(getComputedStyle(start, "::after").height).toBe("40px");
  for (const field of body.querySelectorAll<HTMLElement>("input[name=slug],select")) {
    if (field.checkVisibility()) expect(field.offsetHeight).toBe(28);
  }
};

test("the expanded project form scrolls between the title and Start with a phone keyboard open", async () => {
  const { server, tab, element, page } = await mount();
  try {
    await browser.viewport(320, 680);
    document.documentElement.style.setProperty("--app-h", "360px");
    await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
    await open(element);
    const fold = () => dialog()?.querySelector<HTMLElement>("[data-new-project] summary");
    await expect.poll(fold).toBeTruthy();
    await click(fold() ?? undefined);

    const body = dialog()?.querySelector<HTMLElement>("[data-create-body]");
    const start = button("Start");
    if (!body || !start) throw new Error("Missing creation controls");
    await expect.poll(() => Math.round(dialog()?.getBoundingClientRect().height ?? 0)).toBe(360);
    await expect.poll(() => Math.round(dialog()?.getBoundingClientRect().width ?? 0)).toBe(320);
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth);
    expect(start.getBoundingClientRect().bottom).toBeLessThanOrEqual(360);
    expect(start.form).toBe(form());
    checkCompact(body, start);

    body.scrollTop = body.scrollHeight;
    expect(body.scrollTop).toBeGreaterThan(0);
    expect(start.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      body.getBoundingClientRect().bottom,
    );
    expect(dialog()?.querySelector("header")?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      0,
    );
  } finally {
    document.documentElement.style.removeProperty("--app-h");
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();

    await browser.viewport(1024, 768);
  }
});

// doer-controls D (the lead, 12-22): the New mission dialog has a Doer part with its model, effort and
// mode; once the lead is there, the app runs mission doer start with the brief the page comes first in, and tells the
// lead. A doer that does not start leaves the mission: its words show, with Open the mission. A far server uses its lead’s host.

const doerPart = () => form()?.querySelector<HTMLElement>("[data-new-doer]");

test("every new mission includes a doer: once the lead is there the app starts the doer, tells its lead, then waits for the board", async () => {
  doerAsked.length = 0;
  daemonCalls.length = 0;
  const { server, tab, router, element, page, fake } = await mount();

  await open(element);
  await expect
    .poll(() => !!doerPart()?.querySelector('[name="mode"]'), {
      timeout: 10_000,
    })
    .toBe(true);
  expect(doerPart()?.querySelector('[name="model"]')).not.toBeNull();
  expect(doerPart()?.querySelector('[name="effort"]')).not.toBeNull();
  expect(doerPart()?.querySelector('[name="mode"]')).not.toBeNull();
  expect(
    doerPart()?.querySelector<HTMLSelectElement>('select[name="mode"]')?.selectedOptions[0]
      ?.textContent,
  ).toBe("Auto");
  await fill(form(), "paired", "a pair goal");

  await expect.poll(steps).toEqual(["new done", "lead waiting", "doer later", "board later"]);
  expect(doerAsked).toEqual([]);
  fake.tell({ kind: "upsert", entry: lead("paired") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);
  expect(doerAsked).toEqual([
    {
      command: "start",
      project: "mission",
      slug: "paired",
      brief:
        'The goal of mission/paired: "a pair goal". Your lead writes the mission page first, at the top of docs/handoff/paired.md. Do not change files until your lead sends you the first leg.',
    },
  ]);
  await expect
    .poll(() => daemonCalls)
    .toEqual([
      expect.stringMatching(
        /^sendAgentMessage \["lead-paired","The human started a doer for this mission: doer-paired\. Work as mediator: write Mode and Doer on the page, and send the doer its first leg when the page is ready\.",\{"activeTurnBehavior":"queue","messageId":"[a-f0-9-]+"\}\]$/,
      ),
    ]);

  server.controller(missions).set(row("paired"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/paired");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a doer that does not start: the mission stays; its words show, with Open the mission and that Actions can start one", async () => {
  doerAsked.length = 0;
  daemonCalls.length = 0;
  const { server, tab, router, element, page, fake } = await mount();

  await open(element);
  await expect
    .poll(() => doerPart()?.querySelector('[name="mode"]'), { timeout: 10_000 })
    .not.toBeNull();
  await fill(form(), "nodoer-x", "a goal");
  fake.tell({ kind: "upsert", entry: lead("nodoer-x") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer failed", "board later"]);
  const said = dialog()?.querySelector("[data-said]")?.textContent ?? "";
  expect(said).toContain(refusal("nodoer-x").trim());
  expect(button("Retry doer")).toBeTruthy();
  expect(said).toContain(
    "The mission is made. No doer started. Retry here or start a doer in Actions.",
  );

  await click(button("Open the mission"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/nodoer-x");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a legacy draft with Doer off still starts one doer and shows its choices without a switch", async () => {
  doerAsked.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    const draft = tab.controller(newDraft);
    const old = { ...draft.get(), doer: false };
    await act(async () => draft.set(old));

    await expect.poll(() => doerPart()?.querySelector("[name=model]")).toBeTruthy();
    expect(doerPart()?.querySelector("[name=doer]")).toBeNull();
    expect(doerPart()?.textContent).not.toContain("Off: no doer");
    expect(doerPart()?.querySelector("[name=model]")?.checkVisibility()).toBe(true);

    await fill(form(), "legacy", "a goal");
    fake.tell({ kind: "upsert", entry: lead("legacy") });
    await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);
    expect(doerAsked).toHaveLength(1);

    server.controller(missions).set(row("legacy"));
    await dialogGone();
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("an old submission without doer picks also starts one doer", async () => {
  const { server, tab, element, page, fake } = await mount();
  doerAsked.length = 0;
  try {
    for (const slug of ["omitted", "unchecked"]) {
      const legacy = slug === "unchecked" ? { doer: false as const } : {};
      const made = tab.run(newMission, {
        input: { project: "mission", slug, goal: "Write a plan", ...legacy },
      });
      await expect.poll(() => tab.controller(making).get()?.step).toBe("lead");

      fake.tell({ kind: "upsert", entry: lead(slug) });
      server.controller(missions).set(row(slug));
      await made;
      expect(tab.controller(making).get()?.step).toBe("ready");
    }
    expect(doerAsked).toHaveLength(2);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a far server picked: the Doer stays available there and at home", async () => {
  const { server, tab, element, page } = await mount();

  await open(element);
  await expect
    .poll(() => doerPart()?.querySelector('[name="mode"]'), { timeout: 10_000 })
    .not.toBeNull();
  // as the server field says its pick
  await act(async () => void tab.run(editDraft, { input: { host: "srv-far" } }));
  expect(!!doerPart()?.querySelector('[name="mode"]')).toBe(true);
  await act(async () => void tab.run(editDraft, { input: { host: "" } }));
  await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).not.toBeNull();

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("an old closed lead of the same mission is not told of the doer: only its new lead", async () => {
  doerAsked.length = 0;
  daemonCalls.length = 0;
  const { server, tab, router, element, page, fake } = await mount();

  await open(element);
  await expect
    .poll(() => doerPart()?.querySelector('[name="mode"]'), { timeout: 10_000 })
    .not.toBeNull();
  await fill(form(), "again", "a goal");
  // Start came before Paseo's list: an old lead of the same mission, closed, shows with the new one
  const old = lead("again");
  old.agent = { ...old.agent, id: "lead-old", status: "closed", createdAt: "2026-12-01T10:00:00Z" };
  fake.tell({ kind: "upsert", entry: old });
  // the old closed one alone does not pass the lead step
  await new Promise((done) => setTimeout(done, 300));
  expect(steps()).toEqual(["new done", "lead waiting", "doer later", "board later"]);
  fake.tell({ kind: "upsert", entry: lead("again") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer done", "board waiting"]);
  expect(daemonCalls).toHaveLength(1);
  expect(daemonCalls[0]).toContain('sendAgentMessage ["lead-again",');

  server.controller(missions).set(row("again"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/again");
  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("a doer that started but whose lead could not be told: its id and the words to tell it show, with Open the mission", async () => {
  doerAsked.length = 0;
  daemonCalls.length = 0;
  const { server, tab, router, element, page, fake } = await mount();

  await open(element);
  await expect
    .poll(() => doerPart()?.querySelector('[name="mode"]'), { timeout: 10_000 })
    .not.toBeNull();
  await fill(form(), "untold-x", "a goal");
  fake.tell({ kind: "upsert", entry: lead("untold-x") });
  await expect.poll(steps).toEqual(["new done", "lead done", "doer failed", "board later"]);
  const said = dialog()?.querySelector("[data-said]")?.textContent ?? "";
  expect(said).toContain("The doer doer-untold-x started, but the app could not tell its lead");
  expect(said).toContain("Tell it: The human started a doer for this mission: doer-untold-x.");

  await click(button("Open the mission"));
  await expect.poll(() => router.state.location.pathname).toBe("/m/mission/untold-x");
  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

for (const slug of ["retry-tell", "retry-start", "retry-start-two"]) {
  test(`a partial create resumes only its unfinished step after reopening: ${slug}`, async () => {
    asked.length = 0;
    doerAsked.length = 0;
    daemonCalls.length = 0;
    const { server, tab, router, element, page, fake } = await mount();
    try {
      await open(element);
      await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
      await fill(form(), slug, "Keep this exact goal");
      fake.tell({ kind: "upsert", entry: lead(slug) });
      await expect.poll(steps).toEqual(["new done", "lead done", "doer failed", "board later"]);

      await closeDialog();
      await open(element);

      expect(button("Start")).toBeUndefined();

      server.controller(missions).set(row(slug));
      await click(button(slug === "retry-tell" ? "Retry notification" : "Retry doer"));
      await expect.poll(() => router.state.location.pathname).toBe(`/m/mission/${slug}`);

      expect(asked).toEqual([`new mission/${slug} "Keep this exact goal"`]);
      expect(doerAsked).toHaveLength(slug === "retry-tell" ? 1 : 2);
      expect(doerAsked.at(-1)).toEqual(doerAsked[0]);
      expect(doerAsked[0]).toMatchObject({
        brief: expect.stringContaining("Keep this exact goal"),
      });

      expect(daemonCalls).toHaveLength(slug === "retry-tell" ? 2 : 1);
      expect(daemonCalls.at(-1)).toEqual(daemonCalls[0]);
      expect(daemonCalls[0]).toContain(`doer-${slug}`);
    } finally {
      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  });
}

const worker = (
  slug: string,
  id: string,
  workspaceId = "w1",
  createdAt = "2026-12-14T10:00:04Z",
) => {
  const entry = lead(slug);
  entry.agent = {
    ...entry.agent,
    id,
    workspaceId,
    createdAt,
    status: "idle",
    labels: { ...entry.agent.labels, role: "doer" },
  };
  return entry;
};

for (const slug of ["late-reply", "empty-reply"]) {
  test(`a fresh matching assignment hands off exactly once with ${slug}`, async () => {
    asked.length = doerAsked.length = daemonCalls.length = 0;
    const { server, tab, router, element, page, fake } = await mount();
    try {
      await open(element);
      await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
      fake.tell({ kind: "upsert", entry: worker(slug, "existing") });
      await expect
        .poll(() =>
          tab
            .controller(agents)
            .get()
            .some((one) => one.id === "existing"),
        )
        .toBe(true);
      await fill(form(), slug, "A brief");
      await expect.poll(steps).toContain("lead waiting");

      fake.tell({ kind: "remove", id: "existing" });
      fake.tell({ kind: "upsert", entry: worker(slug, "pre-start") });
      fake.tell({ kind: "upsert", entry: lead(slug) });
      await expect.poll(() => doerAsked.length).toBe(1);

      server.controller(missions).set(row(slug));
      fake.tell({ kind: "upsert", entry: worker(slug, "existing") });
      fake.tell({ kind: "upsert", entry: worker(slug, "stale", "w1", "2026-12-10T10:00:00Z") });
      fake.tell({ kind: "upsert", entry: worker(slug, "elsewhere", "w2") });
      fake.tell({ kind: "upsert", entry: worker("other", "different") });

      fake.tell({ kind: "upsert", entry: worker(slug, "fresh") });
      await expect.poll(() => router.state.location.pathname).toBe(`/m/mission/${slug}`);
      held.get(slug)?.({
        kind: "ran",
        code: 0,
        out: "doer fresh of mission/late-reply: model claude",
        err: "",
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

      expect(daemonCalls).toHaveLength(1);
      expect(daemonCalls[0]).toContain(
        `sendAgentMessage ["lead-${slug}","The human started a doer for this mission: fresh.`,
      );
      expect(asked).toHaveLength(1);
      expect(doerAsked).toHaveLength(1);
    } finally {
      held.get(slug)?.({ kind: "failed", why: "closed" });
      held.delete(slug);

      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  });
}

test("a similar CLI error stays unconfirmed and cannot start a second doer", async () => {
  const slug = "nodoer-unknown";
  doerAsked.length = 0;
  const { server, tab, element, page, fake, clock } = await mount();
  try {
    await open(element);
    await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
    await fill(form(), slug, "Original goal");
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await expect.poll(() => doerAsked.length).toBe(1);

    await act(async () => clock.advance(6000));
    await expect.poll(() => button("Check doer")).toBeTruthy();
    expect(dialog()?.textContent).toContain("doer start is unconfirmed");
    expect(button("Retry doer")).toBeUndefined();
    expect(button("Open the mission")).toBeUndefined();
    expect(doerAsked).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("uncertain delivery only checks, never repeats creation, and never redirects to another lead", async () => {
  const slug = "unknown-start";
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, element, page, fake, clock } = await mount();
  try {
    await open(element);
    await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
    await fill(form(), slug, "Original goal");
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await expect.poll(() => doerAsked.length).toBe(1);

    await act(async () => clock.advance(6000));
    await expect.poll(() => button("Check doer")).toBeTruthy();

    await click(button("Check doer"));
    await expect.poll(steps).toContain("doer failed");
    expect(doerAsked).toHaveLength(1);

    fake.tell({ kind: "upsert", entry: worker(slug, "first") });
    fake.tell({ kind: "upsert", entry: worker(slug, "second") });
    await expect.poll(() => tab.controller(agents).get().length).toBe(3);

    await click(button("Check doer"));
    await expect.poll(steps).toContain("doer failed");

    fake.tell({ kind: "remove", id: "second" });
    fake.tell({ kind: "remove", id: "lead-unknown-start" });
    const other = lead(slug);
    other.agent.id = "replacement";
    fake.tell({ kind: "upsert", entry: other });
    await expect
      .poll(() =>
        tab
          .controller(agents)
          .get()
          .some((one) => one.id === "replacement"),
      )
      .toBe(true);

    await click(button("Check doer"));
    await expect.poll(() => dialog()?.textContent).toContain("original lead is unavailable");

    expect(button("Start")).toBeUndefined();
    expect(daemonCalls).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(doerAsked).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a failed notification keeps scratch until resume sends its attachment and archives once", async () => {
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    const source = lead("source");
    source.agent.labels = { purpose: "scratch" };
    fake.tell({ kind: "upsert", entry: source });
    const result = tab.run(newMission, {
      input: {
        project: "mission",
        slug: "scratch",
        from: "lead-source",
        goal: "Keep source",
        doer: {},
      },
    });
    await expect.poll(steps).toContain("lead waiting");
    fake.tell({ kind: "upsert", entry: lead("scratch") });
    await result;

    await expect.poll(steps).toContain("doer failed");

    expect(daemonCalls).toHaveLength(1);
    await click(button("Retry notification"));
    await expect.poll(steps).toContain("board waiting");
    expect(form()).toBeNull();

    expect(daemonCalls).toHaveLength(2);
    server.controller(missions).set(row("scratch"));

    await expect.poll(() => daemonCalls.at(-1)).toBe('archiveAgent ["lead-source"]');

    expect(daemonCalls).toHaveLength(5);
    expect(daemonCalls[0]).toBe(daemonCalls[1]);
    expect(daemonCalls[2]).toBe("buildAgentForkContext");
    expect(daemonCalls[3]).toContain("original.txt");
    expect(doerAsked).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a closed or replaced doer blocks retrying the original notification", async () => {
  const slug = "closed";
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
    await fill(form(), slug, "Keep this");
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await expect.poll(steps).toContain("doer failed");

    const old = worker(slug, "doer-closed");
    old.agent.status = "closed";
    fake.tell({ kind: "upsert", entry: old });
    await expect.poll(() => tab.controller(agents).get().length).toBe(2);
    await click(button("Retry notification"));
    await expect.poll(() => dialog()?.textContent).toContain("original doer");

    fake.tell({ kind: "remove", id: "doer-closed" });
    fake.tell({ kind: "upsert", entry: worker(slug, "replacement") });
    await expect
      .poll(() =>
        tab
          .controller(agents)
          .get()
          .some((one) => one.id === "replacement"),
      )
      .toBe(true);
    await click(button("Retry notification"));
    await expect.poll(steps).toContain("doer failed");

    expect(daemonCalls).toHaveLength(1);
    expect(doerAsked).toHaveLength(1);
    expect(asked).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

async function automatic(element: HTMLElement) {
  await expect.poll(() => element.querySelector('[aria-label="New mission"]')).not.toBeNull();
  await open(element);
  await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");

  const field = form()?.querySelector<HTMLSelectElement>('[name="host"]');
  if (!field) throw new Error("Missing server choice");
  await expect
    .poll(() => [...field.options].map((option) => option.text))
    .toEqual(["Home", "Least busy server", "Build Mac"]);

  expect(field.value).toBe("");

  const least = field.options[1];
  if (!least) throw new Error("Missing automatic choice");
  await userEvent.selectOptions(field, least.value);
}

for (const width of [390, 1400]) {
  test(
    "least busy server follows the ledger and rechecks a dropped link without recreating at " +
      width,
    async () => {
      await browser.viewport(width, width === 390 ? 844 : 900);
      const { server, tab, router, element, page } = await mount();
      const slug = "auto-far-" + width;

      const reach = (state: "on" | "out") =>
        server.controller(farReach).set({
          "Build Mac": { server: "far-id", listed: true, reach: state },
        });
      const count = asked.length;
      try {
        reach("on");
        await automatic(element);
        if (import.meta.env.VITE_SHOT) {
          await browser.screenshot({ path: `../../.shots/least-${width}.png` });
        }

        await fill(form(), slug, "Review the roadmap");
        await expect.poll(() => dialog()?.textContent).toContain("Lead on Build Mac");
        expect(dialog()?.textContent).not.toContain("Wrong server");

        if (import.meta.env.VITE_SHOT) {
          await browser.screenshot({ path: `../../.shots/placed-${width}.png` });
        }

        reach("out");
        await expect
          .poll(() => dialog()?.textContent)
          .toContain("connection to Build Mac was lost");
        expect(router.state.location.pathname).toBe("/");

        expect(dialog()?.textContent).toContain("Review the roadmap");
        expect(button("Start")).toBeUndefined();

        await closeDialog();
        await open(element);
        reach("on");
        server.controller(missions).set({ ...row(slug), host: "Build Mac" });

        const far = { agent: lead(slug).agent, server: "far-id", host: "Build Mac", stale: true };
        server.controller(farLeads).set(far);
        await click(button("Check lead"));

        await expect.poll(steps).toEqual(["new done", "lead waiting", "doer later", "board later"]);
        expect(router.state.location.pathname).toBe("/");

        server.controller(farLeads).set({ ...far, stale: false });
        await expect.poll(() => router.state.location.pathname).toBe("/m/mission/" + slug);
        expect(tab.controller(making).get()?.placed).toEqual({
          lead: "lead-" + slug,
          name: "Build Mac",
        });
        expect(asked.slice(count)).toEqual([
          "new mission/" + slug + ' "Review the roadmap" automatic',
        ]);
      } finally {
        await act(async () => page.unmount());
        element.remove();
        await tab.close();
        await server.close();

        await browser.viewport(1024, 768);
      }
    },
  );
}

test("least busy server can fall back to Home despite remote progress", async () => {
  const { server, tab, router, element, page, fake } = await mount();
  try {
    await automatic(element);
    await fill(form(), "auto-home", "Stay here");
    await expect.poll(steps).toContain("lead waiting");
    expect(dialog()?.textContent).not.toContain("Lead on Home");

    server.controller(missions).set(row("auto-home"));
    await expect.poll(() => dialog()?.textContent).toContain("Lead on Home");
    fake.tell({ kind: "upsert", entry: lead("auto-home") });
    await expect.poll(() => router.state.location.pathname).toBe("/m/mission/auto-home");
    expect(tab.controller(making).get()?.placed?.name).toBe("Home");
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();

    await server.close();
  }
});

test("least busy server keeps the brief when the command reply is lost and never repeats it", async () => {
  const { server, tab, router, element, page } = await mount();
  const count = asked.length;
  try {
    await automatic(element);
    form()?.querySelector<HTMLInputElement>('[name="slug"]')?.focus();
    await userEvent.keyboard("boom");
    form()?.querySelector<HTMLTextAreaElement>('[name="goal"]')?.focus();
    await userEvent.keyboard("Remember this goal");

    await click(button("Start"));
    await expect
      .poll(() => dialog()?.textContent)
      .toContain("The server did not confirm creation.");
    expect(dialog()?.textContent).toContain("Remember this goal");

    expect(button("Start")).toBeUndefined();
    expect(button("Check lead")?.disabled).toBe(true);

    await click(button("Check lead"));
    expect(router.state.location.pathname).toBe("/");
    expect(tab.controller(newDraft).get()).toMatchObject({
      slug: "boom",
      goal: "Remember this goal",
    });

    expect(dialog()?.textContent).toContain("Close and check the menu");
    await click(button("Put it away"));
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    expect(asked.length).toBe(count + 1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();

    await server.close();
  }
});

test("least busy server never substitutes a different lead while the board catches up", async () => {
  const { server, tab, router, element, page, fake, clock } = await mount();
  const count = asked.length;
  const slug = "auto-locked";
  try {
    await automatic(element);
    await fill(form(), slug, "Keep the original");
    await expect.poll(() => dialog()?.textContent).toContain("Lead on Home");
    fake.tell({ kind: "upsert", entry: lead(slug) });

    await expect.poll(() => tab.controller(making).get()?.pick?.lead).toBe("lead-" + slug);
    expect(steps()).toEqual(["new done", "lead waiting", "doer later", "board later"]);
    await act(async () => clock.advance(90_000));
    await expect.poll(() => dialog()?.textContent).toContain("Could not confirm");
    expect(button("Open anyway")).toBeUndefined();

    const original = lead(slug);
    fake.tell({
      kind: "upsert",
      entry: { ...original, agent: { ...original.agent, status: "closed" } },
    });
    fake.tell({
      kind: "upsert",
      entry: { ...original, agent: { ...original.agent, id: "replacement" } },
    });
    await expect
      .poll(
        () =>
          tab
            .controller(agents)
            .get()
            .find((one) => one.id === "replacement")?.status,
      )
      .toBe("running");

    server.controller(missions).set(row(slug));
    await click(button("Check lead"));
    await expect.poll(() => dialog()?.textContent).toContain("original lead is no longer listed");

    expect(router.state.location.pathname).toBe("/");
    expect(asked.length).toBe(count + 1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("least busy server returns a refused mission to the filled form for a corrected Start", async () => {
  const { server, tab, router, element, page, fake } = await mount();
  const count = asked.length;
  try {
    await automatic(element);
    const hint = () => form()?.querySelector('[name="where"]')?.closest("fieldset")?.innerText;
    const choice = (value: string) =>
      form()?.querySelector<HTMLInputElement>('[name="where"][value="' + value + '"]');
    const words = "Main checkout always runs at Home.";

    expect(dialog()?.innerText).not.toContain(words);
    await click(choice("main"));
    expect(hint()).toContain(words);
    await click(choice("worktree"));
    expect(hint()).not.toContain(words);

    await click(choice("main"));
    await fill(form(), "auto-taken", "Keep the brief");
    await expect.poll(() => dialog()?.textContent).toContain("mission/auto-taken has a lead:");
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    const field = (name: string) =>
      form()?.querySelector<HTMLInputElement>('[name="' + name + '"]');
    expect(field("slug")?.value).toBe("auto-taken");
    expect(field("goal")?.value).toBe("Keep the brief");
    expect(choice("main")?.checked).toBe(true);
    expect(hint()).toContain(words);

    field("slug")?.select();
    await userEvent.keyboard("auto-corrected");
    await click(button("Start"));
    await expect.poll(() => dialog()?.textContent).toContain("Lead on Home");

    server.controller(missions).set(row("auto-corrected"));
    fake.tell({ kind: "upsert", entry: lead("auto-corrected") });
    await expect.poll(() => router.state.location.pathname).toBe("/m/mission/auto-corrected");
    expect(asked.slice(count)).toEqual([
      'new mission/auto-taken "Keep the brief" --main automatic',
      'new mission/auto-corrected "Keep the brief" --main automatic',
    ]);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("least busy server refused for a server that is switched off keeps the form, the server and Start", async () => {
  const { server, tab, element, page } = await mount();
  const count = asked.length;
  try {
    await automatic(element);
    await fill(form(), "auto-off", "Keep the brief");
    await expect.poll(() => dialog()?.textContent).toContain(switchedOff);
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    expect(dialog()?.textContent).not.toContain("did not confirm");
    expect(form()?.querySelector<HTMLInputElement>('[name="slug"]')?.value).toBe("auto-off");
    expect(form()?.querySelector<HTMLInputElement>('[name="goal"]')?.value).toBe("Keep the brief");
    expect(form()?.querySelector<HTMLSelectElement>('[name="host"]')?.value).toBe(":least");
    expect(asked.length).toBe(count + 1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("only complete mission new preflight refusals for this request allow another Start", async () => {
  const { server, tab, element, page } = await mount();
  const check = (err: string, out = "") =>
    tab.run(newRefused, {
      input: {
        project: "mission",
        slug: "fresh",
        result: { kind: "ran", code: 1, err, out },
      },
    });
  try {
    expect(check("mission: unknown project: mission\n")).toBe(true);
    expect(
      check("mission: mission/fresh is a name of mission/app (names.json). Pick another name."),
    ).toBe(true);
    expect(
      check("mission: fresh is a mission of elsewhere, not mission. Use: elsewhere/fresh"),
    ).toBe(true);
    expect(
      check(
        "mission: another start of mission/fresh runs now. Wait a minute, then: mission status mission/fresh",
      ),
    ).toBe(true);

    const refusals = [
      "mission: give the goal",
      "mission: give the host after --host",
      "mission: unknown flag: --bad (new takes --main, --long and --host)",
      "mission: mission/fresh works in a worktree, its ledger says; --main does not move it",
      "mission: mission/fresh has 2 workspaces: Sample (w1), Other (w2). Run: mission doctor",
      'mission: mission/fresh has a workspace already: "Sample" (w1) in /repo. A worktree needs a workspace of its own. Archive that one when nothing in it is needed (paseo workspace archive w1; for a worktree this deletes its folder), then start again.',
      "mission: the worktree /repo/a copy on m-fresh has the workspace of mission/other. Retire that, or move the worktree, then start again.",
      "Error: branch exists\nmission: could not make the worktree of mission/fresh",
      "mission-meta: unavailable\nmission: could not tag workspace w1 of /repo/a copy with mission/fresh. Start again: it takes that worktree.",
      "mission: mission/fresh reaches the ledger of mission/alias. Give its exact name: mission/alias",
    ];
    for (const refusal of refusals) {
      expect(check(refusal + "\n"), refusal).toBe(true);
      expect(check("Using workspace w1\n" + refusal), refusal).toBe(false);
      expect(check(refusal + "\nmore"), refusal).toBe(false);
    }

    expect(
      check(
        "mission: mission/fresh has 3 workspaces: Sample (w1), Other (w2). Run: mission doctor",
      ),
    ).toBe(false);
    expect(check("mission: could not make the worktree of mission/fresh")).toBe(false);
    expect(
      check("Error: branch exists\nmission: could not make the worktree of mission/other"),
    ).toBe(false);
    expect(check("mission: paseo run failed for mission/fresh")).toBe(false);

    const held =
      "mission/fresh has a lead on host Build Mac: abc1234. Its lead may be live there, also when that host is offline.";
    const advice =
      'Talk to it: mission send mission/fresh "...". Or retire it: mission retire mission/fresh. Do not start a second lead.';
    expect(check("", held + "\n" + advice)).toBe(true);
    expect(check("", held)).toBe(false);

    expect(check("mission: unknown project: elsewhere")).toBe(false);
    expect(check("mission: unknown project: mission", "started")).toBe(false);
    expect(check("mission: unknown project: mission\nmore")).toBe(false);
    expect(check("mission: could not tag the lead")).toBe(false);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("least busy waits for a missing ledger and follows its late host without a second Start", async () => {
  const { server, tab, router, element, page, clock } = await mount();
  const slug = "auto-late";
  const count = asked.length;
  try {
    server.controller(farReach).set({
      "Build Mac": { server: "far-id", listed: true, reach: "on" },
    });
    await automatic(element);
    await fill(form(), slug, "Wait for the ledger");
    await expect.poll(steps).toContain("lead waiting");
    const before = dialog()?.textContent;

    server.controller(missions).set({ ...row(slug), host: "Build Mac" });
    server.controller(farLeads).set({
      agent: lead(slug).agent,
      server: "far-id",
      host: "Build Mac",
      stale: false,
    });
    expect(before).not.toContain("Lead on Home");
    await expect.poll(() => router.state.location.pathname).toBe("/m/mission/" + slug);
    expect(tab.controller(making).get()?.placed?.name).toBe("Build Mac");
    expect(asked.length).toBe(count + 1);
  } finally {
    await act(async () => clock.advance(90_000));
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a least busy refusal while closed keeps the placement and choices on the corrected Start", async () => {
  const { server, tab, element, page } = await mount();
  const count = asked.length;
  const slug = "held-least";
  const goal = "Preserve placement";
  try {
    await automatic(element);
    await click(form()?.querySelector<HTMLInputElement>('[name="where"][value="main"]'));
    await click(form()?.querySelector<HTMLInputElement>('[name="runs"][value="long"]'));
    await fill(form(), slug, goal);
    await expect.poll(() => held.has(slug)).toBe(true);

    await closeDialog();
    held.get(slug)?.({ kind: "ran", code: 1, err: "mission: unknown project: mission", out: "" });
    await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);
    await open(element);
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    expect(form()?.querySelector<HTMLSelectElement>('[name="host"]')?.value).toBe(":least");
    expect(form()?.querySelector('[name="mode"]')).toBeTruthy();
    await fill(form(), "auto-taken", goal);
    await expect
      .poll(() => asked.slice(count))
      .toEqual([
        'new mission/held-least "Preserve placement" --long --main automatic',
        'new mission/auto-taken "Preserve placement" --long --main automatic',
      ]);
  } finally {
    held.delete(slug);
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

for (const slug of ["auto-far-drop", "auto-far-sent"]) {
  test("least busy hands a scratch chat to its ledger lead once for " + slug, async () => {
    const { server, tab, element, page, fake } = await mount();
    const count = asked.length;
    daemonCalls.length = 0;
    try {
      server.controller(farReach).set({
        "Build Mac": { server: "far-id", listed: true, reach: "on" },
      });
      await automatic(element);
      const source = lead("source");
      source.agent.labels = { purpose: "scratch" };
      fake.tell({ kind: "upsert", entry: source });

      const result = tab.run(newMission, {
        input: { project: "mission", slug, least: true, from: "lead-source", goal: "Move this" },
      });
      await expect.poll(() => dialog()?.textContent).toContain("Lead on Build Mac");
      server.controller(missions).set({ ...row(slug), host: "Build Mac" });
      server.controller(farLeads).set({
        agent: lead(slug).agent,
        server: "far-id",
        host: "Build Mac",
        stale: false,
      });
      await result;

      if (slug === "auto-far-drop") {
        await expect.poll(() => dialog()?.textContent).toContain("Could not confirm delivery");
        await closeDialog();
        await open(element);

        expect(button("Start")).toBeUndefined();
        expect(button("Check lead")?.disabled).toBe(true);
        await click(button("Put it away"));
      }

      expect(asked.length).toBe(count + 1);
      expect(daemonCalls).toEqual([
        "sendAgentMessage far-id lead-" + slug,
        "buildAgentForkContext",
        "sendAgentMessage far-id lead-" + slug,
        ...(slug === "auto-far-sent" ? ['archiveAgent ["lead-source"]'] : []),
      ]);
    } finally {
      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  });
}

test("Least busy off keeps the Home default and the named servers", async () => {
  const { element, page, server, tab } = await mount();
  enableLeast = false;
  try {
    await open(element);
    await expect.poll(() => form()?.querySelector("select")?.value).toBe("mission");
    const host = () => form()?.querySelector<HTMLSelectElement>('[name="host"]');
    await expect
      .poll(() => [...(host()?.options ?? [])].map((one) => one.text))
      .toEqual(["Home", "Build Mac"]);
    expect(host()?.value).toBe("");
  } finally {
    enableLeast = true;
    await act(async () => page.unmount());
    element.remove();

    await tab.close();
    await server.close();
  }
});

for (const [slug, width] of [
  ["auto-far-named", 390],
  ["auto-far-lost", 1400],
  ["auto-far-cap", 390],
  ["auto-far-cap-four", 1400],
  ["auto-far-cap-five", 1400],
] as const) {
  test("new mission remote doer " + slug, async () => {
    await browser.viewport(width, width === 390 ? 844 : 900);
    const { server, tab, router, element, page, clock } = await mount();

    const named = slug === "auto-far-named";
    doerAsked.length = daemonCalls.length = routes.length = 0;
    const reach = (state: "on" | "out") =>
      server
        .controller(farReach)
        .set({ "Build Mac": { server: "far-id", listed: true, reach: state } });
    try {
      reach("on");
      if (named) {
        enableLeast = false;
        await open(element);
        await expect
          .poll(() => form()?.querySelector("select[name=host] option[value=far-id]"))
          .not.toBeNull();
        await userEvent.selectOptions(
          form()?.querySelector("select[name=host]") ?? document.body,
          "far-id",
        );
      } else {
        await automatic(element);
      }
      await expect.poll(() => !!doerPart()?.querySelector("[name=mode]")).toBe(true);

      if (import.meta.env.VITE_SHOT) await browser.screenshot({ path: `../../.shots/${slug}.png` });
      await fill(form(), slug, "Review the layout");
      await expect.poll(() => dialog()?.textContent).toContain("Lead on Build Mac");
      const far = { agent: lead(slug).agent, server: "far-id", host: "Build Mac", stale: false };

      server.controller(farLeads).set(far);
      server.controller(missions).set({ ...row(slug), host: "Build Mac" });
      await expect.poll(() => doerAsked.length).toBe(1);
      if (slug.startsWith("auto-far-cap")) {
        await expect.poll(() => dialog()?.textContent).toContain(capSaid[slug]);
        expect(button("Retry doer")).toBeDefined();
        expect(routes).toEqual([]);
        return;
      }

      if (slug === "auto-far-lost") {
        await act(async () => clock.advance(6000));
        await expect.poll(() => button("Check doer")).toBeDefined();
        const agent = {
          ...far.agent,
          id: "found",
          labels: { ...far.agent.labels, role: "doer", "paseo.parent-agent-id": far.agent.id },
        };
        const roster = tab.resolve(bridge.live.farDoers.where({}));
        server.controller(farDoers).set({ ...far, agent, server: "wrong" });

        await expect.poll(() => roster.get()[0]?.server).toBe("wrong");
        const waiting = () => tab.controller(awaitingDoer).get()["mission/" + slug];
        expect(waiting()).toBeDefined();
        await click(button("Check doer"));

        await expect.poll(() => button("Check doer")?.disabled).toBe(false);
        expect(routes).toEqual([]);
        server.controller(farDoers).set({ ...far, agent });

        await expect.poll(() => roster.get()[0]?.server).toBe("far-id");
        await expect.poll(waiting).toBeUndefined();
        await click(button("Check doer"));
      }
      await expect.poll(() => router.state.location.pathname).toBe("/m/mission/" + slug);
      expect(doerAsked).toHaveLength(1);
      expect(routes).toEqual(["far-id"]);
      expect(daemonCalls[0]).toBe("sendAgentMessage far-id lead-" + slug);
    } finally {
      enableLeast = true;
      await act(async () => page.unmount());
      element.remove();
      await tab.close();

      await server.close();
      await browser.viewport(1024, 768);
    }
  });
}

test("without far doers a remote choice cannot start a lead alone", async () => {
  enableFarDoer = false;
  const { element, page, server, tab } = await mount();
  const before = asked.length;
  try {
    await open(element);
    const host = () => form()?.querySelector<HTMLSelectElement>("select[name=host]");
    await expect.poll(() => host()?.options.length).toBe(3);
    for (const id of ["far-id", ":least"]) {
      await userEvent.selectOptions(host() ?? document.body, id);
      await expect.poll(() => doerPart()?.textContent).toContain("Choose Home");
      await fill(form(), "blocked", "Keep these choices");
      expect(button("Start")?.disabled).toBe(true);
      expect(asked.slice(before)).toEqual([]);
    }
  } finally {
    enableFarDoer = true;
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a named server going offline before Start never turns the request into Home", async () => {
  const { element, page, server, tab } = await mount();
  enableLeast = false;
  const before = asked.length;
  try {
    await open(element);
    const host = () => form()?.querySelector<HTMLSelectElement>("select[name=host]");
    await expect.poll(() => host()?.options.length).toBe(2);
    await userEvent.selectOptions(host() ?? document.body, "far-id");
    await expect.poll(() => doerPart()?.textContent).toContain("Mode");
    expect(doerPart()?.querySelector("[name=doer]")).toBeNull();

    buildStatus = "offline";
    await act(async () => {
      await tab.run(loadHosts, { input: {} });
    });
    await expect.poll(() => host()?.options[1]?.disabled).toBe(true);
    expect(host()?.value).toBe("far-id");
    await fill(form(), "auto-taken", "Build on the Mac");

    expect(asked.slice(before)).toEqual([]);
    expect(button("Start")?.disabled).toBe(true);
    buildStatus = "online";
    await act(async () => {
      await tab.run(loadHosts, { input: {} });
    });
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    expect(host()?.value).toBe("far-id");
    await click(button("Start"));
    await expect
      .poll(() => asked.slice(before))
      .toEqual(['new mission/auto-taken "Build on the Mac"']);
    expect(lastTarget).toBe("far-id");
  } finally {
    enableLeast = enableFarDoer = true;
    buildStatus = "online";

    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a named Start reopened before refusal keeps its server and doer choices on correction", async () => {
  await browser.viewport(390, 844);
  const { server, tab, element, page } = await mount();

  const slug = "held-named";
  const count = asked.length;
  const field = (name: string) => form()?.querySelector<HTMLInputElement>(`[name="${name}"]`);
  try {
    await open(element);
    await expect.poll(() => optionOf(form(), "far-id")).toBeTruthy();
    await userEvent.selectOptions(field("host") ?? document.body, "far-id");
    await expect.poll(() => field("mode")).toBeTruthy();

    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
    await userEvent.fill(field("goal") ?? document.body, "Build on the Mac");
    await click(button("Start"));
    await expect.poll(() => held.has(slug)).toBe(true);
    expect(lastTarget).toBe("far-id");

    await closeDialog();
    await open(element);
    await expect.poll(() => button("Check lead")?.disabled).toBe(true);
    held.get(slug)?.({
      kind: "ran",
      code: 1,
      err: "",
      out: `mission/${slug} has a lead: abc1234 (idle) in workspace "Roadmap".\nTalk to it: mission send mission/${slug} "...". Do not start a second lead.\n`,
    });
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill("auto-taken");
    await click(button("Start"));
    await expect.poll(() => asked.length).toBe(count + 2);
    expect(lastTarget).toBe("far-id");
    expect(field("mode")).toBeTruthy();
  } finally {
    held.delete(slug);
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("every submitted field survives reopening before a refusal and a second Start", async () => {
  for (const host of ["", "far-id", ":least"]) {
    const { server, tab, element, page } = await mount();
    const slug = "held-reopen";
    const refuse = () =>
      held.get(slug)?.({ kind: "ran", code: 1, out: "", err: "mission: unknown project: zeta" });

    const field = (name: string) =>
      form()?.querySelector<HTMLElement>(`[name="${name}"]`) ?? document.body;
    const choose = async (name: string, value: string) => {
      await expect.poll(() => optionOf(field(name), value)).toBeTruthy();
      await userEvent.selectOptions(field(name), value);
    };

    const submits: Record<string, FormDataEntryValue>[] = [];
    const record = (event: Event) => {
      if (event.target instanceof HTMLFormElement) {
        submits.push(Object.fromEntries(new FormData(event.target)));
      }
    };
    document.addEventListener("submit", record, true);

    try {
      await open(element);
      tab.run(freshNew, { input: { from: "scratch-a", project: "zeta" } });
      if (host) await choose("host", host);

      await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
      await userEvent.fill(field("goal"), "Keep this goal");
      for (const value of ["long", "main"]) {
        await click(form()?.querySelector<HTMLInputElement>(`input[value="${value}"]`));
      }

      if (host !== ":least") {
        await choose("model", "m1");
        await choose("effort", "high");
      }
      await choose("mode", "acceptEdits");

      await click(button("Start"));
      await expect.poll(() => held.has(slug)).toBe(true);
      expect(submits[0]).toEqual({
        project: "zeta",
        host,
        slug,
        goal: "Keep this goal",
        from: "scratch-a",
        runs: "long",
        where: "main",
        mode: "acceptEdits",
        ...(host === ":least" ? {} : { provider: "claude", model: "m1", effort: "high" }),
      });

      await closeDialog();
      await open(element);
      await expect.poll(() => button(host ? "Check lead" : "Start")?.disabled).toBe(true);

      refuse();
      held.delete(slug);
      await expect.poll(() => button("Start")?.disabled).toBe(false);

      await click(button("Start"));
      await expect.poll(() => held.has(slug)).toBe(true);
      refuse();
      await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);
      expect(submits[1]).toEqual(submits[0]);
    } finally {
      document.removeEventListener("submit", record, true);
      refuse();
      held.delete(slug);

      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  }
});

for (const path of ["another project", "Put it away"]) {
  test(path + " never hands a refused mission's scratch chat to the next lead", async () => {
    const { server, tab, element, page, fake, router } = await mount();
    const slug = "held-private";
    daemonCalls.length = 0;
    const field = (name: string) => form()?.querySelector<HTMLElement>(`[name="${name}"]`);
    try {
      const source = lead("source");
      source.agent.labels = { purpose: "scratch" };
      fake.tell({ kind: "upsert", entry: source });

      await open(element);
      tab.run(freshNew, { input: { from: "lead-source", project: "zeta" } });
      await expect.poll(() => form()?.querySelector("select")?.value).toBe("zeta");

      await click(form()?.querySelector('input[value="main"]'));
      await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
      await userEvent.fill(field("goal") ?? document.body, "Private chat");
      await click(button("Start"));

      await expect.poll(() => held.has(slug)).toBe(true);
      held.get(slug)?.({ kind: "ran", code: 1, out: "", err: "mission: unknown project: zeta" });
      await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);

      if (path === "another project") {
        await closeDialog();
        tab.run(freshNew, { input: { project: "mission" } });
        await open(element);
      } else {
        await click(button("Put it away"));
      }
      await expect.poll(() => button("Start")?.disabled).toBe(false);

      const box = form();
      if (!box) throw new Error("Missing new mission form");
      const before = Object.fromEntries(new FormData(box));
      await userEvent.selectOptions(field("project") ?? document.body, "mission");

      await fill(form(), "public", "A different goal");
      await expect.poll(steps).toContain("lead waiting");
      fake.tell({ kind: "upsert", entry: lead("public") });
      server.controller(missions).set(row("public"));
      await expect.poll(() => router.state.location.pathname).toBe("/m/mission/public");

      await dialogGone();
      expect(asked.at(-1)).toBe('new mission/public "A different goal"');
      expect(daemonCalls).toEqual([
        expect.stringMatching(
          /^sendAgentMessage \["lead-public","The human started a doer for this mission: doer-public\./,
        ),
      ]);
      expect(before).toMatchObject({ from: "", slug: "", goal: "", where: "worktree" });
    } finally {
      held.delete(slug);
      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  });
}

test("only the same dialog restores a submission, every fresh entry isolates all fields", async () => {
  const { tab, server, element, page } = await mount([], undefined, true);
  const saved = {
    from: "scratch-old",
    where: "main",
    project: "zeta",
    slug: "private",
    goal: "Private goal",
    host: "far-id",
    runs: "long",
    provider: "claude",
    model: "m1",
    effort: "high",
    mode: "acceptEdits",
  };
  const blank = {
    from: "",
    where: "worktree",
    project: "mission",
    slug: "",
    goal: "",
    host: "",
    runs: "done",
    provider: "claude",
    model: "",
    effort: "",
    mode: "",
  };

  const fields = () => {
    const box = form();
    return box ? Object.fromEntries(new FormData(box)) : {};
  };

  const plus = async (project: string) => {
    tab.run(freshNew, { input: { project } });
    await open(element);
  };
  const paths = [
    ["reopen", () => open(element), saved],
    ["another +", () => plus("other"), { ...blank, project: "other" }],
    ["same project +", () => plus("zeta"), { ...blank, project: "zeta" }],
    [
      "Put it away",
      async () => {
        await open(element);
        await expect.poll(() => button("Put it away")).toBeTruthy();
        await click(button("Put it away"));
      },
      blank,
    ],
    ["success", () => open(element), blank],
    [
      "scratch",
      () => tab.run(moveToMission, { input: { agent: "scratch-new" } }),
      { ...blank, from: "scratch-new" },
    ],
    ["c", () => userEvent.keyboard("c"), blank],
  ] as const;

  try {
    await open(element);
    await expect.poll(() => optionOf(form(), "far-id")).toBeTruthy();
    await userEvent.selectOptions(
      form()?.querySelector("select[name=host]") ?? document.body,
      "far-id",
    );

    await expect.poll(() => optionOf(form(), "m1")).toBeTruthy();
    await closeDialog();

    for (const [name, enter, expected] of paths) {
      const { project, slug, from, goal, host, model, effort, mode } = saved;
      tab.controller(newDraft).set({
        ...blankDraft,
        from,
        slug,
        goal,
        project,
        host,
        model,
        effort,
        mode,
        main: true,
        long: true,
      });
      tab.controller(making).set({
        project,
        slug,
        step: name === "success" ? "ready" : "new",
        failed: name !== "success",
        since: 0,
        took: [],
        said: null,
        slow: false,
        revision: 0,
      });

      if (name === "success") tab.run(completeDraft, {});
      await enter();
      await expect.poll(() => fields().from, { message: name }).toBe(expected.from);
      expect(fields().where, name).toBe(expected.where);
      await expect.poll(fields, { message: name }).toEqual(expected);
      await closeDialog();
    }

    const { project, slug, goal, host, from } = saved;
    const locked = {
      project,
      slug,
      step: "new" as const,
      failed: true,
      since: 0,
      took: [],
      said: null,
      slow: false,

      pick: { project, slug, goal, from, known: [], server: host, doer: {} },
    };
    tab.controller(newDraft).set({ ...blankDraft, project, from, slug, goal, host, main: true });
    tab.controller(making).set(locked);

    for (const [name, enter] of paths) {
      if (!["another +", "scratch", "c"].includes(name)) continue;
      await enter();
      await expect.poll(() => button("Check lead")?.disabled).toBe(true);

      expect(button("Start")).toBeUndefined();
      expect(tab.controller(newDraft).get().from).toBe(from);
      expect(tab.controller(making).get()).toEqual(locked);
      await closeDialog();
    }
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("a corrected goal survives closing the refused dialog before the next Start", async () => {
  const { server, tab, element, page } = await mount();
  const slug = "held-correct";
  const field = () => form()?.querySelector<HTMLTextAreaElement>('[name="goal"]');
  const refuse = () =>
    held.get(slug)?.({ kind: "ran", code: 1, out: "", err: "mission: unknown project: mission" });
  try {
    await automatic(element);
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
    await userEvent.fill(field() ?? document.body, "Old goal");

    await click(button("Start"));
    await expect.poll(() => held.has(slug)).toBe(true);

    refuse();
    held.delete(slug);
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    await userEvent.fill(field() ?? document.body, "Corrected goal");
    expect(tab.controller(newDraft).get().goal).toBe("Corrected goal");
    await closeDialog();
    await open(element);
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    await click(button("Start"));
    await expect.poll(() => held.has(slug)).toBe(true);
    expect(asked.at(-1)).toBe('new mission/held-correct "Corrected goal" automatic');
  } finally {
    refuse();
    held.delete(slug);

    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("each correction survives a refusal and a reopen and reaches the next Start alone", async () => {
  const { tab, server, page, element } = await mount();
  const expected = {
    ...blankDraft,
    project: "zeta",
    from: "scratch-a",
    slug: "held-original",
    goal: "First goal",
    host: "far-id",
  };
  const field = (name: string) =>
    form()?.querySelector<HTMLElement>(`[name="${name}"]`) ?? document.body;
  const choose = async (name: string, value: string) => {
    await expect.poll(() => optionOf(field(name), value)).toBeTruthy();
    await userEvent.selectOptions(field(name), value);
  };

  const corrections = [
    [{ main: true }, () => click(form()?.querySelector('input[value="main"]'))],
    [{ long: true }, () => click(form()?.querySelector('input[value="long"]'))],
    [{ project: "mission", projectRevision: 1 }, () => choose("project", "mission")],
    [
      { slug: "held-changed" },
      () => browser.getByRole("textbox", { name: "Slug", exact: true }).fill("held-changed"),
    ],
    [{ goal: "Second goal" }, () => userEvent.fill(field("goal"), "Second goal")],
    [{ mode: "acceptEdits", modeBase: "claude" }, () => choose("mode", "acceptEdits")],
    [{ model: "m1" }, () => choose("model", "m1")],
    [{ effort: "high" }, () => choose("effort", "high")],
    [{ host: "", model: "", effort: "" }, () => userEvent.selectOptions(field("host"), "")],
  ] as const;

  const submit = async () => {
    const { slug, goal, from, project, host, main, long, mode, model, effort } = expected;
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    await click(button("Start"));
    await expect.poll(() => held.has(slug)).toBe(true);

    const state = tab.controller(making).get();
    expect(asked.at(-1)).toBe(
      `new ${project}/${slug} "${goal}"${long ? " --long" : ""}${main ? " --main" : ""}`,
    );
    expect(lastTarget).toBe(host || undefined);

    if (host) {
      expect(state?.pick).toMatchObject({
        project,
        slug,
        from,
        goal,
        server: host,
        doer: { provider: "claude", model, effort, mode },
      });
    } else {
      expect(state?.pick).toBeUndefined();
      expect(tab.controller(newDraft).get()).toMatchObject({ from, goal, model, effort, mode });
    }

    held.get(slug)?.({
      kind: "ran",
      code: 1,
      out: "",
      err: "mission: unknown project: " + project,
    });
    held.delete(slug);
    await expect.poll(() => tab.controller(making).get()?.failed).toBe(true);
  };

  try {
    tab.controller(newDraft).set({ ...expected });
    await open(element);
    await expect.poll(() => optionOf(field("mode"), "acceptEdits")).toBeTruthy();
    await submit();

    for (const [patch, change] of corrections) {
      await change();
      Object.assign(expected, patch);
      await closeDialog();
      await open(element);

      await expect
        .poll(() => tab.controller(newDraft).get())
        .toMatchObject({ ...expected, revision: expect.any(Number) });
      await expect.poll(() => form()?.querySelector("[name=mode]")).toBeTruthy();
      await submit();
    }
  } finally {
    held.get(expected.slug)?.({ kind: "ran", code: 1, out: "", err: "refused" });
    held.delete(expected.slug);

    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

for (const path of ["Home", "far-id", "Open anyway"]) {
  const host = path === "far-id" ? path : "";
  test(
    "a successful request leaves the next edit in the draft without the sent scratch chat on " +
      path,
    async () => {
      const { server, tab, page, element, fake, clock } = await mount();
      const slug = "held-edit";
      daemonCalls.length = 0;
      try {
        const source = lead("source");
        source.agent.labels = { purpose: "scratch" };
        fake.tell({ kind: "upsert", entry: source });
        server
          .controller(farReach)
          .set({ "Build Mac": { server: "far-id", listed: true, reach: "on" } });

        tab.controller(newDraft).set({ ...blankDraft, host, from: "lead-source" });
        await open(element);
        await expect.poll(() => form()?.querySelector("[name=mode]")).toBeTruthy();
        await fill(form(), slug, "First");
        await expect.poll(() => held.has(slug)).toBe(true);

        await userEvent.fill(form()?.querySelector("textarea") ?? document.body, "Next goal");
        await click(form()?.querySelector('input[value="main"]'));
        held.get(slug)?.({ kind: "ran", code: 0, out: "lead", err: "" });

        if (host) {
          server
            .controller(farLeads)
            .set({ agent: lead(slug).agent, server: host, host: "Build Mac", stale: false });
          server.controller(missions).set({ ...row(slug), host: "Build Mac" });
        } else {
          fake.tell({ kind: "upsert", entry: lead(slug) });
          if (path === "Open anyway") {
            await expect.poll(steps).toContain("board waiting");
            await act(async () => clock.advance(90_000));
            await expect.poll(() => button("Open anyway")).toBeTruthy();
            await click(button("Open anyway"));
          } else server.controller(missions).set(row(slug));
        }
        await expect
          .poll(() => daemonCalls.filter((call) => call.startsWith("archiveAgent")))
          .toEqual(['archiveAgent ["lead-source"]']);
        await dialogGone();
        await open(element);

        expect(tab.controller(newDraft).get()).toMatchObject({
          from: "",
          goal: "Next goal",
          main: true,
        });
        const next = new FormData(form() ?? undefined);
        expect(next.get("from")).toBe("");
        expect(next.get("goal")).toBe("Next goal");
        expect(picked()).toEqual(["done", "main"]);
      } finally {
        held.delete(slug);
        await act(async () => page.unmount());
        element.remove();
        await tab.close();
        await server.close();
      }
    },
  );
}

for (const change of [true, false]) {
  const picks = { model: "m1", effort: "high", mode: "acceptEdits" };
  const expected = change ? { ...picks, model: "", effort: "" } : picks;
  test(
    change
      ? "changing servers drops the old model and effort before Start"
      : "a missing catalog entry stays visible on the same server through Start",
    async () => {
      const { server, tab, page, element } = await mount([], undefined, false, "remote-only");
      const slug = "held-catalog";
      const select = (name: string) =>
        form()?.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
      const choose = async (name: string, value: string) => {
        await expect.poll(() => optionOf(select(name), value)).toBeTruthy();
        await userEvent.selectOptions(select(name) ?? document.body, value);
      };
      try {
        if (!change) tab.controller(newDraft).set({ ...blankDraft, host: "far-id", ...picks });
        await open(element);

        if (change) {
          await choose("model", "m1");
          await choose("effort", "high");
          await choose("mode", "acceptEdits");
          await choose("host", "far-id");
        }

        await expect.poll(() => optionOf(select("model"), "remote-only")).toBeTruthy();
        expect(select("model")?.value).toBe(expected.model);
        expect(select("effort")?.value).toBe(expected.effort);

        await fill(form(), slug, "Start here");
        await expect.poll(() => held.has(slug)).toBe(true);
        expect(tab.controller(making).get()?.pick?.doer).toEqual({
          provider: "claude",
          ...expected,
        });
      } finally {
        held.get(slug)?.({
          kind: "ran",
          code: 1,
          err: "mission: unknown project: mission",
          out: "",
        });
        held.delete(slug);

        await act(async () => page.unmount());
        element.remove();
        await tab.close();
        await server.close();
      }
    },
  );
}

test("Home scratch stays with its original lead during the board wait", async () => {
  const slug = "home-swap";
  daemonCalls.length = doerAsked.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    const source = lead("source");
    source.agent.labels = { purpose: "scratch" };
    fake.tell({ kind: "upsert", entry: source });

    const result = tab.run(newMission, {
      input: { project: "mission", slug, from: "lead-source", goal: "Keep source" },
    });
    await expect.poll(steps).toContain("lead waiting");
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await expect.poll(steps).toContain("board waiting");

    fake.tell({ kind: "remove", id: "lead-" + slug });
    const replacement = lead(slug);
    replacement.agent.id = "replacement";
    fake.tell({ kind: "upsert", entry: replacement });

    await expect
      .poll(() =>
        tab
          .controller(agents)
          .get()
          .map((a) => a.id),
      )
      .toContain("replacement");
    server.controller(missions).set(row(slug));
    await result;
    expect(daemonCalls.join(" ")).not.toMatch(/replacement|archiveAgent/);

    expect(dialog()?.textContent).toContain("Could not confirm delivery");
    expect(doerAsked).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("overlapping Home submissions ask for one lead and one doer", async () => {
  const slug = "overlap";
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    await expect.poll(() => doerPart()?.querySelector('[name="mode"]')).toBeTruthy();
    const box = form();
    const goal = box?.querySelector<HTMLTextAreaElement>('[name="goal"]');

    if (!box || !goal) throw Error("no fields");
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
    await userEvent.fill(goal, "Start once");
    await act(async () => {
      box.requestSubmit();
      box.requestSubmit();
    });

    await expect.poll(steps).toContain("lead waiting");
    server.controller(missions).set(row(slug));
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await dialogGone();

    expect([asked.length, doerAsked.length, daemonCalls.length]).toEqual([1, 1, 1]);
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("server assignment is notified once without another start", async () => {
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, element, page, fake } = await mount();
  try {
    await open(element);
    const slug = "preassigned";
    const result = tab.run(newMission, { input: { project: "mission", slug, goal: "Test" } });
    await expect.poll(steps).toContain("lead waiting");

    server.controller(missions).set(row(slug));
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await result;
    expect(doerAsked).toHaveLength(0);

    expect(daemonCalls).toHaveLength(1);
    expect(daemonCalls[0]).toContain("for this mission: d1.");
  } finally {
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

for (const refused of [true, false]) {
  test("first assignment result from server " + (refused ? "refused" : "unknown"), async () => {
    asked.length = doerAsked.length = daemonCalls.length = 0;
    const { server, tab, element, page, fake, clock } = await mount();
    const slug = "held-first";
    try {
      await open(element);
      await fill(form(), slug, "Do this once");
      await expect.poll(() => held.has(slug)).toBe(true);
      const first: Ran = refused
        ? { kind: "ran", code: 1, out: "", err: refusal(slug) }
        : { kind: "failed", why: "lost" };

      held.get(slug)?.({ kind: "ran", code: 0, out: "lead", err: "", first });
      await expect.poll(steps).toContain("lead waiting");
      fake.tell({ kind: "upsert", entry: lead(slug) });
      if (!refused) await expect.poll(steps).toContain("doer waiting");

      await act(async () => clock.advance(6000));
      await expect.poll(steps).toContain("doer failed");
      await closeDialog();
      await open(element);

      expect(doerAsked).toHaveLength(0);
      if (refused) {
        expect(button("Open the mission")).toBeTruthy();
        await click(button("Retry doer"));
        await expect.poll(() => doerAsked.length).toBe(1);
        server.controller(missions).set(row(slug));

        await dialogGone();
      } else {
        await click(button("Check doer"));
        await expect.poll(steps).toContain("doer failed");
        expect(doerAsked).toHaveLength(0);
      }
      expect(asked).toHaveLength(1);
    } finally {
      held.delete(slug);
      await act(async () => page.unmount());
      element.remove();
      await tab.close();

      await server.close();
    }
  });
}

for (const sent of [true, false]) {
  test("the server owns the notice, with one id on manual retry: " + sent, async () => {
    asked.length = doerAsked.length = daemonCalls.length = 0;
    const { server, tab, element, page, fake } = await mount();
    const slug = "held-notice";
    try {
      await open(element);
      await fill(form(), slug, "Start once");
      await expect.poll(() => held.has(slug)).toBe(true);
      held.get(slug)?.({
        kind: "ran",
        code: 0,
        out: "lead-" + slug,
        err: "",
        first: { kind: "ran", code: 0, out: "doer d1 of mission/" + slug + ": ok", err: "" },
        notice: { id: "d1", lead: "lead-" + slug, messageId: "same-notice", sent },
      });

      await expect.poll(steps).toContain("lead waiting");
      server.controller(missions).set(row(slug));
      fake.tell({ kind: "upsert", entry: lead(slug) });
      if (!sent) {
        await expect.poll(steps).toContain("doer failed");
        expect(daemonCalls).toHaveLength(0);
        await click(button("Retry notification"));
      }

      await dialogGone();
      expect(daemonCalls).toHaveLength(sent ? 0 : 1);
      if (!sent) expect(daemonCalls[0]).toContain("same-notice");
      expect(doerAsked).toHaveLength(0);
    } finally {
      held.delete(slug);
      await act(async () => page.unmount());
      element.remove();
      await tab.close();

      await server.close();
    }
  });
}

// Contract v1: Mission itself starts the first doer and tells the lead. This tab starts none and sends no message.
const mine: FirstView = {
  kind: "read",
  status: {
    state: "pending",
    reason: null,
    requestId: "r1",
    revision: 1,
    canRetry: false,
    canCancel: true,
    canRelease: false,
    since: "2026-12-25T07:00:00Z",
    stale: false,
  },
};

test("Mission starts the doer itself: the app starts none, tells nobody, and opens the mission", async () => {
  asked.length = doerAsked.length = daemonCalls.length = 0;
  const { server, tab, router, element, page, fake } = await mount();
  const slug = "held-owned";
  try {
    await open(element);
    await fill(form(), slug, "Do this once");
    await expect.poll(() => held.has(slug)).toBe(true);
    held.get(slug)?.({ kind: "ran", code: 0, out: "lead", err: "", owner: "mission" });
    await expect.poll(steps).toContain("lead waiting");
    expect(dialog()?.querySelector("[data-step=doer]")?.textContent).toContain(
      "Mission starts its doer, and tells its lead",
    );

    server.controller(missions).set(row(slug));
    fake.tell({ kind: "upsert", entry: lead(slug) });
    await expect.poll(() => router.state.location.pathname).toBe(`/m/mission/${slug}`);
    await dialogGone();
    expect([doerAsked, daemonCalls]).toEqual([[], []]);
  } finally {
    held.delete(slug);
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test.each<[string, FirstView]>([
  ["read", mine],
  ["not shown by an older command", { kind: "unread", open: true, why: "An older command." }],
])(
  "a reply that does not say who starts the doer, and Mission has a request (%s): the app starts none, and hands the scratch chat over",
  async (name, view) => {
    asked.length = doerAsked.length = daemonCalls.length = 0;
    const { server, tab, router, element, page, fake } = await mount();
    const slug = `unsaid-${name.length}`;
    try {
      const source = lead("source");
      source.agent.labels = { purpose: "scratch" };
      fake.tell({ kind: "upsert", entry: source });
      await open(element);
      void Promise.resolve(
        tab.run(newMission, {
          input: { project: "mission", slug, from: "lead-source", goal: "Keep source" },
        }),
      );
      // the server cannot say it now: nothing goes, and the human can check again
      firsts.set(slug, "down");
      await expect.poll(steps).toContain("lead waiting");
      server.controller(missions).set(row(slug));
      fake.tell({ kind: "upsert", entry: lead(slug) });
      await expect
        .poll(() => dialog()?.querySelector("[data-said]")?.textContent)
        .toContain("Could not check who starts the doer. Nothing was sent. Check again.");
      expect([doerAsked, daemonCalls]).toEqual([[], []]);

      firsts.set(slug, view);
      await click(button("Check doer") ?? button("Retry doer"));
      await expect.poll(() => router.state.location.pathname).toBe(`/m/mission/${slug}`);
      await dialogGone();
      expect(doerAsked).toEqual([]);
      // the scratch chat's words go to the lead once, and no word of a doer
      const told = daemonCalls.filter((one) => one.startsWith("sendAgentMessage"));
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("original.txt");
      expect(told[0]).not.toContain("started a doer");
      expect(asked).toHaveLength(1);
    } finally {
      firsts.delete(slug);
      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  },
);

async function readyPictures(state: string) {
  if (!import.meta.env.VITE_SHOT) return;
  for (const width of [390, 1400]) {
    await browser.viewport(width, width === 390 ? 844 : 900);
    for (const tone of ["light", "dark"]) {
      document.documentElement.classList.toggle("dark", tone === "dark");
      await Promise.allSettled(document.getAnimations().map((one) => one.finished));
      await browser.screenshot({
        path: "../../.shots/machine-" + state + "-" + width + "-" + tone + ".png",
      });
    }
  }
  document.documentElement.classList.remove("dark");
  await browser.viewport(1024, 768);
}

test("machine readiness checks another listed project with the same server", async () => {
  const { readyNow } = await import("./paseo-side");
  const { element, page, server, tab } = await mount();
  const calls: string[] = [];
  readyNow.read = async ({ project, host }) => {
    calls.push(project + " " + host);
    return project === "mission"
      ? ["The secret INK is not there.", "The env value COLOR is not there."]
      : [];
  };
  try {
    await open(element);
    tab.run(freshNew, { input: { project: "journal" } });
    const field = (name: string) =>
      form()?.querySelector<HTMLSelectElement>("select[name=" + name + "]");
    await expect.poll(() => field("project")?.value).toBe("journal");
    await expect.poll(() => field("host")?.options.length).toBe(3);

    await userEvent.selectOptions(field("host") ?? document.body, "far-id");
    await expect.poll(() => calls).toEqual(["journal far-id"]);
    await userEvent.selectOptions(field("project") ?? document.body, "mission");
    await expect.poll(() => dialog()?.textContent).toContain("The env value COLOR is not there.");

    expect(button("Check again")?.disabled).toBe(false);
    expect(calls).toEqual(["journal far-id", "mission far-id"]);
    await readyPictures("missing");
  } finally {
    readyNow.read = async () => "unsupported";
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("machine readiness follows a pick, keeps the draft and ignores a late server", async () => {
  const { readyNow } = await import("./paseo-side");
  const { element, page, server, tab, clock } = await mount();
  const calls: string[] = [];
  const late = Promise.withResolvers<string[]>();

  const gaps = [
    "The secret INK is not there.",
    "Not signed in: gh has no sign-in.",
    "Origin gave no answer in 20 s.",
    "Git needs a clone.",
    "The look at it gave no answer.",
  ];
  readyNow.read = async ({ host }) => {
    calls.push(host);
    if (calls.length === 1) return late.promise;
    if (!host) return ["Check home."];
    return calls.length === 3 ? gaps : [];
  };

  try {
    await open(element);
    const host = () => form()?.querySelector<HTMLSelectElement>("select[name=host]");
    await expect.poll(() => host()?.options.length).toBe(3);
    const pick = (id: string) => userEvent.selectOptions(host() ?? document.body, id);
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill("journal");

    await pick(":least");
    expect(calls).toEqual([]);

    await pick("far-id");
    await expect.poll(() => dialog()?.textContent).toContain("Checking Build Mac…");

    await pick("");
    await expect.poll(() => dialog()?.textContent).toContain("Check home.");

    await act(async () => late.resolve(["Old result."]));
    await expect.poll(() => dialog()?.textContent).toContain("Check home.");
    await expect.poll(() => button("Start")?.disabled).toBe(false);

    await pick("far-id");
    await expect.poll(() => dialog()?.textContent).toContain("Old result.");
    expect(calls).toEqual(["far-id", ""]);

    await pick(":least");
    expect(dialog()?.textContent).not.toContain("Old result.");
    await act(async () => clock.advance(61000));

    await pick("far-id");
    await expect.poll(() => dialog()?.textContent).toContain("and 2 more");
    expect(button("Start")).toBeUndefined();
    await expect.poll(() => button("Check again")?.disabled).toBe(false);
    await readyPictures("five");

    await expect.poll(() => form()?.querySelector("details")?.open).toBe(false);
    await click(form()?.querySelector("summary"));
    await expect.poll(() => form()?.querySelector("details")?.open).toBe(true);
    for (const line of gaps) expect(dialog()?.textContent).toContain(line);

    await click(button("Check again"));
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    await expect.poll(() => dialog()?.textContent).not.toContain(gaps[0]);
    await readyPictures("ready");

    await expect
      .poll(() => form()?.querySelector<HTMLInputElement>("[name=slug]")?.value)
      .toBe("journal");
    expect(calls.length).toBe(4);
  } finally {
    readyNow.read = async () => "unsupported";
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("machine readiness leaves Start alone for old commands and unanswered checks", async () => {
  const { readyNow } = await import("./paseo-side");
  const { element, page, server, tab } = await mount();
  let answer: "unanswered" | "unsupported" = "unanswered";
  readyNow.read = async () => answer;

  try {
    await open(element);
    const host = () => form()?.querySelector<HTMLSelectElement>("select[name=host]");
    await expect.poll(() => host()?.options.length).toBe(3);

    await userEvent.selectOptions(host() ?? document.body, "far-id");
    await expect.poll(() => dialog()?.textContent).toContain("Could not check this server.");
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    await readyPictures("unanswered");

    answer = "unsupported";
    await userEvent.selectOptions(host() ?? document.body, "");
    await expect.poll(() => dialog()?.textContent).not.toContain("Could not check this server.");
    await expect.poll(() => button("Start")?.disabled).toBe(false);
  } finally {
    readyNow.read = async () => "unsupported";
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

for (const start of [false, true]) {
  test(
    "machine readiness after fifteen seconds, " +
      (start ? "a late reply leaves Start alone" : "a late problem blocks Start"),
    async () => {
      const { readyNow } = await import("./paseo-side");
      const { element, page, server, tab, clock } = await mount();
      const late = Promise.withResolvers<string[]>();
      const slug = "held-readiness";
      readyNow.read = () => late.promise;

      try {
        await open(element);
        await expect.poll(() => optionOf(form(), "far-id")).toBeTruthy();
        const field = (name: string) =>
          form()?.querySelector<HTMLElement>('[name="' + name + '"]') ?? document.body;
        await userEvent.selectOptions(field("host"), "far-id");
        await expect.poll(() => dialog()?.textContent).toContain("Checking Build Mac…");

        await act(async () => clock.advance(14_999));
        expect(button("Start")?.disabled).toBe(true);
        await act(async () => clock.advance(1));
        await expect.poll(() => button("Start")?.disabled).toBe(false);
        expect(dialog()?.textContent).toContain(
          "Still checking Build Mac. You can start; Mission checks again first.",
        );

        if (start) {
          await fill(form(), slug, "Draft a page");
          await expect.poll(() => held.has(slug)).toBe(true);
        }
        const problem = "The secret INK is not there.";
        await act(async () => late.resolve([problem]));
        if (start) {
          expect(dialog()?.textContent).not.toContain(problem);
          expect(button("Check again")).toBeUndefined();
          held.get(slug)?.({ kind: "ran", code: 1, out: "", err: "mission: unavailable" });
          await expect.poll(() => steps()).toContain("new failed");
        } else {
          await expect.poll(() => dialog()?.textContent).toContain(problem);
          expect(button("Check again")?.disabled).toBe(false);
          expect(button("Start")).toBeUndefined();
        }
      } finally {
        late.resolve([]);
        readyNow.read = async () => "unsupported";
        held.delete(slug);

        await act(async () => page.unmount());
        element.remove();
        await tab.close();
        await server.close();
      }
    },
  );
}

test("ready gate checks an automatic project on a chosen link and a project made in the dialog", async () => {
  const { readyNow } = await import("./paseo-side");
  const { element, page, server, tab } = await mount();
  const seen: string[] = [];
  readyNow.read = async ({ project, host }) => {
    seen.push(project + " " + host);
    return ["Missing on " + project];
  };

  try {
    tab.run(editDraft, { input: { host: "far-id" } });
    await open(element);
    await expect.poll(() => dialog()?.textContent).toContain("Missing on mission");
    await closeDialog();
    await open(element);

    const fold = () => dialog()?.querySelector<HTMLElement>("[data-new-project] summary");
    await expect.poll(fold).toBeTruthy();
    await click(fold());
    const box = document.querySelector<HTMLFormElement>('form[aria-label="New project"]');
    if (!box) throw Error("Missing New project");

    await userEvent.fill(box.querySelector("input[name=name]") ?? document.body, "journal");
    await act(async () => box.requestSubmit());
    await expect.poll(() => dialog()?.textContent).toContain("Missing on journal");
    expect(seen).toEqual(["mission far-id", "journal far-id"]);
    expect(button("Check again")?.disabled).toBe(false);
  } finally {
    readyNow.read = async () => "unsupported";
    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});

test("ready gate returns the editable draft and a fresh check after a sure refusal", async () => {
  const { readyNow } = await import("./paseo-side");
  const { element, page, server, tab } = await mount();
  let reads = 0;
  readyNow.read = async () => {
    reads++;
    return [];
  };
  const slug = "held-gate";

  try {
    await open(element);
    await expect.poll(() => optionOf(form(), "far-id")).toBeTruthy();
    await userEvent.selectOptions(
      form()?.querySelector("select[name=host]") ?? document.body,
      "far-id",
    );
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    await fill(form(), slug, "Keep this goal");

    await expect.poll(() => held.has(slug)).toBe(true);
    const reason = "The secret INK is not there.";
    held.get(slug)?.({ kind: "failed", why: reason, notReady: [reason] });
    await expect.poll(() => button("Check again")?.disabled).toBe(false);
    expect(button("Check lead")).toBeUndefined();

    const box = form();
    if (!box) throw Error("Missing draft");
    expect(new FormData(box).get("goal")).toBe("Keep this goal");
    expect(dialog()?.textContent?.split(reason)).toHaveLength(2);
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill("other");

    await click(button("Check again"));
    await expect.poll(() => button("Start")?.disabled).toBe(false);
    expect(reads).toBe(2);
    expect(dialog()?.textContent).not.toContain(reason);
    expect(new FormData(box).get("slug")).toBe("other");
  } finally {
    held.delete(slug);
    readyNow.read = async () => "unsupported";

    await act(async () => page.unmount());
    element.remove();
    await tab.close();
    await server.close();
  }
});
