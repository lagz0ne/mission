import { mkdir, readFile, writeFile } from "node:fs/promises";

import { capsule, operation, resource, tag } from "@tinkered/core";

import { menuOrder, order } from "./order";

/**
 * The menu's order on the server: in the live cell for every tab, and in a file so it outlives a restart. The cmd
 * gives its env: APP_STATE_DIR names the folder of menu-order.json; else a built server (NODE_ENV=production) keeps it
 * in the user's config folder, mission, beside the push keys; dev and tests keep it in memory only.
 */
export const orderEnv = tag<Readonly<Record<string, string | undefined>>>({
  label: "board.order.env",
  default: {},
});

/** The file of the order, or null when this server keeps it in memory. */
const orderFile = resource({
  label: "board.order.file",
  depends: { env: orderEnv },
  factory: ({ env }) => {
    if (env.APP_STATE_DIR) return `${env.APP_STATE_DIR}/menu-order.json`;
    if (env.NODE_ENV !== "production") return null;

    return `${env.XDG_CONFIG_HOME || `${env.HOME}/.config`}/mission/menu-order.json`;
  },
});

/** The order the file keeps, into the live cell at the start; none, or one that does not read: the empty order. */
export const keptOrder = operation({
  label: "board.order.kept",
  depends: { file: orderFile, order: order.controller },
  run: async ({ file, order }) => {
    // a file that is not there, or not JSON, reads as none
    const kept: unknown = file === null ? null : await readFile(file, "utf8").then((text) => JSON.parse(text)).catch(() => null);
    const read = menuOrder.safeParse(kept);
    if (read.success) order.set(read.data);

    return order.get();
  },
});

/** A tab's new order: into the live cell (every tab follows) and the file. */
export const setOrder = operation({
  label: "board.order.set",
  input: menuOrder,
  depends: { file: orderFile, order: order.controller },
  run: async ({ file, order }, { input }) => {
    order.set(input);
    if (file === null) return input;

    await mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true, mode: 0o700 });
    await writeFile(file, JSON.stringify(input) + "\n");
    return input;
  },
});

/** The server's side of the order (`orderServer({ env })`): read from its file at the start, kept at each change. */
export const orderServer = capsule({
  label: "board.order.server",
  config: { env: orderEnv },
  exports: { set: setOrder, kept: keptOrder },
  hooks: {
    async start({ next, run }) {
      const done = await next();
      await run(keptOrder, {}, { role: "handler", explain: "The menu's order, as the server kept it" });
      return done;
    },
  },
});
