import { exits } from "@tinkered/cli/test";
import { createScope, transport } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { gate } from "@/gate.server";
import { attachment } from "@/paseo/attachment.server";

import { fakeLink, serverSide } from "./browser/paseo-side";

// A picture in an agent's reply (file://…/paseo-attachments/<sha256>.png), as Paseo keeps it: Mission's server reads it
// through the daemon. No other file is read.

const sha = "a".repeat(64);
const dir = "/srv/paseo/paseo-attachments";

test("a picture a reply names comes from the daemon, kept by the browser; any other path is not read", async () => {
  const read: unknown[][] = [];
  const fake = fakeLink([], false, {
    call: async (method, args, server) => {
      read.push([method, ...args, server]);
      if (server === "offline") throw new Error("host down");
      if (args[1] !== `${sha}.png`) throw new Error("no such file");
      return { bytes: new Uint8Array([137, 80, 78, 71]), mime: "image/png", size: 4 };
    },
  });
  const side = serverSide(fake.link);
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      gate({ env: {}, say: { write: () => 0 } }),
      ...side.capsules,
    ],
    presets: side.presets,
  }).ready;
  const get = (path: string, host?: string) =>
    scope.run(attachment, {
      input: { path, host },
      tags: [transport.request(new Request("https://mission.test/api/attachment"))],
    });

  const picture = await get(`${dir}/${sha}.png`);
  expect(picture.status).toBe(200);
  expect(picture.headers.get("content-type")).toBe("image/png");
  expect(picture.headers.get("cache-control")).toContain("immutable");
  expect([...new Uint8Array(await picture.arrayBuffer())]).toEqual([137, 80, 78, 71]);
  expect(read).toEqual([["readFile", dir, `${sha}.png`, undefined]]);

  // gone from the daemon: not found
  expect((await get(`${dir}/${"b".repeat(64)}.png`)).status).toBe(404);
  expect(read).toHaveLength(2);

  // not a picture Paseo keeps: never read
  for (const path of [
    "/etc/passwd",
    `/srv/../paseo-attachments/${sha}.png`,
    `${dir}/${sha}.sh`,
    `${dir}/x.png`,
  ]) {
    expect((await get(path)).status).toBe(404);
  }
  expect(read).toHaveLength(2);

  const remote = await get(`${dir}/${sha}.png`, "srv-far");
  expect(remote.status).toBe(200);
  expect(read.at(-1)).toEqual(["readFile", dir, `${sha}.png`, "srv-far"]);
  expect((await get(`${dir}/${sha}.png`, "offline")).status).toBe(404);
  expect((await get(`${dir}/bad.png`, "srv-far")).status).toBe(404);
  expect(read).toHaveLength(4);

  await scope.close();
});
