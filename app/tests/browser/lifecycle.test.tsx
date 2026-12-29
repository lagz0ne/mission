import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vite-plus/test";
import { page as browser, userEvent } from "vite-plus/test/browser/context";
import { z } from "zod/mini";

import { board } from "@/board";
import { boardApi, missions, type Mission } from "@/board/contract";
import { NewMission } from "@/board/life";
import { newDraft, freshNew } from "@/board/new-draft";
import { readProjects } from "@/board/project-list";
import { Admin } from "@/chats/admin";
import { BriefMore } from "@/chats/brief-more";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

// A mission's lifecycle from the app: each button runs the command line on the server; here the server's side of
// the call keeps what it was asked and answers as the command would.

const mission = (slug: string): Mission => ({
  project: "mission",
  slug,
  legs: [{ leg: "build", state: "now", text: "build", since: "2026-12-11T10:00:00Z" }],
  state: "now",
  last: "2026-12-11T12:00:00Z",
  focus: { leg: "build", text: "build", more: 0 },
});

/** A lead as the daemon lists it. */
const agent = (id: string, slug: string, status: string) => ({
  agent: {
    id,
    title: `m: mission/${slug}`,
    status,
    provider: "claude",
    workspaceId: "w1",
    cwd: "/repo",
    createdAt: "2026-12-11T10:00:00Z",
    updatedAt: "2026-12-11T12:00:00Z",
    labels: { role: "lead", project: "mission", mission: slug },
    pendingPermissions: [],
  },
  project: { projectName: "mission" },
});

// Where the app went (paseo's go): a retire that went goes to "/", the next mission.
const went: string[] = [];

// mission/app has a lead that waits; mission/busy one that works; mission/sleepy one Paseo let go after an hour idle
// (closed, not archived: still its lead); mission/alone none. A lead stopped ends its turn.
const stopped: string[] = [];

/**
 * Paseo's projects, as its daemon answers: a new folder in a parent (one named "nope" is there already), a clone into
 * a parent, a folder already here ("/gone" is not; "/empty" gives no folder back).
 */
const places: Record<string, (given: unknown) => unknown> = {
  createProjectDirectory: (given) => {
    const { parentPath, name } = z
      .object({ parentPath: z.string(), name: z.string() })
      .parse(given);
    if (name === "nope") {
      return { directoryPath: null, project: null, error: "nope is there already" };
    }
    return {
      directoryPath: `${parentPath}/${name}`,
      project: { projectRootPath: `${parentPath}/${name}` },
      error: null,
    };
  },
  cloneGithubProject: (given) => {
    const { repo, targetDirectory } = z
      .object({ repo: z.string(), targetDirectory: z.string() })
      .parse(given);
    return {
      repo,
      checkoutPath: `${targetDirectory}/${repo.split("/").at(-1) ?? ""}`,
      project: null,
      error: null,
    };
  },
  addProject: (given) => {
    if (given === "/gone") throw new Error("directory not found");
    if (given === "/empty") return { project: null, error: null };
    return { project: { projectRootPath: String(given) }, error: null };
  },
};

/** What Paseo was asked of its projects, in order. */
const placedAsks: string[] = [];

const leads = fakeLink(
  JSON.parse(
    JSON.stringify([
      agent("lead-1", "app", "idle"),
      agent("lead-2", "busy", "running"),
      agent("lead-3", "sleepy", "closed"),
    ]),
  ),
  false,
  {
    call: async (method, args) => {
      if (method === "listHosts") {
        return {
          self: { label: "Away" },
          hosts: [
            {
              label: "Away",
              serverId: "srv-far",
              targetDescription: "East",
              status: "online",
              enabled: true,
            },
            {
              label: "Away",
              serverId: "srv-west",
              targetDescription: "West",
              status: "online",
              enabled: true,
            },
            {
              label: null,
              serverId: "srv-other",
              targetDescription: "Spare",
              status: "online",
              enabled: true,
            },
            {
              label: "Desk",
              serverId: "first-shared",
              targetDescription: "10.0.0.1",
              status: "online",
              enabled: true,
            },
            {
              label: "Desk",
              serverId: "second-shared",
              targetDescription: "ssh://10.0.0.2",
              status: "online",
              enabled: true,
            },
          ],
        };
      }
      if (method === "sendAgentMessage") return true;
      const place = places[method];
      if (place) {
        placedAsks.push(`${method} ${JSON.stringify(args[0])}`);
        return place(args[0]);
      }

      if (method !== "cancelAgent") throw new Error(`no ${method} in this test`);
      stopped.push(String(args[0]));
      leads.tell({
        kind: "upsert",
        entry: JSON.parse(JSON.stringify(agent("lead-2", "busy", "idle"))),
      });
      return true;
    },
  },
);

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

const asked: string[] = [];
const targets: (string | undefined)[] = [];

/** The projects put in the config file; while configDown holds a word, the config cannot be read. */
const added: string[] = [];
let holdAdd: Promise<void> | undefined;
const configDown: string[] = [];

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.life.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.life.detail",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
    }),
    "ask.answer": operation({
      label: "test.life.answer",
      input: boardApi["ask.answer"].input,
      run: () => ({ kind: "noted" }) as const,
    }),
    // app has no worktree yet and a page; busy has a worktree made for its next lead; alone's project has none
    "mission.page": operation({
      label: "test.life.page",
      input: boardApi["mission.page"].input,
      run: (_, { input }) => {
        const path = `docs/missions/${input.slug}.md`;
        if (input.slug === "app") {
          return {
            page: "# The app\n\nWhat it is for.",
            path,
            worktree: "none",
            branch: "",
          } as const;
        }
        if (input.slug === "busy") {
          // A branch written by hand can hold $' (String.replace reads it as the text after the match).
          return { page: "", path, worktree: "made", branch: "m-busy$'x" } as const;
        }
        return { page: "", path, worktree: "off", branch: "" } as const;
      },
    }),
    // the config file's projects: mission and tools, in /dev; one named taken is there already
    "projects.read": operation({
      label: "test.life.projects",
      input: boardApi["projects.read"].input,
      run: () => {
        if (configDown.length > 0) throw new Error("the config is away");
        return {
          farDoer: true,
          projects: [
            { name: "tools", dir: "/dev/tools" },
            { name: "mission", dir: "/dev/mission" },
          ],
          parent: "/dev",
        };
      },
    }),
    "project.add": operation({
      label: "test.life.addProject",
      input: boardApi["project.add"].input,
      run: async (_, { input }) => {
        if (input.name === "taken") {
          return { kind: "failed", why: "taken is a project already" } as const;
        }
        added.push(`${input.name} ${input.dir}`);
        await holdAdd;
        return { kind: "added", name: input.name, dir: input.dir } as const;
      },
    }),
    // as the command line answers: a start names the lead, a retire with a running lead says why, a slug taken fails
    ...noFirst,
    "doer.run": operation({
      label: "test.lifecycle.doer",
      input: boardApi["doer.run"].input,
      run: () =>
        ({
          kind: "ran",
          code: 0,
          err: "",
          out: "doer worker of mission/fresh: model claude",
        }) as const,
    }),
    "mission.run": operation({
      label: "test.life.run",
      input: boardApi["mission.run"].input,
      depends: { rows: missions.controller },
      run: ({ rows }, { input }) => {
        asked.push(`${input.command} ${input.project}/${input.slug} ${JSON.stringify(input.goal)}`);
        targets.push(input.host);

        if (input.slug === "taken") {
          return {
            kind: "ran",
            code: 1,
            err: "",
            out: 'mission/taken has a lead: abc1234 (idle) in workspace "Roadmap".\nTalk to it: mission send mission/taken "...". Do not start a second lead.\n',
          } as const;
        }

        if (input.command === "retire" && input.slug === "alone") {
          return { kind: "failed", why: "mission retire stopped after 60 s" } as const;
        }

        if (input.command === "retire" && input.slug === "busy") {
          return { kind: "ran", code: 0, out: "retired mission/busy\n", err: "" } as const;
        }

        if (input.command === "retire") {
          return {
            kind: "ran",
            code: 1,
            out: "",
            err: "mission: lead lead-1 is running\n",
          } as const;
        }
        // a new mission: its lead is in Paseo, and its ledger on the board (the dialog waits for both)
        if (input.command === "new") {
          leads.tell({
            kind: "upsert",
            entry: JSON.parse(JSON.stringify(agent("lead-9", input.slug, "running"))),
          });
          rows.set({ ...mission(input.slug), legs: [], state: "next" });
        }
        return { kind: "ran", code: 0, out: "lead-9\n", err: "Using workspace w1\n" } as const;
      },
    }),
  },
});

/** The stand-in server with four missions, and a tab that shows `view` at "/". */
async function mount(view: () => ReactNode) {
  const paseoSide = serverSide(leads.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  const write = server.controller(missions);
  // each with its row: a foot whose mission's ledger is not read does not know where its lead runs (xr-s8)
  for (const slug of ["app", "busy", "alone", "sleepy"]) write.set(mission(slug));

  const backend = paseo({ store: localStorage, go: (href) => void went.push(href) });
  const tab = await createScope({
    capsules: [
      exits({ store: localStorage }),
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      ...tabSide(),
      board.api({ remote: memory.client }),
      shell(),
      backend,
    ],
    presets: [preset(backend.daemon, async () => daemon)],
  }).ready;

  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: view }),
      createRoute({ getParentRoute: () => root, path: "/m/$project/$slug", component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  await act(async () => {
    page.render(
      <ScopeProvider scope={tab}>
        <RouterProvider router={router} />
      </ScopeProvider>,
    );
  });
  return { server, tab, element, page };
}

/** A button or a link by its words. */
const button = (within: ParentNode, name: string) =>
  [...within.querySelectorAll<HTMLElement>("button, a, summary")].find(
    (one) => one.textContent?.trim() === name,
  );

const click = async (one: HTMLElement | null | undefined) => {
  if (!one) throw new Error("nothing to click");
  await act(async () => one.click());
};

/** An item of the open menu (one shutting may still be on its way out), by its words. */
const menuItem = (name: string) =>
  [
    ...document.querySelectorAll<HTMLElement>("[role='menu']:not([data-closed]) [role='menuitem']"),
  ].find((one) => one.textContent?.trim() === name);

/** Opens a foot's one menu, Actions, and picks `name`. */
const pick = async (within: ParentNode, name: string) => {
  await click(button(within, "Actions"));
  await expect.poll(() => menuItem(name)).toBeDefined();
  await click(menuItem(name));
};

test("a lead starts where none runs, a mission retires after a yes, and a new mission opens its chat", async () => {
  const { server, tab, element, page } = await mount(() => (
    <>
      <Admin project="mission" slug="app" />
      <Admin project="mission" slug="busy" />
      <Admin project="mission" slug="alone" />
      <Admin project="mission" slug="sleepy" />
      <NewMission />
    </>
  ));

  const lead = (slug: string) =>
    element.querySelector(`[data-admin="mission/${slug}"]`) ?? document.createElement("section");
  await expect.poll(() => lead("sleepy").textContent).toContain("The lead sleeps");

  // A lead that sleeps is still the lead: its menu says why it sleeps, and has no Start a lead, so no second one starts.
  await click(button(lead("sleepy"), "Actions"));
  await expect.poll(() => menuItem("Stop")).toBeDefined();
  expect(document.querySelector("[role='menu']:not([data-closed])")?.textContent).toContain(
    "Its lead sleeps",
  );
  expect(menuItem("Start a lead")).toBeUndefined();
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await expect.poll(() => document.querySelector("[role='menu']:not([data-closed])")).toBeNull();

  // No lead: a new one starts, and the app says what the command said.
  expect(lead("alone").textContent).toContain("No lead");
  await pick(lead("alone"), "Start a lead");
  await expect
    .poll(() => lead("alone").querySelector("[data-said]")?.textContent)
    .toContain("lead-9");
  expect(asked).toEqual(['start mission/alone ""']);

  // A lead that waits: retire asks first; Keep does nothing, Retire runs it and shows why it did not go.
  await pick(lead("app"), "Retire");
  const sure = () => document.querySelector('[data-slot="alert-dialog-content"]') ?? document.body;
  await expect.poll(() => sure().textContent).toContain("Retire mission/app?");
  await click(button(sure(), "Keep"));
  expect(asked).toHaveLength(1);
  await pick(lead("app"), "Retire");
  await expect.poll(() => button(sure(), "Retire")).toBeDefined();
  await click(button(sure(), "Retire"));
  const said = () => lead("app").querySelector("[data-said]");
  await expect.poll(() => said()?.textContent).toContain("lead lead-1 is running");
  expect(said()?.className).toContain("text-destructive");
  expect(asked[1]).toBe('retire mission/app ""');
  expect(went).toEqual([]);

  // A lead at work: stop and retire, after a yes; its turn stops first, then the mission retires.
  expect(lead("busy").textContent).toContain("Actions");
  await pick(lead("busy"), "Stop and retire");
  await expect.poll(() => sure().textContent).toContain("Stop and retire mission/busy?");
  await click(button(sure(), "Stop and retire"));
  await expect
    .poll(() => lead("busy").querySelector("[data-said]")?.textContent)
    .toContain("retired mission/busy");
  expect(stopped).toEqual(["lead-2"]);
  expect(asked[2]).toBe('retire mission/busy ""');
  // retired: the app goes to "/", the next mission
  expect(went).toEqual(["/"]);

  // No lead: it retires too, beside a start; a command that could not run says why.
  await pick(lead("alone"), "Retire");
  await expect.poll(() => sure().textContent).toContain("Retire mission/alone?");
  await click(button(sure(), "Retire"));
  await expect
    .poll(() => lead("alone").querySelector("[data-said]")?.textContent)
    .toContain("mission retire stopped after 60 s");
  expect(asked[3]).toBe('retire mission/alone ""');
  expect(went).toEqual(["/"]);

  // A new mission: its project, slug and goal; one the command refuses says why, then one it makes opens.
  await click(element.querySelector<HTMLElement>('[aria-label="New mission"]'));
  const form = () =>
    document.querySelector<HTMLFormElement>("[data-create=new-mission] form#new-mission");
  await expect.poll(() => form()).not.toBeNull();
  const fill = async (slug: string) => {
    const box = form();
    if (!box) throw new Error("no form");
    expect(box.querySelector("select")?.value).toBe("mission");
    const slugBox = box.querySelector<HTMLInputElement>('[name="slug"]');
    const goalBox = box.querySelector<HTMLTextAreaElement>('[name="goal"]');
    if (!slugBox || !goalBox) throw new Error("no fields");
    await browser.getByRole("textbox", { name: "Slug", exact: true }).fill(slug);
    await userEvent.fill(goalBox, "  a goal  ");

    await act(async () => box.requestSubmit());
  };
  const serverChoice = () => form()?.querySelector<HTMLSelectElement>('select[name="host"]');
  await expect.poll(() => serverChoice()?.options.length).toBe(6);
  const choice = serverChoice();
  if (!choice) throw new Error("no choice picker");
  expect(choice.value).toBe("");
  expect([...choice.options].map((row) => row.text)).toEqual([
    "Home · Away",
    "Away · Linked server · East",
    "Away · Linked server · West",
    "Spare",
    "Desk · Linked server · t-shared",
    "Desk · Linked server · d-shared",
  ]);
  await userEvent.selectOptions(choice, "srv-far");
  await fill("taken");
  await expect.poll(() => form()?.textContent).toContain("mission/taken has a lead");
  // the step that failed says so, and Start is there again
  expect(form()?.querySelector('[data-step="new"]')?.getAttribute("data-state")).toBe("failed");
  await userEvent.selectOptions(choice, "");
  await fill("fresh");
  // made: the dialog shuts and the app goes to its chat (bug b-create)
  await expect.poll(() => went.at(-1)).toBe("/m/mission/fresh");
  await expect.poll(() => form()).toBeNull();
  expect(targets.slice(-2)).toEqual(["srv-far", undefined]);
  expect(asked.slice(4)).toEqual(['new mission/taken "a goal"', 'new mission/fresh "a goal"']);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("the brief's end shows a mission's page when it opens, and makes a worktree where its project has them", async () => {
  const { server, tab, element, page } = await mount(() => (
    <>
      <div data-at="app">
        <BriefMore project="mission" slug="app" />
      </div>
      <div data-at="busy">
        <BriefMore project="mission" slug="busy" />
      </div>
      <div data-at="alone">
        <BriefMore project="mission" slug="alone" />
      </div>
    </>
  ));
  const at = (slug: string) =>
    element.querySelector(`[data-at="${slug}"]`) ?? document.createElement("div");
  await expect.poll(() => button(at("app"), "Make a worktree")).toBeDefined();

  // No worktree yet: one is made for the next lead, and the app says what the command said.
  expect(at("app").textContent).toContain("Make one, and the next lead works there");
  await click(button(at("app"), "Make a worktree"));
  await expect.poll(() => at("app").querySelector("[data-said]")?.textContent).toContain("lead-9");
  expect(asked.at(-1)).toBe('worktree mission/app ""');

  // One made already: where the next lead starts, and no button. A project with no worktrees: no row.
  await expect
    .poll(() => at("busy").textContent)
    .toContain("Made, on m-busy$'x: the next lead starts there.");
  expect(button(at("busy"), "Make a worktree")).toBeUndefined();
  // its branch, to copy (the human, 12-16: "some other places should be so as well")
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const branch = at("busy").querySelector<HTMLButtonElement>("button[aria-label='Copy branch']");
  await act(async () => branch?.click());
  await expect.poll(() => write.mock.calls).toEqual([["m-busy$'x"]]);
  write.mockRestore();
  expect(at("alone").querySelector("[data-worktree]")).toBeNull();

  // The page is folded and not read until it opens; then it shows as the lead wrote it, or says it is not there.
  expect(element.querySelector("[data-page]")).toBeNull();
  await click(button(at("app"), "Mission page"));
  await expect.poll(() => at("app").querySelector("[data-page] h1")?.textContent).toBe("The app");
  expect(at("app").querySelector("[data-page]")?.textContent).toContain("What it is for.");
  // open stays open, for every mission's brief
  await expect.poll(() => at("alone").textContent).toContain("No docs/missions/alone.md yet.");

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

test("New project in the New mission dialog: Paseo makes or finds its folder, the config takes it, the mission's project picks it", async () => {
  const { server, tab, element, page } = await mount(() => <NewMission />);

  await click(element.querySelector<HTMLElement>('[aria-label="New mission"]'));
  const dialog = () => document.querySelector<HTMLElement>('[data-slot="dialog-content"]');
  const select = () => dialog()?.querySelector<HTMLSelectElement>('select[name="project"]');
  // the config's projects, a project with no mission yet too, with the ones with missions
  await expect
    .poll(() => [...(select()?.options ?? [])].map((one) => one.value))
    .toEqual(["mission", "tools"]);
  // a + on a project's head picked tools: the dialog is on it; a project made here wins over it (new-new)
  await act(async () => expect(tab.run(freshNew, { input: { project: "tools" } })).toBe(true));
  await expect.poll(() => select()?.value).toBe("tools");

  const form = () => document.querySelector<HTMLFormElement>('form[aria-label="New project"]');
  // its form loads with the dialog, not at start
  const fold = () => dialog()?.querySelector<HTMLElement>("[data-new-project] summary");
  await expect.poll(fold, { timeout: 10_000 }).toBeTruthy();
  await click(fold());
  await expect.poll(() => form()).not.toBeNull();
  // a new folder goes where most projects are
  await expect
    .poll(() => form()?.querySelector<HTMLInputElement>('[name="where"]')?.value)
    .toBe("/dev");

  const make = async (fields: { name: string; how?: string; where?: string; repo?: string }) => {
    const box = form();
    if (!box) throw new Error("no new project form");

    const set = (name: string, value: string | undefined) => {
      const one = box.querySelector<HTMLInputElement>(`[name="${name}"]`);
      if (one && value !== undefined) one.value = value;
    };
    set("name", fields.name);
    set("where", fields.where);
    set("repo", fields.repo);
    box.querySelector<HTMLInputElement>(`[name="how"][value="${fields.how ?? "folder"}"]`)?.click();

    await act(async () => box.requestSubmit());
  };
  const said = () => form()?.querySelector("[role=status], [role=alert]")?.textContent;

  // a new folder: Paseo makes it, the config takes it, and the mission's project is the new one
  await make({ name: "fresh-app" });
  await expect.poll(said).toBe("fresh-app is a project, in /dev/fresh-app.");
  await expect.poll(() => select()?.value).toBe("fresh-app");
  expect(tab.controller(newDraft).get().project).toBe("fresh-app");
  expect(added).toEqual(["fresh-app /dev/fresh-app"]);
  expect(placedAsks.at(-1)).toBe('createProjectDirectory {"parentPath":"/dev","name":"fresh-app"}');

  // one Paseo will not make says why
  await make({ name: "nope" });
  await expect.poll(said).toBe("nope is there already");

  // a clone goes into the parent, in a folder of the repo's name
  await make({ name: "cloned", how: "clone", repo: " owner/kit ", where: "/dev" });
  await expect.poll(said).toBe("cloned is a project, in /dev/kit.");
  expect(placedAsks.at(-1)).toBe(
    'cloneGithubProject {"repo":"owner/kit","targetDirectory":"/dev"}',
  );

  // a folder already here: one that is not there, one Paseo gives nothing for, one whose name the config has
  await make({ name: "here", how: "existing", where: "/gone" });
  await expect.poll(said).toBe("directory not found");
  await make({ name: "here", how: "existing", where: "/empty" });
  await expect.poll(said).toBe("Paseo gave no folder");
  await make({ name: "taken", how: "existing", where: "/srv/taken" });
  await expect
    .poll(said)
    .toBe("Paseo has it in /srv/taken, but Mission did not take it: taken is a project already");
  expect(added).toEqual(["fresh-app /dev/fresh-app", "cloned /dev/kit"]);

  // a config that cannot be read: the list says so, and keeps what it had
  configDown.push("away");
  const read = await tab.run(readProjects, { input: {} });
  configDown.pop();
  expect(read.kind).toBe("failed");
  await expect
    .poll(() => [...(select()?.options ?? [])].map((one) => one.value))
    .toEqual(["cloned", "fresh-app", "mission", "tools"]);

  await act(async () => page.unmount());
  element.remove();
  await tab.close();
  await server.close();
});

for (const [path, expected] of [
  ["fresh mission", "tools"],
  ["fresh same project", "mission"],
  ["typing", "earlier"],
  ["manual pick", "tools"],
] as const) {
  test("a late New project reply respects " + path, async () => {
    const { server, tab, element, page } = await mount(() => <NewMission />);
    const gate = Promise.withResolvers<void>();
    holdAdd = gate.promise;

    const trigger = () => element.querySelector<HTMLElement>('[aria-label="New mission"]');
    const field = (name: string) =>
      document.querySelector<HTMLInputElement>(`#new-mission [name="${name}"]`);
    try {
      await click(trigger());
      const fold = () => document.querySelector<HTMLElement>("[data-new-project] summary");
      await expect.poll(fold).toBeTruthy();
      await click(fold());
      const box = document.querySelector<HTMLFormElement>('form[aria-label="New project"]');
      if (!box) throw new Error("No project form");
      await expect
        .poll(() => box.querySelector<HTMLInputElement>('[name="where"]')?.value)
        .toBe("/dev");
      await expect.poll(() => field("project")?.value).toBe("mission");
      const count = added.length;
      await browser.getByRole("textbox", { name: "Name", exact: true }).fill("earlier");
      await click(button(box, "Make project"));
      await expect.poll(() => added[count]).toBe("earlier /dev/earlier");

      if (path.startsWith("fresh")) {
        await click(button(document.body, "Close"));
        await expect.poll(() => field("project")).toBeNull();
        tab.run(freshNew, { input: { project: expected } });
        await click(trigger());
        await expect.poll(() => field("project")?.value).toBe(expected);
      }
      if (path === "manual pick") {
        await userEvent.selectOptions(field("project") ?? document.body, "tools");
      }
      await browser.getByRole("textbox", { name: "Slug", exact: true }).fill("private");
      await userEvent.fill(field("goal") ?? document.body, "For tools only");
      gate.resolve();
      await expect
        .poll(() => {
          const pick = field("project");
          return (
            pick instanceof HTMLSelectElement &&
            [...pick.options].some((one) => one.value === "earlier")
          );
        })
        .toBe(true);
      expect(field("project")?.value).toBe(expected);
      expect(tab.controller(newDraft).get()).toMatchObject({
        project: expected,
        slug: "private",
        goal: "For tools only",
      });
    } finally {
      gate.resolve();
      holdAdd = undefined;

      await act(async () => page.unmount());
      element.remove();
      await tab.close();
      await server.close();
    }
  });
}
