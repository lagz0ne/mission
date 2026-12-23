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
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { Answer, AsksScreen } from "@/board/asks-screen";
import { boardApi, missions, type Mission } from "@/board/contract";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { fakeLink, serverSide, tabSide } from "./paseo-side";

const leg = (name: string, state: Mission["legs"][number]["state"], text = `${name} text`) => ({
  leg: name,
  state,
  text,
  since: "2026-12-11T10:00:00Z",
});

const mission = (slug: string, legs: Mission["legs"], last: string): Mission => ({
  project: "mission",
  slug,
  legs,
  state: legs.some((one) => one.state === "ask") ? "ask" : "now",
  last,
  focus: { leg: "x", text: "x", more: 0 },
});

// One lead in Paseo, the lead of mission/app, as the server's link to the daemon lists it; it keeps
// what it is sent.
const lead = fakeLink(
  JSON.parse(
    JSON.stringify([
      {
        agent: {
          id: "lead-1",
          title: "m: mission/app",
          status: "idle",
          provider: "claude",
          workspaceId: "w1",
          cwd: "/repo",
          createdAt: "2026-12-11T10:00:00Z",
          updatedAt: "2026-12-11T12:00:00Z",
          labels: { role: "lead", project: "mission", mission: "app" },
          pendingPermissions: [
            {
              id: "p1",
              provider: "claude",
              name: "Bash",
              kind: "tool",
              title: "Run a command",
              detail: { type: "shell", command: "bun run build" },
            },
          ],
        },
        project: { projectName: "mission" },
      },
    ]),
  ),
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

// The server's side of the calls: answers kept here; "too late" is refused, as for a leg moved on. An answer waits
// while `held` does, so a test can see it pending.
const noted: string[][] = [];
let held: Promise<void> = Promise.resolve();

const api = board.api({
  implement: {
    "board.read": operation({
      label: "test.board.read",
      input: boardApi["board.read"].input,
      run: () => ({ projects: [], asks: [] }),
    }),
    "mission.read": operation({
      label: "test.mission.read",
      input: boardApi["mission.read"].input,
      run: () => ({ kind: "missing" }) as const,
    }),
    "ask.answer": operation({
      label: "test.ask.answer",
      input: boardApi["ask.answer"].input,
      run: async (_, { input }) => {
        await held;
        if (input.text === "too late") {
          return {
            kind: "refused",
            why: `no leg ${input.leg} on the road of ${input.project}/${input.slug}`,
          } as const;
        }
        noted.push([`${input.project}/${input.slug}`, input.leg, input.text]);
        return { kind: "noted" } as const;
      },
    }),
    "projects.read": operation({
      label: "test.asks.projects",
      input: boardApi["projects.read"].input,
      run: () => ({ projects: [], parent: "" }),
    }),
    "project.add": operation({
      label: "test.asks.addProject",
      input: boardApi["project.add"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.page": operation({
      label: "test.asks.page",
      input: boardApi["mission.page"].input,
      run: () => ({ page: "", path: "", worktree: "off", branch: "" }) as const,
    }),
    "doer.run": operation({
      label: "test.asks.doer",
      input: boardApi["doer.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
    "mission.run": operation({
      label: "test.mission.run",
      input: boardApi["mission.run"].input,
      run: () => ({ kind: "failed", why: "not here" }) as const,
    }),
  },
});

test("Asks: every ask leg, answered on its leg and to its mission's lead", async () => {
  const paseoSide = serverSide(lead.link);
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
  write.set(
    mission(
      "app",
      [leg("plan", "done"), leg("logo", "ask", "Keep the mark? Pick: yes"), leg("build", "ask")],
      "2026-12-11T12:00:00Z",
    ),
  );
  write.set(mission("alone", [leg("scope", "ask", "Which scope?")], "2026-12-11T11:00:00Z"));
  write.set(mission("busy", [leg("build", "now")], "2026-12-11T12:30:00Z"));

  const backend = paseo({ store: localStorage, go: () => undefined });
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
      createRoute({ getParentRoute: () => root, path: "/", component: () => null }),
      createRoute({ getParentRoute: () => root, path: "/asks", component: AsksScreen }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/asks"] }),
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

  // Each ask leg once, the newest mission first; a mission with no ask is not here.
  const asks = () => [...element.querySelectorAll("[data-ask]")];
  const ask = (at: number) => asks()[at] ?? document.createElement("li");
  const reply = async (at: number, text: string) => {
    const form = ask(at).querySelector("form");
    const field = ask(at).querySelector("textarea");
    if (!form || !field) throw new Error(`no answer box on ask ${at}`);

    field.value = text;
    await act(async () => form.requestSubmit());
  };
  await expect
    .poll(() => asks().map((one) => one.getAttribute("data-ask")))
    .toEqual(["mission/app logo", "mission/app build", "mission/alone scope"]);
  // the question, then its pick as a row of its own (src/board/ask-text.ts)
  const read = (part: string) => ask(0).querySelector(`[data-ask-text] ${part}`)?.textContent;
  expect(read("p")).toBe("Keep the mark?");
  expect(read("dt[data-pick]")).toBe("Pick");
  expect(read("dd")).toBe("yes");
  expect(ask(0).querySelector("a")?.getAttribute("href")).toBe("/m/mission/app");

  // An agent that waits on a permission comes first: its name to its chat, the permission, its answers.
  const waits = element.querySelector('[data-agent-ask="lead-1"]');
  expect(waits?.querySelector("a")?.getAttribute("href")).toBe("/agents/lead-1");
  expect(waits?.textContent).toContain("bun run build");
  const allow = [...(waits?.querySelectorAll("button") ?? [])].find(
    (one) => one.textContent === "Allow",
  );
  await act(async () => allow?.click());
  await expect.poll(() => lead.permits).toEqual(['lead-1 p1 {"behavior":"allow"}']);

  // An answer goes on its leg, then to the lead, with the leg it answers.
  await reply(0, "yes, keep it");
  await expect.poll(() => ask(0).textContent).toContain("Sent");
  // the answer stays in sight under the question and its pick, labelled
  expect(ask(0).querySelector("[data-answer-said] dd")?.textContent).toBe("yes, keep it");
  // the ledger has it (the board's leg.answered): it stays on Asks, Answered at its row's right end, its box there to
  // answer again (b-answered)
  await act(async () =>
    write.set(
      mission(
        "app",
        [
          leg("plan", "done"),
          { ...leg("logo", "ask", "Keep the mark? Pick: yes"), answered: "2026-12-11T12:05:00Z" },
          leg("build", "ask"),
        ],
        "2026-12-11T12:00:00Z",
      ),
    ),
  );
  await expect
    .poll(() => ask(0).querySelector("[data-answered-mark]"))
    .toHaveProperty("textContent", "Answered");
  expect(ask(0).querySelector("textarea")).toHaveProperty("placeholder", "Answer again");
  // not red: a quiet check and a muted name; the open ask beside it stays red
  expect(ask(0).querySelector("[data-ask-leg='answered'] svg.lucide-check")).not.toBeNull();
  expect(ask(1).querySelector("[data-ask-leg='open']")).not.toBeNull();
  expect(noted).toEqual([["mission/app", "logo", "yes, keep it"]]);
  expect(lead.sent).toEqual([
    "lead-1: Answer to ask logo (on the leg as a human: note): yes, keep it",
  ]);

  // No lead: it stays on the leg for the next one; nothing is sent.
  await reply(2, "the narrow one");
  await expect.poll(() => ask(2).textContent).toContain("On the leg, for its next lead");
  expect(lead.sent).toHaveLength(1);

  // On the leg, but Paseo did not take it; and a leg the server refuses.
  await reply(1, "unsent");
  await expect
    .poll(() => ask(1).textContent)
    .toContain("On the leg; not sent: Error: Paseo is down");
  expect(ask(1).querySelector("[data-answered-mark]")).toBeNull();
  await reply(1, "too late");
  await expect.poll(() => ask(1).textContent).toContain("no leg build on the road of mission/app");
  expect(noted).toHaveLength(3);

  // The lead moves the leg on: it leaves the list.
  await act(async () =>
    write.set(
      mission(
        "app",
        [leg("plan", "done"), leg("logo", "done"), leg("build", "ask")],
        "2026-12-11T12:10:00Z",
      ),
    ),
  );
  await expect
    .poll(() => asks().map((one) => one.getAttribute("data-ask")))
    .toEqual(["mission/app build", "mission/alone scope"]);

  // An answer is the answer to its ask: the same leg asked again (a new since) shows no answer and no outcome yet.
  const scope = () => element.querySelector('[data-ask="mission/alone scope"]') ?? document.body;
  const said = () => scope().querySelector("[data-answer-said] dd")?.textContent ?? null;
  const send = async (text: string) => {
    const form = scope().querySelector("form");
    const field = scope().querySelector("textarea");
    if (!form || !field) throw new Error("no answer box on the scope ask");

    field.value = text;
    await act(async () => form.requestSubmit());
  };
  expect(said()).toBe("the narrow one");
  await act(async () =>
    write.set(
      mission(
        "alone",
        [{ ...leg("scope", "ask", "Which scope, now?"), since: "2026-12-11T13:00:00Z" }],
        "2026-12-11T11:00:00Z",
      ),
    ),
  );
  await expect.poll(() => scope().querySelector("[data-ask-text]")?.textContent).toContain("now?");
  expect(said()).toBeNull();
  expect(scope().textContent).not.toContain("On the leg, for its next lead");

  // A second answer while it is on its way is not shown as the answer; refused, it never is.
  await send("the wide one");
  await expect.poll(said).toBe("the wide one");
  let letGo = () => {};
  held = new Promise((done) => {
    letGo = done;
  });
  await send("too late");
  await expect
    .poll(() => scope().querySelector("button[aria-label='Send']")?.hasAttribute("disabled"))
    .toBe(true);
  expect(said()).not.toBe("too late");
  await act(async () => letGo());
  await expect
    .poll(() => scope().textContent)
    .toContain("no leg scope on the road of mission/alone");
  expect(said()).not.toBe("too late");

  // The same leg's name in another mission, as a lead's chat keys its line by the leg's name alone: a new slug, then a
  // new project, each shows no answer and no outcome of the last one.
  const lone = document.createElement("div");
  document.body.append(lone);
  const solo = createRoot(lone);
  const draw = (project: string, slug: string) =>
    act(async () =>
      solo.render(
        <ScopeProvider scope={tab}>
          <Answer ask={{ project, slug, leg: "scope", since: "2026-12-11T13:00:00Z" }} agent="" />
        </ScopeProvider>,
      ),
    );
  const soloSaid = () => lone.querySelector("[data-answer-said] dd")?.textContent ?? null;
  const soloSend = async (text: string) => {
    const form = lone.querySelector("form");
    const field = lone.querySelector("textarea");
    if (!form || !field) throw new Error("no answer box on the lone ask");

    field.value = text;
    await act(async () => form.requestSubmit());
  };
  await draw("mission", "alone");
  await soloSend("for alone");
  await expect.poll(soloSaid).toBe("for alone");
  expect(lone.textContent).toContain("On the leg, for its next lead");
  await draw("mission", "other");
  expect(soloSaid()).toBeNull();
  expect(lone.textContent).not.toContain("On the leg, for its next lead");
  await soloSend("for other");
  await expect.poll(soloSaid).toBe("for other");
  await draw("elsewhere", "other");
  expect(soloSaid()).toBeNull();
  expect(lone.textContent).not.toContain("On the leg, for its next lead");

  // an answer that lands after its ask has gone from the line keeps to its own ask: nothing shows, nothing throws
  const thrown: unknown[] = [];
  const caught = (event: ErrorEvent) => thrown.push(event.error);
  window.addEventListener("error", caught);
  held = new Promise((done) => {
    letGo = done;
  });
  await soloSend("for elsewhere");
  await draw("elsewhere", "later");
  await act(async () => letGo());
  await expect.poll(() => noted.at(-1)).toEqual(["elsewhere/other", "scope", "for elsewhere"]);
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  window.removeEventListener("error", caught);
  expect(thrown).toEqual([]);
  expect(soloSaid()).toBeNull();
  expect(noted.slice(-3)).toEqual([
    ["mission/alone", "scope", "for alone"],
    ["mission/other", "scope", "for other"],
    ["elsewhere/other", "scope", "for elsewhere"],
  ]);
  solo.unmount();
  lone.remove();

  page.unmount();
  await tab.close();
  await server.close();
});

test("Asks: a refused resend keeps the answer the leg kept in sight", async () => {
  const paseoSide = serverSide(lead.link);
  const server = await createScope({
    capsules: [
      board.live({ serve: true }),
      api,
      ...paseoSide.capsules,
      memory.server({ services: [board.live, board.api, ...paseoSide.services] }),
    ],
    presets: paseoSide.presets,
  }).ready;
  const backend = paseo({ store: localStorage, go: () => undefined });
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

  const element = document.createElement("div");
  document.body.append(element);
  const page = createRoot(element);
  const draw = (since: string) =>
    act(async () =>
      page.render(
        <ScopeProvider scope={tab}>
          <Answer ask={{ project: "mission", slug: "kept", leg: "pick", since }} agent="" />
        </ScopeProvider>,
      ),
    );
  const said = () => element.querySelector("[data-answer-said] dd")?.textContent ?? null;
  const send = async (text: string) => {
    const form = element.querySelector("form");
    const field = element.querySelector("textarea");
    if (!form || !field) throw new Error("no answer box");

    field.value = text;
    await act(async () => form.requestSubmit());
  };

  await draw("2026-12-11T10:00:00Z");
  await send("the first");
  await expect.poll(said).toBe("the first");
  expect(element.textContent).toContain("On the leg, for its next lead");

  // a refused resend: the refusal shows in the box, and the answer the leg kept stays in sight
  await send("too late");
  await expect.poll(() => element.textContent).toContain("no leg pick on the road of mission/kept");
  expect(said()).toBe("the first");

  // a newer kept answer takes its place
  await send("the second");
  await expect.poll(said).toBe("the second");

  // the same leg asked again (a new since) starts with no answer
  await draw("2026-12-11T11:00:00Z");
  expect(said()).toBeNull();

  page.unmount();
  element.remove();
  await tab.close();
  await server.close();
});
