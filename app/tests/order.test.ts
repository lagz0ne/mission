import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { exits } from "@tinkered/cli/test";
import { createScope, operation } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { answerSays } from "@/board/answered";
import { type Mission, missions } from "@/board/contract";
import { groupsOf, menus, moveMission, moveProject } from "@/board/order";
import { orderServer } from "@/board/order.server";
import { bridge } from "@/paseo/bridge";
import { shell } from "@/shell";

const mission = (project: string, slug: string, last = "2026-12-14T06:00:00Z"): Mission => ({
  project,
  slug,
  legs: [],
  state: "now",
  last,
  focus: { leg: "", text: "", more: 0 },
});

/** The board's missions: alpha's two, beta's one, quiet for a month, gamma's one. */
const four = [
  mission("alpha", "b"),
  mission("alpha", "a"),
  mission("beta", "x", "2026-11-01T00:00:00Z"),
  mission("gamma", "z"),
];

/** A server with the live board and the menu's order (kept in `env`'s folder, or in memory), and a tab joined to it. */
async function joined(env: Record<string, string>) {
  const kept = orderServer({ env });

  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      kept,
      board.live({ serve: true }),
      menus.live({ serve: true }),
      menus.api({ implement: { "order.set": kept.set } }),
      bridge.live({ serve: true }),
      memory.server({ services: [board.live, menus.live, menus.api, bridge.live] }),
    ],
  }).ready;
  await server.run(
    operation({
      label: "test.order.missions",
      depends: { all: missions.controller },
      run: ({ all }) => {
        for (const one of four) all.set(one);
      },
    }),
  );

  const frame = shell();
  const tab = await createScope({
    capsules: [
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      menus.live({ read: memory.client }),
      menus.api({ remote: memory.client }),
      bridge.live({ read: memory.client }),
      frame,
    ],
  }).ready;

  const groups = tab.resolve(groupsOf({}));
  const stop = groups.watch(() => undefined);
  const close = async () => {
    stop();
    await tab.close();
    await server.close();
  };
  return { server, tab, frame, groups, close, write: server.controller(missions) };
}

test("the menu: a group a project, by name until the human moves one; a quiet mission waits under the older row", async () => {
  const { tab, frame, groups, write, close } = await joined({});

  await expect
    .poll(() => groups.get().active)
    .toEqual([
      { project: "alpha", missions: ["a", "b"], asks: [] },
      { project: "gamma", missions: ["z"], asks: [] },
    ]);
  expect(groups.get().hidden).toBe(1);
  expect(groups.get().older).toEqual([]);

  await tab.run(frame.setOlder, { input: true });
  await expect
    .poll(() => groups.get().older)
    .toEqual([{ project: "beta", missions: ["x"], asks: [], again: false }]);

  // a mission made after that goes first in its project, a new project first among them: the human opens it next
  write.set(mission("alpha", "c", "2026-12-14T07:00:00Z"));
  await expect
    .poll(() => groups.get().active[0])
    .toEqual({ project: "alpha", missions: ["c", "a", "b"], asks: [] });
  write.set(mission("delta", "d", "2026-12-14T07:30:00Z"));
  await expect
    .poll(() => groups.get().active.map((one) => one.project))
    .toEqual(["delta", "alpha", "gamma"]);

  await close();
});

test("a move: the server keeps the new order in its file, every tab follows, and a new server reads it back", async () => {
  const dir = mkdtempSync(`${tmpdir()}/order-`);
  const first = await joined({ APP_STATE_DIR: dir });
  await expect.poll(() => first.groups.get().active.length).toBe(2);

  const moved = await first.tab.run(moveMission, { input: { project: "alpha", slug: "b", to: 0 } });
  expect(moved).toEqual({
    projects: ["alpha", "beta", "gamma"],
    missions: { alpha: ["b", "a"], beta: ["x"], gamma: ["z"] },
  });
  await expect
    .poll(() => first.groups.get().active[0])
    .toEqual({ project: "alpha", missions: ["b", "a"], asks: [] });

  const top = await first.tab.run(moveProject, { input: { project: "gamma", to: 0 } });
  expect(top.projects).toEqual(["gamma", "alpha", "beta"]);
  await expect
    .poll(() => first.groups.get().active.map((one) => one.project))
    .toEqual(["gamma", "alpha"]);
  expect(JSON.parse(readFileSync(`${dir}/menu-order.json`, "utf8"))).toEqual(top);
  await first.close();

  // past the end is the end; a new server reads the file
  const again = await joined({ APP_STATE_DIR: dir });
  await expect
    .poll(() => again.groups.get().active.map((one) => one.project))
    .toEqual(["gamma", "alpha"]);
  const last = await again.tab.run(moveMission, { input: { project: "alpha", slug: "b", to: 9 } });
  expect(last.missions.alpha).toEqual(["a", "b"]);
  await again.close();

  // a file that does not read: the order by name
  writeFileSync(`${dir}/menu-order.json`, "not json");
  const broken = await joined({ APP_STATE_DIR: dir });
  await expect
    .poll(() => broken.groups.get().active.map((one) => one.project))
    .toEqual(["alpha", "gamma"]);
  await broken.close();
  rmSync(dir, { recursive: true });
});

test("a retired mission does not wait on the human: no group counts its ask; an agent of it that waits on a permission still does", async () => {
  const { tab, groups, write, close } = await joined({});
  const asking = (slug: string): Mission => ({
    ...mission("alpha", slug, "2026-12-14T07:00:00Z"),
    state: "ask",
    legs: [{ leg: "logo", state: "ask", text: "Which logo?", since: "2026-12-14T07:00:00Z" }],
  });
  const old = { ...asking("a"), retired: "2026-12-14T08:00:00Z" };
  write.set(old);
  write.set(asking("b"));

  await expect
    .poll(() => groups.get().active.find((one) => one.project === "alpha"))
    .toEqual({ project: "alpha", missions: ["b"], asks: ["b"] });
  const says = tab.resolve(answerSays);
  expect(says.stateOf(old, [])).toBe("next");
  expect(says.stateOf(asking("b"), [])).toBe("ask");
  expect(says.stateOf(old, [], true)).toBe("ask");

  await close();
});
