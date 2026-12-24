import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { examples } from "@/paseo/one-fixtures";
import { plan } from "@/paseo/one-missions";
import { onePlace } from "@/shell/one-place";

test("off by default, with just three standalone examples", () => {
  expect(onePlace).toBe(false);
  expect(Object.keys(examples)).toEqual(["good", "low", "dead"]);
});

test("one destination takes whole missions and removal waits for the turn", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.low?.accounts ?? [];
    const [source, spare, other, service] = accounts;
    if (!source || !spare || !other || !service) throw Error("missing example");
    const input = { accounts, source, action: "Remove" as const };
    const choices = scope.run(plan, { input });
    expect(choices.destinations.map((a) => a.name)).toEqual([
      "work@example.com",
      "ann@example.com",
    ]);
    const move = scope.run(plan, { input: { ...input, action: "Move", target: other.key } });
    expect(move.message).toBe("Would move 2 missions to Codex, ann@example.com.");
    expect(move.busy).toBe(true);
    const removal = scope.run(plan, { input: { ...input, target: spare.key } });
    expect(removal.message).toBe(
      "Would move 2 missions to Claude, work@example.com, then remove Claude, ann@example.com everywhere.",
    );
    expect(removal.busy).toBe(true);
    expect(spare.work).toEqual([]);
    const wrong = scope.run(plan, { input: { ...input, target: service.key } });
    expect(wrong.message).toBe("Choose another account.");
    const only = scope.run(plan, { input: { ...input, source: service } });
    expect(only.message).toContain("Add another GitHub account");
    const otherWork = scope.run(plan, {
      input: {
        ...input,
        source: { ...source, work: [{ mission: "", running: true }] },
        target: "",
      },
    });
    expect(otherWork.message).toContain("Other work");
    const idle = scope.run(plan, { input: { ...input, source: spare, target: "" } });
    expect(idle.message).toBe("Would remove Claude, work@example.com everywhere.");
  } finally {
    await scope.close();
  }
});
