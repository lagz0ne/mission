import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test, vi } from "vite-plus/test";

import { board } from "@/board";
import { orderServer } from "@/board/order.server";

// Two orders at once, on a disk in memory: its speed is the test's, not the machine's. The first write is the slow one.

const disk = vi.hoisted(() => {
  const files = new Map<string, string>();
  const turn = () => new Promise<void>((done) => setTimeout(done, 0));
  const state = { writes: 0 };
  return {
    files,
    state,
    mkdir: async () => undefined,
    readFile: async (path: string) => {
      const text = files.get(path);
      if (text === undefined) throw new Error("ENOENT");
      return text;
    },
    // half the text, then the rest; the first of each two takes 5 turns more
    writeFile: async (path: string, text: string) => {
      const slow = state.writes++ % 2 === 0;
      files.set(path, text.slice(0, text.length / 2));
      for (let left = slow ? 5 : 0; left >= 0; left -= 1) await turn();
      files.set(path, text);
    },
    rename: async (from: string, to: string) => {
      const text = files.get(from);
      if (text === undefined) throw new Error("ENOENT");
      files.delete(from);
      files.set(to, text);
    },
  };
});

vi.mock("node:fs/promises", () => disk);

test("two orders at once: the file keeps the newest one, whole", async () => {
  const kept = orderServer({ env: { APP_STATE_DIR: "/state" } });
  const server = await createScope({
    capsules: [exits({ file: process.env.TINKER_EXITS }), kept, board.live({ serve: true })],
  }).ready;
  const many = Array.from({ length: 60 }, (_, at) => `mission-${at}`);
  const long = { projects: ["alpha", "beta"], missions: { alpha: many, beta: ["x"] } };
  const short = { projects: ["beta", "alpha"], missions: { alpha: many.slice(1), beta: ["x"] } };

  for (const [first, last] of [
    [short, long],
    [long, short],
  ]) {
    const answers = await Promise.all([
      server.run(kept.set, { input: first }),
      server.run(kept.set, { input: last }),
    ]);
    // each tab gets the order it asked for
    expect(answers).toEqual([first, last]);
    expect(JSON.parse(disk.files.get("/state/menu-order.json") ?? "")).toEqual(last);
  }

  // the two rounds went through this disk
  expect(disk.state.writes).toBe(4);
  await server.close();
});
