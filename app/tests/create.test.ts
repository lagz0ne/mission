import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { disk } from "@repo/server/disk.ts";
import { hostOf } from "@repo/src/mission/deps.ts";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { board } from "@/board";
import { ledgers } from "@/board/ledgers.server";
import { menus, orderLive } from "@/board/order";
import { orderServer } from "@/board/order.server";
import { pagesOf } from "@/chats/pages";

// Bug b-create (the human, 12-14): a mission made from the app did not come onto the menu. `mission new` now writes
// the first line of its ledger; the menu lists it, and a mission with no road yet comes first.

const fixtures = new URL("../../test/fixtures/ledgers", import.meta.url).pathname;

test("a mission that mission new just made is on the menu, at its top, before missions with a road", async () => {
  const dir = mkdtempSync(`${tmpdir()}/ledgers-`);
  cpSync(fixtures, dir, { recursive: true });
  // the menu's order as the server keeps it (in memory here): a new mission goes into it first
  const order = orderServer({ env: {} });
  const server = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ledgers({ dir, host: hostOf({ backend: disk }) }),
      order,
      board.live({ serve: true }),
      menus.live({ serve: true }),
      menus.api({ implement: { "order.set": order.set } }),
      memory.server({ services: [board.live, menus.live, menus.api] }),
    ],
  }).ready;
  const tab = await createScope({
    capsules: [
      memory.client({ peer: server }),
      board.live({ read: memory.client }),
      menus.live({ read: memory.client }),
    ],
  }).ready;
  const pages = tab.resolve(pagesOf({}));
  const stop = tab.resolve(board.live.missions.where({})).watch(() => undefined);
  const keys = () => pages.get().map((one) => `${one.project}/${one.slug}`);
  await expect.poll(() => keys().length, { timeout: 3000 }).toBeGreaterThan(0);
  // the server's first fill of the order, by name: the menu's places from then on
  const kept = tab.resolve(orderLive.order);
  const unwatch = kept.watch(() => undefined);
  await expect.poll(() => kept.get().projects.length, { timeout: 3000 }).toBeGreaterThan(0);
  const before = keys();
  // an hour after the newest line of the fixtures, so every mission stays in the active days
  const newest = tab
    .resolve(board.live.missions.where({}))
    .get()
    .reduce((last, one) => (one.last > last ? one.last : last), "");
  const at = new Date(Date.parse(newest) + 3_600_000).toISOString().slice(0, 19) + "Z";

  // the one line `mission new` writes, as it writes it
  mkdirSync(`${dir}/mission`);
  writeFileSync(
    `${dir}/mission/fresh.jsonl`,
    `${JSON.stringify({ t: at, by: "human", stream: "-", kind: "step", text: "new: a goal" })}\n`,
  );

  await expect.poll(keys, { timeout: 3000 }).toEqual(["mission/fresh", ...before]);
  const fresh = tab
    .resolve(board.live.missions.where({}))
    .get()
    .find((one) => one.slug === "fresh");
  expect(fresh?.last).toBe(at);
  expect(fresh?.legs).toEqual([]);

  stop();
  unwatch();
  await tab.close();
  await server.close();
  rmSync(dir, { recursive: true });
  // 0.5 s alone; its scope setup passed 5 s once under a full check on a shared box (12-15).
}, 30_000);
