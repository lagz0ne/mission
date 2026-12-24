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

test("one destination for two missions, cancellation before and undo after the tap", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.low?.accounts ?? [];
    const [source, spare, other, service] = accounts;
    if (!source || !spare || !other || !service) throw Error("missing example");
    const input = { accounts, source, action: "Move" as const };
    const choices = scope.run(plan, { input });
    expect(choices.step).toBe("choose");
    expect(choices.choices?.map((a) => a.name)).toEqual(["work@example.com", "ann@example.com"]);
    const cancel = scope.run(plan, { input: { ...input, action: "Cancel" } });
    expect(cancel.step).toBe("actions");
    expect(cancel.pending.size).toBe(0);
    const wrong = scope.run(plan, { input: { ...input, target: service.key } });
    expect(wrong.step).toBe("choose");
    expect(wrong.pending.size).toBe(0);
    const move = scope.run(plan, { input: { ...input, target: other.key } });
    expect(move.step).toBe("pending");
    expect(move.pending.get(source.key)).toEqual({ action: "Move", target: other.key });
    const closed = scope.run(plan, { input: { ...input, action: "Close", pending: move.pending } });
    expect(closed.step).toBe("closed");
    const reopened = scope.run(plan, {
      input: { ...input, action: "Open", pending: closed.pending },
    });
    expect(reopened.step).toBe("pending");
    const undo = scope.run(plan, {
      input: { ...input, action: "Undo", pending: reopened.pending },
    });
    expect(undo.step).toBe("actions");
    expect(undo.pending.size).toBe(0);
    expect(source.missions).toBe(2);
    expect(other.missions).toBe(1);
  } finally {
    await scope.close();
  }
});

test("removal needs a destination with work, explicit confirmation without, and supports undo", async () => {
  const scope = await createScope({ capsules: [exits({ file: process.env.TINKER_EXITS })] }).ready;
  try {
    const accounts = examples.good?.accounts ?? [];
    const [source, spare, , service] = accounts;
    if (!source || !spare || !service) throw Error("missing example");
    const input = { accounts, source, action: "Remove" as const };
    const pick = scope.run(plan, { input });
    expect(pick.step).toBe("choose");
    expect(pick.removing).toBe(true);
    const removal = scope.run(plan, { input: { ...input, target: spare.key } });
    expect(removal.pending.get(source.key)).toEqual({ action: "Remove", target: spare.key });
    const receiving = scope.run(plan, {
      input: { ...input, source: spare, pending: removal.pending },
    });
    expect(receiving.step).toBe("blocked");
    const noSpare = scope.run(plan, { input: { ...input, source: service } });
    expect(noSpare.step).toBe("blocked");
    const blocked = scope.run(plan, {
      input: { ...input, source: { ...spare, otherWork: true }, target: "" },
    });
    expect(blocked.pending.size).toBe(0);
    const idle = scope.run(plan, { input: { ...input, source: spare } });
    expect(idle.step).toBe("confirm");
    expect(idle.pending.size).toBe(0);
    const confirm = scope.run(plan, { input: { ...input, source: spare, action: "Confirm" } });
    expect(confirm.step).toBe("pending");
    const undo = scope.run(plan, {
      input: { ...input, source: spare, action: "Undo", pending: confirm.pending },
    });
    expect(undo.pending.size).toBe(0);
  } finally {
    await scope.close();
  }
});
