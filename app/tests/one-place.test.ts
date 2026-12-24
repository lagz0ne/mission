import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { rehearse } from "@/paseo/one-sheets";
import { onePlace } from "@/shell/one-place";

test("the ordinary shell keeps both places", () => {
  expect(onePlace).toBe(false);
});

test("a rehearsal cannot remove a busy or unreachable login", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const lines = [
      { name: "first", busy: true, target: "second", away: false },
      { name: "second", busy: false, target: "", away: false },
      { name: "third", busy: false, target: "alternate", away: false },
    ];
    const result = scope.run(rehearse, {
      input: { action: "Remove", lines, left: 0, offline: ["Studio"] },
    });
    expect(result.summary).toContain("Keep sign-in");
    expect(result.offline).toEqual(["Studio · Left to remove"]);
    expect(result.lines.map((row) => row.outcome.split(" ")[0])).toEqual([
      "Waiting",
      "Failed",
      "Moved",
    ]);
  } finally {
    await scope.close();
  }
});
