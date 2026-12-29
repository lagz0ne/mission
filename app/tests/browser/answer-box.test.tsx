import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory, preset } from "@tinkered/core/testing";
import { ScopeProvider } from "@tinkered/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { Answer } from "@/board/answer-box";
import { boardApi } from "@/board/contract";
import { paseo } from "@/paseo";
import type { Daemon } from "@/paseo/daemon";
import { shell } from "@/shell";

import { noFirst } from "./first-doer";
import { fakeLink, serverSide, tabSide } from "./paseo-side";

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
    "question.stands": operation({
      label: "test.screen.stands",
      input: boardApi["question.stands"].input,
      run: () => ({ kind: "stands" }) as const,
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
    ...noFirst,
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

test("an answer keeps to its own ask: the same leg's name in another mission shows no answer of the last one", async () => {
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
  let letGo = () => {};
  held = new Promise((done) => {
    letGo = done;
  });
  await soloSend("for elsewhere");
  // on its way: it cannot go twice, and it does not show as the answer yet
  await expect
    .poll(() => lone.querySelector("button[aria-label='Send']")?.hasAttribute("disabled"))
    .toBe(true);
  expect(soloSaid()).toBeNull();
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

  await tab.close();
  await server.close();
});

test("a refused resend keeps the answer the leg kept in sight", async () => {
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
