import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

import { capsule, isError, operation, resource, tag } from "@tinkered/core";

import { missions } from "./contract";
import { type MenuOrder, menuOrder, order } from "./order";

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

/**
 * Writes the order to its file: one write at a time, so the newest order is the last one written. A temp file, then a
 * rename: a reader, or a start after a stop, finds a whole file.
 */
const orderWriter = resource({
  label: "board.order.writer",
  depends: { file: orderFile },
  factory: ({ file }) => {
    let tail: Promise<unknown> = Promise.resolve();
    const put = async (text: string) => {
      if (file === null) return;

      await mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true, mode: 0o700 });
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
    };
    return (text: string) => {
      const next = tail.then(() => put(text));
      tail = next.catch(() => undefined);
      return next;
    };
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
  depends: { write: orderWriter, order: order.controller },
  run: async ({ write, order }, { input }) => {
    order.set(input);
    await write(JSON.stringify(input) + "\n");
    return input;
  },
});

/**
 * Puts each mission the order does not name yet into it, as the board's missions come and change: first in its project,
 * a new project first among the projects (the human opens a new mission next), the newest on top. With no order kept
 * yet (the first start) they all go in by name, so the menu starts calm. A retired mission keeps its place.
 */
export const followOrder = resource({
  label: "board.order.follow",
  depends: { rows: missions.where({}), order: order.controller, set: setOrder },
  factory: ({ rows, order, set }, { defer }) => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const fill = () => {
      const now = order.get();
      const fresh = rows.get().filter((one) => !(now.missions[one.project] ?? []).includes(one.slug));
      if (fresh.length === 0) return;

      // the first fill by name, to the end; a new one after that to the top, the oldest first so the newest ends on top
      const seed = now.projects.length === 0;
      const sorted = fresh.sort((a, b) => (seed ? `${b.project}/${b.slug}`.localeCompare(`${a.project}/${a.slug}`) : a.last.localeCompare(b.last)));
      const next = sorted.reduce<MenuOrder>(
        (kept, one) => ({
          projects: kept.projects.includes(one.project) ? kept.projects : [one.project, ...kept.projects],
          missions: { ...kept.missions, [one.project]: [one.slug, ...(kept.missions[one.project] ?? [])] },
        }),
        now,
      );

      // the cell first, so a change right after reads it; then the file. A scope that closes while the burst waits
      // refuses the write (Disposed): the cell is gone with it, so that is no fault.
      order.set(next);
      void Promise.resolve(next)
        .then((input) => set.run({ input }))
        .catch((error: unknown) => {
          if (!isError(error, "Disposed")) throw error;
        });
    };

    // the ledgers come in a burst (one set a mission): one fill after it
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(fill, 50);
    };

    defer(rows.watch(soon));
    defer(() => clearTimeout(timer));
    soon();
    return { fill };
  },
});

/**
 * The server's side of the order (`orderServer({ env })`): read from its file at the start, kept at each change, and
 * each new mission put into it as it comes.
 */
export const orderServer = capsule({
  label: "board.order.server",
  config: { env: orderEnv },
  exports: { set: setOrder, kept: keptOrder, follow: followOrder },
  hooks: {
    async start({ next, run, load }) {
      const done = await next();
      await run(keptOrder, {}, { role: "handler", explain: "The menu's order, as the server kept it" });
      await load(followOrder, { role: "worker", explain: "Puts each new mission into the menu's order" });
      return done;
    },
  },
});
