import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { shell } from "@/shell";

test("pick shows one project, then all again", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.project).get()).toBe("all");

  expect(await live.run(frame.pick, { input: "alpha" })).toBe("alpha");
  expect(live.resolve(frame.project).get()).toBe("alpha");

  expect(await live.run(frame.pick, { input: "all" })).toBe("all");
  expect(live.resolve(frame.project).get()).toBe("all");

  await live.close();
});

test("the theme starts dark and flips each time", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.dark).get()).toBe(true);

  expect(await live.run(frame.toggleTheme)).toBe(false);
  expect(live.resolve(frame.dark).get()).toBe(false);

  expect(await live.run(frame.toggleTheme)).toBe(true);

  await live.close();
});

test("the palette opens, shuts, and flips on its key", async () => {
  const frame = shell();
  const live = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS }), frame] })
    .ready;
  expect(live.resolve(frame.palette).get()).toBe(false);

  expect(await live.run(frame.setPalette, { input: true })).toBe(true);
  expect(live.resolve(frame.palette).get()).toBe(true);

  expect(await live.run(frame.flipPalette)).toBe(false);
  expect(live.resolve(frame.palette).get()).toBe(false);

  expect(await live.run(frame.flipPalette)).toBe(true);
  expect(await live.run(frame.setPalette, { input: false })).toBe(false);

  await live.close();
});
