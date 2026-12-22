import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { memory } from "@tinkered/core/testing";
import { expect, test } from "vite-plus/test";

import { inspect } from "@/inspect";
import { inspectServer } from "@/inspect/inspect.server";

// Inspection on the server: an ask waits in the cell the tabs read, a tab answers with a call, and the operator asks
// through a socket of this user only. The tab here is a scope that reads the asks and answers by hand.

/** A server with inspection, its env `env`, and a tab joined to it that reads the asks. */
async function server(env: Record<string, string>) {
  const inspected = inspectServer({ env });
  const live = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      inspected,
      inspect.api({ implement: { "inspect.answer": inspected.answer } }),
      inspect.live({ serve: true }),
      memory.server({ services: [inspect.api, inspect.live] }),
    ],
  }).ready;

  const tab = await createScope({
    capsules: [
      memory.client({ peer: live }),
      inspect.live({ read: memory.client }),
      inspect.api({ remote: memory.client }),
    ],
  }).ready;

  const asks = tab.resolve(inspect.live.inspectAsks.where({}));
  const unwatch = asks.watch(() => undefined);
  const close = async () => {
    unwatch();
    await tab.close();
    await live.close();
  };

  return { live, tab, asks, inspected, close };
}

test("an ask waits in the cell the tabs read; the tab it names answers once; a later answer is late", async () => {
  const { live, tab, asks, inspected, close } = await server({});

  const asked = live.run(inspected.ask, { rawInput: { what: "where", tab: "t1" } });
  await expect.poll(() => asks.get().length).toBe(1);
  const [one] = asks.get();
  expect(one).toMatchObject({ tab: "t1", what: "where", filter: "", text: "" });
  if (!one) throw new Error("no ask");

  const said = await tab.run(inspect.api["inspect.answer"], {
    input: { tab: "t1", id: one.id, body: { url: "/m/mission/app" } },
  });
  expect(said).toEqual({ kind: "taken" });
  expect(await asked).toEqual({
    kind: "answered",
    answers: [{ tab: "t1", body: { url: "/m/mission/app" } }],
  });
  await expect.poll(() => asks.get().length).toBe(0);

  const late = await tab.run(inspect.api["inspect.answer"], { input: { tab: "t1", id: one.id, body: null } });
  expect(late).toEqual({ kind: "late" });

  await close();
});

test("every tab: each answer within the wait; no tab: silent", async () => {
  const { live, tab, asks, inspected, close } = await server({});

  const asked = live.run(inspected.ask, { rawInput: { what: "storage", filter: "mission.", wait: 400 } });
  await expect.poll(() => asks.get().length).toBe(1);
  const id = asks.get()[0]?.id ?? "";
  for (const one of ["a", "b"]) {
    await tab.run(inspect.api["inspect.answer"], { input: { tab: one, id, body: { from: one } } });
  }
  expect(await asked).toEqual({
    kind: "answered",
    answers: [
      { tab: "a", body: { from: "a" } },
      { tab: "b", body: { from: "b" } },
    ],
  });

  expect(await live.run(inspected.ask, { rawInput: { what: "react", wait: 100 } })).toEqual({
    kind: "silent",
  });

  await close();
});

test("the operator asks through a socket only this user can open; none without a path", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "inspect-")), "app", "inspect.sock");
  const { tab, asks, close } = await server({ APP_INSPECT_SOCKET: path });
  expect(statSync(path).mode & 0o777).toBe(0o600);

  // the tab answers each ask for it
  const stop = asks.watch(() => {
    for (const one of asks.get()) {
      void tab.run(inspect.api["inspect.answer"], { input: { tab: "t9", id: one.id, body: { ok: one.what } } });
    }
  });
  const response = await fetch("http://inspect/ask", {
    unix: path,
    method: "POST",
    body: JSON.stringify({ what: "worker", tab: "t9" }),
  });
  expect(await response.json()).toEqual({
    kind: "answered",
    answers: [{ tab: "t9", body: { ok: "worker" } }],
  });

  // a picture's bytes are kept as a file of this user, its path in the answer
  const picture = await fetch("http://inspect/ask", {
    unix: path,
    method: "POST",
    body: JSON.stringify({ what: "picture", tab: "t9" }),
  });
  expect(await picture.json()).toEqual({
    kind: "answered",
    answers: [{ tab: "t9", body: { ok: "picture" } }],
  });

  // an act goes to one tab only
  const every = await fetch("http://inspect/ask", {
    unix: path,
    method: "POST",
    body: '{"what":"click","filter":"button"}',
  });
  expect(every.status).toBe(400);
  expect(await every.json()).toEqual({
    kind: "refused",
    reason: "an act goes to one tab: give its id (from where)",
  });

  const wrong = await fetch("http://inspect/ask", {
    unix: path,
    method: "POST",
    body: '{"what":"eval"}',
  });
  expect(wrong.status).toBe(400);
  stop();
  await close();

  const none = await server({});
  expect(await none.live.resolve(none.inspected.listener)).toBeNull();
  await none.close();
});

test("a picture's PNG becomes a file of this user; another answer stays as it is", async () => {
  const { live, inspected, close } = await server({});
  const dir = join(mkdtempSync(join(tmpdir(), "inspect-")), "pictures");
  const png = "data:image/png;base64," + Buffer.from("not really a png").toString("base64");
  const kept = await live.run(inspected.keepPictures, {
    input: {
      dir,
      answers: [
        { tab: "t1abcdefgh", body: { png, view: [1, 2] } },
        { tab: "t2", body: { url: "/" } },
      ],
    },
  });
  expect(kept[1]).toEqual({ tab: "t2", body: { url: "/" } });
  const file = String(Reflect.get(Object(kept[0]?.body), "file"));
  expect(kept[0]).toEqual({ tab: "t1abcdefgh", body: { view: [1, 2], file } });
  expect(file).toMatch(/-t1abcdef\.png$/);
  expect(readFileSync(file, "utf8")).toBe("not really a png");
  expect(statSync(file).mode & 0o777).toBe(0o600);

  expect(await live.run(inspected.ask, { rawInput: { what: "reload" } })).toEqual({
    kind: "refused",
    reason: "an act goes to one tab: give its id (from where)",
  });
  await close();
});
